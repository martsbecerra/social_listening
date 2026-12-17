// ==========================================================================
// reclasificar-corrida.js — Clasifica de nuevo lo que una corrida guardó sin
// clasificar.
// --------------------------------------------------------------------------
// El 25/11/2026 la clave de OpenRouter venció y la corrida #61 guardó sus
// 1.183 publicaciones nuevas "sin clasificar" (la regla de nunca descartar en
// silencio); el 14/12/2026 la #75 guardó así 2.879, con la cuenta de
// Anthropic en su límite de gasto mensual. El backfill de siempre las
// completaría, pero no saca las que el modelo dice que no son relevantes:
// quedarían a la vista. Este script hace con cada una lo que habría hecho el
// ciclo (monitor.decidirPosteo):
//
//   - con el filtro previo encendido (FILTRO_BARATO=1, como en el ciclo;
//     --sin-filtro lo apaga acá), primero el filtro barato, con sus reglas:
//     lo que va directo al clasificador, el descarte (sale como no
//     relevante, con "filtro: <motivo>"), la auditoría de una parte de los
//     descartes y "falla = pasa";
//   - relevante: título, tono, tema y motivo, como los deja el ciclo (el
//     mismo camino: monitor.evaluateRelevance, con su término de búsqueda, la
//     línea AUTOR, la foto de respaldo y el tope de 2000);
//   - no relevante: sale de detected_posts (y sus fotos, si nadie más las
//     usa) y queda en search_seen como `descartado`, con el motivo, el costo
//     y la marca del filtro: no vuelve como nueva y Estadísticas la sigue
//     contando;
//   - de una cuenta excluida: sale como `excluido`, sin pasar por el modelo;
//   - con el tono puesto a mano (una persona lo eligió en el selector: estas
//     filas se guardaron sin tono): no pasa por el filtro y no se borra
//     aunque el modelo diga que no es relevante, queda como está y se
//     informa; si es relevante, se completa sin tocar ese tono;
//   - si el modelo falla, queda como estaba (y con 3 fallas seguidas, frena).
//
//   node scripts/reclasificar-corrida.js --corrida 61          SOLO INFORMA
//   node scripts/reclasificar-corrida.js --corrida 61 --si     clasifica (GASTA en el modelo)
//
// Sin --si no llama al modelo ni escribe nada: abre la base en solo lectura y
// no carga src/db.js. Con --si, antes de escribir: la app tiene que estar
// apagada (mira /health en [::1] y 127.0.0.1, por la forma de la respuesta:
// otra app en el 127.0.0.1:3000 no cuenta), la cuenta del modelo tiene que
// responder (una consulta gratis, ver claveAnda) y hace un backup nuevo y
// verificado de la base. Se puede cortar y volver a correr: solo toma lo que
// sigue sin clasificar.
// ==========================================================================

'use strict';

const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

// Ninguno abre la base: el corte de texto corto de la foto de respaldo, el
// filtro previo (sus reglas y su config), la regla del alcance y el modelo de
// cada proveedor.
const { textoCorto, MAX_POR_CICLO_DEFAULT } = require('../src/clasificadorFoto');
const filtroBarato = require('../src/filtroBarato');
const { resolveReachRule } = require('../src/reachRule');
const { getLlmProvider, getAnalysisModel } = require('../src/llm/providerConfig');

