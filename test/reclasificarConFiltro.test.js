'use strict';

// scripts/reclasificar-corrida.js con el filtro previo (diciembre 2026, rama
// reclasificar-con-filtro: la #75 dejó 2.879 sin clasificar).
//
// - Con FILTRO_BARATO=1, cada una pasa antes por el filtro, con las reglas
//   del ciclo (monitor.decidirPosteo): lo que descarta sale de la tabla, con
//   sus fotos, y queda `descartado` con "filtro: …" y la marca `descarto`; lo
//   que pasa va al clasificador (marca `paso`); lo directo (nombra a Jorge
//   Macri, llega al piso del alcance) no pasa por el filtro (`directa`).
// - La de tono a mano no pasa por el filtro y no se borra.
// - La auditoría: un descarte auditado va al clasificador; si era relevante
//   queda (`rescatado`), si no sale (`auditado`).
// - --sin-filtro: todo al clasificador.
// - El plan: cuántas pasan por el filtro y el estimado con y sin él.
// - claveAnda con Anthropic: contar tokens (gratis) y los motivos del límite
//   de gasto, sin saldo y la clave rechazada, sin mostrar la clave.
//
// El modelo y la portada stubeados; base y carpeta de fotos temporales.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-reclasificar-filtro-'));
const DB_PATH = path.join(tmp, 'monitoring.db');
const CONFIG_PATH = path.join(tmp, 'monitoring.json');
const MEDIA = path.join(tmp, 'media');
process.env.MONITORING_DB_PATH = DB_PATH;
process.env.MONITORING_CONFIG_PATH = CONFIG_PATH;
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
process.env.MONITORING_MEDIA_DIR = MEDIA;
process.env.POST_IMAGES = '0';
process.env.LLM_PROVIDER = 'anthropic';
process.env.FILTRO_BARATO = '1';
process.env.FILTRO_AUDITORIA_PCT = '0';
delete process.env.CLASIFICAR_CON_FOTO;
delete process.env.CLASIFICADOR_FOTO_MAX;
for (const k of Object.keys(process.env)) if (k.startsWith('REACH_')) delete process.env[k];
fs.writeFileSync(
  CONFIG_PATH,
  JSON.stringify({ instagram: { accounts: [], keywords: [], searches: ['gobierno porteño'] }, x: { accounts: [], keywords: [] } }, null, 2) + '\n'
);

const { describe, test, before } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const { getContext } = require('../src/usageContext');
const llm = require('../src/llm');
const filtroLlamadas = [];
const clasifLlamadas = [];
llm.requestStructuredAnalysis = async (req) => {
  const texto = req.userPrompt.split('POSTEO:\n')[1] || '';
  const fase = (getContext() || {}).phase;
  if (req.schemaName === 'filtro_posteo') {
    filtroLlamadas.push({ texto, fase });
    const descartar = /DESCARTAR/.test(texto);
    return { parsed: { decision: descartar ? 'descartar' : 'pasar', motivo: descartar ? 'no es de la Ciudad' : 'puede ser' }, usage: { costUsd: 0.0001 }, attempts: 1 };
  }
  clasifLlamadas.push({ texto, fase });
  const relevante = /RELEVANTE/.test(texto);
  return {
    parsed: { relevant: relevante, title: relevante ? 'Obra porteña' : 'Otra cosa', sentiment: 'positivo', tema: 'Infraestructura', motivo: relevante ? 'habla de CABA' : 'no habla de la Ciudad', necesitaImagen: false },
    usage: { costUsd: 0.003 },
    attempts: 1,
  };
};
const postImages = require('../src/postImages');
postImages.imageForModel = async () => null;

const db = require('../src/db');
const script = require('../scripts/reclasificar-corrida');
const { getAnalysisModel } = require('../src/llm/providerConfig');

const raw = new DatabaseSync(DB_PATH);
const fila = (id) => raw.prepare('SELECT id, title, sentiment, matched_reason FROM detected_posts WHERE id = ?').get(id);
const visto = (id) => raw.prepare("SELECT outcome, motivo, llm_usd, run_id, filtro FROM search_seen WHERE post_id = ? AND plataforma = 'instagram'").get(id);
const SIN = 'Búsqueda: gobierno porteño — sin clasificar (falló el clasificador, relevancia sin verificar)';
const LARGO = 'sobre la obra del nuevo hospital en Villa Lugano, con los vecinos del barrio y los comerciantes';

function guardar(id, { caption, sentiment = null, likes = 1, comments = 1 } = {}) {
  assert.equal(
    db.saveDetectedPost({ id, plataforma: 'instagram', account: 'vecino', url: `https://www.instagram.com/p/${id}/`, caption, matchedReason: SIN, likes, comments, postedAt: new Date().toISOString(), sentiment, postType: 'imagen' }),
    true
  );
  db.markSearchSeen({ postId: id, plataforma: 'instagram', url: `https://www.instagram.com/p/${id}/`, term: 'gobierno porteño', outcome: 'guardado', runId: 75 });
}

