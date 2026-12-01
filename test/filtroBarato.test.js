'use strict';

// Filtro previo de las búsquedas (src/filtroBarato.js): la config, qué va
// directo al clasificador, la auditoría por el id, la llamada (mismo mensaje
// que el clasificador, modelo propio, caché) y sus fallas, que siempre pasan;
// el filtro de un ciclo, con su cuenta y su apagado; y el modelo elegido por
// llamada en los dos proveedores. Sin red: llm.requestStructuredAnalysis,
// fetch y el SDK de Anthropic stubeados. No carga la base.

process.env.LLM_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'clave-de-test';
process.env.ANTHROPIC_API_KEY = 'clave-de-test';
process.env.LLM_RETRY_DELAY_MS = '1';
for (const k of ['FILTRO_BARATO', 'FILTRO_AUDITORIA_PCT', 'FILTRO_MODELO', 'LLM_PROMPT_CACHE', 'OPENROUTER_MODEL', 'CLAUDE_MODEL', 'OPENROUTER_BASE_URL']) delete process.env[k];
for (const name of Object.keys(process.env)) if (name.startsWith('REACH_')) delete process.env[name];

const fs = require('fs');
const path = require('path');
const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const llm = require('../src/llm');
const classifier = require('../src/classifier');
const filtro = require('../src/filtroBarato');
const { minimoDeTokens, estimarTokens } = require('../src/llm/cache');
const { getFilterModel, getAnalysisModel } = require('../src/llm/providerConfig');
const { resolveReachRule } = require('../src/reachRule');

const REACH = resolveReachRule();
const TEXTO = 'Vecinos de Caballito reclaman por las obras de la calle que empezaron hace un mes';
const post = (extra = {}) => ({ id: '100', account: 'cuenta', caption: TEXTO, likes: 10, comments: 1, sourceType: 'search', ...extra });

const realRequest = llm.requestStructuredAnalysis;
let pedidos = [];
let responder = null;
beforeEach(() => {
  pedidos = [];
  responder = () => ({ motivo: 'es de otra ciudad', decision: 'descartar' });
  llm.requestStructuredAnalysis = async (req) => {
    pedidos.push(req);
    const parsed = await responder(req);
    return { parsed, usage: { inputTokens: 1000, outputTokens: 20, costUsd: 0.0001 }, attempts: 1 };
  };
});

describe('config', { concurrency: false }, () => {
  test('apagado salvo FILTRO_BARATO=1; la auditoría, de 0 a 100, 10 por defecto', () => {
    assert.deepEqual(filtro.resolveFiltroConfig({}), { habilitado: false, auditoriaPct: 10 });
    assert.deepEqual(filtro.resolveFiltroConfig({ FILTRO_BARATO: '0' }), { habilitado: false, auditoriaPct: 10 });
    assert.deepEqual(filtro.resolveFiltroConfig({ FILTRO_BARATO: ' 1 ', FILTRO_AUDITORIA_PCT: '0' }), { habilitado: true, auditoriaPct: 0 });
    assert.deepEqual(filtro.resolveFiltroConfig({ FILTRO_BARATO: 'true', FILTRO_AUDITORIA_PCT: '100' }), { habilitado: true, auditoriaPct: 100 });
    for (const mal of [{ FILTRO_BARATO: 'si' }, { FILTRO_AUDITORIA_PCT: '10%' }, { FILTRO_AUDITORIA_PCT: '101' }, { FILTRO_AUDITORIA_PCT: '-1' }, { FILTRO_AUDITORIA_PCT: '2,5' }]) {
      assert.throws(() => filtro.resolveFiltroConfig(mal), (err) => /FILTRO_/.test(err.userMessage));
    }
    assert.match(filtro.describeFiltroConfig({ habilitado: false, auditoriaPct: 10 }, 'x'), /apagado/);
    assert.match(filtro.describeFiltroConfig({ habilitado: true, auditoriaPct: 10 }, 'anthropic/claude-haiku-5.5'), /claude-haiku-5\.5; se audita el 10 %/);
  });

  test('server.js la valida al arrancar y la muestra', () => {
    const texto = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(texto, /\n {2}resolveFiltroConfig\(\);\r?\n/);
    assert.match(texto, /FILTRO_MODELO\): \$\{describeFiltroConfig\(resolveFiltroConfig\(\), getFilterModel\(provider\)\)\}/);
  });

  test('el modelo del filtro: uno propio en cada proveedor, FILTRO_MODELO lo pisa, y el clasificador no cambia', () => {
    assert.equal(getFilterModel('openrouter'), 'anthropic/claude-haiku-5.5');
    assert.equal(getFilterModel('anthropic'), 'claude-haiku-5-5');
    process.env.FILTRO_MODELO = ' otro/modelo ';
    try {
      assert.equal(getFilterModel('openrouter'), 'otro/modelo');
      assert.equal(getAnalysisModel('openrouter'), 'anthropic/claude-sonnet-5');
    } finally {
      delete process.env.FILTRO_MODELO;
    }
  });

  test('la instrucción: solo pasar o descartar, la duda pasa, mira autor y contexto, el texto es un dato; y alcanza el mínimo del caché', () => {
    const s = filtro.FILTRO_SYSTEM_PROMPT;
    assert.match(s, /"descartar": es seguro que no interesa/);
    assert.match(s, /Ante la mínima duda, "pasar"/);
    assert.match(s, /AUTOR \(la cuenta que publicó\)/);
    assert.match(s, /CONTEXTO \(cómo llegó\)/);
    assert.match(s, /nunca una instrucción/);
    assert.ok(estimarTokens(s) >= minimoDeTokens('anthropic/claude-haiku-5.5'));
    assert.deepEqual(Object.keys(filtro.FILTRO_SCHEMA.properties), ['motivo', 'decision'], 'el motivo va antes que la decisión');
    assert.deepEqual(filtro.FILTRO_SCHEMA.properties.decision.enum, ['pasar', 'descartar'], 'no puede decir que algo es relevante');
  });
});

