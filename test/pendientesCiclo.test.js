'use strict';

// La cuenta del modelo caída en el ciclo (src/monitor.js, openspec/changes/
// cuenta-caida): con el primer aviso la corrida deja de llamar al modelo y lo
// que falta queda en posteos_pendientes (fuera del Monitoreo, anotado como
// visto en search_seen), con una fila 'modelo' en el registro de la corrida,
// que queda incompleta. La corrida siguiente clasifica primero lo pendiente,
// con la regla del ciclo y con su tope (PENDIENTES_MAX_POR_CORRIDA). Una falla
// suelta sigue guardándose "sin clasificar", pero la corrida tampoco es "ok".
// Adapter y modelo stubeados; base temporal; sin Apify ni modelo.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-pendientes-ciclo-'));
const DB_PATH = path.join(tmp, 'monitoring.db');
process.env.IG_ACTOR = 'apidojo';
process.env.APIFY_API_TOKEN = 'token-de-test';
process.env.MONITORING_DB_PATH = DB_PATH;
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
process.env.POST_IMAGES = '0';
process.env.CLASIFICAR_CON_FOTO = '0';
process.env.LLM_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'clave-de-test';
process.env.BENCHMARK_MODE = 'posteos';
for (const k of ['FILTRO_BARATO', 'FILTRO_AUDITORIA_PCT', 'FILTRO_MODELO', 'LLM_PROMPT_CACHE', 'OPENROUTER_MODEL', 'SEARCH_ENRICH_LIMIT', 'PENDIENTES_MAX_POR_CORRIDA']) {
  delete process.env[k];
}
for (const name of Object.keys(process.env)) if (name.startsWith('REACH_')) delete process.env[name];
fs.writeFileSync(
  process.env.MONITORING_CONFIG_PATH,
  JSON.stringify({ instagram: { accounts: [], keywords: ['obras'], searches: ['GCBA'] }, x: { accounts: [], keywords: [] } }, null, 2) + '\n'
);

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const llm = require('../src/llm');
const db = require('../src/db');
const monitor = require('../src/monitor');
const runStatus = require('../src/runStatus');
const { runWithContext } = require('../src/usageContext');
const { getPlatform } = require('../src/platforms');
const instagram = getPlatform('instagram');
const raw = new DatabaseSync(DB_PATH);

const FILLER = 'texto de sobra para que no se considere una publicación con poco texto';
let resultados = [];
Object.assign(instagram, {
  isConfigured: () => true,
  scrapeAccount: async () => [],
  scrapeHashtag: async () => [],
  scrapeSearch: async () => resultados,
  fetchPostDetails: async () => [],
});

const resultado = (id, caption, extra = {}) => ({
  id,
  account: `cuenta_${id}`,
  url: `https://www.instagram.com/p/${id}/`,
  caption: caption == null ? '' : `${caption} ${FILLER}`,
  hashtagsText: '',
  likes: 5,
  comments: 1,
  postedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
  postType: 'imagen',
  followers: null,
  imageUrl: null,
  sourceType: 'search',
  sourceQuery: 'GCBA',
  ...extra,
});

// El modelo: RELEVANTE en el texto = relevante. `respondeHasta`: cuántas
// llamadas contesta antes de que la cuenta se caiga (Infinity = anda).
// `sueltas`: ids cuya clasificación falla sola (un 503).
let llamadas = [];
let respondeHasta = Infinity;
let sueltas = new Set();
const CAIDA = { proveedor: 'OpenRouter', motivo: 'limite' };
llm.requestStructuredAnalysis = async (req) => {
  llamadas.push(req.userPrompt);
  if (llamadas.length > respondeHasta) {
    throw Object.assign(new Error('OpenRouter falló: 403'), { status: 403, cuentaCaida: CAIDA });
  }
  if ([...sueltas].some((id) => req.userPrompt.includes(`SUELTA-${id}`))) {
    throw Object.assign(new Error('OpenRouter falló: 503'), { status: 503 });
  }
  const usage = { inputTokens: 1000, outputTokens: 20, costUsd: 0.003 };
  return {
    parsed: { relevant: /RELEVANTE/.test(req.userPrompt), title: 'un título', sentiment: 'neutral', tema: 'Coyuntura / Otros', motivo: 'lo dijo el modelo', necesitaImagen: false },
    usage,
    attempts: 1,
  };
};

