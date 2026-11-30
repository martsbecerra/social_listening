// Normaliza contadores de tokens entre proveedores y suma reintentos.

/**
 * inputTokens es SIEMPRE toda la entrada (lo leído y lo escrito de caché
 * incluidos); cacheReadTokens y cacheWriteTokens, qué parte fue de cada uno.
 * reasoningTokens está dentro de outputTokens. Los tres solo están si el
 * proveedor los informó.
 * @typedef {{ inputTokens: number, outputTokens: number, totalTokens: number, cacheReadTokens?: number, cacheWriteTokens?: number, reasoningTokens?: number, costUsd?: number | null, costSource?: string | null }} TokenUsage
 */

const DETALLE = ['cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens'];

/** Un contador que el proveedor puede no mandar: el número (0 incluido) o undefined. */
function contador(valor) {
  if (valor === null || valor === undefined) return undefined;
  const n = Number(valor);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** Solo las claves con valor (así un uso sin detalle queda como siempre). */
function soloConValor(objeto) {
  return Object.fromEntries(Object.entries(objeto).filter(([, v]) => v !== undefined));
}

/**
 * @param {TokenUsage | null | undefined} a
 * @param {TokenUsage | null | undefined} b
 * @returns {TokenUsage}
 */
function addTokenUsage(a, b) {
  const inA = a?.inputTokens ?? 0;
  const outA = a?.outputTokens ?? 0;
  const inB = b?.inputTokens ?? 0;
  const outB = b?.outputTokens ?? 0;
  const inputTokens = inA + inB;
  const outputTokens = outA + outB;
  const costA = a?.costUsd;
  const costB = b?.costUsd;
  const hasCost = costA != null || costB != null;
  const costUsd = hasCost ? (Number(costA) || 0) + (Number(costB) || 0) : undefined;
  const costSource =
    a?.costSource === 'openrouter' || b?.costSource === 'openrouter'
      ? 'openrouter'
      : a?.costSource || b?.costSource;

  const detalle = {};
  for (const clave of DETALLE) {
    if (a?.[clave] !== undefined || b?.[clave] !== undefined) detalle[clave] = (a?.[clave] ?? 0) + (b?.[clave] ?? 0);
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...detalle,
    ...(hasCost ? { costUsd, costSource } : {}),
  };
}

/**
 * Anthropic cuenta aparte lo de caché: input_tokens es solo lo que no pasó
 * por él.
 * @param {{ input_tokens?: number, output_tokens?: number, cache_read_input_tokens?: number | null, cache_creation_input_tokens?: number | null } | null | undefined} usage
 */
function fromAnthropicUsage(usage) {
  if (!usage) return null;
  const cacheReadTokens = contador(usage.cache_read_input_tokens);
  const cacheWriteTokens = contador(usage.cache_creation_input_tokens);
  const inputTokens = (Number(usage.input_tokens) || 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const outputTokens = Number(usage.output_tokens) || 0;
  return {
    inputTokens,
    outputTokens,
    totalTokens: inputTokens + outputTokens,
    ...soloConValor({ cacheReadTokens, cacheWriteTokens }),
  };
}

/**
 * OpenRouter: prompt_tokens ya incluye lo de caché (y completion_tokens, el
 * razonamiento); el detalle va en *_details.
 * @param {{ prompt_tokens?: number, completion_tokens?: number, total_tokens?: number, cost?: number, total_cost?: number, prompt_tokens_details?: { cached_tokens?: number, cache_write_tokens?: number }, completion_tokens_details?: { reasoning_tokens?: number } } | null | undefined} usage
 */
function fromOpenRouterUsage(usage) {
  if (!usage) return null;
  const inputTokens = Number(usage.prompt_tokens) || 0;
  const outputTokens = Number(usage.completion_tokens) || 0;
  const totalTokens =
    Number.isFinite(Number(usage.total_tokens)) && Number(usage.total_tokens) > 0
      ? Number(usage.total_tokens)
      : inputTokens + outputTokens;

  const costRaw = usage.cost ?? usage.total_cost;
  const costNum = Number(costRaw);
  const costUsd = Number.isFinite(costNum) ? costNum : undefined;

  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...soloConValor({
      cacheReadTokens: contador(usage.prompt_tokens_details?.cached_tokens),
      cacheWriteTokens: contador(usage.prompt_tokens_details?.cache_write_tokens),
      reasoningTokens: contador(usage.completion_tokens_details?.reasoning_tokens),
    }),
    ...(costUsd != null ? { costUsd, costSource: 'openrouter' } : {}),
  };
}

module.exports = { addTokenUsage, fromAnthropicUsage, fromOpenRouterUsage };
