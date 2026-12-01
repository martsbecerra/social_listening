'use strict';

// El filtro previo en el ciclo (src/monitor.js, decidirPosteo): un descarte no
// llega al clasificador y queda en search_seen con su motivo, su costo y su
// marca; lo directo y lo que pasa siguen como siempre; un descarte auditado
// que era relevante se guarda; con el filtro caído o apagado todo va al
// clasificador; y el backfill no lo usa. También su registro en llm_calls y la
// línea de costo. Adapter, clasificador y modelo stubeados; base temporal; sin
// Apify ni modelo.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-filtro-ciclo-'));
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
process.env.LLM_RETRY_DELAY_MS = '1';
for (const k of ['FILTRO_BARATO', 'FILTRO_AUDITORIA_PCT', 'FILTRO_MODELO', 'LLM_PROMPT_CACHE', 'OPENROUTER_MODEL', 'SEARCH_ENRICH_LIMIT']) delete process.env[k];
for (const name of Object.keys(process.env)) if (name.startsWith('REACH_')) delete process.env[name];
fs.writeFileSync(
  process.env.MONITORING_CONFIG_PATH,
  JSON.stringify({ instagram: { accounts: [], keywords: ['obras'], searches: ['GCBA'] }, x: { accounts: [], keywords: [] } }, null, 2) + '\n'
);

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const llm = require('../src/llm');
const registro = require('../src/llmRegistro');
const db = require('../src/db');
const monitor = require('../src/monitor');
const apifyCost = require('../src/apifyCost');
const filtroBarato = require('../src/filtroBarato');
const { runWithContext, getContext } = require('../src/usageContext');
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

