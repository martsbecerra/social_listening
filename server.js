// ==========================================================================
// server.js
// --------------------------------------------------------------------------
// Punto de entrada de la aplicación. Levanta un servidor web con Express que:
//   1) Sirve la página web (public/index.html).
//   2) Expone el análisis de publicación: el de Instagram (Apify + el
//      modelo) corre en el servidor (src/analysisRoutes.js,
//      src/analysisJob.js); el de X (Grok), /api/x/analyze.
// ==========================================================================

// dotenv carga las variables del archivo .env a process.env (APIFY_API_TOKEN, etc.)
require('dotenv').config();

// IG_ACTOR (apidojo | apify, ver src/platforms/igActor.js), REFRESH_MODE
// (url | perfil, ver src/refreshMode.js), BENCHMARK_MODE (details | posteos,
// ver src/benchmarkMode.js) y los números del alcance (REACH_*, ver
// src/reachRule.js) se validan ANTES de cargar el resto:
// src/platforms/instagram.js, src/metricsRefresh.js y src/accountStats.js
// tiran al cargar si el valor no es válido, y el arranque tiene que abortar
// con un mensaje claro en vez de un stack trace. abortarArranque está más
// abajo (función hoisted). Los topes de la sesión (SESSION_IDLE_MIN,
// SESSION_MAX_HOURS, src/auth/sessionConfig.js), BACKFILL_MAX
// (src/backfillConfig.js), los límites de pedidos (RATE_LIMIT_*,
// src/rateLimits.js), la foto de respaldo del clasificador
// (CLASIFICAR_CON_FOTO, CLASIFICADOR_FOTO_MAX, src/clasificadorFoto.js) y el
// filtro previo (FILTRO_BARATO, FILTRO_AUDITORIA_PCT, src/filtroBarato.js),
// igual.
const { resolveIgActor } = require('./src/platforms/igActor');
const { resolveRefreshMode } = require('./src/refreshMode');
const { resolveBenchmarkMode, describeBenchmarkMode } = require('./src/benchmarkMode');
const { resolveReachRule, describeReachRule } = require('./src/reachRule');
const { resolveSearchWait, describeSearchWait } = require('./src/searchWait');
const { resolveTopeConfig, describeTopeConfig } = require('./src/busquedaTope');
const { resolveDeepConfig, describeDeepConfig } = require('./src/deepRun');
const { resolveSessionConfig, describeSessionConfig } = require('./src/auth/sessionConfig');
const { resolveBackfillMax } = require('./src/backfillConfig');
const { resolvePendientesMax } = require('./src/pendientesConfig');
const { leerEnergia, describeEnergia } = require('./src/energia');
const { resolveRateLimitConfig, describeRateLimitConfig } = require('./src/rateLimits');
const { resolveFotoConfig, describeFotoConfig } = require('./src/clasificadorFoto');
const { resolveCacheConfig, describeCacheConfig } = require('./src/llm/cache');
const { resolveFiltroConfig, describeFiltroConfig } = require('./src/filtroBarato');
try {
  resolveIgActor();
  resolveRefreshMode();
  resolveBenchmarkMode();
  resolveSearchWait();
  resolveTopeConfig();
  resolveDeepConfig();
  resolveReachRule();
  resolveSessionConfig();
  resolveBackfillMax();
  resolvePendientesMax();
  resolveRateLimitConfig();
  resolveFotoConfig();
  resolveFiltroConfig();
  resolveCacheConfig();
} catch (err) {
  abortarArranque([err.message]);
}

const express = require('express');
const path = require('path');

const { resolveCommentsLimit } = require('./src/apify');
const apifyCost = require('./src/apifyCost');
const { resolveMaxCommentsLimit } = require('./src/commentSample');
const { BATCH_SIZE } = require('./src/analyzeComments');
const { confirmarDesde } = require('./src/analysisCost');
const { resolveXMaxItems } = require('./src/x/sample');
const analysisRoutes = require('./src/analysisRoutes');
const figurasRoutes = require('./src/figurasRoutes');
const reclamosRoutes = require('./src/reclamosRoutes');
const exclusionesRoutes = require('./src/exclusionesRoutes');
const { checkAnalyzeUrl } = require('./src/platforms/urlPlatform');
const { fetchXThread, getModel: getXaiModel, getFetchBackend } = require('./src/x/grokFetch');
const { analyzeXThread } = require('./src/x/analyze');
const { seedXInfluencersIfEmpty } = require('./src/x/influencers');
const {
  getLlmProvider,
  requiredLlmEnvKeys,
  getProviderLabel,
  getAnalysisModel,
  getFilterModel,
  warnObsoleteModelVars,
} = require('./src/llm/providerConfig');
const db = require('./src/db');
const monitor = require('./src/monitor');
const { listPlatformIds, getPlatform } = require('./src/platforms');
const {
  startScheduler,
  runCycle,
  getCronExpression,
  getLastRunAt,
  estimateRunsPerDay,
  getNextRunAt,
  getRunHours,
  getCurrentRunId,
  cronPlatforms,
} = require('./src/scheduler');
const monitoringProgress = require('./src/monitoringProgress');
const { startKeepAwake, stopKeepAwake } = require('./src/keepAwake');
const { processPendingReclamos, processPendingReclamosInBackground, reintentarSinCoordenadas } = require('./src/geoWorker');
const geoReproceso = require('./src/geo/reproceso');
const accountStats = require('./src/accountStats');
const postImageRoutes = require('./src/postImageRoutes');
const { buildLastRun, estadoDeLaEscucha } = require('./src/lastRun');
const statsRoutes = require('./src/statsRoutes');
const publicResumen = require('./src/publicResumen');
const inicioRoutes = require('./src/inicioRoutes');
const { CATEGORIAS_RECLAMO, isValidEstado } = require('./src/categoriaReclamo');
const { CATEGORIAS: TEMAS_POSTEO, CATEGORIA_FALLBACK } = require('./src/categoriasConfig');
const authRoutes = require('./src/auth/authRoutes');
const { purgeExpiredSessions } = require('./src/auth/session');
const { createAuthGate } = require('./src/auth/gate');
const { securityHeaders, errorHandler, installProcessHandlers, trustProxySetting, noStoreApi } = require('./src/httpSecurity');
const rateLimits = require('./src/rateLimits');
const { rutaAsync } = require('./src/asyncRoute');
const healthRoutes = require('./src/healthRoutes');

