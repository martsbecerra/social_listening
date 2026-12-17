// ==========================================================================
// scheduler.js
// --------------------------------------------------------------------------
// Agenda el ciclo de monitoreo para que corra solo, cada 4 horas, usando
// "node-cron" (una librería chica que solo necesita un string cron estándar
// y ejecuta la función dentro de este mismo proceso Node).
//
// No sabe de plataformas: el ciclo recorre el registro de src/platforms/ y
// cada paso posterior (benchmark, refresco de métricas) decide por las
// capabilities de cada adapter. "Actualizar ahora" desde una solapa pasa
// `plataforma` y el ciclo se acota a esa sola.
//
// IMPORTANTE: esto SOLO corre mientras el proceso de Node quede abierto. Si
// cerrás la terminal, esa corrida se saltea. Si la PC se suspende con la app
// abierta, al despertar se anota la suspensión y, si se perdió algún
// horario, corre UNA de recuperación (src/despertar.js, trigger
// 'recuperacion'). El día que se despliegue a un hosting siempre encendido,
// no hace falta cambiar nada acá.
// ==========================================================================

const cron = require('node-cron');
const db = require('./db');
const { runMonitoringCycle, loadConfigAll } = require('./monitor');
const { listPlatformIds } = require('./platforms');
const { processPendingReclamos } = require('./geoWorker');
const { refreshStaleAccountStats, benchmarkLimiter } = require('./accountStats');
const { refreshPostMetrics, refreshLimiter } = require('./metricsRefresh');
const { runWithContext } = require('./usageContext');
const { formatCycleCostLine, cacheWarning, reconcileRealCosts } = require('./apifyCost');
const { estadoCorrida, resumenParaLog, resumenFallidas } = require('./runStatus');
const { apifyLimiter } = require('./apify');
const { imageLimiter } = require('./postImages');
const postImageSync = require('./postImageSync');
const progress = require('./monitoringProgress');
const deepRun = require('./deepRun');
const { cuentaCaidaDeCodigo, textoCuentaCaida } = require('./llm/errors');
const { resolvePendientesMax } = require('./pendientesConfig');
const despertar = require('./despertar');
const alertaModelo = require('./alertaModelo');

// Corridas a las 8, 12, 16 y 20 (hora local del server): sin las de 0 y 4,
// que costaban lo mismo y casi no traían nada. Configurable con MONITOR_CRON.
const DEFAULT_CRON = '0 8,12,16,20 * * *';
// La purga diaria de sesiones vencidas (src/auth/session.js), a las 4:17.
const SESSIONS_PURGE_CRON = '17 4 * * *';

// Plataformas que corre el ciclo AUTOMÁTICO (el cron). X está en stand by
// (su detección no funciona hoy), así que por defecto el cron corre solo
// Instagram; MONITOR_PLATFORMS=instagram,x la vuelve a sumar sin tocar
// código. "Actualizar ahora" no mira esto: corre la plataforma de la
// solapa que apretó el botón, X incluida.
const DEFAULT_CRON_PLATFORMS = ['instagram'];

// Heartbeat del ciclo en curso (Cambio G — diagnóstico del cuelgue real de
// ~30 min): si pasan estos ms sin que NINGUNA llamada termine (ni de
// detección, ni de benchmark, ni de refresco), se loguea un snapshot de la
// fase actual y qué tareas siguen activas en cada limitador — exactamente
// lo que hubiera hecho falta para saber qué llamada quedó colgada. Siempre
// activo mientras corre un ciclo, sin flag de DEBUG (a propósito).
const HEARTBEAT_STALE_MS = 15000;
const HEARTBEAT_CHECK_MS = 15000;
// Desde noviembre 2026 las búsquedas pueden esperar hasta SEARCH_WAIT_MS (15
// min) a que su corrida termine en Apify: es una espera normal, no un
// cuelgue. Pasado el primer minuto sin actividad el aviso baja a uno por
// minuto, para no llenar el log con sesenta líneas iguales.
const HEARTBEAT_QUIET_AFTER_MS = 60000;
const HEARTBEAT_QUIET_EVERY_MS = 60000;

// Momento en que terminó la última corrida (cron o "Actualizar ahora"), para
// el pie de página. En memoria nomás: si el server reinicia, vuelve a null
// hasta la próxima corrida — el frontend lo maneja ocultando el dato en vez
// de inventar una hora.
let lastRunAt = null;

// Un solo ciclo a la vez: el clasificador es lento (await por posteo) y dos
// corridas en paralelo (cron + botón, o dos pestañas) llegan las dos a
// isKnownPost === false y la segunda revienta con UNIQUE al insertar.
let cycleInProgress = false;

function getCronExpression() {
  return process.env.MONITOR_CRON || DEFAULT_CRON;
}