async function correr(args, deps = {}) {
  const salida = [];
  const code = await script.main(['node', 'reclasificar-corrida.js', ...args], {
    out: (l) => salida.push(String(l)),
    appCorriendo: async () => false,
    claveAnda: async () => ({ ok: true }),
    backup: async () => path.join(tmp, 'backup-simulado.db'),
    loadEnv: () => {},
    ...deps,
  });
  return { code, texto: salida.join('\n') };
}

const limpiar = () => {
  filtroLlamadas.length = 0;
  clasifLlamadas.length = 0;
};

before(() => {
  const ahora = Date.now();
  raw.prepare("INSERT INTO monitoring_runs (id, started_at, finished_at, trigger, plataforma, new_posts) VALUES (75, ?, ?, 'cron', 'instagram', 0)").run(new Date(ahora - 3600e3).toISOString(), new Date(ahora + 3600e3).toISOString());
  guardar('F_DESC', { caption: `DESCARTAR: una receta de pan ${LARGO}` });
  guardar('F_PASA', { caption: `RELEVANTE: anuncio del gobierno porteño ${LARGO}` });
  guardar('F_PASA_NO', { caption: `Una charla de otra cosa ${LARGO}` });
  guardar('F_JORGE', { caption: `DESCARTAR no: RELEVANTE, Jorge Macri inauguró ${LARGO}` });
  guardar('F_PISO', { caption: `DESCARTAR, pero con muchos likes ${LARGO}`, likes: 5000 });
  guardar('F_MANO', { caption: `DESCARTAR, con el tono a mano ${LARGO}`, sentiment: 'negativo' });
  const dir = path.join(MEDIA, 'instagram');
  fs.mkdirSync(dir, { recursive: true });
  for (const s of ['thumb', 'full']) fs.writeFileSync(path.join(dir, `F_DESC_${s}.jpg`), 'x');
});