// Una promesa rechazada o una excepción sin manejar: log y exit(1), y quien
// supervisa el proceso (Railway, scripts/iniciar-con-reinicio.bat) lo
// levanta de nuevo. Node 22 ya terminaba en los dos casos; ahora queda el log.
installProcessHandlers();

const app = express();
// Sin el encabezado "X-Powered-By: Express": no anunciar qué corre atrás.
app.disable('x-powered-by');

// Detrás de un proxy (Railway): un salto, así req.ip es la del cliente y no
// la del proxy (los límites por IP dependen de eso). Ver trustProxySetting.
const trustProxy = trustProxySetting();
if (trustProxy) app.set('trust proxy', trustProxy);

// Headers de seguridad (helmet, CSP, HSTS con https): lo primero, antes del
// gate, así también los llevan los 401 y las redirecciones al login. Ver
// src/httpSecurity.js.
app.use(securityHeaders());

// Cache-Control: no-store en todo /api (también en los 401, 403 y 429). Las
// fotos, las comunas y el resumen público ponen su propia caché y la pisan.
// Ver noStoreApi en src/httpSecurity.js.
app.use(noStoreApi);

// GET /health: el chequeo de Railway. Público, sin datos ({ status, db,
// uptime }), 503 si la base no responde. Antes del límite de pedidos y del
// gate: sin sesión y sin límite. Ver src/healthRoutes.js.
healthRoutes.register(app);

// Límite de pedidos rechazados (401 y 403 de /api), por IP y ANTES del gate:
// una ráfaga de pedidos sin sesión tiene tope. Con una sesión válida no
// frena. Va antes de leer el cuerpo. Ver src/rateLimits.js.
app.use(rateLimits.limites().rechazados);

// La app solo recibe JSON: sin express.urlencoded, un formulario de otro
// sitio no puede mandarle nada que llegue al cuerpo de una ruta (y el login,
// public/js/loginVerify.js, manda el token en JSON). Hasta 100 kb (el
// default de Express, escrito): el cuerpo más grande que manda la app es la
// lista de temas de un análisis anterior a la fase F, como mucho 8 temas de
// 120 + 1000 caracteres (unos 9 KB); todos los demás, menos de 1 KB. Uno más
// grande es un 413 con "Pedido inválido." (errorHandler).
app.use(express.json({ limit: '100kb' }));

// El gate va ANTES de los estáticos: si no, dashboard.html se sirve sin cookie.
app.use(createAuthGate());
// Los límites de /api: después del gate (la clave es el correo de la
// sesión), antes de los estáticos y las rutas. Ver src/rateLimits.js.
rateLimits.registrarLimites(app);
app.use(express.static(path.join(__dirname, 'public')));

// --------------------------------------------------------------------------
// Chequeo inicial. Antes era un console.warn y el server levantaba igual: la
// falta de una clave se descubría a mitad de un análisis, o peor, como un
// monitoreo que corría y no encontraba nada. Ahora aborta el arranque: si no
// están las credenciales, la app no puede hacer su trabajo y conviene saberlo
// en el segundo 0.
// --------------------------------------------------------------------------
function checkEnv() {
  let claimsLlm;
  try {
    claimsLlm = requiredLlmEnvKeys();
  } catch (err) {
    // LLM_PROVIDER con un valor que no entendemos (ver providerConfig.js).
    abortarArranque([err.message]);
    return;
  }

  const faltantes = [];
  if (!process.env.APIFY_API_TOKEN) faltantes.push('APIFY_API_TOKEN');
  for (const key of claimsLlm) {
    if (!process.env[key]) faltantes.push(key);
  }
  // SESSION_SECRET ya no hace falta: la sesión es un id al azar guardado
  // (hasheado) en SQLite, no una cookie firmada (src/auth/session.js).
  if (!process.env.APP_BASE_URL) faltantes.push('APP_BASE_URL');
  if (!process.env.SMTP_HOST) faltantes.push('SMTP_HOST');
  if (!process.env.SMTP_USER) faltantes.push('SMTP_USER');
  if (!process.env.SMTP_PASS) faltantes.push('SMTP_PASS');

  if (faltantes.length > 0) {
    const provider = getLlmProvider();
    abortarArranque([
      `Faltan estas variables en el archivo .env: ${faltantes.join(', ')}`,
      `LLM_PROVIDER está en "${provider}", que necesita: ${claimsLlm.join(', ')}.`,
      'Copiá ".env.example" como ".env" y completá tus claves.',
    ]);
  }
}