function getLastRunAt() {
  return lastRunAt;
}

/**
 * Plataformas del ciclo automático según MONITOR_PLATFORMS (lista separada
 * por comas, ids del registro de src/platforms/). Vacía o ausente: el
 * default (solo Instagram). Un id desconocido se ignora con aviso; si no
 * queda ninguno válido, el default. Orden y duplicados: como se escribió,
 * sin repetidos.
 * @param {(msg: string) => void} [log] para tests
 * @returns {string[]}
 */
function cronPlatforms(log = console.warn) {
  const raw = String(process.env.MONITOR_PLATFORMS ?? '').trim();
  if (!raw) return [...DEFAULT_CRON_PLATFORMS];
  const known = listPlatformIds();
  const wanted = raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const unknown = wanted.filter((id) => !known.includes(id));
  if (unknown.length > 0) {
    log(`[monitor] MONITOR_PLATFORMS: se ignoran plataformas desconocidas: ${unknown.join(', ')} (válidas: ${known.join(', ')}).`);
  }
  const valid = [...new Set(wanted.filter((id) => known.includes(id)))];
  if (valid.length === 0) {
    log(`[monitor] MONITOR_PLATFORMS="${raw}" no deja ninguna plataforma válida: se usa el default (${DEFAULT_CRON_PLATFORMS.join(', ')}).`);
    return [...DEFAULT_CRON_PLATFORMS];
  }
  return valid;
}

/**
 * Corridas por día a partir del campo de horas de la expresión cron
 * (ej. cada 4 horas -> 6). Cubre los formatos que MONITOR_CRON admite en
 * el .env.example: notación de paso (cada N horas), "*" (cada hora), lista
 * de horas fijas ("6,12,18") y una sola hora fija.
 */
function estimateRunsPerDay(cronExpression) {
  const hourField = String(cronExpression || '').trim().split(/\s+/)[1] || '*';
  if (hourField === '*') return 24;
  const step = hourField.match(/^\*\/(\d+)$/);
  if (step) return Math.max(1, Math.round(24 / Number(step[1])));
  const fixedHours = hourField.split(',').filter(Boolean).length;
  return fixedHours > 0 ? fixedHours : 1;
}

/**
 * Lista ordenada de horas (0-23) en las que dispara la expresión cron, para
 * el mismo subconjunto de formatos que ya interpreta estimateRunsPerDay
 * ("*", paso "*" + N, lista fija de horas).
 */
function parseHourField(hourField) {
  if (hourField === '*') return Array.from({ length: 24 }, (_, i) => i);
  const step = hourField.match(/^\*\/(\d+)$/);
  if (step) {
    const n = Math.max(1, Number(step[1]));
    const hours = [];
    for (let h = 0; h < 24; h += n) hours.push(h);
    return hours;
  }
  const fixed = hourField
    .split(',')
    .map(Number)
    .filter((h) => Number.isFinite(h) && h >= 0 && h <= 23);
  return fixed.length > 0 ? fixed.sort((a, b) => a - b) : [0];
}

/**
 * Horas del día (0-23, ordenadas y sin repetir) en las que dispara el cron,
 * para que la pantalla marque las corridas sin inventarlas (la franja del
 * Monitoreo, el pie). Mismos formatos que getNextRunAt.
 */
function getRunHours(cronExpression = getCronExpression()) {
  const hourField = String(cronExpression || '').trim().split(/\s+/)[1] || '*';
  return [...new Set(parseHourField(hourField))];
}

/**
 * Próxima vez que va a disparar el cron, a partir de "from" (por defecto,
 * ahora). Mismo formato de MONITOR_CRON que ya soporta el resto de este
 * archivo — no depende de una librería de parseo de cron aparte.
 * @returns {Date}
 */
function getNextRunAt(cronExpression, from = new Date()) {
  const parts = String(cronExpression || '').trim().split(/\s+/);
  const minuteField = parts[0] || '0';
  const hourField = parts[1] || '*';
  const minute = Number.isFinite(Number(minuteField)) ? Number(minuteField) : 0;
  const hours = parseHourField(hourField);

  for (let dayOffset = 0; dayOffset <= 1; dayOffset += 1) {
    for (const hour of hours) {
      const candidate = new Date(from);
      candidate.setDate(candidate.getDate() + dayOffset);
      candidate.setHours(hour, minute, 0, 0);
      if (candidate > from) return candidate;
    }
  }
  // No debería pasar (parseHourField siempre devuelve al menos una hora
  // válida), pero por las dudas: mismo horario mañana.
  const fallback = new Date(from);
  fallback.setDate(fallback.getDate() + 1);
  fallback.setHours(hours[0], minute, 0, 0);
  return fallback;
}