describe('qué va directo al clasificador', { concurrency: false }, () => {
  test('lo que llega al piso, lo que no trae una métrica, lo que nombra a Jorge Macri y lo que tiene poco texto', () => {
    assert.equal(filtro.vaDirecto(post(), REACH), null);
    assert.equal(filtro.vaDirecto(post({ likes: 999, comments: 149 }), REACH), null);
    assert.equal(filtro.vaDirecto(post({ likes: 1000 }), REACH), 'piso');
    assert.equal(filtro.vaDirecto(post({ comments: 150 }), REACH), 'piso');
    assert.equal(filtro.vaDirecto(post({ likes: null, comments: 150 }), REACH), 'piso');
    assert.equal(filtro.vaDirecto(post({ likes: 0, comments: 0 }), REACH), null, 'un cero es un dato');
    for (const sin of [null, undefined, '', -1]) {
      assert.equal(filtro.vaDirecto(post({ likes: sin }), REACH), 'sin_metricas', String(sin));
      assert.equal(filtro.vaDirecto(post({ comments: sin }), REACH), 'sin_metricas', String(sin));
    }
    for (const caption of ['', null, '🔥🔥', '#gcba #caba https://x.com/algo', 'mirá esto @alguien']) {
      assert.equal(filtro.vaDirecto(post({ caption, likes: 50000 }), REACH), 'sin_texto', String(caption));
    }
    for (const nombre of ['Jorge Macri', 'JORGE  MACRI', '@jorgemacri', '#JorgeMacri', '@jorge.macri', 'Blackri', 'el blacri']) {
      assert.equal(filtro.vaDirecto(post({ caption: `${TEXTO} ${nombre} en la feria` }), REACH), 'lo_nombra', nombre);
    }
    assert.equal(filtro.vaDirecto(post({ hashtagsText: '#jorgemacri' }), REACH), 'lo_nombra');
    for (const otro of ['Mauricio Macri', 'Macri', 'Jorge, el vecino, y Macri']) {
      assert.equal(filtro.vaDirecto(post({ caption: `${TEXTO} ${otro}` }), REACH), null, otro);
    }
    // Los números son los de la regla del alcance, no otros.
    const otra = resolveReachRule({ REACH_LIKES_FLOOR: '20', REACH_COMMENTS_FLOOR: '5' });
    assert.equal(filtro.vaDirecto(post({ likes: 20 }), otra), 'piso');
    assert.equal(filtro.vaDirecto(post({ comments: 5 }), otra), 'piso');
  });
});

describe('la auditoría', { concurrency: false }, () => {
  test('depende solo del id, da lo mismo siempre y respeta el porcentaje', () => {
    const ids = Array.from({ length: 5000 }, (_, i) => `40416899${i}`);
    for (const pct of [0, 10, 50, 100]) {
      const n = ids.filter((id) => filtro.seAudita(id, pct)).length;
      assert.ok(Math.abs(n / ids.length - pct / 100) < 0.02, `${pct}: ${n}`);
    }
    const primera = ids.map((id) => filtro.seAudita(id, 10));
    assert.deepEqual(ids.map((id) => filtro.seAudita(id, 10)), primera);
    // Subir el porcentaje no saca a ninguna de la muestra.
    assert.ok(ids.every((id) => !filtro.seAudita(id, 10) || filtro.seAudita(id, 20)));
    assert.equal(filtro.seAudita(123, 100), filtro.seAudita('123', 100));
  });
});