const PLATAFORMA = 'instagram';
const TOPE_DEFAULT_USD = 16;
const CONCURRENCIA_DEFAULT = 4;
const MAX_CONCURRENCIA = 8;
const FALLAS_SEGUIDAS_MAX = 3;
// Lo medido (diciembre 2026, Anthropic con la caché de las instrucciones,
// en llm_calls): una clasificación ≈ US$ 0,0034 (2.663 del ciclo a 0,00333 y
// 1.071 de una reclasificación a 0,00344); con la portada ≈ 0,0039 (la foto
// suma unos 0,0006); el filtro ≈ 0,00012 por publicación; de lo que revisó
// el filtro pasó al clasificador el 22 % (3.301 publicaciones): se estima
// con 25 %. Sin la caché (noviembre) una clasificación costaba 0,012 y el
// estimado daba casi cuatro veces lo real.
const USD_POR_CLASIFICACION = 0.0034;
const USD_FOTO_EXTRA = 0.0006;
const USD_SEGUNDA_LLAMADA = 0.004;
const PROPORCION_SEGUNDAS = 0.05;
const USD_FILTRO = 0.00012;
const FILTRO_PASA = 0.25;
// Lo que se reserva por cada llamada en vuelo para no pasar el tope: el peor
// caso de una clasificación (sin caché y con la salida larga), no el promedio.
const RESERVA_POR_LLAMADA = 0.03;
const FILTRO_APAGADO = Object.freeze({ habilitado: false, auditoriaPct: 0 });

const USO = `Uso:
  node scripts/reclasificar-corrida.js --corrida N            solo informa (no gasta ni escribe)
  node scripts/reclasificar-corrida.js --corrida N --si       clasifica y guarda (gasta en el modelo)

Opciones:
  --corrida N        la corrida (monitoring_runs.id) cuyas sin clasificar se reclasifican
  --si               ejecuta: llama al modelo y escribe en la base (hace un backup antes)
  --tope USD         frena antes de pasar este gasto del modelo (${TOPE_DEFAULT_USD})
  --concurrencia N   clasificaciones a la vez (${CONCURRENCIA_DEFAULT}; máximo ${MAX_CONCURRENCIA})
  --fotos N          tope de clasificaciones con foto (por defecto, CLASIFICADOR_FOTO_MAX por cada 200)
  --sin-filtro       no usa el filtro previo aunque FILTRO_BARATO=1: todo va al clasificador
  --ayuda            muestra esto`;

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv.slice(2) : [];
  const out = { si: false, help: false, corrida: null, tope: TOPE_DEFAULT_USD, concurrencia: CONCURRENCIA_DEFAULT, fotos: null, sinFiltro: false, error: null };
  const numero = (flag, valor, { entero = true, min = 1 } = {}) => {
    const n = Number(valor);
    if (valor === undefined || !Number.isFinite(n) || n < min || (entero && !Number.isInteger(n))) {
      out.error = `${flag} necesita un número${entero ? ' entero' : ''} mayor o igual que ${min}.`;
      return null;
    }
    return n;
  };
  for (let i = 0; i < args.length && !out.error; i += 1) {
    const a = args[i];
    if (a === '--si') out.si = true;
    else if (a === '--ayuda' || a === '-h' || a === '--help') out.help = true;
    else if (a === '--sin-filtro') out.sinFiltro = true;
    else if (a === '--corrida') out.corrida = numero(a, args[++i]);
    else if (a === '--tope') out.tope = numero(a, args[++i], { entero: false, min: 0.01 });
    else if (a === '--concurrencia') out.concurrencia = Math.min(MAX_CONCURRENCIA, numero(a, args[++i]) || CONCURRENCIA_DEFAULT);
    else if (a === '--fotos') out.fotos = numero(a, args[++i], { min: 0 });
    else out.error = `Opción desconocida: ${a}`;
  }
  if (!out.error && !out.help && out.corrida == null) out.error = 'Falta --corrida N.';
  return out;
}

