'use strict';

// Los contadores de una llamada al modelo (src/llm/usage.js) y su costo
// estimado (src/llm/estimateCost.js): lo leído y lo escrito de caché, el
// razonamiento, y los precios de Anthropic al 30/11/2026. Puro: sin red ni base.

delete process.env.LLM_INPUT_USD_PER_MTOK;
delete process.env.LLM_OUTPUT_USD_PER_MTOK;

const { describe, test, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const { addTokenUsage, fromAnthropicUsage, fromOpenRouterUsage } = require('../src/llm/usage');
const { finalizeLlmUsage, estimateCostUsdFromTokens, anthropicRatesForModel } = require('../src/llm/estimateCost');

const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, msg || `${a} ≈ ${b}`);

describe('contadores', () => {
  test('OpenRouter: prompt_tokens ya incluye el caché; el detalle va aparte y el costo es el que cobró', () => {
    const u = fromOpenRouterUsage({
      prompt_tokens: 6500,
      completion_tokens: 120,
      total_tokens: 6620,
      cost: 0.0031,
      prompt_tokens_details: { cached_tokens: 6200, cache_write_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: 40 },
    });
    assert.deepEqual(u, { inputTokens: 6500, outputTokens: 120, totalTokens: 6620, cacheReadTokens: 6200, cacheWriteTokens: 0, reasoningTokens: 40, costUsd: 0.0031, costSource: 'openrouter' });
  });

  test('sin detalle, el uso es el de siempre (sin claves de más)', () => {
    assert.deepEqual(fromOpenRouterUsage({ prompt_tokens: 10, completion_tokens: 3 }), { inputTokens: 10, outputTokens: 3, totalTokens: 13 });
    assert.deepEqual(fromOpenRouterUsage({ prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: null, completion_tokens_details: {} }), { inputTokens: 10, outputTokens: 3, totalTokens: 13 });
    assert.deepEqual(fromAnthropicUsage({ input_tokens: 10, output_tokens: 3 }), { inputTokens: 10, outputTokens: 3, totalTokens: 13 });
    assert.deepEqual(fromAnthropicUsage({ input_tokens: 10, output_tokens: 3, cache_read_input_tokens: null, cache_creation_input_tokens: null }), { inputTokens: 10, outputTokens: 3, totalTokens: 13 });
    assert.equal(fromOpenRouterUsage(null), null);
  });

  test('un contador roto no cuenta (negativo o que no es número)', () => {
    const u = fromOpenRouterUsage({ prompt_tokens: 10, completion_tokens: 3, prompt_tokens_details: { cached_tokens: -5, cache_write_tokens: 'x' } });
    assert.deepEqual(u, { inputTokens: 10, outputTokens: 3, totalTokens: 13 });
  });

  test('Anthropic cuenta el caché aparte: inputTokens lo suma, así quiere decir lo mismo en los dos', () => {
    assert.deepEqual(fromAnthropicUsage({ input_tokens: 300, output_tokens: 100, cache_read_input_tokens: 6200, cache_creation_input_tokens: 0 }), {
      inputTokens: 6500,
      outputTokens: 100,
      totalTokens: 6600,
      cacheReadTokens: 6200,
      cacheWriteTokens: 0,
    });
  });

  test('sumar dos usos suma también el detalle; con uno solo que lo trae, queda el de ese', () => {
    const a = { inputTokens: 100, outputTokens: 10, totalTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 80, costUsd: 0.01, costSource: 'openrouter' };
    const b = { inputTokens: 100, outputTokens: 20, totalTokens: 120, cacheReadTokens: 80, reasoningTokens: 7, costUsd: 0.002, costSource: 'openrouter' };
    assert.deepEqual(addTokenUsage(a, b), { inputTokens: 200, outputTokens: 30, totalTokens: 230, cacheReadTokens: 80, cacheWriteTokens: 80, reasoningTokens: 7, costUsd: 0.012, costSource: 'openrouter' });
    assert.deepEqual(addTokenUsage({ inputTokens: 1, outputTokens: 2 }, { inputTokens: 3, outputTokens: 4 }), { inputTokens: 4, outputTokens: 6, totalTokens: 10 });
  });
});

