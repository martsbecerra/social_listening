// Estima costo USD del LLM a partir de tokens (Anthropic / fallback OpenRouter).

/** @param {string} name */
function parseEnvRate(name) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function getRatesFromEnv() {
  const inputPerMTok = parseEnvRate('LLM_INPUT_USD_PER_MTOK');
  const outputPerMTok = parseEnvRate('LLM_OUTPUT_USD_PER_MTOK');
  if (inputPerMTok != null && outputPerMTok != null) {
    return { inputPerMTok, outputPerMTok };
  }
  return null;
}

// Lo que cuesta el caché contra la entrada común: leído, un décimo; escrito
// (5 minutos), un cuarto más. Los modelos con otra lectura la traen en su fila.
const CACHE_READ_FACTOR = 0.1;
const CACHE_WRITE_FACTOR = 1.25;

// Precios públicos de Anthropic, en USD por millón de tokens (30/11/2026;
// revisar cada tanto: los de octubre estaban viejos). El orden importa: lo
// más específico primero. Solo se usan con LLM_PROVIDER=anthropic; OpenRouter
// devuelve lo que cobró.
const ANTHROPIC_RATES = [
  // Hasta 100.000 tokens de entrada; más largo cuesta cinco veces más (los
  // pedidos de la app no llegan).
  [/haiku-5-5/, { inputPerMTok: 0.1, outputPerMTok: 0.5 }],
  [/haiku/, { inputPerMTok: 1, outputPerMTok: 5 }],
  [/opus-5-5/, { inputPerMTok: 4, outputPerMTok: 20, cacheReadPerMTok: 0.2 }],
  [/opus/, { inputPerMTok: 5, outputPerMTok: 25 }],
  [/sonnet-5-5/, { inputPerMTok: 2, outputPerMTok: 10, cacheReadPerMTok: 0.1 }],
  [/sonnet-4/, { inputPerMTok: 3, outputPerMTok: 15 }],
];
// Sonnet 5, el modelo por defecto (y cualquier otro que no esté arriba).
const ANTHROPIC_RATE_DEFAULT = { inputPerMTok: 2, outputPerMTok: 10 };

/** @param {string | undefined} model */
function anthropicRatesForModel(model) {
  const m = (model || '').toLowerCase().replace(/\./g, '-');
  const fila = ANTHROPIC_RATES.find(([re]) => re.test(m));
  return fila ? fila[1] : ANTHROPIC_RATE_DEFAULT;
}

/**
 * inputTokens trae también lo de caché (./usage.js): cada parte va a su precio.
 * @param {{ inputTokens?: number, outputTokens?: number, cacheReadTokens?: number, cacheWriteTokens?: number }} tokenUsage
 * @param {{ inputPerMTok: number, outputPerMTok: number, cacheReadPerMTok?: number, cacheWritePerMTok?: number }} rates
 */
function estimateCostUsdFromTokens(tokenUsage, rates) {
  const leidos = tokenUsage?.cacheReadTokens ?? 0;
  const escritos = tokenUsage?.cacheWriteTokens ?? 0;
  const comunes = Math.max(0, (tokenUsage?.inputTokens ?? 0) - leidos - escritos);
  const output = tokenUsage?.outputTokens ?? 0;
  const porLeido = rates.cacheReadPerMTok ?? rates.inputPerMTok * CACHE_READ_FACTOR;
  const porEscrito = rates.cacheWritePerMTok ?? rates.inputPerMTok * CACHE_WRITE_FACTOR;
  return (comunes * rates.inputPerMTok + leidos * porLeido + escritos * porEscrito + output * rates.outputPerMTok) / 1_000_000;
}

/**
 * Completa costUsd/costSource si la API no lo devolvió (p. ej. Anthropic).
 * @param {import('./usage').TokenUsage | null | undefined} usage
 * @param {{ provider: string, model?: string }} ctx
 */
function finalizeLlmUsage(usage, { provider, model }) {
  if (!usage) return null;

  if (usage.costUsd != null && usage.costSource === 'openrouter') {
    return usage;
  }

  const envRates = getRatesFromEnv();
  if (envRates) {
    return {
      ...usage,
      costUsd: estimateCostUsdFromTokens(usage, envRates),
      costSource: 'estimate_env',
    };
  }

  if (provider === 'anthropic') {
    return {
      ...usage,
      costUsd: estimateCostUsdFromTokens(usage, anthropicRatesForModel(model)),
      costSource: 'estimate_anthropic',
    };
  }

  if (usage.costUsd != null) return usage;

  return { ...usage, costUsd: null, costSource: null };
}

module.exports = {
  finalizeLlmUsage,
  estimateCostUsdFromTokens,
  anthropicRatesForModel,
};
