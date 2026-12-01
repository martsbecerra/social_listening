// ==========================================================================
// benchmarkMode.js — Interruptor BENCHMARK_MODE del benchmark por cuenta.
// --------------------------------------------------------------------------
// De dónde salen las publicaciones con las que src/accountStats.js calcula
// las medianas de una cuenta:
//   - "details" (default): el perfil de la cuenta con el actor oficial
//     apify/instagram-scraper (resultsType 'details'), en lotes de varias
//     cuentas por corrida. Cada perfil es UN resultado (0,0023 usd en
//     Starter) y trae los seguidores y las últimas 12 publicaciones con sus
//     likes, comentarios, tipo y fecha (prueba real del 30/11/2026).
//   - "posteos": lo anterior, sin cambios: una consulta de perfil por cuenta
//     con el actor del monitoreo (apidojo, BENCHMARK_POST_LIMIT posteos:
//     0,0075 usd). Volver atrás es cambiar esta línea del .env.
// Un valor desconocido aborta el arranque (server.js lo valida antes de
// cargar los módulos), igual que IG_ACTOR y REFRESH_MODE: un typo no puede
// caer en silencio a un modo que cobra distinto.
// ==========================================================================

const BENCHMARK_MODES = ['details', 'posteos'];
const DEFAULT_BENCHMARK_MODE = 'details';

/**
 * @param {string} [raw] valor de BENCHMARK_MODE (por defecto, el del entorno).
 * @returns {'details'|'posteos'}
 * @throws {Error} con userMessage si el valor no es válido.
 */
function resolveBenchmarkMode(raw = process.env.BENCHMARK_MODE) {
  const value = String(raw === undefined || raw === null ? '' : raw).trim().toLowerCase();
  if (value === '') return DEFAULT_BENCHMARK_MODE;
  if (BENCHMARK_MODES.includes(value)) return value;
  const e = new Error(
    `BENCHMARK_MODE="${raw}" no es válido. Valores posibles: ${BENCHMARK_MODES.map((v) => `"${v}"`).join(' o ')} ` +
      `(vacío = "${DEFAULT_BENCHMARK_MODE}"). Revisá el archivo .env.`
  );
  e.userMessage = e.message;
  throw e;
}

/** Una línea para el arranque: el modo y lo que cuesta. */
function describeBenchmarkMode(mode) {
  return mode === 'details'
    ? 'details (el perfil con apify~instagram-scraper, 0,0023 usd por cuenta, en lotes)'
    : 'posteos (una consulta de perfil por cuenta con el actor del monitoreo)';
}

module.exports = { BENCHMARK_MODES, DEFAULT_BENCHMARK_MODE, resolveBenchmarkMode, describeBenchmarkMode };