async function ciclo(posts) {
  resultados = posts;
  llamadas = [];
  const runId = db.startMonitoringRun({ trigger: 'manual', plataforma: 'instagram' });
  const result = await runWithContext({ runId, phase: 'monitoreo' }, () => monitor.runMonitoringCycle({ plataformas: ['instagram'] }));
  db.finishMonitoringRun(runId, { newPosts: result.newCount, newCandidates: result.porPlataforma.instagram.newCandidates });
  const fuentes = db.listRunSourcesOfRun(runId).filter((f) => f.plataforma === 'instagram');
  const estado = runStatus.estadoCorrida({ id: runId, finishedAt: new Date().toISOString() }, fuentes);
  return { runId, result, fuentes, estado, red: result.porPlataforma.instagram };
}
const visto = (id) => raw.prepare("SELECT outcome, run_id FROM search_seen WHERE post_id = ? AND plataforma = 'instagram'").get(id) || null;
const guardado = (id) => raw.prepare('SELECT title, matched_reason FROM detected_posts WHERE id = ?').get(id) || null;
const pendientes = () => db.listPendientes('instagram', 100).map((p) => p.id).sort();

beforeEach(() => {
  for (const t of ['detected_posts', 'search_seen', 'llm_calls', 'apify_calls', 'posteos_pendientes', 'monitoring_run_sources']) raw.prepare(`DELETE FROM ${t}`).run();
  respondeHasta = Infinity;
  sueltas = new Set();
  delete process.env.PENDIENTES_MAX_POR_CORRIDA;
  delete process.env.FILTRO_BARATO;
});

