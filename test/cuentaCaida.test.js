'use strict';

// La cuenta del modelo caída (src/llm/errors.js, openspec/changes/cuenta-caida):
// sin saldo, con un límite de gasto lleno o con la clave rechazada, en los dos
// proveedores. El detector puro con las respuestas que documentan OpenRouter y
// Anthropic; los dos proveedores ponen err.cuentaCaida (y Anthropic no la
// reintenta); el clasificador y el filtro la avisan en vez de devolver "sin
// clasificar" o dejar pasar. Una falla suelta (429, 5xx, tiempo, respuesta
// cortada) NO es cuenta caída. Sin red: fetch y el SDK stubeados.

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.LLM_PROVIDER = 'openrouter';
process.env.OPENROUTER_API_KEY = 'clave-de-test';
process.env.LLM_RETRY_DELAY_MS = '1';
process.env.APIFY_API_TOKEN = 'token-de-test';
delete process.env.OPENROUTER_MODEL;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-cuenta-caida-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');

const { describe, test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const errors = require('../src/llm/errors');
const openrouter = require('../src/llm/openrouterProvider');
const llm = require('../src/llm');
const classifier = require('../src/classifier');
const filtroBarato = require('../src/filtroBarato');
const { resolveReachRule } = require('../src/reachRule');

const SCHEMA = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };
const orError = (message, metadata) => ({ error: { code: 0, message, ...(metadata ? { metadata } : {}) } });

describe('el detector de OpenRouter', () => {
  const caida = (status, body) => errors.cuentaCaidaOpenRouter(status, body);
  test('401: la clave', () => {
    assert.deepEqual(caida(401, orError('User not found.')), { proveedor: 'OpenRouter', motivo: 'clave' });
  });
  test('402: el saldo, o el límite de la clave según limit_source; el gasto en vuelo no', () => {
    assert.deepEqual(caida(402, orError('Insufficient credits', { limit_source: 'openrouter_credits' })), { proveedor: 'OpenRouter', motivo: 'saldo' });
    assert.deepEqual(caida(402, orError('Insufficient credits')), { proveedor: 'OpenRouter', motivo: 'saldo' });
    assert.deepEqual(caida(402, orError('Key limit exceeded', { limit_source: 'openrouter_key_limit' })), { proveedor: 'OpenRouter', motivo: 'limite' });
    assert.equal(caida(402, orError('Too much in flight', { limit_source: 'openrouter_in_flight_budget' })), null);
  });
  test('403: un tope de gasto (del espacio de trabajo, de la clave, de la cuenta) es el límite; la moderación no', () => {
    assert.deepEqual(caida(403, orError('Budget exceeded', { limit_source: 'workspace_budget' })), { proveedor: 'OpenRouter', motivo: 'limite' });
    assert.deepEqual(caida(403, orError('Guardrail budget exceeded')), { proveedor: 'OpenRouter', motivo: 'limite' });
    assert.equal(caida(403, orError('Input was flagged by moderation', { reasons: ['x'], flagged_input: 'y' })), null);
  });
  test('una falla suelta no es cuenta caída', () => {
    for (const status of [400, 408, 429, 500, 502, 503]) assert.equal(caida(status, orError('algo')), null, `status ${status}`);
    assert.deepEqual(caida(402, null), { proveedor: 'OpenRouter', motivo: 'saldo' }, 'un 402 sin cuerpo: el saldo');
  });
});