function abortarArranque(lineas) {
  console.error(`\n❌ No se puede arrancar:\n${lineas.map((l) => `    ${l}`).join('\n')}\n`);
  process.exit(1);
}

// La validación del link de cada análisis (¿es una publicación de ESA red?)
// vive en src/platforms/urlPlatform.js (checkAnalyzeUrl) y corre antes de
// pedirle nada a Apify o a Grok.

// --------------------------------------------------------------------------
// Auth: allowlist + magic link + sesión (src/auth/authRoutes.js: magic-link,
// verify, me y logout).
// --------------------------------------------------------------------------
authRoutes.register(app);

// --------------------------------------------------------------------------
// Análisis de publicación de Instagram: POST /api/analyze responde el id
// (202) y el trabajo sigue en el servidor; el progreso, los recientes, el
// análisis guardado (con sus métricas, el informe y los CSV), sus temas y su
// foto, en src/analysisRoutes.js. La lista de figuras públicas, en
// src/figurasRoutes.js.
// --------------------------------------------------------------------------
analysisRoutes.register(app);
figurasRoutes.register(app);
reclamosRoutes.register(app);

function logXTask(phase, detail = {}) {
  const payload = Object.keys(detail).length ? ` ${JSON.stringify(detail)}` : '';
  console.log(`[analyze-x] ${phase}${payload}`);
}

app.post('/api/x/analyze', rutaAsync(async (req, res) => {
  const { url } = req.body || {};
  const startedAt = Date.now();

  // Esta sección solo analiza publicaciones de X (un link de Instagram u
  // otra red se rechaza acá, sin llamar a Grok).
  const guard = checkAnalyzeUrl(url, 'x');
  if (!guard.ok) {
    logXTask('validación fallida', { url: url || null, motivo: guard.motivo });
    return res.status(400).json({ error: guard.error });
  }

  logXTask('inicio', { url });

  try {
    logXTask('extracción Grok iniciada');
    const fetchStartedAt = Date.now();
    const { post, items, usage: grokUsage, threadComplete } = await fetchXThread(url);
    logXTask('extracción Grok completada', {
      ms: Date.now() - fetchStartedAt,
      items: items?.length ?? 0,
      cuenta: post?.authorHandle ?? post?.username ?? null,
      threadComplete: threadComplete !== false,
      grokTokens: grokUsage ?? null,
    });

    const influencerMap = db.getXInfluencerMap();
    logXTask('análisis Grok iniciado', {
      modelo: getXaiModel(),
      items: items.length,
      padron: influencerMap.size,
    });
    const analysisStartedAt = Date.now();
    const { report, csv, meta: analysisMeta, temas, reportParts } = await analyzeXThread({
      url,
      post,
      items,
      influencerMap,
    });
    logXTask('análisis Grok completado', {
      ms: Date.now() - analysisStartedAt,
      itemsAnalizados: analysisMeta?.sampleSize ?? items.length,
      itemsHilo: analysisMeta?.totalComments ?? 1 + items.length,
      muestraParcial: Boolean(
        analysisMeta?.sampleSize != null &&
        analysisMeta?.totalComments != null &&
        analysisMeta.sampleSize < analysisMeta.totalComments
      ) || threadComplete === false,
      tokens: analysisMeta?.tokenUsage ?? null,
      costUsd: analysisMeta?.tokenUsage?.costUsd ?? null,
      costSource: analysisMeta?.tokenUsage?.costSource ?? null,
      llmIntentos: analysisMeta?.llmAttempts ?? null,
    });

    logXTask('respuesta OK', { msTotal: Date.now() - startedAt });

    res.json({
      report,
      csv,
      temas: temas || [],
      reportParts: reportParts || { beforeTemas: report, afterTemas: '' },
      meta: {
        comentariosExtraidos: 1 + items.length,
        comentariosAnalizados: analysisMeta?.sampleSize ?? 1 + items.length,
        comentariosUnicos: analysisMeta?.totalComments ?? 1 + items.length,
        muestraParcial: Boolean(
          analysisMeta?.sampleSize != null &&
          analysisMeta?.totalComments != null &&
          analysisMeta.sampleSize < analysisMeta.totalComments
        ) || threadComplete === false,
      },
    });

    processPendingReclamosInBackground();
    return;
  } catch (err) {
    logXTask('error', {
      msTotal: Date.now() - startedAt,
      message: err.message,
      fase: err.userMessage ? 'servicio externo' : 'interno',
    });
    console.error('Error en /api/x/analyze:', err);
    const status = err.statusCode === 422 ? 422 : 502;
    return res.status(status).json({
      error: err.userMessage || 'Ocurrió un error al procesar la publicación. Intentá de nuevo en unos minutos.',
    });
  }
}));