/** Un resultado de búsqueda con texto y métricas bajas. */
const resultado = (id, caption, extra = {}) => ({
  id,
  account: `cuenta_${id}`,
  url: `https://www.instagram.com/p/${id}/`,
  caption: `${caption} ${FILLER}`,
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

// El modelo, simulado un escalón más abajo del registro: cada respuesta sale
// del texto. AFUERA: el filtro la descarta. RELEVANTE: el clasificador la da
// por relevante.
let llamadas = [];
let filtroRoto = false;
let clasificadorRoto = false;
llm.requestStructuredAnalysis = async (req) => {
  const uso = req.schemaName;
  const ctx = getContext() || {};
  llamadas.push({ uso, fase: ctx.phase, userPrompt: req.userPrompt, model: req.model });
  const usage = { inputTokens: 1000, outputTokens: 20, costUsd: uso === 'filtro_posteo' ? 0.0001 : 0.003 };
  if ((uso === 'filtro_posteo' && filtroRoto) || (uso !== 'filtro_posteo' && clasificadorRoto)) {
    const err = Object.assign(new Error('OpenRouter falló: 402'), { isApiFailure: true, status: 402 });
    registro.registrarLlamada({ uso, provider: 'openrouter', model: req.model || 'sonnet', error: err });
    throw err;
  }
  registro.registrarLlamada({ uso, provider: 'openrouter', model: req.model || 'sonnet', usage, conCache: true, intentos: 1 });
  const parsed =
    uso === 'filtro_posteo'
      ? { motivo: 'otra ciudad', decision: /AFUERA/.test(req.userPrompt) ? 'descartar' : 'pasar' }
      : { relevant: /RELEVANTE/.test(req.userPrompt), title: 'un título', sentiment: 'neutral', tema: 'Coyuntura / Otros', motivo: 'lo dijo el clasificador', necesitaImagen: false };
  return { parsed, usage, attempts: 1 };
};

async function ciclo(posts) {
  resultados = posts;
  llamadas = [];
  const runId = db.startMonitoringRun({ trigger: 'manual', plataforma: 'instagram' });
  const result = await runWithContext({ runId, phase: 'monitoreo' }, () => monitor.runMonitoringCycle({ plataformas: ['instagram'] }));
  return { runId, result, cuenta: result.porPlataforma.instagram.filtro };
}
const visto = (id) => {
  const r = raw.prepare("SELECT outcome, motivo, filtro, llm_usd FROM search_seen WHERE post_id = ? AND plataforma = 'instagram'").get(id);
  return r ? { ...r, llm_usd: r.llm_usd == null ? null : Number(r.llm_usd.toFixed(4)) } : null;
};
const guardado = (id) => raw.prepare('SELECT title, matched_reason FROM detected_posts WHERE id = ?').get(id);

beforeEach(() => {
  for (const t of ['detected_posts', 'search_seen', 'llm_calls', 'apify_calls']) raw.prepare(`DELETE FROM ${t}`).run();
  filtroRoto = false;
  clasificadorRoto = false;
  process.env.FILTRO_BARATO = '1';
  process.env.FILTRO_AUDITORIA_PCT = '0';
});

describe('el filtro en el ciclo', { concurrency: false }, () => {
  test('apagado (el default): ni una llamada del filtro, sin marca, como siempre', async () => {
    delete process.env.FILTRO_BARATO;
    const { cuenta } = await ciclo([resultado('p1', 'AFUERA'), resultado('p2', 'RELEVANTE')]);
    assert.equal(cuenta, undefined);
    assert.deepEqual(llamadas.map((l) => l.uso), ['clasificacion_posteo', 'clasificacion_posteo']);
    assert.deepEqual(visto('p1'), { outcome: 'descartado', motivo: 'lo dijo el clasificador', filtro: null, llm_usd: 0.003 });
    assert.equal(visto('p2').filtro, null);
  });

  test('descarta, pasa y directo: cada uno con su motivo, su costo y su marca; el descarte no llega al clasificador', async () => {
    const { runId, result, cuenta } = await ciclo([
      resultado('p1', 'AFUERA'),
      resultado('p2', 'RELEVANTE'),
      resultado('p3', 'común y corriente'),
      resultado('p4', 'AFUERA RELEVANTE', { likes: 1000 }),
      resultado('p5', 'AFUERA', { likes: null }),
      resultado('p6', 'AFUERA', { caption: 'corto' }),
    ]);
    assert.deepEqual(visto('p1'), { outcome: 'descartado', motivo: 'filtro: otra ciudad', filtro: 'descarto', llm_usd: 0.0001 });
    assert.deepEqual(visto('p2'), { outcome: 'guardado', motivo: 'lo dijo el clasificador', filtro: 'paso', llm_usd: 0.0031 });
    assert.deepEqual(visto('p3'), { outcome: 'descartado', motivo: 'lo dijo el clasificador', filtro: 'paso', llm_usd: 0.0031 });
    assert.deepEqual(visto('p4'), { outcome: 'guardado', motivo: 'lo dijo el clasificador', filtro: 'directa', llm_usd: 0.003 });
    assert.equal(visto('p5').filtro, 'directa');
    assert.equal(visto('p6').filtro, 'directa');
    assert.equal(result.porPlataforma.instagram.newCount, 2);
    assert.equal(guardado('p1'), undefined);
    assert.match(guardado('p2').matched_reason, /Búsqueda: GCBA/);
    assert.doesNotMatch(guardado('p2').matched_reason, /filtro/);
    assert.equal(llamadas.filter((l) => l.uso === 'filtro_posteo').length, 3, 'lo directo no pasa por el filtro');
    assert.equal(llamadas.filter((l) => l.uso === 'clasificacion_posteo').length, 5);
    assert.ok(llamadas.filter((l) => l.uso === 'filtro_posteo').every((l) => l.fase === 'filtro' && l.model === 'anthropic/claude-haiku-5.5'));
    assert.ok(llamadas.filter((l) => l.uso === 'clasificacion_posteo').every((l) => l.fase === 'clasificacion' && !l.model));
    // El mismo mensaje para los dos.
    const de = (uso) => llamadas.find((l) => l.uso === uso && /cuenta_p2/.test(l.userPrompt)).userPrompt;
    assert.equal(de('filtro_posteo'), de('clasificacion_posteo'));
    assert.deepEqual({ ...cuenta }, { directas: 3, revisadas: 3, pasan: 2, descartadas: 1, auditadas: 0, rescatadas: 0, sinVeredicto: 0, fallas: 0 });

    // El gasto: las clasificaciones no cuentan lo que el filtro descartó, y su costo va aparte.
    const clasificado = db.sumSearchSeenByRun(runId);
    assert.equal(clasificado.n, 5);
    assert.ok(Math.abs(clasificado.usd - (5 * 0.003 + 3 * 0.0001)) < 1e-9);
    const delFiltro = db.sumFiltroByRun(runId);
    assert.deepEqual(delFiltro.porMarca, { descarto: 1, directa: 3, paso: 2 });
    assert.ok(Math.abs(delFiltro.usd - 0.0003) < 1e-9);
    assert.equal(db.sumLlmCallsByRun(runId).n, 5, 'la fase clasificacion no suma las del filtro');
    const run = { id: runId, calls: 0, results: 0, usd: 0, porFase: {} };
    assert.match(
      apifyCost.formatCycleCostLine(run, { clasificaciones: 5, clasificacionesUsd: 0.0153, filtro: delFiltro }),
      / · 5 clasificaciones ≈ US\$ 0\.02 \(estimado, modelo\) · filtro: 3 revisadas, 1 descartadas, 0 auditadas, 0 rescatadas \(US\$ 0\.00, incluido\)$/
    );
    assert.equal(apifyCost.formatCycleCostLine(run, { filtro: null }), apifyCost.formatCycleCostLine(run));
    assert.equal(apifyCost.formatCycleCostLine(run, { filtro: { porMarca: { directa: 4 }, usd: null } }), apifyCost.formatCycleCostLine(run), 'solo directas: nada que decir');
  });

  test('un descarte no se vuelve a evaluar en la corrida siguiente', async () => {
    await ciclo([resultado('p1', 'AFUERA')]);
    const { cuenta } = await ciclo([resultado('p1', 'AFUERA')]);
    assert.equal(llamadas.length, 0);
    assert.equal(cuenta, undefined);
    assert.equal(visto('p1').filtro, 'descarto');
  });

  test('auditado: si el clasificador coincide queda descartado; si era relevante se guarda', async () => {
    process.env.FILTRO_AUDITORIA_PCT = '100';
    const { runId, cuenta } = await ciclo([resultado('p1', 'AFUERA'), resultado('p2', 'AFUERA RELEVANTE')]);
    assert.deepEqual(visto('p1'), { outcome: 'descartado', motivo: 'lo dijo el clasificador', filtro: 'auditado', llm_usd: 0.0031 });
    assert.deepEqual(visto('p2'), { outcome: 'guardado', motivo: 'lo dijo el clasificador', filtro: 'rescatado', llm_usd: 0.0031 });
    assert.equal(guardado('p2').title, 'un título');
    assert.deepEqual([cuenta.descartadas, cuenta.auditadas, cuenta.rescatadas], [2, 2, 1]);
    assert.ok(llamadas.filter((l) => l.uso === 'clasificacion_posteo').every((l) => l.fase === 'auditoria'));
    assert.equal(db.sumLlmCallsByRun(runId).n, 0, 'la auditoría no es una clasificación del ciclo');
  });

  test('auditado con el clasificador caído: se guarda sin clasificar, nunca un descarte sin veredicto', async () => {
    process.env.FILTRO_AUDITORIA_PCT = '100';
    clasificadorRoto = true;
    const { cuenta } = await ciclo([resultado('p1', 'AFUERA')]);
    assert.equal(visto('p1').filtro, 'sin_veredicto');
    assert.equal(visto('p1').outcome, 'guardado');
    assert.equal(guardado('p1').title, null);
    assert.equal(cuenta.sinVeredicto, 1);
  });

  test('con el filtro caído todo sigue al clasificador, y a la quinta falla deja de intentar', async () => {
    filtroRoto = true;
    const { cuenta } = await ciclo(Array.from({ length: 8 }, (_, i) => resultado(`p${i}`, 'AFUERA RELEVANTE')));
    assert.equal(llamadas.filter((l) => l.uso === 'filtro_posteo').length, filtroBarato.FALLAS_PARA_APAGAR);
    assert.equal(llamadas.filter((l) => l.uso === 'clasificacion_posteo').length, 8);
    assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM detected_posts').get().n, 8);
    assert.equal(cuenta.fallas, 5);
    assert.deepEqual(raw.prepare('SELECT filtro, COUNT(*) AS n FROM search_seen GROUP BY filtro ORDER BY filtro').all().map((r) => [r.filtro, r.n]), [[null, 3], ['fallo', 5]]);
  });

  test('el filtro y el clasificador caídos a la vez: sin clasificar, como siempre', async () => {
    filtroRoto = true;
    clasificadorRoto = true;
    await ciclo([resultado('p1', 'AFUERA')]);
    assert.equal(visto('p1').outcome, 'guardado');
    assert.equal(guardado('p1').title, null);
  });

  test('una config mal escrita en caliente no rompe el ciclo: sin filtro', async () => {
    process.env.FILTRO_AUDITORIA_PCT = 'mucho';
    await ciclo([resultado('p1', 'AFUERA')]);
    assert.deepEqual(llamadas.map((l) => l.uso), ['clasificacion_posteo']);
  });

  test('el backfill no pasa por el filtro', async () => {
    db.saveDetectedPost({ id: 'b1', account: 'c', url: 'https://www.instagram.com/p/b1/', caption: `AFUERA ${FILLER}`, matchedReason: 'Búsqueda: GCBA', likes: 1, comments: 1, postedAt: new Date().toISOString(), title: null, sentiment: null, postType: null, followers: null, plataforma: 'instagram' });
    llamadas = [];
    await monitor.backfillClassification('instagram');
    assert.deepEqual(llamadas.map((l) => l.uso), ['clasificacion_posteo']);
  });
});