describe('costo estimado', () => {
  afterEach(() => {
    delete process.env.LLM_INPUT_USD_PER_MTOK;
    delete process.env.LLM_OUTPUT_USD_PER_MTOK;
  });

  test('los precios de Anthropic, por modelo y con los dos formatos de nombre', () => {
    const casos = {
      'claude-sonnet-5': [2, 10],
      'anthropic/claude-sonnet-5': [2, 10],
      'claude-sonnet-5-5': [2, 10],
      'claude-sonnet-4-6': [3, 15],
      'claude-haiku-5-5': [0.1, 0.5],
      'anthropic/claude-haiku-5.5': [0.1, 0.5],
      'claude-haiku-4-5': [1, 5],
      'claude-opus-5-5': [4, 20],
      'claude-opus-4-8': [5, 25],
      otro: [2, 10],
    };
    for (const [modelo, [entrada, salida]] of Object.entries(casos)) {
      const r = anthropicRatesForModel(modelo);
      assert.deepEqual([r.inputPerMTok, r.outputPerMTok], [entrada, salida], modelo);
    }
    assert.equal(anthropicRatesForModel('claude-sonnet-5-5').cacheReadPerMTok, 0.1, 'Sonnet 5.5 lee caché más barato');
    assert.equal(anthropicRatesForModel('claude-opus-5-5').cacheReadPerMTok, 0.2);
  });

  test('cada parte a su precio: lo común, lo leído (0,1 ×), lo escrito (1,25 ×) y la salida', () => {
    const tarifa = anthropicRatesForModel('claude-sonnet-5');
    near(estimateCostUsdFromTokens({ inputTokens: 6500, outputTokens: 100 }, tarifa), (6500 * 2 + 100 * 10) / 1e6);
    near(estimateCostUsdFromTokens({ inputTokens: 6500, outputTokens: 100, cacheReadTokens: 6200 }, tarifa), (300 * 2 + 6200 * 0.2 + 100 * 10) / 1e6);
    near(estimateCostUsdFromTokens({ inputTokens: 6500, outputTokens: 100, cacheWriteTokens: 6200 }, tarifa), (300 * 2 + 6200 * 2.5 + 100 * 10) / 1e6);
    near(estimateCostUsdFromTokens({ inputTokens: 100, outputTokens: 0, cacheReadTokens: 500 }, tarifa), (500 * 0.2) / 1e6, 'nunca una parte negativa');
  });

  test('finalizeLlmUsage: lo que cobró OpenRouter no se toca; con Anthropic se estima; las variables del .env pisan', () => {
    const deOpenRouter = { inputTokens: 6500, outputTokens: 100, cacheReadTokens: 6200, costUsd: 0.5, costSource: 'openrouter' };
    assert.equal(finalizeLlmUsage(deOpenRouter, { provider: 'openrouter', model: 'anthropic/claude-sonnet-5' }).costUsd, 0.5);
    const u = { inputTokens: 6500, outputTokens: 100, cacheReadTokens: 6200, cacheWriteTokens: 0 };
    const est = finalizeLlmUsage(u, { provider: 'anthropic', model: 'claude-sonnet-5' });
    assert.equal(est.costSource, 'estimate_anthropic');
    near(est.costUsd, 0.00284);
    process.env.LLM_INPUT_USD_PER_MTOK = '4';
    process.env.LLM_OUTPUT_USD_PER_MTOK = '20';
    const conEnv = finalizeLlmUsage(u, { provider: 'anthropic', model: 'claude-sonnet-5' });
    assert.equal(conEnv.costSource, 'estimate_env');
    near(conEnv.costUsd, (300 * 4 + 6200 * 0.4 + 100 * 20) / 1e6);
  });
});