// --------------------------------------------------------------------------
// Monitoreo automático: config, tabla de posteos detectados, disparo manual.
// --------------------------------------------------------------------------
// Todos los endpoints de monitoreo reciben `plataforma` (query en GET/DELETE,
// body en POST). Sin ella NO hay default a instagram: el middleware de abajo
// responde 400 antes del handler (el frontend la manda en toda llamada, ver
// withPlataforma en public/js/monitoring.js). Un id que no esté en el
// registro de src/platforms/ tampoco cae en silencio a instagram: 400.
// Las rutas que no filtran por plataforma la aceptan pero no la exigen.
function monitoringPlataforma(req) {
  return String(req.query?.plataforma || req.body?.plataforma || '').trim();
}
const RUTAS_MONITORING_SIN_PLATAFORMA = new Set(['/status', '/progress', '/counts', '/costs']);

app.use('/api/monitoring', (req, res, next) => {
  const plataforma = monitoringPlataforma(req);
  if (!plataforma) {
    if (RUTAS_MONITORING_SIN_PLATAFORMA.has(req.path)) return next();
    return res.status(400).json({ error: 'Falta el parámetro plataforma (instagram | x).' });
  }
  const soportadas = listPlatformIds();
  if (!soportadas.includes(plataforma)) {
    return res.status(400).json({
      error: `Plataforma desconocida: "${plataforma}". Soportadas: ${soportadas.join(', ')}.`,
    });
  }
  next();
});

app.get('/api/monitoring/posts', (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1);
  // El límite subió de 100 a 5000: la tabla ahora pagina/filtra/ordena del
  // lado del cliente (Tabulator), así que el frontend pide todo de una vez.
  const pageSize = Math.min(5000, Math.max(1, Number(req.query.pageSize) || 20));
  const plataforma = monitoringPlataforma(req);
  const { posts, total } = db.listDetectedPosts({ page, pageSize, plataforma });

  // Benchmark (mediana propia de la cuenta) para el panel desplegable de
  // cada fila, solo en plataformas cuyo adapter lo soporta; en las demás va
  // null y el frontend no lo dibuja. Un solo listAllAccountStats() para todo
  // el request, no una query por posteo.
  const { capabilities } = getPlatform(plataforma);
  const hasBenchmark = Boolean(capabilities && capabilities.benchmark);
  const statsMap = hasBenchmark ? accountStats.buildAccountStatsMap() : null;
  // Cada posteo sale con `image` (direcciones de la miniatura y de la imagen
  // grande, si hay copias guardadas) y sin las columnas crudas image_*: el
  // link original de Instagram no va al navegador (src/postImageRoutes.js).
  const postsWithBenchmark = posts.map((post) => ({
    ...postImageRoutes.withImage(post, plataforma),
    benchmark: hasBenchmark
      ? accountStats.classifyPostAgainstBenchmark({
          account: post.account,
          plataforma,
          postType: post.post_type,
          likes: post.likes,
          comments: post.comments,
          statsMap,
        })
      : null,
  }));

  res.json({ posts: postsWithBenchmark, total, page, pageSize });
});

// Foto de un posteo (miniatura o imagen grande), detrás del login como todo
// /api/ y con la plataforma ya validada por el middleware de arriba:
// GET /api/monitoring/posts/:id/image?plataforma=instagram&size=thumb|full
postImageRoutes.register(app);

// Estadísticas: todos los bloques del período en una sola respuesta, con la
// plataforma ya validada por el middleware de arriba:
// GET /api/monitoring/stats?plataforma=instagram&desde=AAAA-MM-DD&hasta=AAAA-MM-DD
// Las frases de la nube de palabras son las palabras clave y búsquedas de la
// plataforma; el alcance, solo donde el adapter tiene benchmark.
statsRoutes.register(app, {
  configFor: (plataforma) => monitor.loadConfig(plataforma),
  conAlcance: (plataforma) => Boolean(getPlatform(plataforma).capabilities?.benchmark),
});

// Las fuentes de la plataforma y, para el filtro "Tema" del Monitoreo, los
// temas posibles de un posteo: las categorías de primer nivel del mapa de
// reclamos, en el orden del JSON (ver "Tema" en CLAUDE.md). `temaSinDato`
// es el tema que vale para un posteo sin tema ("Coyuntura / Otros"), como
// lo cuenta Estadísticas: el filtro lo incluye al elegir ese tema.
app.get('/api/monitoring/config', (req, res) => {
  res.json({ ...monitor.loadConfig(monitoringPlataforma(req)), temas: TEMAS_POSTEO, temaSinDato: CATEGORIA_FALLBACK });
});