/** El término de búsqueda del motivo ("Búsqueda: <término> (…)" o "… — sin clasificar"). */
function terminoDe(matchedReason) {
  const m = /^Búsqueda: (.+?)(?: \(| —|$)/.exec(String(matchedReason || ''));
  return m ? m[1] : null;
}

/**
 * Lo que va a pasar, de la base en solo lectura (no carga src/db.js).
 * @param {{ dbPath: string, corrida: number, fotos?: number|null,
 *   filtro?: { habilitado: boolean, auditoriaPct: number }, reachRule?: object|null }} opciones
 *   filtro: la config del filtro previo (filtroBarato.resolveFiltroConfig);
 *   reachRule: la del alcance (src/reachRule.js), para saber qué va directo.
 */
function planear({ dbPath, corrida, fotos, filtro = FILTRO_APAGADO, reachRule = null }) {
  const conFiltro = Boolean(filtro && filtro.habilitado && reachRule);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const run = db.prepare('SELECT id, started_at, finished_at FROM monitoring_runs WHERE id = ?').get(corrida);
    if (!run) throw new Error(`No existe la corrida #${corrida}.`);
    if (!run.finished_at) throw new Error(`La corrida #${corrida} no terminó: no hay ventana que reclasificar.`);
    const filas = db
      .prepare(`
        SELECT id, account, caption, sentiment, likes, comments, matched_reason AS matchedReason FROM detected_posts
        WHERE plataforma = ? AND ignored = 0 AND title IS NULL AND detected_at >= ? AND detected_at <= ?
          AND matched_reason LIKE '% — sin clasificar%'`)
      .all(PLATAFORMA, run.started_at, run.finished_at);
    let excluidas = new Set();
    try {
      excluidas = new Set(db.prepare('SELECT cuenta FROM cuentas_excluidas WHERE plataforma = ?').all(PLATAFORMA).map((r) => r.cuenta));
    } catch {
      excluidas = new Set(); // base anterior a la tabla
    }
    const porTermino = {};
    let cortas = 0;
    let tonoAMano = 0;
    let deExcluidas = 0;
    let aFiltro = 0;
    for (const f of filas) {
      const t = terminoDe(f.matchedReason) || '(sin término)';
      porTermino[t] = (porTermino[t] || 0) + 1;
      if (f.sentiment) tonoAMano += 1;
      if (excluidas.has(String(f.account || '').trim().replace(/^@+/, '').toLowerCase())) {
        deExcluidas += 1;
        continue;
      }
      if (textoCorto(f.caption)) cortas += 1;
      // Las de tono a mano no pasan por el filtro (no se pueden borrar).
      const post = { caption: f.caption || '', hashtagsText: '', likes: f.likes, comments: f.comments };
      if (conFiltro && !f.sentiment && !filtroBarato.vaDirecto(post, reachRule)) aFiltro += 1;
    }
    const aClasificar = filas.length - deExcluidas;
    const topeFotos = fotos != null ? fotos : MAX_POR_CICLO_DEFAULT * Math.max(1, Math.ceil(aClasificar / 200));
    const conFoto = Math.min(cortas, topeFotos);
    const costo = (clasificaciones) =>
      clasificaciones * USD_POR_CLASIFICACION + conFoto * USD_FOTO_EXTRA + Math.round(clasificaciones * PROPORCION_SEGUNDAS) * USD_SEGUNDA_LLAMADA;
    // Del filtro: las que pasan, más los descartes que se auditan, van al clasificador.
    const pasan = aFiltro * FILTRO_PASA;
    const auditadas = conFiltro ? (aFiltro - pasan) * (filtro.auditoriaPct / 100) : 0;
    const clasificaciones = aClasificar - aFiltro + pasan + auditadas;
    return {
      run,
      total: filas.length,
      aClasificar,
      deExcluidas,
      tonoAMano,
      cortas,
      conFoto,
      topeFotos,
      porTermino,
      filtro: { habilitado: conFiltro, auditoriaPct: conFiltro ? filtro.auditoriaPct : 0 },
      aFiltro,
      clasificaciones: Math.round(clasificaciones),
      estimado: aFiltro * USD_FILTRO + costo(clasificaciones),
      estimadoSinFiltro: costo(aClasificar),
    };
  } finally {
    db.close();
  }
}

