'use strict';

// El registro de las llamadas al modelo (src/llmRegistro.js, tabla llm_calls,
// rama costo-modelo): una fila por llamada, también las fallidas, con la
// corrida, la fase y el análisis del contexto; los tokens de caché aparte; un
// código corto de error, nunca el texto; y nunca frena una clasificación. El
// resumen de una corrida (db.sumLlmCallsByRun), la línea de costo del ciclo y
// el aviso si no se leyó nada de caché. Sin red: fetch stubeado; base temporal.

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.LLM_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'clave-de-test-secreta';
process.env.LLM_RETRY_DELAY_MS = '1';
process.env.CLASIFICAR_CON_FOTO = '0';
delete process.env.OPENROUTER_MODEL;
delete process.env.LLM_PROMPT_CACHE;
delete process.env.OPENROUTER_BASE_URL;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-llm-registro-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
fs.writeFileSync(process.env.MONITORING_CONFIG_PATH, JSON.stringify({ instagram: { accounts: [], keywords: [], searches: ['gcba'] }, x: { accounts: [], keywords: [] } }));

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const registro = require('../src/llmRegistro');
const llm = require('../src/llm');
const { runWithContext } = require('../src/usageContext');

const SCHEMA = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const LARGO = 'Instrucciones fijas. '.repeat(400);
const originalFetch = global.fetch;
const originalError = console.error;
const originalWarn = console.warn;

/** fetch que responde bien con ese uso, o con un status de error. */
function responder(...pasos) {
  let i = 0;
  global.fetch = async () => {
    const p = pasos[Math.min(i++, pasos.length - 1)];
    if (p.status) return new Response(JSON.stringify({ error: { message: p.mensaje || 'falló' } }), { status: p.status });
    return new Response(
      JSON.stringify({ choices: [{ message: { content: p.content ?? '{"ok":true}' }, finish_reason: p.fin || 'stop' }], usage: p.usage }),
      { status: 200 }
    );
  };
}
const USO_LEIDO = { prompt_tokens: 6500, completion_tokens: 120, total_tokens: 6620, cost: 0.003, prompt_tokens_details: { cached_tokens: 6200, cache_write_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 30 } };
const pedir = (extra = {}) => llm.requestStructuredAnalysis({ system: LARGO, userPrompt: 'u', schema: SCHEMA, schemaName: 'clasificacion_posteo', maxTokens: 100, cache: true, ...extra });

afterEach(() => {
  global.fetch = originalFetch;
  console.error = originalError;
  console.warn = originalWarn;
});

describe('sin la base cargada', { concurrency: false }, () => {
  test('la llamada anda igual y no se registra nada', async () => {
    assert.equal(fs.existsSync(process.env.MONITORING_DB_PATH), false, 'src/llm no carga la base');
    responder({ usage: USO_LEIDO });
    const r = await pedir();
    assert.deepEqual(r.parsed, { ok: true });
    assert.equal(fs.existsSync(process.env.MONITORING_DB_PATH), false);
  });
});