// Estado de la escucha para "Monitoreo en vivo": la próxima corrida y las
// horas de corrida del día salen de la expresión cron real (nada fijo en el
// cliente); la última corrida terminada, de monitoring_runs (sobrevive a un
// reinicio): de la plataforma pedida o, sin plataforma (el inicio), de
// cualquier red. Con plataforma suma `lastRun`, el resumen de esa corrida
// para el Pipeline (src/lastRun.js; null si nunca corrió), y `model`, el
// modelo que clasifica.
// Las redes del ciclo automático (MONITOR_PLATFORMS), leídas una vez al
// arrancar (cada llamada a cronPlatforms avisa por consola si hay ids
// desconocidos): /status dice si la red está en el cron (X en pausa no muestra
// "Escuchando") y el inicio arma sus tarjetas con ellas.
const CRON_PLATFORMS = cronPlatforms();

app.get('/api/monitoring/status', (req, res) => {
  const plataforma = monitoringPlataforma(req);
  let lastRunAt = null;
  try {
    lastRunAt = plataforma ? db.getLastFinishedRunAt(plataforma) : db.getLastFinishedRunAtAny();
  } catch (err) {
    console.error('Error leyendo la última corrida:', err.message);
  }
  let lastRun = null;
  if (plataforma) {
    try {
      const { capabilities } = getPlatform(plataforma);
      lastRun = buildLastRun(plataforma, { hasBenchmark: Boolean(capabilities && capabilities.benchmark) });
    } catch (err) {
      console.error('Error armando el resumen de la última corrida:', err.message);
    }
  }
  // Sin plataforma (el inicio): cómo salió la última corrida de las redes
  // del ciclo automático, solo si es la misma de `lastRunAt` (la hora que
  // se muestra): una corrida a mano de una red en pausa no lleva el estado
  // de otra. Con plataforma va dentro de lastRun.
  let ultimaDelCron = null;
  if (!plataforma) {
    try {
      ultimaDelCron = estadoDeLaEscucha(CRON_PLATFORMS, lastRunAt);
    } catch (err) {
      console.error('Error armando el estado de la última corrida:', err.message);
    }
  }
  let model = null;
  try {
    model = getAnalysisModel();
  } catch (err) {
    model = null;
  }
  res.json({
    nextRunAt: getNextRunAt(getCronExpression()).toISOString(),
    // null sin plataforma (el inicio y la barra superior cuentan todas).
    enCron: plataforma ? CRON_PLATFORMS.includes(plataforma) : null,
    lastRunAt,
    runHours: getRunHours(),
    lastRun,
    // ok | incompleta | cortada, y qué falló en textos para una persona
    // (src/runStatus.js). Nunca el error crudo.
    lastRunEstado: plataforma ? (lastRun ? lastRun.estado : null) : ultimaDelCron ? ultimaDelCron.estado : null,
    lastRunFallidas: plataforma ? (lastRun ? lastRun.fallidas : null) : ultimaDelCron ? ultimaDelCron.fallidas : null,
    model,
  });
});

// Progreso real del ciclo en curso (fase + contador + porcentaje + las
// últimas líneas, ya escritas para la pantalla), para que "Actualizar ahora"
// lo muestre en vivo en vez de una barra simulada. Terminado el ciclo, y
// hasta que arranque otro, devuelve su cierre ({ finished: true, lines });
// null si nunca corrió ninguno. Ver getView en src/monitoringProgress.js.
// Mismo control de acceso que el resto de /api/monitoring (el middleware de
// arriba corre antes que esta ruta).
app.get('/api/monitoring/progress', (req, res) => {
  res.json(monitoringProgress.getView());
});

// El inicio (dashboard.html): por red, si el cron la corre, hoy y los
// últimos 7 días (los números de Estadísticas), la última corrida y las de
// hoy. Ver src/inicioRoutes.js. Las redes del cron, CRON_PLATFORMS (arriba).
inicioRoutes.register(app, {
  listPlatformIds,
  getPlatform,
  cronPlatforms: () => CRON_PLATFORMS,
  nextRunAt: () => getNextRunAt(getCronExpression()),
  runHours: () => getRunHours(),
  runIdEnCurso: () => getCurrentRunId(),
});

// Los números del login, SIN sesión (el gate deja pasar solo esta ruta
// exacta): cantidades y nombres de tema, nada de los posteos. Ver
// src/publicResumen.js.
publicResumen.register(app, {
  runInfo: () => ({ runHours: getRunHours(), corridasPorDia: estimateRunsPerDay(getCronExpression()) }),
});

// Menciones detectadas en los últimos 7 días, para el resumen del dashboard,
// con una clave por plataforma registrada en src/platforms/ (el resto de
// las tarjetas simplemente no encuentra su clave en la respuesta).
app.get('/api/monitoring/counts', (req, res) => {
  const counts = {};
  for (const id of listPlatformIds()) {
    counts[id] = db.countRecentPosts(7, id);
  }
  res.json(counts);
});