const usd = (n) => `US$ ${Number(n).toFixed(2).replace('.', ',')}`;

function formatPlan(plan, { si, tope, sinFiltro = false }) {
  const f = plan.filtro || FILTRO_APAGADO;
  const lineas = [
    `Corrida #${plan.run.id} (${plan.run.started_at} → ${plan.run.finished_at}): ${plan.total} publicación/es sin clasificar.`,
    ...Object.entries(plan.porTermino)
      .sort((a, b) => b[1] - a[1])
      .map(([t, n]) => `  ${t}: ${n}`),
    `De cuentas excluidas (salen sin pasar por el modelo): ${plan.deExcluidas}`,
    `Con el tono puesto a mano (no se borran): ${plan.tonoAMano}`,
    `Con texto corto (van con la foto, hasta ${plan.topeFotos}): ${plan.cortas}`,
    f.habilitado
      ? `Filtro previo: encendido (se audita el ${f.auditoriaPct} % de sus descartes): ${plan.aFiltro} pasan por el filtro y ${plan.aClasificar - plan.aFiltro} van directo al clasificador; al clasificador, unas ${plan.clasificaciones}`
      : `Filtro previo: apagado${sinFiltro ? ' (--sin-filtro)' : ' (FILTRO_BARATO no está en 1)'}: todo va al clasificador`,
    `Al modelo: ${plan.aClasificar} · costo estimado ${usd(plan.estimado)}` +
      (f.habilitado && plan.aFiltro > 0 ? ` (sin el filtro, ${usd(plan.estimadoSinFiltro)})` : '') +
      ` (tope ${usd(tope)})`,
  ];
  if (!si && plan.total > 0) lineas.push('', `Para hacerlo: node scripts/reclasificar-corrida.js --corrida ${plan.run.id} --si`);
  return lineas.join('\n');
}

/** ¿Está corriendo la app? /health de ESTA app (forma { status, db, uptime }) en [::1] o en 127.0.0.1. */
async function appCorriendo(port = process.env.PORT || 3000) {
  for (const host of ['[::1]', '127.0.0.1']) {
    try {
      const r = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(2000) });
      const body = await r.json().catch(() => null);
      if (body && typeof body === 'object' && 'status' in body && 'db' in body && 'uptime' in body) return true;
    } catch {
      /* nada en ese host */
    }
  }
  return false;
}

/** El motivo de una respuesta de Anthropic que no fue 200, para una persona (nunca la clave). */
function motivoAnthropic(status, texto) {
  if (status === 401 || status === 403) return `Anthropic rechazó la clave (${status})`;
  if (/usage limits/i.test(texto)) {
    const fecha = /regain access on (\d{4}-\d{2}-\d{2})/i.exec(texto);
    return `la cuenta de Anthropic llegó a su límite de gasto${fecha ? `: vuelve el ${fecha[1]}, salvo que se suba el límite en la consola` : ''}`;
  }
  if (/credit balance/i.test(texto)) return 'la cuenta de Anthropic no tiene saldo';
  return `Anthropic respondió ${status}`;
}

/**
 * ¿Responde la cuenta del modelo? Una consulta gratis que falla igual que una
 * clasificación. Con OpenRouter, GET /key. Con Anthropic, contar los tokens
 * de un mensaje (POST /v1/messages/count_tokens, sin costo): con la clave
 * rechazada da 401, y sin saldo o con el límite de gasto de la cuenta, el
 * mismo 400 que una clasificación (comprobado el 16/12/2026; GET /v1/models
 * da 200 igual). Nunca muestra la clave.
 * @returns {Promise<{ ok: boolean, motivo?: string }>}
 */