/**
 * Corre un ciclo de monitoreo completo: detecta y clasifica posteos nuevos,
 * geocodifica reclamos pendientes y refresca benchmark/métricas de cuentas
 * (en las plataformas que lo soportan). Exportada aparte para poder
 * llamarla a mano (botón "Actualizar ahora").
 *
 * @param {{ ifBusy?: 'throw'|'skip', plataforma?: string, plataformas?: string[], trigger?: 'cron'|'manual'|'recuperacion' }} [options]
 *   plataforma: acota el ciclo a esa sola (la solapa que apretó el botón).
 *   plataformas: lista explícita (el cron pasa cronPlatforms()). Sin
 *   ninguna de las dos corre todo el registro.
 *   trigger: quién disparó el ciclo, para la fila de monitoring_runs (el
 *   cron pasa 'cron'; el botón "Actualizar ahora" queda en 'manual') y
 *   para que un error de plataforma solo se tire al usuario en una corrida
 *   manual (ver runMonitoringCycle).
 */
async function runCycle({ ifBusy = 'throw', plataforma, plataformas, trigger = 'manual' } = {}) {
  if (cycleInProgress) {
    if (ifBusy === 'skip') {
      console.log('[monitor] ya hay un ciclo en curso; se saltea este disparo.');
      return { checked: 0, newCount: 0, skipped: true };
    }
    const err = new Error('Ya hay un ciclo de monitoreo en curso');
    err.userMessage = 'Ya hay un ciclo de monitoreo en curso. Esperá a que termine.';
    err.code = 'CYCLE_IN_PROGRESS';
    throw err;
  }

  cycleInProgress = true;
  try {
    return await runCycleUnlocked(plataformas || (plataforma ? [plataforma] : undefined), trigger);
  } finally {
    cycleInProgress = false;
  }
}

