'use strict';

// Caché de las instrucciones (src/llm/cache.js, rama costo-modelo): cuándo va
// la marca (solo si la pide quien llama, con un Claude, por encima del mínimo
// del modelo y con LLM_PROMPT_CACHE encendido), la forma del pedido en
// OpenRouter (bloque marcado y session_id) y en Anthropic, y que sin la marca
// el pedido quede idéntico al de siempre. Además, lo que hace que el caché
// sirva: las instrucciones del clasificador son iguales entre dos
// publicaciones y superan el mínimo. Sin red: fetch y el create del SDK
// stubeados.

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.LLM_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'clave-de-test';
process.env.ANTHROPIC_API_KEY = 'clave-de-test';
process.env.LLM_RETRY_DELAY_MS = '1';
process.env.CLASIFICAR_CON_FOTO = '0';
delete process.env.OPENROUTER_MODEL;
delete process.env.CLAUDE_MODEL;
delete process.env.LLM_PROMPT_CACHE;
delete process.env.OPENROUTER_BASE_URL;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-llm-cache-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const cache = require('../src/llm/cache');
const llm = require('../src/llm');
const openrouter = require('../src/llm/openrouterProvider');
const classifier = require('../src/classifier');
const { TANDA_SYSTEM_PROMPT } = require('../src/prompt');

const SCHEMA = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const LARGO = 'Instrucciones fijas del clasificador. '.repeat(300); // ~11.000 caracteres
const CLAUDE = 'anthropic/claude-sonnet-5';

const originalFetch = global.fetch;
function capturar() {
  const cuerpos = [];
  global.fetch = async (url, opts) => {
    cuerpos.push(JSON.parse(opts.body));
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { status: 200 });
  };
  return cuerpos;
}

beforeEach(() => {
  delete process.env.LLM_PROMPT_CACHE;
});
afterEach(() => {
  global.fetch = originalFetch;
});

describe('LLM_PROMPT_CACHE', () => {
  test('encendida por defecto; 0 la apaga; un valor mal escrito tira con userMessage', () => {
    assert.deepEqual(cache.resolveCacheConfig({}), { habilitado: true });
    assert.deepEqual(cache.resolveCacheConfig({ LLM_PROMPT_CACHE: '1' }), { habilitado: true });
    assert.deepEqual(cache.resolveCacheConfig({ LLM_PROMPT_CACHE: ' 0 ' }), { habilitado: false });
    assert.deepEqual(cache.resolveCacheConfig({ LLM_PROMPT_CACHE: 'false' }), { habilitado: false });
    assert.throws(() => cache.resolveCacheConfig({ LLM_PROMPT_CACHE: 'sí' }), (err) => /LLM_PROMPT_CACHE="sí"/.test(err.userMessage));
    assert.match(cache.describeCacheConfig({ habilitado: true }), /^encendida/);
    assert.match(cache.describeCacheConfig({ habilitado: false }), /^apagada/);
  });

  test('server.js la valida al arrancar y la muestra', () => {
    const texto = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(texto, /\n {2}resolveCacheConfig\(\);\r?\n\} catch/);
    assert.match(texto, /LLM_PROMPT_CACHE\): \$\{describeCacheConfig\(resolveCacheConfig\(\)\)\}/);
  });
});

describe('cuándo va la marca', () => {
  test('el mínimo por modelo, con el nombre de cada proveedor; null si no es un Claude', () => {
    const casos = {
      'claude-sonnet-5': 1024,
      'anthropic/claude-sonnet-5': 1024,
      'anthropic/claude-sonnet-5.5': 512,
      'claude-haiku-5-5': 512,
      'anthropic/claude-haiku-5.5': 512,
      'anthropic/claude-opus-5.5': 512,
      'claude-opus-4-7': 2048,
      'anthropic/claude-haiku-4.5': 4096,
      'claude-que-todavia-no-existe': 4096,
      'x-ai/grok-4.3': null,
      '': null,
    };
    for (const [modelo, minimo] of Object.entries(casos)) assert.equal(cache.minimoDeTokens(modelo), minimo, modelo);
  });

  test('solo si se pide, con un Claude, con instrucciones largas y encendida', () => {
    const con = (extra) => cache.cacheDelPedido({ system: LARGO, model: CLAUDE, cache: true, env: {}, ...extra });
    assert.deepEqual(con({}).marca, { type: 'ephemeral' });
    assert.equal(con({ cache: false }), null);
    assert.equal(con({ cache: undefined }), null);
    assert.equal(con({ system: 'cortas' }), null, 'por debajo del mínimo el proveedor no guarda nada');
    assert.equal(con({ model: 'x-ai/grok-4.3' }), null);
    assert.equal(con({ env: { LLM_PROMPT_CACHE: '0' } }), null);
    assert.equal(con({ env: { LLM_PROMPT_CACHE: 'sí' } }), null, 'mal escrita la frena el arranque; acá, sin caché');
  });

  test('el identificador es fijo para las mismas instrucciones y opaco; cambia con las instrucciones o el modelo', () => {
    const a = cache.idDeSesion(LARGO, CLAUDE);
    assert.equal(a, cache.idDeSesion(LARGO, CLAUDE));
    assert.match(a, /^sl-[0-9a-f]{24}$/);
    assert.ok(a.length <= 256, 'el tope de OpenRouter');
    assert.notEqual(a, cache.idDeSesion(`${LARGO}.`, CLAUDE));
    assert.notEqual(a, cache.idDeSesion(LARGO, 'anthropic/claude-haiku-5.5'));
  });
});