async function claveAnda({ fetchFn = fetch, env = process.env } = {}) {
  let proveedor;
  try {
    proveedor = getLlmProvider();
  } catch (err) {
    return { ok: false, motivo: err.message };
  }
  if (proveedor === 'openrouter') {
    const clave = String(env.OPENROUTER_API_KEY || '').trim();
    if (!clave) return { ok: false, motivo: 'falta la clave de OpenRouter' };
    const base = String(env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    try {
      const r = await fetchFn(`${base}/key`, { headers: { Authorization: `Bearer ${clave}` }, signal: AbortSignal.timeout(15000) });
      return r.ok ? { ok: true } : { ok: false, motivo: `OpenRouter respondió ${r.status}` };
    } catch {
      return { ok: false, motivo: 'no se pudo consultar OpenRouter' };
    }
  }
  if (proveedor !== 'anthropic') return { ok: true, motivo: `${proveedor}: no se mira` };
  const clave = String(env.ANTHROPIC_API_KEY || '').trim();
  if (!clave) return { ok: false, motivo: 'falta la clave de Anthropic' };
  const base = String(env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/+$/, '');
  try {
    const r = await fetchFn(`${base}/v1/messages/count_tokens`, {
      method: 'POST',
      headers: { 'x-api-key': clave, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: getAnalysisModel('anthropic'), messages: [{ role: 'user', content: 'hola' }] }),
      signal: AbortSignal.timeout(15000),
    });
    if (r.ok) return { ok: true };
    const texto = await r.text().catch(() => '');
    return { ok: false, motivo: motivoAnthropic(r.status, texto) };
  } catch {
    return { ok: false, motivo: 'no se pudo consultar Anthropic' };
  }
}

/** Backup nuevo de la base con verificación (integridad y mismas filas). Tira si algo no cierra. */
async function backupVerificado(dbPath, { corrida, backupDir = path.join(path.dirname(dbPath), 'backups'), ahora = new Date() } = {}) {
  const { backup } = require('node:sqlite');
  fs.mkdirSync(backupDir, { recursive: true });
  const sello = new Date(ahora).toISOString().replace(/[:.]/g, '-');
  // Nunca se pisa uno anterior: con el mismo sello, un sufijo.
  let destino = path.join(backupDir, `monitoring-${sello}-antes-de-reclasificar-${corrida}.db`);
  for (let i = 2; fs.existsSync(destino); i += 1) destino = path.join(backupDir, `monitoring-${sello}-${i}-antes-de-reclasificar-${corrida}.db`);
  const src = new DatabaseSync(dbPath, { readOnly: true });
  try {
    await backup(src, destino);
    const copia = new DatabaseSync(destino, { readOnly: true });
    try {
      const integridad = Object.values(copia.prepare('PRAGMA integrity_check').get())[0];
      if (integridad !== 'ok') throw new Error(`El backup no pasó integrity_check (${integridad}).`);
      for (const t of ['detected_posts', 'search_seen', 'monitoring_runs']) {
        const a = src.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
        const b = copia.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
        if (a !== b) throw new Error(`El backup no tiene las mismas filas en ${t} (${a} contra ${b}).`);
      }
    } finally {
      copia.close();
    }
  } finally {
    src.close();
  }
  return destino;
}

/**
 * La reclasificación. GASTA EN EL MODELO. Carga src/ (abre la base en
 * escritura): MONITORING_DB_PATH ya tiene que apuntar a la base.
 * @returns {Promise<object>} el resumen.
 */