// Datos reales para el pie de página (footer.js en las 3 páginas): nada
// hardcodeado en el HTML/JS del cliente.
const PLATAFORMAS_SOPORTADAS = ['instagram', 'x', 'facebook', 'tiktok']; // mismas 4 tarjetas de dashboard.html
app.get('/api/footer-stats', (req, res) => {
  res.json({
    plataformaCount: PLATAFORMAS_SOPORTADAS.length,
    corridasPorDia: estimateRunsPerDay(getCronExpression()),
    // Las horas, para "4 corridas por día, a las 8, 12, 16 y 20".
    runHours: getRunHours(),
    categoriaCount: CATEGORIAS_RECLAMO.length,
    lastRunAt: getLastRunAt(),
  });
});

// Ignora un registro puntual de la tabla (cruz de la fila). La fila queda
// en SQLite con ignored=1 para no re-detectarlo; deja de listarse. Solo si
// el posteo es de la plataforma de la solapa: desde Instagram no se ignora
// un posteo de X aunque se conozca su id.
app.post('/api/monitoring/posts/:id/ignore', (req, res) => {
  if (!db.ignorePost(req.params.id, monitoringPlataforma(req))) {
    return res.status(404).json({ error: 'Ese posteo no existe en esta plataforma.' });
  }
  res.json({ ok: true });
});

// Corrige a mano el sentimiento de un registro (por si Haiku se equivocó).
// Mismo contrato: id Y plataforma.
const VALID_SENTIMENTS = ['positivo', 'neutral', 'negativo'];
app.patch('/api/monitoring/posts/:id', (req, res) => {
  const { sentiment } = req.body || {};
  if (!VALID_SENTIMENTS.includes(sentiment)) {
    return res.status(400).json({ error: 'Sentimiento inválido.' });
  }
  if (!db.updateSentiment(req.params.id, sentiment, monitoringPlataforma(req))) {
    return res.status(404).json({ error: 'Ese posteo no existe en esta plataforma.' });
  }
  res.json({ ok: true });
});

app.post('/api/monitoring/accounts', rutaAsync(async (req, res) => {
  try {
    res.json(await monitor.addAccount(req.body && req.body.account, monitoringPlataforma(req)));
  } catch (err) {
    res.status(400).json({ error: err.userMessage || err.message });
  }
}));

app.delete('/api/monitoring/accounts/:account', (req, res) => {
  res.json(monitor.removeAccount(req.params.account, monitoringPlataforma(req)));
});

app.post('/api/monitoring/keywords', rutaAsync(async (req, res) => {
  try {
    res.json(await monitor.addKeyword(req.body && req.body.keyword, monitoringPlataforma(req)));
  } catch (err) {
    res.status(400).json({ error: err.userMessage || err.message });
  }
}));

app.delete('/api/monitoring/keywords/:keyword', (req, res) => {
  res.json(monitor.removeKeyword(req.params.keyword, monitoringPlataforma(req)));
});

// Búsquedas por palabra clave (lista `searches`, ver monitor.addSearch): sin
// validación contra Apify; se rechaza solo si la plataforma no sabe buscar
// (Instagram con IG_ACTOR=apify, o X).
app.post('/api/monitoring/searches', (req, res) => {
  try {
    res.json(monitor.addSearch(req.body && req.body.search, monitoringPlataforma(req)));
  } catch (err) {
    res.status(400).json({ error: err.userMessage || err.message });
  }
});

app.delete('/api/monitoring/searches/:search', (req, res) => {
  res.json(monitor.removeSearch(req.params.search, monitoringPlataforma(req)));
});

// Cuentas excluidas: GET la lista; POST y DELETE, solo un operador (regla del
// gate). Sus publicaciones se descartan antes del modelo. Ver
// src/exclusionesRoutes.js.
exclusionesRoutes.register(app);

// Gasto en Apify por ventana (hoy, últimos 7 días, últimos `days` días) y
// por fase, con el usd en las tres tarifas (free, starter, scale) y la
// proyección mensual: lo mismo que imprime `npm run costo`, en JSON, para
// una tarjeta en la UI. Ver src/apifyCost.js.
app.get('/api/monitoring/costs', (req, res) => {
  const days = Math.min(365, Math.max(1, Math.floor(Number(req.query.days)) || 30));
  res.json(apifyCost.summarizeCosts({ days }));
});

// Dispara un ciclo de monitoreo a mano, sin esperar los 4hs del cron
// (útil para probar o para una demo). plataforma=x corre solo X; instagram solo IG.
// Gasta: va al límite de gasto (RUTAS_GASTO en src/rateLimits.js), como el
// backfill de abajo y /api/x/analyze.
app.post('/api/monitoring/run-now', rutaAsync(async (req, res) => {
  try {
    const result = await runCycle({ plataforma: monitoringPlataforma(req) });
    res.json(result);
  } catch (err) {
    if (err.code === 'CYCLE_IN_PROGRESS') {
      return res.status(409).json({ error: err.userMessage });
    }
    console.error('Error en /api/monitoring/run-now:', err);
    res.status(502).json({ error: err.userMessage || 'Falló el ciclo de monitoreo. Revisá la consola del servidor.' });
  }
}));