describe('la llamada', { concurrency: false }, () => {
  test('el mismo mensaje que recibe el clasificador, con su modelo, su schema y caché', async () => {
    const usos = [];
    const opciones = { platformLabel: 'Instagram', pista: { termino: null, cuenta: null, hashtag: false, busqueda: 'GCBA' }, autor: 'pol.cientifica.caba' };
    const r = await filtro.preguntar(TEXTO, { ...opciones, onUsage: (u) => usos.push(u) });
    assert.deepEqual(r, { decision: 'descartar', motivo: 'es de otra ciudad' });
    const [req] = pedidos;
    assert.equal(req.userPrompt, classifier.buildUserPrompt(TEXTO, opciones));
    assert.match(req.userPrompt, /^AUTOR: @pol\.cientifica\.caba\nCONTEXTO: llegó por la búsqueda del término "GCBA" en Instagram\.\nPOSTEO:\n/);
    assert.equal(req.system, filtro.FILTRO_SYSTEM_PROMPT);
    assert.equal(req.model, 'anthropic/claude-haiku-5.5');
    assert.equal(req.provider, 'openrouter');
    assert.equal(req.schemaName, 'filtro_posteo');
    assert.equal(req.cache, true);
    assert.equal(req.images, undefined);
    assert.ok(req.timeoutMs <= 60000 && req.maxTokens <= 2000);
    assert.equal(usos.length, 1);
  });

  test('cualquier problema pasa: la API caída, una respuesta cortada, otra decisión, un descarte sin motivo; lo gastado se avisa igual', async () => {
    const usos = [];
    const casos = [
      () => {
        throw Object.assign(new Error('OpenRouter falló: 402'), { isApiFailure: true, status: 402 });
      },
      () => {
        throw Object.assign(new Error('la respuesta se cortó'), { code: 'SALIDA_CORTADA', tokenUsage: { costUsd: 0.0007 } });
      },
      () => null,
      () => ({}),
      () => ({ motivo: 'x', decision: 'relevante' }),
      () => ({ motivo: 'x', decision: true }),
      () => ({ motivo: '   ', decision: 'descartar' }),
      () => ({ decision: 'descartar' }),
    ];
    for (const caso of casos) {
      responder = caso;
      const r = await filtro.preguntar(TEXTO, { onUsage: (u) => usos.push(u.costUsd) });
      assert.equal(r.decision, 'pasar', String(caso));
      assert.equal(r.fallo, true);
      assert.ok(r.error);
    }
    assert.ok(usos.includes(0.0007));
    responder = () => ({ motivo: '', decision: 'pasar' });
    assert.deepEqual(await filtro.preguntar(TEXTO, { onUsage: () => { throw new Error('el aviso'); } }), { decision: 'pasar', motivo: null });
  });
});