async function reclasificar({ corrida, tope, concurrencia, fotos, sinFiltro = false, out = console.log }) {
  const db = require('../src/db');
  const monitor = require('../src/monitor');
  const postImages = require('../src/postImages');
  const clasificadorFoto = require('../src/clasificadorFoto');
  const { getPlatform } = require('../src/platforms');
  const { runWithContext } = require('../src/usageContext');
  const platform = getPlatform(PLATAFORMA);

  // La ventana de la corrida, de monitoring_runs.
  const raw = new DatabaseSync(process.env.MONITORING_DB_PATH, { readOnly: true });
  const ventana = raw.prepare('SELECT started_at, finished_at FROM monitoring_runs WHERE id = ?').get(corrida);
  raw.close();
  const filas = db.listSinClasificarDeCorrida({ plataforma: PLATAFORMA, desdeIso: ventana.started_at, hastaIso: ventana.finished_at });
  const excluidas = db.mapCuentasExcluidas(PLATAFORMA);
  const keywords = (monitor.loadConfig(PLATAFORMA).keywords || []).map((k) => (k.startsWith('#') ? k.slice(1) : k));
  const presupuestoFoto = clasificadorFoto.crearPresupuestoFoto(
    fotos != null ? fotos : clasificadorFoto.resolveFotoConfig().maxPorCiclo * Math.max(1, Math.ceil(filas.length / 200))
  );
  // El filtro de toda la reclasificación (lleva la cuenta y se apaga solo con
  // fallas seguidas, como en el ciclo) y uno apagado para las de tono a mano.
  const configFiltro = sinFiltro ? FILTRO_APAGADO : filtroBarato.resolveFiltroConfig();
  const filtro = filtroBarato.crearFiltro({ config: configFiltro, reachRule: configFiltro.habilitado ? resolveReachRule() : null });
  const sinFiltroParaTono = filtroBarato.crearFiltro({ config: FILTRO_APAGADO, reachRule: null });
  // Sin la línea de cada descarte (pueden ser miles); un rescate sí se ve.
  const logFiltro = { log: () => {}, warn: (...a) => console.warn(...a) };

  const r = {
    total: filas.length,
    relevantes: 0,
    descartadas: 0,
    descartadasPorFiltro: 0,
    rescatadas: 0,
    excluidas: 0,
    tonoAManoConservadas: [],
    fallidas: 0,
    sinProcesar: 0,
    usd: 0,
    conFoto: 0,
    frenado: null,
    filtro: configFiltro.habilitado ? filtro.cuenta : null,
  };
  let enVuelo = 0;
  let fallasSeguidas = 0;
  let siguiente = 0;
  let hechas = 0;

  const borrarFotos = (id) => {
    const paths = postImages.imagePaths(PLATAFORMA, String(id));
    if (!paths) return;
    for (const f of [paths.thumb, paths.full]) fs.rmSync(f, { force: true });
  };

  const procesar = async (f) => {
    const cuenta = String(f.account || '').trim().replace(/^@+/, '').toLowerCase();
    const termino = terminoDe(f.matchedReason);
    const tonoAMano = Boolean(f.sentiment);
    const motivoExcluida = excluidas.get(cuenta);
    if (motivoExcluida) {
      if (tonoAMano) {
        r.tonoAManoConservadas.push({ id: f.id, cuenta: f.account, motivo: `cuenta excluida: ${motivoExcluida}` });
        return;
      }
      const { fotoLibre } = db.descartarPosteoGuardado({ id: f.id, plataforma: PLATAFORMA, url: f.url, term: termino, outcome: 'excluido', motivo: `Cuenta excluida: ${motivoExcluida}`, runId: corrida, postedAt: f.postedAt });
      if (fotoLibre) borrarFotos(fotoLibre);
      r.excluidas += 1;
      return;
    }
    let gasto = 0;
    const post = {
      id: f.id,
      account: f.account,
      url: f.url,
      caption: f.caption || '',
      hashtagsText: '',
      sourceType: 'search',
      sourceQuery: termino,
      imageUrl: f.imageSourceUrl || null,
      likes: f.likes,
      comments: f.comments,
    };
    const { evaluation: ev, filtro: marca } = await runWithContext({ phase: 'reclasificacion' }, () =>
      monitor.decidirPosteo(post, keywords, {
        filtro: tonoAMano ? sinFiltroParaTono : filtro,
        platform,
        presupuestoFoto,
        onUsage: (u) => (gasto += Number(u && u.costUsd) || 0),
        faseClasificacion: 'reclasificacion',
        log: logFiltro,
      })
    );
    r.usd += gasto;
    if (ev.unclassified) {
      r.fallidas += 1;
      fallasSeguidas += 1;
      if (fallasSeguidas >= FALLAS_SEGUIDAS_MAX && !r.frenado) r.frenado = `${FALLAS_SEGUIDAS_MAX} fallas seguidas del modelo`;
      return;
    }
    fallasSeguidas = 0;
    if (ev.conFoto) r.conFoto += 1;
    const motivoSeen = ev.conFoto ? `${ev.motivo || 'sin motivo'} · con foto` : ev.motivo || null;
    if (ev.relevant) {
      db.updateClassification(f.id, { title: ev.title, sentiment: tonoAMano ? f.sentiment : ev.sentiment, tema: ev.tema, matchedReason: ev.matchedReason });
      db.markSearchSeen({ postId: f.id, plataforma: PLATAFORMA, url: f.url, term: termino, outcome: 'guardado', postedAt: f.postedAt, motivo: motivoSeen, llmUsd: gasto, runId: corrida, filtro: marca });
      r.relevantes += 1;
      if (marca === filtroBarato.MARCAS.RESCATADO) r.rescatadas += 1;
      return;
    }
    if (tonoAMano) {
      r.tonoAManoConservadas.push({ id: f.id, cuenta: f.account, motivo: `el modelo dice que no es relevante: ${ev.motivo || 'sin motivo'}` });
      return;
    }
    const { fotoLibre } = db.descartarPosteoGuardado({ id: f.id, plataforma: PLATAFORMA, url: f.url, term: termino, outcome: 'descartado', motivo: motivoSeen, llmUsd: gasto, runId: corrida, postedAt: f.postedAt, filtro: marca });
    if (fotoLibre) borrarFotos(fotoLibre);
    r.descartadas += 1;
    if (marca === filtroBarato.MARCAS.DESCARTO) r.descartadasPorFiltro += 1;
  };

  // Un pool de `concurrencia`: no se lanza una más si el gasto más lo
  // reservado para las que están en vuelo pasaría el tope, ni después de
  // frenar.
  await new Promise((resolve) => {
    const lanzar = () => {
      while (enVuelo < concurrencia && siguiente < filas.length && !r.frenado) {
        if (r.usd + (enVuelo + 1) * RESERVA_POR_LLAMADA > tope) {
          r.frenado = r.frenado || `tope de ${usd(tope)}`;
          break;
        }
        const f = filas[siguiente++];
        enVuelo += 1;
        procesar(f)
          .catch((err) => {
            r.fallidas += 1;
            console.error(`[reclasificar] ${f.id}: ${err.message}`);
          })
          .finally(() => {
            enVuelo -= 1;
            hechas += 1;
            if (hechas % 50 === 0) out(`[reclasificar] ${hechas} de ${filas.length} · ${usd(r.usd)}`);
            lanzar();
          });
      }
      if (enVuelo === 0 && (siguiente >= filas.length || r.frenado)) resolve();
    };
    lanzar();
  });
  r.sinProcesar = filas.length - siguiente;
  return r;
}