/** "42s"/"1m 12s": duración legible para los logs de ciclo y heartbeat. */
function formatDurationMs(ms) {
  const totalSec = Math.round(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return min > 0 ? `${min}m ${sec}s` : `${sec}s`;
}

/** Activas de un limitador para el snapshot del heartbeat, formateadas "target (Ns)". */
function formatActiveTargets(limiter) {
  const active = limiter.activeTargets();
  if (active.length === 0) return '(ninguna)';
  return active.map(({ target, elapsedMs }) => `${target || '?'} (${formatDurationMs(elapsedMs)})`).join(', ');
}

/**
 * ¿Toca avisar? Con menos de HEARTBEAT_STALE_MS sin actividad, no. El primer
 * minuto, en cada chequeo. Después, una vez por minuto: `sinceLastLogMs` es
 * cuánto pasó desde el último aviso.
 */
function heartbeatDue(idleMs, sinceLastLogMs) {
  if (idleMs < HEARTBEAT_STALE_MS) return false;
  if (idleMs < HEARTBEAT_QUIET_AFTER_MS) return true;
  return sinceLastLogMs >= HEARTBEAT_QUIET_EVERY_MS;
}

/**
 * Mientras corre un ciclo: si pasan HEARTBEAT_STALE_MS sin que se registre
 * ningún tick de progreso, loguea la fase actual y qué está activo en cada
 * limitador. Se repite cada vez que el chequeo encuentra que sigue sin
 * actividad — mientras el cuelgue continúe, sigue avisando: cada 15 s el
 * primer minuto y después una vez por minuto (ver heartbeatDue).
 */
function startHeartbeat() {
  let lastLogAt = 0;
  return setInterval(() => {
    const lastActivityAt = progress.getLastActivityAt();
    if (lastActivityAt == null) return;
    const now = Date.now();
    const idleMs = now - lastActivityAt;
    if (!heartbeatDue(idleMs, now - lastLogAt)) return;
    lastLogAt = now;

    const current = progress.getProgress();
    const faseTexto = current ? `${current.phase} (${current.done}/${current.total}, ${current.percent}%)` : '(ninguna fase activa)';
    console.warn(
      `[heartbeat] ${formatDurationMs(idleMs)} sin que termine ninguna llamada. Fase: ${faseTexto}. ` +
        `Activos — apify: [${formatActiveTargets(apifyLimiter)}], benchmark: [${formatActiveTargets(benchmarkLimiter)}], ` +
        `refresco: [${formatActiveTargets(refreshLimiter)}], fotos: [${formatActiveTargets(imageLimiter)}].`
    );
  }, HEARTBEAT_CHECK_MS);
}

// La fila de monitoring_runs del ciclo que está corriendo ahora (null sin
// ciclo, o si no se pudo abrir). Una fila sin finished_at que no es esta no
// está en curso: quedó sin cerrar porque el proceso se cayó en el medio
// (el inicio la muestra "interrumpida", src/inicioRoutes.js).
let currentRunId = null;

function getCurrentRunId() {
  return currentRunId;
}

// De menos a más grave: el estado del ciclo es el peor de sus redes.
const ORDEN_ESTADO = ['ok', 'incompleta', 'cortada'];

/**
 * Cómo salió el ciclo, mirando las consultas de detección que dejó cada red
 * (monitoring_run_sources, src/runStatus.js): `ok`, `incompleta` (alguna
 * fuente falló, quedó esperando en Apify, llenó su tope…) o `cortada`
 * (cuota). `texto` es el detalle para el log, por red. Nunca tira.
 * `nota`: lo mismo para la pantalla (la línea que cierra el recuadro de
 * progreso), de la red a la que peor le fue: { label, detail } o null.
 * @returns {{ estado: string, texto: string, porPlataforma: Object<string, string>, nota: {label: string, detail: string}|null }}
 */
function resumenDelCiclo(runId, { quotaExceeded = false, errorCode = null } = {}) {
  const out = { estado: 'ok', texto: '', porPlataforma: {}, nota: null };
  try {
    const run = { id: runId, finishedAt: new Date().toISOString(), quotaExceeded, errorCode };
    const porRed = new Map();
    for (const fila of runId != null ? db.listRunSourcesOfRun(runId) : []) {
      if (!porRed.has(fila.plataforma)) porRed.set(fila.plataforma, []);
      porRed.get(fila.plataforma).push(fila);
    }
    const textos = [];
    const peor = (estado) => {
      if (ORDEN_ESTADO.indexOf(estado) > ORDEN_ESTADO.indexOf(out.estado)) out.estado = estado;
    };
    if (porRed.size === 0) peor(estadoCorrida(run, []));
    for (const [red, filas] of porRed) {
      const estado = estadoCorrida(run, filas);
      out.porPlataforma[red] = estado;
      const antes = out.estado;
      peor(estado);
      if (estado !== 'ok' && (!out.nota || out.estado !== antes)) {
        const fallidas = resumenFallidas(filas, { estado });
        if (fallidas) out.nota = { label: fallidas.corto, detail: fallidas.nota };
      }
      const texto = resumenParaLog(filas);
      if (texto) textos.push(`${red}: ${texto}`);
    }
    out.texto = textos.join(' | ');
  } catch (err) {
    console.error('[ciclo] No se pudo calcular el estado de la corrida:', err.message);
  }
  return out;
}

// La corrida de recuperación que espera arrancar (una a la vez).
let recuperacionEnEspera = null;

/**
 * Lo que se hace al despertar la PC (src/despertar.js): anota la suspensión
 * con los horarios del cron que se perdieron y, si hay alguno, programa UNA
 * corrida de recuperación para dentro de ESPERA_RECUPERACION_MS (que vuelva
 * la red), que se corre solo si para entonces no hay otra en curso ni hubo
 * una después del último horario perdido. Nunca tira.
 * @param {{ desde: number, hasta: number }} suspension
 * @param {{ plataformas: string[], esperaMs?: number, correr?: Function }} options
 * @returns {{ perdidos: number[], programada: boolean }}
 */
function alDespertar({ desde, hasta }, { plataformas, esperaMs = despertar.ESPERA_RECUPERACION_MS, correr = runCycle } = {}) {
  const perdidos = despertar.horariosEntre(desde, hasta, (from) => getNextRunAt(getCronExpression(), from));
  try {
    db.registrarSuspension({ desde: new Date(desde).toISOString(), hasta: new Date(hasta).toISOString(), horariosPerdidos: perdidos.length });
  } catch (err) {
    console.error('[despertar] No se pudo anotar la suspensión:', err.message);
  }
  const lista = perdidos.slice(0, 6).map((ms) => fechaHoraLocal(new Date(ms))).join(', ') + (perdidos.length > 6 ? '…' : '');
  console.log(
    `[despertar] la PC estuvo suspendida de ${fechaHoraLocal(new Date(desde))} a ${fechaHoraLocal(new Date(hasta))} (${despertar.duracionTexto(hasta - desde)})` +
      (perdidos.length > 0
        ? `: no ${perdidos.length === 1 ? 'corrió 1 corrida programada' : `corrieron ${perdidos.length} corridas programadas`} (${lista})`
        : ': no tocaba ninguna corrida programada')
  );
  if (perdidos.length === 0 || recuperacionEnEspera) return { perdidos, programada: false };
  recuperacionEnEspera = setTimeout(() => {
    recuperacionEnEspera = null;
    let ultima = null;
    try {
      ultima = Date.parse(db.getLastRunStartedAt() || '');
    } catch (err) {
      console.error('[despertar] No se pudo leer la última corrida:', err.message);
    }
    const decision = despertar.decidirRecuperacion({ perdidos, ultimaCorridaInicioMs: Number.isFinite(ultima) ? ultima : null, enCurso: cycleInProgress });
    if (!decision.correr) {
      console.log(`[despertar] no se corre la de recuperación: ${despertar.motivoTexto(decision.motivo)}.`);
      return;
    }
    console.log('[despertar] corrida de recuperación (una sola, por los horarios que no corrieron)');
    Promise.resolve(correr({ ifBusy: 'skip', trigger: 'recuperacion', plataformas })).catch((err) => {
      console.error('Error en la corrida de recuperación:', err.message);
    });
  }, esperaMs);
  if (typeof recuperacionEnEspera.unref === 'function') recuperacionEnEspera.unref();
  return { perdidos, programada: true };
}

/** Qué hay que hacer para que el modelo vuelva a responder, según el motivo. */
const QUE_HACER = {
  saldo: (p) => `hay que cargar saldo en ${p}`,
  limite: (p) => `hay que subir el límite de gasto de ${p} (o esperar a que se renueve)`,
  clave: (p) => `hay que revisar la clave de ${p}`,
};

/**
 * El aviso del log cuando la cuenta del modelo no atendió en la corrida (las
 * filas 'modelo' del registro, src/monitor.js): una línea `[costo] AVISO` por
 * red, con el proveedor, el motivo, cuántas quedaron pendientes y qué hacer.
 * Va al final, con la línea de costo: lo que se pagó en Apify está, lo que
 * no se clasificó todavía no. [] si no pasó.
 * @param {Array<object>} filas monitoring_run_sources de la corrida
 * @param {{ pendientesMax?: number }} [options]
 * @returns {string[]}
 */
function avisosCuentaCaida(filas, { pendientesMax = resolvePendientesMax() } = {}) {
  const out = [];
  for (const f of Array.isArray(filas) ? filas : []) {
    if (f.tipo !== 'modelo' || f.estado !== 'fallo') continue;
    const caida = cuentaCaidaDeCodigo(f.motivo, f.fuente) || { proveedor: f.fuente || 'el proveedor del modelo', motivo: null };
    const n = Number(f.items) || 0;
    const queHacer = (QUE_HACER[caida.motivo] || QUE_HACER.clave)(caida.proveedor || 'el proveedor del modelo');
    out.push(
      `[costo] AVISO: el modelo no respondió (${textoCuentaCaida(caida)}): ${n} ${n === 1 ? 'publicación' : 'publicaciones'} de ${f.plataforma} ` +
        `${n === 1 ? 'quedó pendiente' : 'quedaron pendientes'} de clasificar, fuera del Monitoreo. Para que vuelva a clasificar, ${queHacer}; ` +
        `la próxima corrida las clasifica primero (hasta ${pendientesMax} por corrida).`
    );
  }
  return out;
}

/**
 * ¿La corrida que arranca en `nowMs` es honda o corta? (src/deepRun.js). Es
 * honda la programada que cae en una hora de MONITOR_DEEP_HOURS o, si pasaron
 * más de 24 h desde la última honda terminada, la próxima programada;
 * "Actualizar ahora" es siempre corta. Nunca tira: si no se puede leer la
 * última honda, decide solo por la hora.
 * @returns {{ activas: boolean, honda: boolean, motivo: string|null, motivoTexto: string, windowMs: number|null, windowText: string|null, skip?: string[] }}
 *   `skip`: solo en una honda, las búsquedas que no se consultan (MONITOR_DEEP_SKIP).
 */
function decidirPasada(trigger, nowMs = Date.now()) {
  const config = deepRun.deepConfig();
  if (!config.enabled) return { activas: false, honda: false, motivo: null, motivoTexto: '', windowMs: null, windowText: null };
  let ultima = null;
  let seSabe = true;
  try {
    ultima = db.getLastFinishedDeepRunAt();
  } catch (err) {
    seSabe = false;
    console.error('[ciclo] No se pudo leer la última corrida honda (se decide solo por la hora):', err.message);
  }
  const decision = deepRun.decidirHonda({
    trigger,
    now: nowMs,
    // Sin poder leerla, que no parezca atrasada: una honda de más cuesta.
    lastDeepFinishedAt: seSabe ? ultima : new Date(nowMs).toISOString(),
    config,
  });
  return {
    activas: true,
    ...decision,
    motivoTexto: deepRun.describeMotivo(decision.motivo, ultima),
    ...(decision.honda && config.skip.length > 0 ? { skip: config.skip } : {}),
  };
}

/** "20/11 20:00", en la hora local del server (la del cron). */
function fechaHoraLocal(date) {
  const dos = (n) => String(n).padStart(2, '0');
  return `${dos(date.getDate())}/${dos(date.getMonth() + 1)} ${dos(date.getHours())}:${dos(date.getMinutes())}`;
}

/**
 * La próxima corrida programada y si va a ser honda o corta, para el log:
 * "20/11 20:00 · honda (pasaron más de 24 h desde la última honda)". '' con
 * las hondas apagadas.
 */
function describeNextRun(from = new Date()) {
  const next = getNextRunAt(getCronExpression(), from);
  const pasada = decidirPasada('cron', next.getTime());
  if (!pasada.activas) return '';
  return `${fechaHoraLocal(next)} · ${pasada.honda ? `honda (${pasada.motivoTexto})` : 'corta'}`;
}

/**
 * Abre la fila del ciclo en monitoring_runs, corre las fases y la cierra con
 * los totales de gasto en Apify (ver src/apifyCost.js), pase lo que pase.
 * El registro nunca frena el ciclo: si la base falla al abrir, el ciclo
 * corre igual sin run_id; si falla al cerrar, se loguea.
 */
async function runCycleUnlocked(plataformas, trigger = 'manual') {
  const cycleStartedAt = Date.now();
  const plataformaTexto = plataformas ? plataformas.join(',') : 'todas';
  // Honda o corta (src/deepRun.js): se decide una vez, al arrancar.
  const pasada = decidirPasada(trigger, cycleStartedAt);
  const tipoDeCorrida = !pasada.activas ? '' : pasada.honda ? `, honda: ventana mínima de ${pasada.windowText}, ${pasada.motivoTexto}` : ', corta';
  console.log(`[ciclo] inicio (trigger=${trigger}, plataforma=${plataformaTexto}${tipoDeCorrida})`);

  let runId = null;
  try {
    runId = db.startMonitoringRun({ trigger, plataforma: plataformaTexto, honda: pasada.activas ? pasada.honda : null });
    currentRunId = runId;
  } catch (err) {
    console.error('[costo] No se pudo abrir el registro del ciclo:', err.message);
  }

  progress.startCycle();
  postImageSync.takeCycleSummary(); // la cuenta de fotos arranca en cero
  const heartbeat = startHeartbeat();
  let newCount = 0;
  // Nuevos sin repetidos de todas las redes del ciclo (newCandidates de cada
  // una); null si el ciclo se cayó antes de contarlos.
  let newCandidates = null;
  let cycleError = null;
  let result = null;
  try {
    result = await runCyclePhases(plataformas, runId, trigger, pasada);
    newCount = result.newCount;
    newCandidates = Object.values(result.porPlataforma || {}).reduce((sum, p) => sum + (Number(p && p.newCandidates) || 0), 0);
    return result;
  } catch (err) {
    cycleError = err;
    throw err;
  } finally {
    currentRunId = null;
    clearInterval(heartbeat);
    // Primero se cierra la fila del ciclo (con el código del error, si tiró):
    // el estado de la corrida se calcula con eso y con lo que dejó cada fuente.
    const errorCode = cycleError ? String(cycleError.code || 'ERROR') : null;
    let closed = null;
    if (runId != null) {
      try {
        closed = db.finishMonitoringRun(runId, { newPosts: newCount, newCandidates, errorCode });
      } catch (err) {
        console.error('[costo] No se pudo cerrar el registro del ciclo:', err.message);
      }
    }
    const resumen = resumenDelCiclo(runId, { quotaExceeded: Boolean(closed && closed.quotaExceeded), errorCode });
    // Quien disparó la corrida (run-now) recibe cómo salió.
    if (result) {
      result.estado = resumen.estado;
      result.estadoPorPlataforma = resumen.porPlataforma;
    }
    // La pantalla cierra el recuadro con cómo salió y, si no salió del todo
    // bien, con qué pasó ("Fallaron 2 de 8 búsquedas · se retoman solas").
    if (resumen.nota) progress.addCycleNote({ label: resumen.nota.label, detail: resumen.nota.detail });
    progress.endCycle({ estado: cycleError ? null : resumen.estado });
    // "ok" solo si todas las fuentes respondieron: antes una corrida con
    // seis de ocho búsquedas caídas cerraba como resultado=ok.
    console.log(
      `[ciclo] fin (duración ${formatDurationMs(Date.now() - cycleStartedAt)}, resultado=${cycleError ? 'error' : resumen.estado}${
        cycleError ? `: ${cycleError.message}` : ''
      }${resumen.texto ? ` — ${resumen.texto}` : ''})`
    );
    // Con las corridas hondas activas: cuándo es la próxima programada y si
    // va a ser honda (al terminar una honda, el reloj de las 24 h arranca de nuevo).
    try {
      const proxima = describeNextRun();
      if (proxima) console.log(`[ciclo] próxima corrida programada: ${proxima}`);
    } catch (err) {
      console.error('[ciclo] No se pudo calcular la próxima corrida:', err.message);
    }
    // Fotos de los posteos: una sola línea por ciclo (si alguna respuesta
    // trajo link de imagen). El detalle de cada fallo ya lo escribió
    // src/postImages.js.
    const fotos = postImageSync.formatCycleSummary(postImageSync.takeCycleSummary());
    if (fotos) console.log(fotos);
    if (closed) {
      // Además del gasto en Apify: las búsquedas que quedaron esperando (su
      // costo llega cuando se concilie) y lo que clasificó el modelo.
      let extra = {};
      try {
        const clasificado = db.sumSearchSeenByRun(runId);
        extra = {
          esperando: db.listRunSourcesOfRun(runId).filter((f) => f.estado === 'esperando').length,
          clasificaciones: clasificado.n,
          clasificacionesUsd: clasificado.usd,
          modelo: db.sumLlmCallsByRun(runId),
          filtro: db.sumFiltroByRun(runId),
        };
      } catch (err) {
        console.error('[costo] No se pudo contar lo pendiente del ciclo:', err.message);
      }
      console.log(formatCycleCostLine(closed, extra));
      const aviso = cacheWarning(extra.modelo);
      if (aviso) console.warn(aviso);
    }
    // La cuenta del modelo caída: qué quedó pendiente y qué hay que hacer, y
    // la alerta por mail a los operadores (una por incidente; no se espera:
    // si el envío falla o tarda, la corrida sigue igual).
    try {
      const filas = runId != null ? db.listRunSourcesOfRun(runId) : [];
      for (const linea of avisosCuentaCaida(filas)) console.warn(linea);
      if (runId != null) alertaModelo.despuesDeLaCorrida({ runId, filas }).catch(() => {});
    } catch (err) {
      console.error('[costo] No se pudo armar el aviso del modelo:', err.message);
    }
    // Costo real de las llamadas cuyo run terminó hace más de 10 minutos
    // (Apify asienta el cobro con demora): casi siempre las de ciclos
    // anteriores; las de este que terminaron recién quedan para el próximo.
    // Lecturas gratis de la API, nunca tira.
    const reconciled = await reconcileRealCosts();
    if (reconciled.updated > 0) {
      console.log(
        `[costo] costo real conciliado en ${reconciled.updated} llamada(s) anteriores: US$ ${reconciled.usdReal.toFixed(4)} ` +
          `(estimado US$ ${reconciled.usdEstimado.toFixed(4)})` +
          (reconciled.pending + reconciled.failed > 0 ? `; ${reconciled.pending + reconciled.failed} siguen pendientes` : '')
      );
    }
  }
}

/** Une listas de cuentas por plataforma ({ instagram: [...] }) para skipAccounts de refreshPostMetrics. */
function mergeSkipAccounts(...sources) {
  const merged = {};
  for (const source of sources) {
    for (const [plataforma, accounts] of Object.entries(source || {})) {
      merged[plataforma] = [...(merged[plataforma] || []), ...(accounts || [])];
    }
  }
  return merged;
}

// Las tres fases con Apify van envueltas en su contexto ('monitoreo',
// 'benchmark', 'refresco') para que cada llamada a Apify se registre con
// su ciclo y su fase (src/usageContext.js). Solo medición: la lógica de
// cada fase no cambia.
async function runCyclePhases(plataformas, runId, trigger, pasada = null) {
  // Fotos que quedaron pendientes en ciclos anteriores (la tanda se cortó o
  // la descarga falló por algo pasajero): se reintentan con el link ya
  // guardado, sin pedirle nada a Apify. Va primero: lo que falle en ESTE
  // ciclo se reintenta recién en el siguiente. Nunca tira.
  await postImageSync.retryPendingPostImages({ plataformas });

  const { checked, newPosts, scrapedAccounts, porPlataforma } = await runWithContext(
    { runId, phase: 'monitoreo' },
    () => runMonitoringCycle({ plataformas, trigger, pasada })
  );
  const newCount = (newPosts || []).length;

  try {
    await processPendingReclamos();
  } catch (err) {
    console.error('Error geocodificando reclamos pendientes:', err.message);
  }

  // Benchmark DESPUÉS de guardar los posteos nuevos: solo se recalculan las
  // cuentas que acaban de aparecer con un posteo (nunca calculadas, o con
  // el último cálculo de BENCHMARK_RECALC_DAYS o más), así ese posteo ya
  // sale con benchmark en este mismo ciclo. Cada módulo recorre solo las
  // plataformas (del subconjunto pedido) cuyo adapter tiene esa capability:
  // "Actualizar ahora" en una solapa sin benchmark no gasta nada acá.
  let recalculatedAccounts = {};
  try {
    ({ recalculatedAccounts } = await runWithContext({ runId, phase: 'benchmark' }, () => refreshStaleAccountStats({ plataformas })));
  } catch (err) {
    console.error('Error recalculando el benchmark de cuentas:', err.message);
  }

  // Refresco de métricas sin las cuentas que este ciclo ya consultó: las
  // trackeadas que scrapeó el monitoreo y las que acaba de pasar el
  // benchmark (computeAccountStats actualiza sus posteos con esa misma
  // pasada, no hay que pagarla dos veces).
  try {
    await runWithContext({ runId, phase: 'refresco' }, () =>
      refreshPostMetrics({ plataformas, skipAccounts: mergeSkipAccounts(scrapedAccounts, recalculatedAccounts) })
    );
  } catch (err) {
    console.error('Error refrescando métricas de posteos:', err.message);
  }

  lastRunAt = new Date().toISOString();

  // Lo que devuelve "Actualizar ahora" (POST /api/monitoring/run-now) sale
  // de acá: sin el detalle por fuente, que trae el motivo en código
  // (HTTP_502, SIGUE_EN_APIFY…). Lo que falló viaja ya en texto para una
  // persona por /api/monitoring/status (lastRun.fallidas).
  const paraAfuera = Object.fromEntries(
    Object.entries(porPlataforma || {}).map(([red, datos]) => {
      const { fuentes: _fuentes, ...resto } = datos || {};
      return [red, resto];
    })
  );
  return { checked, newCount, porPlataforma: paraAfuera };
}

function startScheduler() {
  const cronExpression = getCronExpression();
  const plataformas = cronPlatforms();

  cron.schedule(cronExpression, () => {
    runCycle({ ifBusy: 'skip', trigger: 'cron', plataformas }).catch((err) => {
      console.error('Error en el ciclo de monitoreo agendado:', err.message);
    });
  });

  // La PC suspendida con la app abierta: al despertar, la suspensión queda
  // anotada y, si se perdió algún horario, corre una de recuperación.
  despertar.iniciarVigia({ alDespertar: (suspension) => alDespertar(suspension, { plataformas }) });

  // Una vez por día, fuera de las horas de corrida: se borran las sesiones
  // revocadas o vencidas (src/auth/session.js). server.js también purga al
  // arrancar. Nunca tira.
  cron.schedule(SESSIONS_PURGE_CRON, () => {
    try {
      const borradas = require('./auth/session').purgeExpiredSessions();
      if (borradas > 0) console.log(`[auth] purga diaria: ${borradas} sesión/es vencidas o revocadas borradas`);
    } catch (err) {
      console.error('[auth] la purga diaria de sesiones falló:', err.message);
    }
  });

  const fuera = listPlatformIds().filter((id) => !plataformas.includes(id));
  console.log(
    `✅ Monitoreo automático agendado (cron: "${cronExpression}", plataformas: ${plataformas.join(', ')}` +
      (fuera.length > 0 ? `; ${fuera.join(', ')} fuera del ciclo automático, MONITOR_PLATFORMS para sumarla` : '') +
      ')'
  );

  // Corridas hondas (src/deepRun.js): cuándo es la próxima y de qué tipo, y
  // un aviso si alguna hora honda no es una hora del cron.
  const deep = deepRun.deepConfig();
  if (deep.enabled) {
    const sinCorrida = deepRun.horasFueraDelCron(deep, getRunHours(cronExpression));
    if (sinCorrida.length > 0) {
      console.warn(
        `[monitor] MONITOR_DEEP_HOURS: el cron no corre a las ${sinCorrida.join(', ')} h; ${sinCorrida.length === 1 ? 'esa hora no va' : 'esas horas no van'} a tener corrida honda.`
      );
    }
    try {
      const config = loadConfigAll();
      const searches = plataformas.flatMap((red) => (config[red] && Array.isArray(config[red].searches) ? config[red].searches : []));
      for (const aviso of deepRun.avisosDeSkip(deep, { cronHours: getRunHours(cronExpression), searches })) {
        console.warn(`[monitor] MONITOR_DEEP_SKIP: ${aviso}`);
      }
    } catch (err) {
      console.error('[monitor] No se pudo revisar la lista de búsquedas que no van en las hondas:', err.message);
    }
    try {
      console.log(`   Próxima corrida programada: ${describeNextRun()}`);
    } catch (err) {
      console.error('[ciclo] No se pudo calcular la próxima corrida:', err.message);
    }
  }
}

module.exports = {
  startScheduler,
  runCycle,
  getCronExpression,
  getLastRunAt,
  estimateRunsPerDay,
  getNextRunAt,
  getRunHours,
  getCurrentRunId,
  resumenDelCiclo,
  avisosCuentaCaida,
  alDespertar,
  decidirPasada,
  describeNextRun,
  heartbeatDue,
  cronPlatforms,
  DEFAULT_CRON_PLATFORMS,
};