describe('OpenRouter', { concurrency: false }, () => {
  test('con la marca: las instrucciones en un bloque con cache_control y el session_id fijo', async () => {
    const cuerpos = capturar();
    await llm.requestStructuredAnalysis({ system: LARGO, userPrompt: 'uno', schema: SCHEMA, schemaName: 'x', maxTokens: 100, cache: true });
    await llm.requestStructuredAnalysis({ system: LARGO, userPrompt: 'dos', schema: SCHEMA, schemaName: 'x', maxTokens: 100, cache: true });
    assert.deepEqual(cuerpos[0].messages[0], { role: 'system', content: [{ type: 'text', text: LARGO, cache_control: { type: 'ephemeral' } }] });
    assert.deepEqual(cuerpos[0].messages[1], { role: 'user', content: 'uno' }, 'lo que cambia va sin marca');
    assert.equal(cuerpos[0].session_id, cache.idDeSesion(LARGO, CLAUDE));
    assert.equal(cuerpos[0].session_id, cuerpos[1].session_id);
    assert.deepEqual(cuerpos[0].messages[0], cuerpos[1].messages[0]);
  });

  test('sin la marca el pedido es idéntico al de siempre (X, reclamos, síntesis, o LLM_PROMPT_CACHE=0)', async () => {
    const pedido = { system: LARGO, userPrompt: 'u', schema: SCHEMA, schemaName: 'x', maxTokens: 100 };
    const esperado = {
      model: CLAUDE,
      max_tokens: 100,
      messages: [
        { role: 'system', content: LARGO },
        { role: 'user', content: 'u' },
      ],
      response_format: { type: 'json_schema', json_schema: { name: 'x', strict: true, schema: SCHEMA } },
    };
    const cuerpos = capturar();
    await llm.requestStructuredAnalysis(pedido);
    await llm.requestStructuredAnalysis({ ...pedido, provider: 'openrouter', model: 'x-ai/grok-4.3', cache: true });
    await llm.requestStructuredAnalysis({ ...pedido, system: 'cortas', cache: true });
    process.env.LLM_PROMPT_CACHE = '0';
    await llm.requestStructuredAnalysis({ ...pedido, cache: true });
    await llm.requestText({ system: LARGO, userPrompt: 'u', maxTokens: 100 });
    assert.deepEqual(cuerpos[0], esperado);
    assert.deepEqual(cuerpos[1], { ...esperado, model: 'x-ai/grok-4.3' });
    assert.deepEqual(cuerpos[2], { ...esperado, messages: [{ role: 'system', content: 'cortas' }, esperado.messages[1]] });
    assert.deepEqual(cuerpos[3], esperado);
    assert.deepEqual(cuerpos[4], { model: CLAUDE, max_tokens: 100, messages: esperado.messages });
  });

  test('el respaldo json_object también va marcado', async () => {
    const cuerpos = [];
    global.fetch = async (url, opts) => {
      cuerpos.push(JSON.parse(opts.body));
      if (cuerpos.at(-1).response_format.type === 'json_schema') return new Response(JSON.stringify({ error: { message: 'response_format json_schema not supported' } }), { status: 400 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }], usage: { prompt_tokens: 10, completion_tokens: 2 } }), { status: 200 });
    };
    const error = console.error;
    const warn = console.warn;
    console.error = console.warn = () => {};
    try {
      await openrouter.requestStructuredAnalysis({ system: LARGO, userPrompt: 'u', schema: SCHEMA, schemaName: 'x', jsonFallback: true, cache: cache.cacheDelPedido({ system: LARGO, model: CLAUDE, cache: true, env: {} }) });
    } finally {
      console.error = error;
      console.warn = warn;
    }
    const ultimo = cuerpos.at(-1);
    assert.equal(ultimo.response_format.type, 'json_object');
    assert.deepEqual(ultimo.messages[0].content[0].cache_control, { type: 'ephemeral' });
    assert.ok(ultimo.session_id);
  });
});