function formatResumen(r) {
  const lineas = [
    '',
    `Listo: ${r.total} publicación/es.`,
    `  relevantes (clasificadas): ${r.relevantes}${r.rescatadas ? ` (${r.rescatadas} rescatadas por la auditoría del filtro)` : ''}`,
    `  no relevantes (salieron, descartadas en search_seen): ${r.descartadas}${r.descartadasPorFiltro ? ` (${r.descartadasPorFiltro} por el filtro previo)` : ''}`,
    `  de cuentas excluidas (salieron sin modelo): ${r.excluidas}`,
    `  con el tono a mano (quedaron como estaban): ${r.tonoAManoConservadas.length}`,
    `  fallidas (quedaron sin clasificar): ${r.fallidas}`,
    `  sin procesar: ${r.sinProcesar}`,
    `  con la foto de respaldo: ${r.conFoto}`,
  ];
  const cuentaFiltro = r.filtro ? filtroBarato.describeCuenta(r.filtro) : null;
  if (cuentaFiltro) lineas.push(`  filtro previo: ${cuentaFiltro}`);
  lineas.push(`  costo del modelo: ${usd(r.usd)}`);
  if (r.frenado) lineas.push(`Frenó: ${r.frenado}. Lo que quedó se puede retomar corriéndolo de nuevo.`);
  for (const c of r.tonoAManoConservadas) lineas.push(`  · tono a mano, no se borró: ${c.id} @${c.cuenta} (${c.motivo})`);
  return lineas.join('\n');
}