describe('el detector de Anthropic', () => {
  const caida = (status, mensaje, tipo) => errors.cuentaCaidaAnthropic(status, mensaje, tipo);
  test('el límite de gasto de la consola (el del 14/12/2026)', () => {
    const msg = 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.';
    assert.deepEqual(caida(400, msg, 'invalid_request_error'), { proveedor: 'Anthropic', motivo: 'limite' });
  });
  test('sin saldo, la clave y una organización deshabilitada', () => {
    assert.deepEqual(caida(400, 'Your credit balance is too low to access the Anthropic API.', 'invalid_request_error'), {
      proveedor: 'Anthropic',
      motivo: 'saldo',
    });
    assert.deepEqual(caida(401, 'invalid x-api-key', 'authentication_error'), { proveedor: 'Anthropic', motivo: 'clave' });
    assert.deepEqual(caida(403, 'nope', 'permission_error'), { proveedor: 'Anthropic', motivo: 'clave' });
    assert.deepEqual(caida(400, 'This organization has been disabled.', 'invalid_request_error'), { proveedor: 'Anthropic', motivo: 'clave' });
  });
  test('un 400 cualquiera, 429, 529 o 500 no es cuenta caída', () => {
    assert.equal(caida(400, 'messages: field required', 'invalid_request_error'), null);
    assert.equal(caida(429, 'rate limit', 'rate_limit_error'), null);
    assert.equal(caida(529, 'Overloaded', 'overloaded_error'), null);
    assert.equal(caida(500, 'boom', 'api_error'), null);
  });
});

describe('los textos', () => {
  test('nombran el proveedor y el motivo reales', () => {
    assert.equal(errors.textoCuentaCaida({ proveedor: 'OpenRouter', motivo: 'limite' }), 'límite de gasto de OpenRouter');
    assert.equal(errors.textoCuentaCaida({ proveedor: 'Anthropic', motivo: 'limite' }), 'límite de gasto de Anthropic');
    assert.equal(errors.textoCuentaCaida({ proveedor: 'OpenRouter', motivo: 'saldo' }), 'sin saldo en OpenRouter');
    assert.equal(errors.textoCuentaCaida({ proveedor: 'Anthropic', motivo: 'clave' }), 'Anthropic rechazó la clave');
  });
  test('el código va y vuelve', () => {
    for (const motivo of errors.MOTIVOS_CUENTA_CAIDA) {
      const codigo = errors.codigoCuentaCaida({ proveedor: 'OpenRouter', motivo });
      assert.match(codigo, /^CUENTA_CAIDA_[A-Z]+$/);
      assert.deepEqual(errors.cuentaCaidaDeCodigo(codigo, 'OpenRouter'), { proveedor: 'OpenRouter', motivo });
    }
    assert.equal(errors.cuentaCaidaDeCodigo('HTTP_402', 'OpenRouter'), null);
  });
});

describe('OpenRouter: el error lleva la cuenta caída y no se reintenta', { concurrency: false }, () => {
  const original = { fetch: global.fetch, error: console.error, warn: console.warn };
  let llamadas;
  const stub = (status, body) => {
    llamadas = 0;
    global.fetch = async () => {
      llamadas += 1;
      return { ok: false, status, json: async () => body };
    };
  };
  beforeEach(() => {
    console.error = () => {};
    console.warn = () => {};
  });
  afterEach(() => {
    global.fetch = original.fetch;
    console.error = original.error;
    console.warn = original.warn;
  });
  const pedir = () => openrouter.requestStructuredAnalysis({ system: 's', userPrompt: 'u', schema: SCHEMA, schemaName: 'test', timeoutMs: 1000 });

  test('403 por el tope del espacio de trabajo: cuentaCaida limite, una sola llamada', async () => {
    stub(403, orError('Workspace budget exceeded', { limit_source: 'workspace_budget' }));
    await assert.rejects(pedir(), (err) => {
      assert.deepEqual(err.cuentaCaida, { proveedor: 'OpenRouter', motivo: 'limite' });
      assert.match(err.userMessage, /límite de gasto/);
      return true;
    });
    assert.equal(llamadas, 1);
  });
  test('402 sin saldo: cuentaCaida saldo', async () => {
    stub(402, orError('Insufficient credits', { limit_source: 'openrouter_credits' }));
    await assert.rejects(pedir(), (err) => err.cuentaCaida && err.cuentaCaida.motivo === 'saldo');
  });
  test('503: no es cuenta caída (y se reintenta una vez, como siempre)', async () => {
    stub(503, orError('Service unavailable'));
    await assert.rejects(pedir(), (err) => err.cuentaCaida === undefined);
    assert.equal(llamadas, 2);
  });
});

