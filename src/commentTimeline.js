// ==========================================================================
// commentTimeline.js — "Cuándo comentaron" del análisis de publicación.
// --------------------------------------------------------------------------
// Cuenta los comentarios traídos por tramo de tiempo desde la publicación
// hasta el último comentario. Sin dependencias (no carga la base).
//
// - Sobre TODOS los comentarios traídos, no la muestra: la muestra está
//   ordenada por likes y dejaría la curva sesgada.
// - Solo con la fecha de la publicación y al menos MIN_CON_FECHA (10)
//   comentarios con fecha; si no, null y la pantalla no muestra el bloque.
// - El tramo sale del largo de la ventana: por hora hasta 48 h, de a 6 h
//   hasta 7 días, por día después.
// - Un comentario con fecha anterior a la publicación (relojes) cuenta en
//   el primer tramo.
// - Desde diciembre 2026 los tramos arrancan en hora redonda de Argentina
//   (UTC-3 fija, sin horario de verano): por hora, a las 11:00; de a 6 h, a
//   las 0, 6, 12 y 18; por día, a la medianoche. `inicio` es el comienzo del
//   primer tramo (puede ser anterior a la publicación). Un análisis guardado
//   antes no lo tiene: sus tramos arrancan en la publicación (`desde`).
// ==========================================================================

const MIN_CON_FECHA = 10;
const HORA_MS = 3600 * 1000;
// Argentina: UTC-3 todo el año.
const OFFSET_AR_MS = -3 * HORA_MS;

/** El comienzo del tramo de `unidadHoras` que contiene `ms`, en hora redonda de Argentina. */
function inicioRedondo(ms, unidadHoras) {
  const tramoMs = unidadHoras * HORA_MS;
  const local = ms + OFFSET_AR_MS;
  return Math.floor(local / tramoMs) * tramoMs - OFFSET_AR_MS;
}

function toMs(value) {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function unidadHorasPara(ventanaMs) {
  if (ventanaMs <= 48 * HORA_MS) return 1;
  if (ventanaMs <= 7 * 24 * HORA_MS) return 6;
  return 24;
}

/**
 * @param {{ postedAt: string|null, comments: Array<{ timestamp?: string|null }> }} params
 * @returns {null | {
 *   desde: string, inicio: string, hasta: string, unidadHoras: 1|6|24,
 *   tramos: Array<{ h: number, n: number }>,
 *   pico: { indice: number, h: number, n: number },
 *   conFecha: number, total: number,
 * }} `h`: horas desde la publicación al empezar el tramo, redondeadas (el
 *   primero, 0). `pico`: el tramo con más comentarios (a igualdad, el primero).
 */
function buildCommentTimeline({ postedAt, comments }) {
  const desdeMs = toMs(postedAt);
  const lista = Array.isArray(comments) ? comments : [];
  if (desdeMs === null) return null;
  const fechas = lista.map((c) => toMs(c && c.timestamp)).filter((ms) => ms !== null);
  if (fechas.length < MIN_CON_FECHA) return null;

  const hastaMs = Math.max(desdeMs, ...fechas);
  const unidadHoras = unidadHorasPara(hastaMs - desdeMs);
  const tramoMs = unidadHoras * HORA_MS;
  const inicioMs = inicioRedondo(desdeMs, unidadHoras);
  const cantidad = Math.max(1, Math.floor((hastaMs - inicioMs) / tramoMs) + 1);
  const tramos = Array.from({ length: cantidad }, (_, i) => ({
    h: i === 0 ? 0 : Math.max(0, Math.round((inicioMs + i * tramoMs - desdeMs) / HORA_MS)),
    n: 0,
  }));
  for (const ms of fechas) {
    const i = Math.min(cantidad - 1, Math.max(0, Math.floor((ms - inicioMs) / tramoMs)));
    tramos[i].n += 1;
  }
  let indice = 0;
  tramos.forEach((t, i) => {
    if (t.n > tramos[indice].n) indice = i;
  });
  return {
    desde: new Date(desdeMs).toISOString(),
    inicio: new Date(inicioMs).toISOString(),
    hasta: new Date(hastaMs).toISOString(),
    unidadHoras,
    tramos,
    pico: { indice, h: tramos[indice].h, n: tramos[indice].n },
    conFecha: fechas.length,
    total: lista.length,
  };
}

/**
 * Un segundo pico: otro tramo que se despega, separado del pico por un valle.
 * Se calcula al leer (vale también para los análisis guardados antes). Es un
 * máximo local (no menor que sus vecinos), con al menos SEGUNDO_MIN
 * comentarios y el 40 % de los del pico, y entre él y el pico hay un tramo
 * con como mucho el 60 % de lo suyo. Si hay varios, el de más comentarios (a
 * igualdad, el primero). null si no hay.
 * @param {Array<{ h: number, n: number }>} tramos
 * @param {number} picoIndice
 */
const SEGUNDO_MIN = 5;
function segundoPico(tramos, picoIndice) {
  if (!Array.isArray(tramos) || !tramos[picoIndice]) return null;
  const picoN = tramos[picoIndice].n;
  let mejor = null;
  tramos.forEach((t, i) => {
    if (i === picoIndice || t.n < SEGUNDO_MIN || t.n < picoN * 0.4) return;
    const prev = i > 0 ? tramos[i - 1].n : -1;
    const next = i < tramos.length - 1 ? tramos[i + 1].n : -1;
    if (t.n < prev || t.n < next) return;
    const [a, b] = i < picoIndice ? [i, picoIndice] : [picoIndice, i];
    let valle = Infinity;
    for (let k = a + 1; k < b; k += 1) valle = Math.min(valle, tramos[k].n);
    if (!(valle <= t.n * 0.6)) return;
    if (!mejor || t.n > mejor.n) mejor = { indice: i, h: t.h, n: t.n };
  });
  return mejor;
}

module.exports = { buildCommentTimeline, segundoPico, inicioRedondo, MIN_CON_FECHA };