describe('Anthropic', { concurrency: false }, () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const Messages = Anthropic.Messages || Anthropic.default.Messages;
  const original = Messages.prototype.create;
  let pedidos = [];
  beforeEach(() => {
    pedidos = [];
    Messages.prototype.create = async (params) => {
      pedidos.push(params);
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"ok": true}' }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 6000, cache_creation_input_tokens: 0 } };
    };
  });
  afterEach(() => {
    Messages.prototype.create = original;
  });

  test('con la marca, un bloque; sin ella, el texto de siempre; nunca un session_id', async () => {
    const pedido = { system: LARGO, userPrompt: 'u', schema: SCHEMA, schemaName: 'x', maxTokens: 100, provider: 'anthropic' };
    const r = await llm.requestStructuredAnalysis({ ...pedido, cache: true });
    await llm.requestStructuredAnalysis(pedido);
    assert.deepEqual(pedidos[0].system, [{ type: 'text', text: LARGO, cache_control: { type: 'ephemeral' } }]);
    assert.equal(pedidos[1].system, LARGO);
    for (const p of pedidos) assert.equal('session_id' in p, false);
    assert.equal(r.usage.inputTokens, 6010, 'la entrada incluye lo leído de caché');
    assert.equal(r.usage.cacheReadTokens, 6000);
  });
});

describe('el clasificador', { concurrency: false }, () => {
  test('pide el caché, y sus instrucciones son iguales entre dos publicaciones y superan el mínimo del modelo', async () => {
    const original = llm.requestStructuredAnalysis;
    const pedidos = [];
    llm.requestStructuredAnalysis = async (req) => {
      pedidos.push(req);
      return { parsed: { relevant: true, title: 't', sentiment: 'neutral', tema: classifier.TEMAS[0], motivo: 'm', necesitaImagen: false }, usage: null, attempts: 1 };
    };
    try {
      await classifier.clasificarPosteo('El gobierno porteño anunció un plan de veredas nuevas en Palermo.', { pista: { busqueda: 'gobierno porteño' }, autor: 'unmedio' });
      await classifier.clasificarPosteo('Otra publicación, de otra cuenta, sobre el subte y sus demoras de ayer.', { pista: { busqueda: 'GCBA', termino: 'subte' }, autor: 'otracuenta' });
    } finally {
      llm.requestStructuredAnalysis = original;
    }
    assert.equal(pedidos.length, 2);
    for (const p of pedidos) assert.equal(p.cache, true);
    assert.equal(pedidos[0].system, pedidos[1].system);
    assert.deepEqual(pedidos[0].schema, pedidos[1].schema);
    assert.notEqual(pedidos[0].userPrompt, pedidos[1].userPrompt);
    // Para los modelos que se usan o se prueban; y con margen.
    for (const modelo of ['anthropic/claude-sonnet-5', 'claude-sonnet-5', 'anthropic/claude-haiku-5.5']) {
      assert.ok(cache.estimarTokens(pedidos[0].system) >= cache.minimoDeTokens(modelo) * 2, modelo);
      assert.ok(cache.cacheDelPedido({ system: pedidos[0].system, model: modelo, cache: true, env: {} }), modelo);
    }
  });

  test('nada de las instrucciones depende del momento (una fecha o un número al azar romperían el caché)', async () => {
    const a = classifier.systemPrompt('Instagram');
    const ahora = Date.now;
    Date.now = () => ahora() + 86400000 * 40;
    try {
      assert.equal(classifier.systemPrompt('Instagram'), a);
    } finally {
      Date.now = ahora;
    }
    assert.doesNotMatch(a, /\b20\d\d-\d\d-\d\d\b/);
  });

  test('las instrucciones de las tandas del análisis también superan el mínimo', () => {
    assert.ok(cache.estimarTokens(TANDA_SYSTEM_PROMPT) >= cache.minimoDeTokens('anthropic/claude-sonnet-5'));
  });
});