describe('reclasificar-corrida con el filtro previo', { concurrency: false }, () => {
  test('sin --si: cuántas pasan por el filtro y el estimado con y sin él, sin llamar al modelo', async () => {
    const { code, texto } = await correr(['--corrida', '75']);
    assert.equal(code, 0, texto);
    assert.match(texto, /Filtro previo: encendido \(se audita el 0 % de sus descartes\): 3 pasan por el filtro y 3 van directo al clasificador; al clasificador, unas 4/);
    // 3 × 0,00012 + 3,75 × 0,0034 ≈ 0,013; sin filtro, 6 × 0,0034 ≈ 0,020.
    assert.match(texto, /Al modelo: 6 · costo estimado US\$ 0,01 \(sin el filtro, US\$ 0,02\) \(tope US\$ 16,00\)/);
    assert.equal(filtroLlamadas.length + clasifLlamadas.length, 0);
  });

  test('con --si: el filtro como en el ciclo; lo directo y el tono a mano no pasan por él', async () => {
    limpiar();
    const { code, texto } = await correr(['--corrida', '75', '--si', '--concurrencia', '1']);
    assert.equal(code, 0, texto);

    // Lo descartó el filtro: sale con sus fotos; descartado con su motivo, costo y marca.
    assert.equal(fila('F_DESC'), undefined);
    assert.deepEqual({ ...visto('F_DESC') }, { outcome: 'descartado', motivo: 'filtro: no es de la Ciudad', llm_usd: 0.0001, run_id: 75, filtro: 'descarto' });
    assert.equal(fs.existsSync(path.join(MEDIA, 'instagram', 'F_DESC_full.jpg')), false);
    assert.equal(fs.existsSync(path.join(MEDIA, 'instagram', 'F_DESC_thumb.jpg')), false);

    // Pasó el filtro: el clasificador decide; el costo suma los dos.
    assert.equal(fila('F_PASA').title, 'Obra porteña');
    assert.equal(visto('F_PASA').filtro, 'paso');
    assert.equal(Number(visto('F_PASA').llm_usd.toFixed(4)), 0.0031);
    assert.equal(fila('F_PASA_NO'), undefined);
    assert.equal(visto('F_PASA_NO').filtro, 'paso');
    assert.equal(visto('F_PASA_NO').motivo, 'no habla de la Ciudad');

    // Directas: nombra a Jorge Macri, llega al piso del alcance.
    assert.equal(fila('F_JORGE').title, 'Obra porteña');
    assert.equal(visto('F_JORGE').filtro, 'directa');
    assert.equal(fila('F_PISO'), undefined);
    assert.equal(visto('F_PISO').filtro, 'directa');

    // Tono a mano: ni filtro ni borrado.
    assert.equal(fila('F_MANO').sentiment, 'negativo');
    assert.equal(fila('F_MANO').title, null);
    assert.match(texto, /tono a mano, no se borró: F_MANO @vecino/);

    assert.equal(filtroLlamadas.length, 3);
    assert.ok(!filtroLlamadas.some((l) => /Jorge Macri|muchos likes|tono a mano/.test(l.texto)), 'lo directo y el tono a mano no van al filtro');
    assert.ok(filtroLlamadas.every((l) => l.fase === 'filtro'));
    assert.equal(clasifLlamadas.length, 5);
    assert.ok(clasifLlamadas.every((l) => l.fase === 'reclasificacion'));

    assert.match(texto, /relevantes \(clasificadas\): 2\n/);
    assert.match(texto, /no relevantes \(salieron, descartadas en search_seen\): 3 \(1 por el filtro previo\)/);
    assert.match(texto, /filtro previo: 3 revisadas · 2 directas · 1 descartadas/);
  });

  test('la auditoría: el descarte relevante queda (rescatado) y el otro sale (auditado)', async () => {
    guardar('A_RESC', { caption: `DESCARTAR dijo el filtro, pero es RELEVANTE ${LARGO}` });
    guardar('A_NO', { caption: `DESCARTAR, nada que ver ${LARGO}` });
    process.env.FILTRO_AUDITORIA_PCT = '100';
    limpiar();
    try {
      const { code, texto } = await correr(['--corrida', '75', '--si', '--concurrencia', '1']);
      assert.equal(code, 0, texto);
      assert.equal(fila('A_RESC').title, 'Obra porteña');
      assert.equal(visto('A_RESC').filtro, 'rescatado');
      assert.equal(fila('A_NO'), undefined);
      assert.equal(visto('A_NO').filtro, 'auditado');
      assert.equal(visto('A_NO').motivo, 'no habla de la Ciudad');
      assert.deepEqual(clasifLlamadas.filter((l) => /DESCARTAR dijo|nada que ver/.test(l.texto)).map((l) => l.fase), ['auditoria', 'auditoria']);
      assert.match(texto, /\(1 rescatadas por la auditoría del filtro\)/);
    } finally {
      process.env.FILTRO_AUDITORIA_PCT = '0';
    }
  });

  test('--sin-filtro: todo al clasificador, sin marca del filtro', async () => {
    guardar('S_DESC', { caption: `DESCARTAR, sin filtro igual va al clasificador ${LARGO}` });
    limpiar();
    const { code, texto } = await correr(['--corrida', '75', '--si', '--sin-filtro']);
    assert.equal(code, 0, texto);
    assert.match(texto, /Filtro previo: apagado \(--sin-filtro\): todo va al clasificador/);
    assert.equal(filtroLlamadas.length, 0);
    assert.equal(fila('S_DESC'), undefined);
    assert.equal(visto('S_DESC').outcome, 'descartado');
    assert.equal(visto('S_DESC').filtro, null);
    assert.doesNotMatch(texto, /filtro previo: \d/);
  });

  test('claveAnda con Anthropic: contar tokens, gratis; los motivos sin la clave', async () => {
    const CLAVE = 'sk-ant-prueba-secreta-123456789';
    const pedidos = [];
    const responder = (status, cuerpo) => async (url, opts) => {
      pedidos.push({ url, opts });
      return { ok: status === 200, status, text: async () => cuerpo };
    };
    const env = { ANTHROPIC_API_KEY: CLAVE };

    assert.deepEqual(await script.claveAnda({ env, fetchFn: responder(200, '{"input_tokens":8}') }), { ok: true });
    assert.equal(pedidos[0].url, 'https://api.anthropic.com/v1/messages/count_tokens');
    assert.equal(pedidos[0].opts.method, 'POST');
    assert.equal(pedidos[0].opts.headers['x-api-key'], CLAVE);
    assert.equal(JSON.parse(pedidos[0].opts.body).model, getAnalysisModel('anthropic'));

    const limite = await script.claveAnda({
      env,
      fetchFn: responder(400, '{"type":"error","error":{"type":"invalid_request_error","message":"You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC."}}'),
    });
    assert.equal(limite.ok, false);
    assert.match(limite.motivo, /límite de gasto: vuelve el 2027-01-01, salvo que se suba el límite en la consola/);
    const saldo = await script.claveAnda({ env, fetchFn: responder(400, '{"error":{"message":"Your credit balance is too low to access the Anthropic API."}}') });
    assert.match(saldo.motivo, /no tiene saldo/);
    const rechazada = await script.claveAnda({ env, fetchFn: responder(401, '{"error":{"message":"invalid x-api-key"}}') });
    assert.match(rechazada.motivo, /rechazó la clave \(401\)/);
    const caida = await script.claveAnda({ env, fetchFn: async () => { throw new Error(`fetch failed ${CLAVE}`); } });
    assert.equal(caida.motivo, 'no se pudo consultar Anthropic');
    assert.deepEqual(await script.claveAnda({ env: {}, fetchFn: responder(200, '') }), { ok: false, motivo: 'falta la clave de Anthropic' });
    for (const r of [limite, saldo, rechazada, caida]) assert.ok(!r.motivo.includes(CLAVE));

    // Con la clave rota, --si no hace nada y lo dice.
    limpiar();
    const { code, texto } = await correr(['--corrida', '75', '--si'], { claveAnda: async () => limite });
    assert.equal(code, 1);
    assert.match(texto, /La clave del modelo no anda \(la cuenta de Anthropic llegó a su límite de gasto/);
    assert.equal(filtroLlamadas.length + clasifLlamadas.length, 0);
  });
});
