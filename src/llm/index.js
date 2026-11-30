// ==========================================================================
// llm/index.js — Punto único de acceso al LLM según LLM_PROVIDER.
// --------------------------------------------------------------------------
// Todo el código de la app pasa por acá: nadie más debería importar un
// proveedor concreto ni el SDK de Anthropic. Dos entradas, UN solo modelo
// (ver providerConfig.js):
//   - requestStructuredAnalysis: JSON con schema — el análisis de
//     comentarios y la clasificación del monitoreo (src/classifier.js).
//     Instagram usa LLM_PROVIDER. X puede forzar provider/model (Grok).
//   - requestText:               texto plano — subcategoría de reclamos
//     (src/clasificarReclamo.js) e importador (src/importers/).
// Cada llamada, también una fallida, queda en llm_calls (src/llmRegistro.js).
// ==========================================================================

const { getLlmProvider, getAnalysisModel } = require('./providerConfig');
const anthropic = require('./anthropicProvider');
const openrouter = require('./openrouterProvider');
const { finalizeLlmUsage } = require('./estimateCost');
const { cacheDelPedido } = require('./cache');
const { registrarLlamada } = require('../llmRegistro');

/** @returns {typeof anthropic} */
function providerModule(provider) {
  return provider === 'openrouter' ? openrouter : anthropic;
}

async function requestStructuredAnalysis({
  system,
  userPrompt,
  schema,
  schemaName,
  provider: providerOverride,
  model: modelOverride,
  jsonFallback = false,
  maxTokens,
  timeoutMs,
  // [{ mediaType, data (base64) }]: van en el mensaje de usuario (ver
  // ./imagenes.js). Hoy, solo la portada que usa el clasificador de respaldo.
  images = null,
  // true: las instrucciones se repiten enseguida y conviene guardarlas (ver
  // ./cache.js). Sin esto el pedido es el de siempre.
  cache = false,
}) {
  const provider = providerOverride || getLlmProvider();
  const ctx = { provider, model: modelOverride || getAnalysisModel(provider) };
  const conCache = cacheDelPedido({ system, model: ctx.model, cache });
  const llamada = { uso: schemaName || 'analisis_instagram', ...ctx, conCache: Boolean(conCache), conImagen: Array.isArray(images) && images.length > 0 };
  const inicio = Date.now();
  let result;
  try {
    result = await providerModule(provider).requestStructuredAnalysis({
      system,
      userPrompt,
      schema,
      schemaName,
      model: modelOverride,
      jsonFallback,
      maxTokens,
      timeoutMs,
      images,
      cache: conCache,
    });
  } catch (err) {
    // Lo gastado en los intentos fallidos (ver ./errors.js), con su costo.
    if (err && typeof err === 'object' && err.tokenUsage) err.tokenUsage = finalizeLlmUsage(err.tokenUsage, ctx);
    registrarLlamada({ ...llamada, usage: err && err.tokenUsage, duracionMs: Date.now() - inicio, error: err || new Error('desconocido') });
    throw err;
  }
  result.usage = finalizeLlmUsage(result.usage, ctx);
  registrarLlamada({ ...llamada, usage: result.usage, intentos: result.attempts, duracionMs: Date.now() - inicio });
  return result;
}

/**
 * Texto plano con el modelo del proveedor activo (el mismo que el análisis).
 * Propaga los errores de API (err.isApiFailure) — no los traga: quien llama
 * necesita distinguir "se cayó la API" de "el modelo respondió algo raro",
 * porque son dos decisiones distintas.
 * @returns {Promise<{ text: string, usage: import('./usage').TokenUsage | null }>}
 */
async function requestText({ system, userPrompt, maxTokens, timeoutMs }) {
  const provider = getLlmProvider();
  const ctx = { provider, model: getAnalysisModel(provider) };
  const inicio = Date.now();
  let result;
  try {
    result = await providerModule(provider).requestText({ system, userPrompt, maxTokens, timeoutMs });
  } catch (err) {
    registrarLlamada({ uso: 'texto', ...ctx, usage: err && err.tokenUsage, duracionMs: Date.now() - inicio, error: err || new Error('desconocido') });
    throw err;
  }
  // Con el costo estimado, como requestStructuredAnalysis: si no, la
  // subcategoría de los reclamos sumaba tokens al análisis sin su costo.
  if (result) result.usage = finalizeLlmUsage(result.usage, ctx);
  registrarLlamada({ uso: 'texto', ...ctx, usage: result && result.usage, duracionMs: Date.now() - inicio });
  return result;
}

module.exports = { requestStructuredAnalysis, requestText };