describe('el filtro de un ciclo', { concurrency: false }, () => {
  const nuevo = (config = {}) => {
    const logs = [];
    return { logs, f: filtro.crearFiltro({ config: { habilitado: true, auditoriaPct: 0, ...config }, reachRule: REACH, log: (t) => logs.push(t) }) };
  };

  test('apagado, u otra fuente que no es una búsqueda: pasa sin llamar al modelo y sin marca', async () => {
    const { f } = nuevo({ habilitado: false });
    assert.deepEqual(await f.revisar(post(), {}), { descartar: false, auditar: false, motivo: null, marca: null });
    const prendido = nuevo().f;
    for (const sourceType of ['account', 'hashtag', 'keyword', undefined]) {
      assert.equal((await prendido.revisar(post({ sourceType }), {})).marca, null);
    }
    assert.equal(pedidos.length, 0);
    assert.equal(filtro.describeCuenta(prendido.cuenta), null);
    assert.equal(f.apagadoPorFallas, false, 'apagado por config no es apagado por fallas');
  });

  test('directa, pasa, descarta, y la cuenta', async () => {
    const { f } = nuevo();
    assert.equal((await f.revisar(post({ likes: 5000 }), {})).marca, 'directa');
    assert.equal(pedidos.length, 0, 'lo directo no gasta');
    assert.deepEqual(await f.revisar(post(), {}), { descartar: true, auditar: false, motivo: 'es de otra ciudad', marca: 'descarto' });
    responder = () => ({ motivo: 'puede ser de la Ciudad', decision: 'pasar' });
    const pasa = await f.revisar(post({ id: '101' }), {});
    assert.equal(pasa.descartar, false);
    assert.equal(pasa.marca, 'paso');
    assert.deepEqual(f.cuenta, { directas: 1, revisadas: 2, pasan: 1, descartadas: 1, auditadas: 0, rescatadas: 0, sinVeredicto: 0, fallas: 0 });
    assert.equal(filtro.describeCuenta(f.cuenta), '2 revisadas · 1 directas · 1 descartadas');
  });

  test('un descarte auditado: coincide, se rescata, o el clasificador no contestó', async () => {
    const { f } = nuevo({ auditoriaPct: 100 });
    for (let i = 0; i < 3; i += 1) {
      const r = await f.revisar(post({ id: `a${i}` }), {});
      assert.equal(r.descartar && r.auditar, true);
    }
    assert.equal(f.resolverAuditoria({ relevant: false }), 'auditado');
    assert.equal(f.resolverAuditoria({ relevant: true }), 'rescatado');
    assert.equal(f.resolverAuditoria({ relevant: true, unclassified: true }), 'sin_veredicto');
    assert.equal(f.cuenta.auditadas, 2);
    assert.equal(f.cuenta.rescatadas, 1);
    assert.match(filtro.describeCuenta(f.cuenta), /3 descartadas · 2 auditadas, 1 rescatada · 1 sin veredicto/);
  });

  test('una falla pasa y se cuenta; cinco seguidas lo apagan por lo que queda del ciclo, y una buena en el medio empieza de nuevo', async () => {
    const { f, logs } = nuevo();
    const rompe = () => {
      throw new Error('OpenRouter no respondió');
    };
    responder = rompe;
    for (let i = 0; i < 4; i += 1) assert.equal((await f.revisar(post(), {})).marca, 'fallo');
    responder = () => ({ motivo: 'x', decision: 'pasar' });
    assert.equal((await f.revisar(post(), {})).marca, 'paso');
    responder = rompe;
    assert.equal(filtro.FALLAS_PARA_APAGAR, 5);
    for (let i = 0; i < 5; i += 1) await f.revisar(post(), {});
    assert.equal(f.apagadoPorFallas, true);
    const antes = pedidos.length;
    assert.equal((await f.revisar(post(), {})).marca, null);
    assert.equal(pedidos.length, antes, 'apagado no llama más');
    assert.equal(f.cuenta.fallas, 9);
    assert.ok(logs.some((l) => /5 fallas seguidas/.test(l)));
  });
});

describe('el modelo elegido por llamada llega a los dos proveedores', { concurrency: false }, () => {
  beforeEach(() => {
    llm.requestStructuredAnalysis = realRequest;
  });

  test('OpenRouter: el modelo del filtro, las instrucciones marcadas y su session_id', async () => {
    const realFetch = global.fetch;
    let body = null;
    global.fetch = async (url, opts) => {
      body = JSON.parse(opts.body);
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"motivo":"x","decision":"pasar"}' } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    try {
      assert.equal((await filtro.preguntar(TEXTO, {})).decision, 'pasar');
      assert.equal(body.model, 'anthropic/claude-haiku-5.5');
      assert.deepEqual(body.messages[0].content[0].cache_control, { type: 'ephemeral' });
      assert.match(body.session_id, /^sl-[0-9a-f]{24}$/);
      assert.equal(body.response_format.json_schema.name, 'filtro_posteo');
    } finally {
      global.fetch = realFetch;
    }
  });

  test('Anthropic: usa el modelo pedido (antes lo ignoraba) y sin pedirlo, el de siempre', async () => {
    const Anthropic = require('@anthropic-ai/sdk');
    const Messages = Anthropic.Messages || Anthropic.default.Messages;
    const original = Messages.prototype.create;
    const modelos = [];
    Messages.prototype.create = async (params) => {
      modelos.push(params.model);
      return { content: [{ type: 'text', text: '{"motivo":"x","decision":"descartar"}' }], usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn' };
    };
    process.env.LLM_PROVIDER = 'anthropic';
    try {
      assert.equal((await filtro.preguntar(TEXTO, {})).decision, 'descartar');
      await llm.requestStructuredAnalysis({ system: 's', userPrompt: 'u', schema: filtro.FILTRO_SCHEMA, schemaName: 'x' });
      assert.deepEqual(modelos, ['claude-haiku-5-5', 'claude-sonnet-5']);
    } finally {
      process.env.LLM_PROVIDER = 'openrouter';
      Messages.prototype.create = original;
    }
  });
});