/**
 * @param {object} [deps] para los tests: out, appCorriendo, claveAnda,
 *   backup (backupVerificado), loadEnv.
 * @returns {Promise<number>} código de salida.
 */
async function main(
  argv = process.argv,
  { out = console.log, appCorriendo: estaCorriendo = appCorriendo, claveAnda: probarClave = claveAnda, backup = backupVerificado, loadEnv = () => require('dotenv').config() } = {}
) {
  const args = parseArgs(argv);
  if (args.help) {
    out(USO);
    return 0;
  }
  if (args.error) {
    out(`${args.error}\n\n${USO}`);
    return 1;
  }
  loadEnv();
  const dbPath = process.env.MONITORING_DB_PATH || path.join(__dirname, '..', 'data', 'monitoring.db');
  process.env.MONITORING_DB_PATH = dbPath;

  // El filtro previo como en el ciclo (FILTRO_BARATO), salvo --sin-filtro.
  let configFiltro = FILTRO_APAGADO;
  let reachRule = null;
  if (!args.sinFiltro) {
    try {
      configFiltro = filtroBarato.resolveFiltroConfig();
      if (configFiltro.habilitado) reachRule = resolveReachRule();
    } catch (err) {
      out(`La configuración del filtro previo o del alcance está mal escrita (${err.message}): no se hizo nada.`);
      return 1;
    }
  }

  let plan;
  try {
    plan = planear({ dbPath, corrida: args.corrida, fotos: args.fotos, filtro: configFiltro, reachRule });
  } catch (err) {
    out(err.message);
    return 1;
  }
  out(formatPlan(plan, { si: args.si, tope: args.tope, sinFiltro: args.sinFiltro }));
  if (!args.si || plan.total === 0) return 0;

  if (await estaCorriendo()) {
    out('\nLa app está corriendo (su /health responde). Apagala antes de reclasificar: no se hizo nada.');
    return 1;
  }
  const clave = await probarClave();
  if (!clave.ok) {
    out(`\nLa clave del modelo no anda (${clave.motivo}): no se hizo nada.`);
    return 1;
  }
  let destino;
  try {
    destino = await backup(dbPath, { corrida: args.corrida });
  } catch (err) {
    out(`\nNo se pudo hacer el backup (${err.message}): no se hizo nada.`);
    return 1;
  }
  out(`\nBackup verificado: ${destino}\n`);
  const r = await reclasificar({ corrida: args.corrida, tope: args.tope, concurrencia: args.concurrencia, fotos: args.fotos, sinFiltro: args.sinFiltro, out });
  out(formatResumen(r));
  return r.frenado && r.frenado.includes('fallas') ? 1 : 0;
}

if (require.main === module) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error('Error inesperado en la reclasificación:', err);
      process.exitCode = 1;
    }
  );
}

module.exports = {
  parseArgs,
  terminoDe,
  planear,
  formatPlan,
  appCorriendo,
  claveAnda,
  motivoAnthropic,
  backupVerificado,
  reclasificar,
  formatResumen,
  main,
  TOPE_DEFAULT_USD,
  FALLAS_SEGUIDAS_MAX,
};
