// ==========================================================================
// pendientesConfig.js
// --------------------------------------------------------------------------
// PENDIENTES_MAX_POR_CORRIDA: cuántas publicaciones pendientes (las que una
// corrida dejó sin clasificar porque la cuenta del modelo estaba caída, ver
// la tabla posteos_pendientes en src/db.js) clasifica como mucho cada
// corrida, por red, ANTES de las nuevas. Lo demás, en la siguiente. Entero
// positivo, por defecto 1000 (diciembre 2026: unos US$ 2,30 con el filtro
// previo y unos 40 minutos clasificando de a una; 3.000 pendientes, como las
// del 14/12, se ponen al día en tres corridas, menos de un día). server.js lo
// valida al arrancar. Sin dependencias.
// ==========================================================================

const { leerEnteroPositivo } = require('./envEntero');

const DEFAULT_PENDIENTES_MAX = 1000;

function resolvePendientesMax(env = process.env) {
  return leerEnteroPositivo(env, 'PENDIENTES_MAX_POR_CORRIDA', DEFAULT_PENDIENTES_MAX);
}

module.exports = { resolvePendientesMax, DEFAULT_PENDIENTES_MAX };