// Genera título + sentimiento + tema para posteos guardados que todavía no lo
// tienen (posteos de antes de esta funcionalidad, o que fallaron al
// clasificar), y SOLO el tema para los ya clasificados que no lo tienen (los
// guardados antes de la columna tema). Una llamada al LLM por posteo: con
// muchos pendientes tarda (el avance sale por consola cada 50). Hasta
// BACKFILL_MAX posteos por invocación (src/backfillConfig.js) y una sola a la
// vez: con otra en curso, 409.
app.post('/api/monitoring/backfill-classification', rutaAsync(async (req, res) => {
  try {
    const result = await monitor.backfillClassification(monitoringPlataforma(req));
    res.json(result);
  } catch (err) {
    if (err.code === 'BACKFILL_EN_CURSO') {
      return res.status(409).json({ error: err.userMessage });
    }
    console.error('Error en /api/monitoring/backfill-classification:', err);
    res.status(502).json({ error: err.userMessage || 'Falló la clasificación. Revisá la consola del servidor.' });
  }
}));

// --------------------------------------------------------------------------
// Mapa de reclamos: filtros combinables + edición de estado.
// plataforma es obligatorio (instagram | x): cada solapa ve solo la suya.
// --------------------------------------------------------------------------

// GET /api/reclamos, corregir, descartar y las comunas: src/reclamosRoutes.js.

// Edita solo el estado del reclamo (Pendiente | En tratamiento | Resuelto | Desestimado).
app.patch('/api/reclamos/:id', (req, res) => {
  const { estado } = req.body || {};
  if (!isValidEstado(estado)) {
    return res.status(400).json({ error: 'Estado inválido.' });
  }
  db.updateEstado(req.params.id, estado);
  res.json({ ok: true });
});

// Manejador de errores: DESPUÉS de todas las rutas. Al cliente, solo
// { error: 'Error interno.' } (o 'Pedido inválido.' en un 4xx de Express,
// como un JSON mal formado), nunca un stack; el error completo, al log. Ojo:
// Express 4 no le pasa los rechazos de una ruta async: por eso TODA ruta
// async va envuelta en rutaAsync (src/asyncRoute.js), que los manda acá con
// next(err). Sin envoltorio terminarían en unhandledRejection y el proceso
// se cerraría (installProcessHandlers, arriba). Ver src/httpSecurity.js.
app.use(errorHandler);