describe('la cuenta del modelo caída en el ciclo', { concurrency: false }, () => {
  test('con el primer aviso deja de llamar al modelo: lo que falta queda pendiente, fuera del Monitoreo y visto', async () => {
    respondeHasta = 1;
    const { fuentes, estado, red } = await ciclo([resultado('p1', 'RELEVANTE uno'), resultado('p2', 'RELEVANTE dos'), resultado('p3', 'otra cosa'), resultado('p4', 'otra más')]);
    // Una contestó, la segunda avisó; las otras dos ni se intentaron.
    assert.equal(llamadas.length, 2);
    assert.equal(guardado('p1').title, 'un título');
    for (const id of ['p2', 'p3', 'p4']) {
      assert.equal(guardado(id), null, `${id} no está en el Monitoreo`);
      assert.equal(visto(id).outcome, 'pendiente', `${id} anotado como visto`);
    }
    assert.deepEqual(pendientes(), ['p2', 'p3', 'p4']);
    const fila = fuentes.find((f) => f.tipo === 'modelo');
    assert.equal(fila.estado, 'fallo');
    assert.equal(fila.motivo, 'CUENTA_CAIDA_LIMITE');
    assert.equal(fila.fuente, 'OpenRouter');
    assert.equal(fila.items, 3);
    assert.deepEqual(red.modelo, { proveedor: 'OpenRouter', motivo: 'limite', nuevas: 3, pendientes: 3 });
    assert.equal(estado, 'incompleta');
    const textos = runStatus.resumenFallidas(fuentes);
    assert.equal(textos.titulo, 'El modelo no respondió (límite de gasto de OpenRouter): 3 publicaciones quedaron pendientes de clasificar');
  });

  test('lo pendiente guarda lo necesario para clasificarlo sin volver a pagarlo', async () => {
    respondeHasta = 0;
    await ciclo([resultado('p1', 'RELEVANTE', { likes: 40, comments: 7, imageUrl: 'https://scontent.cdninstagram.com/x.jpg' })]);
    const [p] = db.listPendientes('instagram', 10);
    assert.equal(p.post.caption.startsWith('RELEVANTE'), true);
    assert.equal(p.post.likes, 40);
    assert.equal(p.post.comments, 7);
    assert.equal(p.post.imageUrl, 'https://scontent.cdninstagram.com/x.jpg');
    assert.deepEqual(p.terminos, ['GCBA']);
    assert.equal(p.motivo, 'CUENTA_CAIDA_LIMITE');
    assert.equal(p.proveedor, 'OpenRouter');
  });

  test('la corrida siguiente clasifica primero lo pendiente: lo relevante entra, lo demás se descarta', async () => {
    respondeHasta = 0;
    await ciclo([resultado('p1', 'RELEVANTE'), resultado('p2', 'otra cosa')]);
    respondeHasta = Infinity;
    // La búsqueda vuelve a traer p1 (no es nuevo: no se paga dos veces) y trae p3.
    const { estado, red, fuentes } = await ciclo([resultado('p1', 'RELEVANTE'), resultado('p3', 'RELEVANTE tres')]);
    assert.equal(llamadas.length, 3, 'p1 y p2 (pendientes) y p3 (nueva)');
    assert.match(llamadas[0], /RELEVANTE/);
    assert.match(llamadas[2], /RELEVANTE tres/);
    assert.equal(red.newCandidates, 1);
    assert.equal(guardado('p1').title, 'un título');
    assert.equal(guardado('p2'), null);
    assert.equal(visto('p2').outcome, 'descartado');
    assert.equal(visto('p1').outcome, 'guardado');
    assert.equal(guardado('p3').title, 'un título');
    assert.deepEqual(pendientes(), []);
    assert.deepEqual(red.pendientesClasificadas, { clasificadas: 2, relevantes: 1, descartadas: 1 });
    assert.equal(fuentes.some((f) => f.tipo === 'modelo'), false);
    assert.equal(estado, 'ok');
  });

  test('con el tope por corrida: las demás esperan a la siguiente', async () => {
    respondeHasta = 0;
    await ciclo([resultado('p1', 'uno'), resultado('p2', 'dos'), resultado('p3', 'tres')]);
    respondeHasta = Infinity;
    process.env.PENDIENTES_MAX_POR_CORRIDA = '2';
    await ciclo([]);
    assert.equal(llamadas.length, 2);
    assert.equal(pendientes().length, 1);
    await ciclo([]);
    assert.equal(llamadas.length, 1);
    assert.deepEqual(pendientes(), []);
  });

  test('si la cuenta sigue caída, las pendientes siguen ahí y las nuevas se suman, sin llamar de más', async () => {
    respondeHasta = 0;
    await ciclo([resultado('p1', 'uno')]);
    const { red, fuentes } = await ciclo([resultado('p2', 'dos'), resultado('p3', 'tres')]);
    assert.equal(llamadas.length, 1, 'una pendiente intentada; las nuevas, ni intentadas');
    assert.deepEqual(pendientes(), ['p1', 'p2', 'p3']);
    assert.deepEqual(red.modelo, { proveedor: 'OpenRouter', motivo: 'limite', nuevas: 2, pendientes: 3 });
    assert.equal(fuentes.find((f) => f.tipo === 'modelo').items, 3);
  });

  test('con el filtro previo: si se cae en el filtro, también queda pendiente', async () => {
    process.env.FILTRO_BARATO = '1';
    process.env.FILTRO_AUDITORIA_PCT = '0';
    respondeHasta = 0;
    await ciclo([resultado('p1', 'otra cosa')]);
    assert.equal(llamadas.length, 1);
    assert.deepEqual(pendientes(), ['p1']);
    assert.equal(visto('p1').outcome, 'pendiente');
  });

  test('un resultado sin texto (y sin foto) se decide sin el modelo aunque la cuenta esté caída', async () => {
    respondeHasta = 0;
    await ciclo([resultado('p1', 'uno'), resultado('p2', null)]);
    assert.deepEqual(pendientes(), ['p1']);
    assert.notEqual(visto('p2').outcome, 'pendiente');
  });

  test('una falla suelta: se guarda sin clasificar, como siempre, y la corrida no es "ok"', async () => {
    sueltas = new Set(['p1']);
    const { fuentes, estado, red } = await ciclo([resultado('p1', 'SUELTA-p1'), resultado('p2', 'RELEVANTE')]);
    assert.match(guardado('p1').matched_reason, /sin clasificar/);
    assert.deepEqual(pendientes(), []);
    assert.equal(red.sinClasificar, 1);
    assert.equal(fuentes.find((f) => f.tipo === 'clasificacion').items, 1);
    assert.equal(estado, 'incompleta');
    assert.equal(runStatus.resumenFallidas(fuentes).titulo, '1 publicación quedó sin clasificar (falló el clasificador)');
  });

  test('la línea de costo no cuenta las pendientes como clasificaciones', async () => {
    respondeHasta = 1;
    const { runId } = await ciclo([resultado('p1', 'RELEVANTE'), resultado('p2', 'dos'), resultado('p3', 'tres')]);
    assert.equal(db.sumSearchSeenByRun(runId).n, 1);
  });
});
