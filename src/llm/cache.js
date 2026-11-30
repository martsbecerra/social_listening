// ==========================================================================
// llm/cache.js — Caché de las instrucciones (noviembre 2026, rama
// costo-modelo). Puro: sin base ni red.
// --------------------------------------------------------------------------
// Cada clasificación manda las mismas instrucciones (unos 6.300 tokens: el 89
// % de lo que cuesta) y cambia solo la publicación. Con la marca de caché
// (`cache_control`) sobre el bloque de instrucciones, el proveedor las guarda
// 5 minutos (cada lectura los renueva) y las cobra a una fracción: leídas,
// 0,1 × la entrada; escritas, 1,25 ×. Por eso:
//   - la pide quien llama (`cache: true`), solo si va a repetir las
//     instrucciones enseguida: el clasificador y las tandas de un análisis
//     con dos o más. Una llamada única con caché saldría más cara.
//   - va solo con un modelo Claude (por su nombre): el resto del modelo (Grok
//     en X) no la recibe y su pedido queda idéntico al de siempre.
//   - va solo si las instrucciones superan el mínimo del modelo: más cortas,
//     el proveedor no las guarda y no avisa.
// El `session_id` (solo OpenRouter): reparte los pedidos entre varios
// proveedores y el caché es de cada uno; sin él, cada publicación le parece
// una conversación distinta. Con el mismo identificador, va siempre al mismo
// proveedor (y si ese falla, OpenRouter pasa a otro). Es un resumen de las
// instrucciones y el modelo: opaco, sin datos de la app ni de nadie, y
// distinto si las instrucciones cambian.
// LLM_PROMPT_CACHE: 1 (por defecto) | 0, que la apaga en todos lados.
// ==========================================================================

const { createHash } = require('node:crypto');

/** La marca, con la duración por defecto (5 minutos). */
const MARCA = Object.freeze({ type: 'ephemeral' });

// El mínimo de tokens que cada modelo guarda (documentación de Anthropic y de
// OpenRouter, 30/11/2026). Los nombres van con guiones ("claude-sonnet-5-5");
// OpenRouter los escribe con punto ("anthropic/claude-sonnet-5.5"). El orden
// importa: lo más específico primero.
const MINIMOS = [
  [/claude-(fable|mythos)-5/, 512],
  [/claude-opus-5/, 512],
  [/claude-(sonnet|haiku)-5-5/, 512],
  [/claude-sonnet-5/, 1024],
  [/claude-opus-4-8/, 1024],
  [/claude-opus-4-7/, 2048],
  [/claude-(opus-4-[56]|haiku-4-5)/, 4096],
  [/claude-(sonnet|opus)-4/, 1024],
];
// Un Claude que no está en la lista: el mínimo más alto que existe.
const MINIMO_DESCONOCIDO = 4096;
// Para estimar sin llamar a nadie: en castellano salen unos 3 caracteres por
// token; con 4 la estimación queda corta, que acá es lo prudente.
const CARACTERES_POR_TOKEN = 4;

/**
 * La config del .env. Tira con userMessage si está mal escrita (server.js
 * aborta el arranque, como con las demás).
 * @returns {{ habilitado: boolean }}
 */
function resolveCacheConfig(env = process.env) {
  const flag = String(env.LLM_PROMPT_CACHE ?? '').trim().toLowerCase();
  if (flag === '' || flag === '1' || flag === 'true') return { habilitado: true };
  if (flag === '0' || flag === 'false') return { habilitado: false };
  const err = new Error(`LLM_PROMPT_CACHE="${env.LLM_PROMPT_CACHE}" no es válido: 1 (con caché de las instrucciones) o 0 (sin caché).`);
  err.userMessage = err.message;
  throw err;
}

/** La línea del arranque. */
function describeCacheConfig(c) {
  return c.habilitado ? 'encendida: clasificador y tandas del análisis, 5 minutos' : 'apagada: cada llamada paga las instrucciones enteras';
}

/** El mínimo de tokens que guarda el modelo; null si no es un Claude (no lleva marca). */
function minimoDeTokens(model) {
  const nombre = String(model || '').toLowerCase().replace(/\./g, '-');
  if (!nombre.includes('claude-')) return null;
  const fila = MINIMOS.find(([re]) => re.test(nombre));
  return fila ? fila[1] : MINIMO_DESCONOCIDO;
}

/** Cuántos tokens son, por lo bajo. */
function estimarTokens(texto) {
  return Math.floor(String(texto || '').length / CARACTERES_POR_TOKEN);
}

/** El identificador fijo de las instrucciones (ver el encabezado). */
function idDeSesion(system, model) {
  return `sl-${createHash('sha256').update(`${model}\n${system}`).digest('hex').slice(0, 24)}`;
}

/**
 * Lo que un pedido lleva para que sus instrucciones se guarden, o null si no
 * corresponde (no se pidió, está apagado, no es un Claude, o son cortas).
 * @param {{ system: string, model: string, cache?: boolean, env?: object }} params
 * @returns {{ marca: { type: string }, sesion: string } | null}
 */
function cacheDelPedido({ system, model, cache = false, env = process.env }) {
  if (cache !== true) return null;
  let config;
  try {
    config = resolveCacheConfig(env);
  } catch {
    // Mal escrita la valida server.js al arrancar; acá, sin caché.
    return null;
  }
  if (!config.habilitado) return null;
  const minimo = minimoDeTokens(model);
  if (minimo === null || estimarTokens(system) < minimo) return null;
  return { marca: MARCA, sesion: idDeSesion(system, model) };
}

module.exports = { MARCA, resolveCacheConfig, describeCacheConfig, minimoDeTokens, estimarTokens, idDeSesion, cacheDelPedido };