// --------------------------------------------------------------------------
// Arrancamos el servidor.
// --------------------------------------------------------------------------
const PORT = process.env.PORT || 3000;
checkEnv();
try {
  const seed = seedXInfluencersIfEmpty();
  if (seed.seeded) {
    console.log(`[x] padrón ANTIK-PRO cargado: ${seed.total} handles`);
  }
} catch (err) {
  console.warn('[x] no se pudo cargar el padrón ANTIK-PRO:', err.message);
}
// Un análisis que quedó "en curso" de un arranque anterior ya no corre: pasa
// a "interrumpido". Solo acá, nunca al cargar db.js (un script que abre la
// base mientras la app corre no tiene que tocar un análisis vivo).
try {
  const interrumpidos = db.markInterruptedAnalisis();
  if (interrumpidos > 0) console.log(`[analisis] ${interrumpidos} análisis en curso de un arranque anterior quedaron como interrumpidos`);
} catch (err) {
  console.warn('[analisis] no se pudieron cerrar los análisis interrumpidos:', err.message);
}
// Sesiones revocadas o vencidas: se borran al arrancar y después una vez por
// día (src/scheduler.js).
try {
  const borradas = purgeExpiredSessions();
  if (borradas > 0) console.log(`[auth] ${borradas} sesión/es vencidas o revocadas borradas`);
} catch (err) {
  console.warn('[auth] no se pudieron purgar las sesiones vencidas:', err.message);
}
startScheduler();
const server = app.listen(PORT, () => {
  const provider = getLlmProvider();
  console.log(`\n✅ Servidor listo en http://localhost:${PORT}`);
  console.log(`   Proveedor LLM: ${getProviderLabel(provider)} (${provider})`);
  console.log(`   Modelo LLM (análisis y clasificador del monitoreo): ${getAnalysisModel(provider)}`);
  console.log(`   Filtro previo de las búsquedas (FILTRO_BARATO, FILTRO_AUDITORIA_PCT, FILTRO_MODELO): ${describeFiltroConfig(resolveFiltroConfig(), getFilterModel(provider))}`);
  warnObsoleteModelVars();
  const grokBackend = getFetchBackend();
  const grokHint =
    grokBackend === 'openrouter'
      ? 'OpenRouter'
      : grokBackend === 'xai'
        ? 'xAI directo'
        : 'sin clave (OPENROUTER_API_KEY o XAI_API_KEY)';
  console.log(`   Modelo Grok (X): ${getXaiModel()} · ${grokHint}`);
  const ig = getPlatform('instagram');
  console.log(`   Actor de Instagram (monitoreo): ${ig.actorId} (IG_ACTOR=${ig.provider}) · análisis: apify~instagram-scraper`);
  console.log(
    `   Refresco de métricas: REFRESH_MODE=${resolveRefreshMode()} (${
      resolveRefreshMode() === 'url' ? 'por URL con apify~instagram-scraper, 0,0023 usd por posteo' : 'por perfil con el actor del monitoreo'
    })`
  );
  console.log(
    `   Benchmark por cuenta (BENCHMARK_MODE, MAX_ACCOUNTS_PER_CYCLE): ${describeBenchmarkMode(resolveBenchmarkMode())}; hasta ${accountStats.MAX_ACCOUNTS_PER_CYCLE} cuentas por corrida`
  );
  console.log(`   Tarifas de apidojo (APIDOJO_*, usd estimado hasta conciliar el real): ${require('./src/apifyCost').describeApidojoRates()}`);
  console.log(`   Búsquedas (SEARCH_WAIT_MS, SEARCH_RUN_TIMEOUT_SECS): ${describeSearchWait(resolveSearchWait())}`);
  console.log(`   Tope de las búsquedas (SEARCH_RESULTS_MAX, SEARCH_EXTRA_MAX_USD_PER_CYCLE): ${describeTopeConfig(resolveTopeConfig())}`);
  console.log(`   Corridas hondas (MONITOR_DEEP_HOURS, MONITOR_DEEP_WINDOW, MONITOR_DEEP_SKIP): ${describeDeepConfig(resolveDeepConfig())}`);
  console.log(`   Alcance (REACH_*): ${describeReachRule(resolveReachRule())}`);
  console.log(
    `   Límites del análisis: COMMENTS_LIMIT (Apify, comentarios y respuestas)=${resolveCommentsLimit()}, COMMENTS_ANALYSIS_LIMIT (modelo)=${resolveMaxCommentsLimit()}, en tandas de ${BATCH_SIZE}; pide confirmación con más de ${confirmarDesde()} comentarios · X: X_COMMENTS_ANALYSIS_LIMIT=${resolveXMaxItems()}`
  );
  console.log(
    `   Login: APP_BASE_URL=${process.env.APP_BASE_URL || '(falta)'} | SMTP=${process.env.SMTP_HOST || '(falta SMTP_HOST)'}`
  );
  console.log(`   Sesión (SESSION_IDLE_MIN, SESSION_MAX_HOURS): ${describeSessionConfig(resolveSessionConfig())}`);
  console.log(`   Backfill de la clasificación: hasta BACKFILL_MAX=${resolveBackfillMax()} posteos por invocación, uno a la vez`);
  console.log(`   Pendientes de clasificar (cuenta del modelo caída): hasta PENDIENTES_MAX_POR_CORRIDA=${resolvePendientesMax()} por corrida y por red, antes de las nuevas`);
  console.log(`   Límite de pedidos (RATE_LIMIT_*): ${describeRateLimitConfig(resolveRateLimitConfig())}`);
  console.log(`   Foto de respaldo del clasificador (CLASIFICAR_CON_FOTO, CLASIFICADOR_FOTO_MAX): ${describeFotoConfig(resolveFotoConfig())}`);
  console.log(`   Caché de las instrucciones del modelo (LLM_PROMPT_CACHE): ${describeCacheConfig(resolveCacheConfig())}\n`);
  // Windows: que la máquina no se suspenda mientras la app corre (ver
  // src/keepAwake.js). Nunca tira; en otros sistemas no hace nada.
  startKeepAwake();
  // A batería, Windows la puede suspender igual: se avisa (src/energia.js).
  // Solo lee; no cambia la configuración de energía. Nunca tira.
  leerEnergia().then((energia) => {
    const linea = describeEnergia(energia);
    if (linea && energia.aBateria) console.warn(linea);
    else if (linea) console.log(linea);
  });
  // Una sola vez (marca en refresh_state): los reclamos sin coordenadas o en
  // el (0,0) vuelven a USIG, sin esperar. Loguea "N de M ubicados".
  // Fase H: después, una sola vez (otra marca), el reproceso de los sin
  // punto si el dueño dejó data/geo/reproceso-ubicaciones.json (lo arma
  // scripts/geo-reprocesar.js). Loguea "N de M ubicados" por red.
  reintentarSinCoordenadas()
    .catch((err) => console.warn('[geo] el reintento de los reclamos sin coordenadas falló:', err.message))
    .then(() => geoReproceso.aplicarSiHay({ procesar: () => processPendingReclamos() }))
    .catch((err) => console.warn('[geo] el reproceso de los reclamos sin punto falló:', err.message));
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(
      `\n❌ El puerto ${PORT} ya está en uso.` +
      `\n   Liberálo con: npm run stop\n`
    );
    process.exit(1);
  }
  throw err;
});

function shutdown(signal) {
  console.log(`\n${signal} recibido. Cerrando servidor...`);
  stopKeepAwake();
  server.close(() => process.exit(0));
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