describe('Anthropic: el error lleva la cuenta caída y no se reintenta', { concurrency: false }, () => {
  const Anthropic = require('@anthropic-ai/sdk');
  const anthropic = require('../src/llm/anthropicProvider');
  const proto = Object.getPrototypeOf(new Anthropic({ apiKey: 'clave-de-test' }).messages);
  const originales = { create: proto.create, warn: console.warn, error: console.error };
  let llamadas;
  let error;
  beforeEach(() => {
    llamadas = 0;
    console.warn = () => {};
    console.error = () => {};
    proto.create = async () => {
      llamadas += 1;
      throw error;
    };
  });
  afterEach(() => {
    proto.create = originales.create;
    console.warn = originales.warn;
    console.error = originales.error;
  });
  const apiError = (status, type, message) => Object.assign(new Error(`${status} ${message}`), { status, error: { type: 'error', error: { type, message } } });
  const pedirA = () => anthropic.requestStructuredAnalysis({ system: 's', userPrompt: 'u', schema: SCHEMA, maxTokens: 2000 });

  test('el límite de gasto: cuentaCaida limite, un solo intento (antes iban dos)', async () => {
    error = apiError(400, 'invalid_request_error', 'You have reached your specified API usage limits. You will regain access on 2027-01-01 at 00:00 UTC.');
    await assert.rejects(pedirA(), (err) => {
      assert.deepEqual(err.cuentaCaida, { proveedor: 'Anthropic', motivo: 'limite' });
      assert.match(err.userMessage, /límite de gasto/);
      return true;
    });
    assert.equal(llamadas, 1);
  });
  test('un 529 (sobrecargado) sigue con sus dos intentos y sin cuenta caída', async () => {
    error = apiError(529, 'overloaded_error', 'Overloaded');
    await assert.rejects(pedirA(), (err) => err.cuentaCaida === undefined);
    assert.equal(llamadas, 2);
  });
});

describe('el clasificador y el filtro la avisan', { concurrency: false }, () => {
  const original = llm.requestStructuredAnalysis;
  const originalError = console.error;
  let falla;
  beforeEach(() => {
    console.error = () => {};
    llm.requestStructuredAnalysis = async () => {
      throw falla;
    };
  });
  afterEach(() => {
    llm.requestStructuredAnalysis = original;
    console.error = originalError;
  });
  const caida = () => Object.assign(new Error('OpenRouter falló: 403'), { status: 403, cuentaCaida: { proveedor: 'OpenRouter', motivo: 'limite' } });

  test('clasificarPosteo: sin clasificar CON la cuenta caída; una falla suelta, sin', async () => {
    falla = caida();
    const r = await classifier.clasificarPosteo('Jorge Macri inauguró una plaza en Lugano y habló de obras');
    assert.equal(r.unclassified, true);
    assert.deepEqual(r.cuentaCaida, { proveedor: 'OpenRouter', motivo: 'limite' });
    falla = Object.assign(new Error('OpenRouter falló: 503'), { status: 503 });
    const suelta = await classifier.clasificarPosteo('Jorge Macri inauguró una plaza en Lugano y habló de obras');
    assert.equal(suelta.unclassified, true);
    assert.equal(suelta.cuentaCaida, undefined);
  });

  test('el filtro: con la cuenta caída no deja pasar ni cuenta una falla', async () => {
    falla = caida();
    const filtro = filtroBarato.crearFiltro({ config: { habilitado: true, auditoriaPct: 0 }, reachRule: resolveReachRule(), log: () => {} });
    const post = { id: 'p1', caption: 'Un texto largo de sobra sobre una plaza de otra ciudad, nada que ver con Buenos Aires', likes: 3, comments: 1, sourceType: 'search' };
    for (let i = 0; i < 6; i += 1) {
      const r = await filtro.revisar(post, {});
      assert.deepEqual(r.cuentaCaida, { proveedor: 'OpenRouter', motivo: 'limite' });
    }
    assert.equal(filtro.apagadoPorFallas, false, 'seis avisos seguidos no apagan el filtro: no son fallas');
    assert.equal(filtro.cuenta.fallas, 0);
  });
});
