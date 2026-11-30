// ==========================================================================
// llmRegistro.js — Una fila por llamada al modelo (tabla llm_calls, noviembre
// 2026, rama costo-modelo).
// --------------------------------------------------------------------------
// Lo llama src/llm/index.js, el único punto de acceso al modelo, al terminar
// cada llamada, también las fallidas (se cobran igual): qué se pidió y para
// qué, con qué modelo, cuántos tokens (los leídos y escritos de caché aparte),
// cuánto costó y cuánto tardó. La corrida, la fase y el análisis salen del
// contexto (src/usageContext.js), como en apify_calls.
//
// Sin base a propósito: src/llm se usa también desde scripts que no pueden
// abrirla. Quien escribe la fila es src/db.js, que se anota acá al cargarse
// (setEscritor); en un proceso que no cargó la base no se registra nada.
// Nunca tira: un registro que falla no frena ni cambia una clasificación. En
// `error` va un código corto, nunca el texto del error.
// ==========================================================================

const { getContext } = require('./usageContext');

/** @type {((fila: object) => void) | null} */
let escritor = null;
let avisado = false;

/** src/db.js se anota acá al cargarse; null lo saca (tests). */
function setEscritor(fn) {
  escritor = typeof fn === 'function' ? fn : null;
  avisado = false;
}

/** Un código corto para el error: SALIDA_CORTADA, HTTP_402, TIMEOUT_O_RED, RESPUESTA_INVALIDA… */
function codigoDeError(err) {
  if (!err) return 'ERROR';
  if (typeof err.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(err.code)) return err.code;
  const status = Number(err.status);
  if (Number.isInteger(status) && status >= 100 && status < 600) return `HTTP_${status}`;
  if (err.transient === true) return 'TIMEOUT_O_RED';
  return err.isApiFailure ? 'ERROR' : 'RESPUESTA_INVALIDA';
}

const entero = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));

/**
 * @param {{ uso: string, provider: string, model: string, usage?: import('./llm/usage').TokenUsage | null,
 *   conCache?: boolean, conImagen?: boolean, intentos?: number, duracionMs?: number, error?: any }} llamada
 *   uso: para qué (el nombre del schema, o 'texto'). conCache: si el pedido
 *   llevó la marca. usage: lo gastado, también el de una llamada fallida.
 */
function registrarLlamada({ uso, provider, model, usage = null, conCache = false, conImagen = false, intentos = null, duracionMs = null, error = null }) {
  if (!escritor) return;
  try {
    const contexto = getContext() || {};
    const usd = usage && usage.costUsd != null && Number.isFinite(Number(usage.costUsd)) ? Number(usage.costUsd) : null;
    escritor({
      at: new Date().toISOString(),
      runId: contexto.runId ?? null,
      analisisId: contexto.analisisId ?? null,
      fase: contexto.phase || 'desconocida',
      uso: String(uso || 'desconocido'),
      provider: String(provider || ''),
      model: String(model || ''),
      inputTokens: entero(usage && usage.inputTokens),
      outputTokens: entero(usage && usage.outputTokens),
      cacheReadTokens: entero(usage && usage.cacheReadTokens),
      cacheWriteTokens: entero(usage && usage.cacheWriteTokens),
      reasoningTokens: entero(usage && usage.reasoningTokens),
      usd,
      costSource: (usage && usage.costSource) || null,
      conCache: conCache ? 1 : 0,
      conImagen: conImagen ? 1 : 0,
      intentos: entero(intentos),
      duracionMs: entero(duracionMs),
      ok: error ? 0 : 1,
      error: error ? codigoDeError(error) : null,
    });
  } catch (err) {
    // Una base ocupada (SQLITE_BUSY) no puede romper una clasificación.
    if (!avisado) console.warn(`[llm] no se pudo registrar una llamada al modelo: ${err && err.message}`);
    avisado = true;
  }
}

module.exports = { setEscritor, registrarLlamada, codigoDeError };