describe('con la base', { concurrency: false }, () => {
  let db;
  let lectura;
  const filas = () => lectura.prepare('SELECT * FROM llm_calls ORDER BY id').all();
  beforeEach(() => {
    db = require('../src/db');
    registro.setEscritor(db.insertLlmCall);
    lectura = lectura || new DatabaseSync(process.env.MONITORING_DB_PATH);
    lectura.exec('DELETE FROM llm_calls');
    console.error = () => {};
    console.warn = () => {};
  });

  test('una fila por llamada, con la corrida y la fase del contexto y el caché aparte', async () => {
    responder({ usage: USO_LEIDO });
    await runWithContext({ runId: 70, phase: 'clasificacion' }, () => pedir({ images: [{ mediaType: 'image/jpeg', data: 'AAAA' }] }));
    const [f, ...resto] = filas();
    assert.equal(resto.length, 0);
    assert.deepEqual(
      { ...f, id: null, at: null, duracion_ms: null },
      {
        id: null,
        at: null,
        run_id: 70,
        analisis_id: null,
        fase: 'clasificacion',
        uso: 'clasificacion_posteo',
        provider: 'openrouter',
        model: 'anthropic/claude-sonnet-5',
        input_tokens: 6500,
        output_tokens: 120,
        cache_read_tokens: 6200,
        cache_write_tokens: 0,
        reasoning_tokens: 30,
        usd: 0.003,
        cost_source: 'openrouter',
        con_cache: 1,
        con_imagen: 1,
        intentos: 1,
        duracion_ms: null,
        ok: 1,
        error: null,
      }
    );
    assert.ok(Date.parse(f.at) > 0);
    assert.ok(f.duracion_ms >= 0);
  });

  test('un análisis deja su id; sin contexto, fase "desconocida"; sin la marca, con_cache 0; el texto plano también', async () => {
    responder({ usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.001 } });
    await runWithContext({ phase: 'analisis', analisisId: 9 }, () => pedir({ schemaName: 'tanda_instagram', cache: false }));
    await llm.requestText({ system: 's', userPrompt: 'u', maxTokens: 10 });
    const [a, b] = filas();
    assert.deepEqual([a.fase, a.analisis_id, a.uso, a.con_cache, a.cache_read_tokens], ['analisis', 9, 'tanda_instagram', 0, null]);
    assert.deepEqual([b.fase, b.uso, b.con_imagen, b.ok], ['desconocida', 'texto', 0, 1]);
  });

  test('una fallida también queda: con lo gastado si lo hubo, y un código corto (nunca el texto del error ni la clave)', async () => {
    responder({ status: 402, mensaje: 'Insufficient credits for clave-de-test-secreta' });
    await assert.rejects(pedir());
    responder({ content: '', fin: 'length', usage: { prompt_tokens: 6500, completion_tokens: 100, cost: 0.014 } });
    await assert.rejects(pedir(), (err) => err.code === 'SALIDA_CORTADA');
    responder({ status: 503 });
    await assert.rejects(llm.requestText({ system: 's', userPrompt: 'u' }));
    const todas = filas();
    assert.deepEqual(
      todas.map((f) => [f.ok, f.error, f.usd, f.uso]),
      [
        [0, 'HTTP_402', null, 'clasificacion_posteo'],
        [0, 'SALIDA_CORTADA', 0.014, 'clasificacion_posteo'],
        [0, 'HTTP_503', null, 'texto'],
      ]
    );
    assert.doesNotMatch(JSON.stringify(todas), /secreta|Insufficient/);
  });

  test('los códigos de error', () => {
    assert.equal(registro.codigoDeError({ code: 'SALIDA_CORTADA' }), 'SALIDA_CORTADA');
    assert.equal(registro.codigoDeError({ status: 429 }), 'HTTP_429');
    assert.equal(registro.codigoDeError({ transient: true, isApiFailure: true }), 'TIMEOUT_O_RED');
    assert.equal(registro.codigoDeError({ isApiFailure: true }), 'ERROR');
    assert.equal(registro.codigoDeError(new Error('texto libre')), 'RESPUESTA_INVALIDA');
    assert.equal(registro.codigoDeError({ code: 'un texto con espacios', status: 500 }), 'HTTP_500');
    assert.equal(registro.codigoDeError(null), 'ERROR');
  });

  test('un registro que tira no frena ni cambia la llamada', async () => {
    let avisos = 0;
    console.warn = () => (avisos += 1);
    registro.setEscritor(() => {
      throw new Error('SQLITE_BUSY');
    });
    responder({ usage: USO_LEIDO });
    const r = await pedir();
    assert.deepEqual(r.parsed, { ok: true });
    await pedir();
    assert.equal(avisos, 1, 'avisa una vez, no por cada llamada');
    assert.equal(filas().length, 0);
  });

  test('el ciclo: evaluar una publicación queda con fase clasificacion y su corrida; el resumen suma solo esa fase', async () => {
    responder({
      content: JSON.stringify({ relevant: true, title: 't', sentiment: 'neutral', tema: 'Transporte', motivo: 'm', necesitaImagen: false }),
      usage: USO_LEIDO,
    });
    await runWithContext({ runId: 71, phase: 'clasificacion' }, () => require('../src/classifier').clasificarPosteo('El gobierno porteño anunció más frecuencias en la línea B del subte.', {}));
    await runWithContext({ runId: 71, phase: 'analisis' }, () => pedir());
    responder({ status: 402 });
    await runWithContext({ runId: 71, phase: 'clasificacion' }, () => pedir()).catch(() => {});
    assert.deepEqual(db.sumLlmCallsByRun(71), { n: 2, fallidas: 1, usd: 0.003, entrada: 6500, leidos: 6200, escritos: 0, conCache: 1 });
    assert.deepEqual(db.sumLlmCallsByRun(9999), { n: 0, fallidas: 0, usd: null, entrada: 0, leidos: 0, escritos: 0, conCache: 0 });
    assert.equal(db.sumLlmCallsByRun(null).n, 0);
  });

  test('monitor.js y el script de reclasificar marcan su fase', () => {
    const leer = (f) => fs.readFileSync(path.join(__dirname, '..', ...f.split('/')), 'utf8');
    // El clasificador lleva la fase de quien llama: 'clasificacion' en el ciclo
    // (por defecto) y 'reclasificacion' en el script.
    assert.match(leer('src/monitor.js'), /runWithContext\(\{ phase: visto\.descartar \? 'auditoria' : faseClasificacion \}, \(\) =>\r?\n +evaluateRelevance\(/);
    assert.match(leer('src/monitor.js'), /async function decidirPosteo\(post, keywords, \{[^}]*faseClasificacion = 'clasificacion'/);
    assert.match(leer('scripts/reclasificar-corrida.js'), /faseClasificacion: 'reclasificacion'/);
    assert.match(leer('src/monitor.js'), /runWithContext\(\{ phase: 'filtro' \}, \(\) =>\r?\n +filtro\.revisar\(/);
    assert.match(leer('src/monitor.js'), /runWithContext\(\{ phase: 'backfill' \}, \(\) => backfillSinCandado\(/);
    assert.match(leer('scripts/reclasificar-corrida.js'), /runWithContext\(\{ phase: 'reclasificacion' \}/);
  });
});

describe('la línea de costo del ciclo y el aviso', () => {
  // Recién al correr: cargarlo acá abriría la base antes de la primera prueba.
  let apifyCost;
  beforeEach(() => {
    apifyCost = require('../src/apifyCost');
  });
  const run = { id: 70, calls: 5, results: 65, usd: 0.1, porFase: {} };
  const modelo = { n: 100, fallidas: 0, usd: 0.4, entrada: 650000, leidos: 585000, escritos: 6200, conCache: 100 };

  test('suma el % leído de caché; sin marca o sin tokens, la línea es la de siempre', () => {
    const base = { clasificaciones: 100, clasificacionesUsd: 0.4 };
    assert.match(apifyCost.formatCycleCostLine(run, { ...base, modelo }), / · 100 clasificaciones ≈ US\$ 0\.40 \(estimado, modelo\) · 90 % de la entrada leída de caché$/);
    const sinCache = apifyCost.formatCycleCostLine(run, base);
    assert.match(sinCache, /\(estimado, modelo\)$/);
    for (const m of [null, { ...modelo, conCache: 0 }, { ...modelo, entrada: 0 }]) assert.equal(apifyCost.formatCycleCostLine(run, { ...base, modelo: m }), sinCache);
    assert.doesNotMatch(apifyCost.formatCycleCostLine(run, { modelo }), /caché/, 'sin clasificaciones no hay nada que decir');
  });

  test('avisa si con tres o más clasificaciones marcadas no se leyó nada', () => {
    assert.match(apifyCost.cacheWarning({ ...modelo, leidos: 0 }), /AVISO: 100 clasificaciones con la marca de caché y no se leyó nada/);
    assert.equal(apifyCost.cacheWarning(modelo), null);
    assert.equal(apifyCost.cacheWarning({ ...modelo, conCache: 2, leidos: 0 }), null);
    assert.equal(apifyCost.cacheWarning({ ...modelo, conCache: 0, leidos: 0 }), null, 'con el caché apagado no avisa');
    assert.equal(apifyCost.cacheWarning(null), null);
    assert.equal(apifyCost.cacheWarning(undefined), null);
  });
});
