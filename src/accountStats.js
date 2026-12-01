// ==========================================================================
// accountStats.js
// --------------------------------------------------------------------------
// Benchmark de likes/comentarios por cuenta: cada cuenta se compara contra
// SU PROPIA mediana histórica (nunca contra otras cuentas ni contra
// seguidores — el alcance en Instagram depende del algoritmo, no de cuántos
// seguidores tiene la cuenta). Separado por tipo de posteo porque
// reels/carruseles/imágenes tienen distribuciones muy distintas entre sí.
//
// Mediana, no promedio: un solo posteo viral rompe el promedio y da una
// referencia falsa.
//
// Multiplataforma: corre solo para las plataformas cuyo adapter declara
// capabilities.benchmark (hoy Instagram). Las demás no entran a la cola de
// recálculo — no se gasta una consulta para nada.
//
// Cuándo se (re)calcula una cuenta — SOLO cuando aparece en el monitoreo:
// hace falta que se haya guardado un posteo suyo en detected_posts y que,
// además, la cuenta nunca se haya calculado o ese posteo se haya detectado
// BENCHMARK_RECALC_DAYS o más días después del último cálculo. Da igual si
// la cuenta es trackeada o llegó por hashtag: scrapear una trackeada sin
// guardar ningún posteo relevante no dispara nada, y una cuenta que no
// vuelve a aparecer conserva su mediana tal cual, sin volver a pagarla.
// La condición sale de la base (detected_at vs. computed_at, ver
// db.listAccountBenchmarkActivity), no de estado en memoria.
//
// De dónde salen las publicaciones (BENCHMARK_MODE, src/benchmarkMode.js): por
// defecto, del perfil de la cuenta con el actor oficial, en lotes de varias
// cuentas por corrida (fetchProfiles del adapter); con "posteos", de una
// consulta por cuenta con el actor del monitoreo, como antes. Traer y guardar
// están separados (fetchOnePass / computeAccountStatsBatch y savePass): las
// medianas se calculan igual en los dos modos.
// ==========================================================================

const db = require('./db');
const monitor = require('./monitor');
const progress = require('./monitoringProgress');
const { getPlatform, listPlatformIds } = require('./platforms');
const { isQuotaExceeded } = require('./platforms/errors');
const { createLimiter } = require('./concurrencyLimiter');
const { resolveReachRule, reachLevel } = require('./reachRule');
const { resolveBenchmarkMode } = require('./benchmarkMode');

// Limitador PROPIO para el nivel "cuenta" del benchmark — nunca el
// apifyLimiter de src/apify.js. computeAccountStats termina llamando a
// runActorSync, que usa ese otro limitador; si esta capa compartiera la
// MISMA instancia, con maxPerCycle cuentas en vuelo ocupando todos sus
// cupos, ninguna llegaría a conseguir un cupo para su propia llamada real
// (deadlock — así se colgó un ciclo real ~30 min, Cambio G). Mismo valor de
// APIFY_MAX_CONCURRENT, instancia distinta.
const benchmarkLimiter = createLimiter(Number(process.env.APIFY_MAX_CONCURRENT) || 10, 'benchmark');

// Cuántos posteos recientes pedir por cuenta. Con apidojo la consulta de
// perfil incluye 10 y cobra 0,0005 usd por cada uno de más; con el actor
// oficial cada uno es un resultado. Se cambia en el .env, sin tocar código.
const BENCHMARK_POST_LIMIT = Number(process.env.BENCHMARK_POST_LIMIT) || 15;
// Una mediana sobre menos de esto no significa nada.
const BENCHMARK_MIN_POSTS = 5;
// "Los últimos 3 meses".
const BENCHMARK_MAX_AGE_DAYS = 90;
// Cuántos días tienen que pasar desde el último cálculo para que un posteo
// nuevo de la cuenta dispare un recálculo. Los hábitos de una cuenta no
// cambian de una semana a la otra y cada recálculo cuesta una consulta a
// la fuente. Es también la cadencia máxima con la que se refrescan los
// seguidores (van en la misma pasada): 30 (era 90) para que la columna de
// seguidores y la mediana no queden tres meses viejas; cuesta una consulta
// de perfil por cuenta y por mes (0,0075 usd), solo para las que reaparecen.
const BENCHMARK_RECALC_DAYS = Number(process.env.BENCHMARK_RECALC_DAYS) || 30;
// Regla del alcance (colchón y piso por métrica, cortes de alto y de medio):
// sale del .env, ver src/reachRule.js. Se lee una vez, al cargar el módulo;
// un valor mal escrito tira acá.
const REACH_RULE = resolveReachRule();
// Tope de cuentas que recalcula CADA ciclo automático (ver
// refreshStaleAccountStats). Si en un ciclo aparecen muchas cuentas con
// recálculo pendiente, esto lo escalona; las que quedan afuera siguen
// elegibles y salen en los ciclos siguientes, en orden de llegada. Con la
// detección por búsquedas casi cada posteo nuevo es de una cuenta distinta:
// con el tope viejo de 10 la cola no se vaciaba nunca (82 pendientes el
// 25/9/2026) y esos posteos quedaban días "sin referencia". 50 la vacía en
// un ciclo normal; cada cuenta cuesta una consulta de perfil (0,0075 usd).
const MAX_ACCOUNTS_PER_CYCLE = Number(process.env.MAX_ACCOUNTS_PER_CYCLE) || 50;
// De dónde salen las publicaciones (ver el encabezado). Se lee una vez, al
// cargar el módulo; un valor desconocido tira acá.
const BENCHMARK_MODE = resolveBenchmarkMode();
// Cuentas por corrida del actor oficial en modo details. Chico a propósito:
// un lote que falla deja solo a estas cuentas para el ciclo siguiente.
const BENCHMARK_PROFILES_PER_RUN = 10;
// Veces SEGUIDAS que una cuenta pedida puede no venir en la respuesta (o
// venir incompleta) antes de dejar la marca del intento: a la primera sigue
// en la cola, porque un fallo de paso la dejaría BENCHMARK_RECALC_DAYS sin
// referencia.
const BENCHMARK_MISSES_TO_MARK = 2;

// Las funciones de una sola cuenta reciben la plataforma SIEMPRE: no hay
// default a Instagram (un llamador que la olvide etiquetaría mal sin error).
function requirePlataforma(plataforma, fn) {
  if (typeof plataforma !== 'string' || !plataforma.trim()) {
    throw new Error(`${fn}: falta plataforma (instagram | x); no hay default.`);
  }
  return plataforma;
}

function median(numbers) {
  const sorted = numbers.filter(Number.isFinite).sort((a, b) => a - b);
  const n = sorted.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function statsMapKey(account, plataforma, postType) {
  return `${account.toLowerCase()}|${plataforma}|${postType || ''}`;
}

/** Plataformas del registro que tienen benchmark, opcionalmente acotadas a un subconjunto. */
function benchmarkPlatformIds(plataformas) {
  return listPlatformIds().filter((id) => {
    if (plataformas && !plataformas.includes(id)) return false;
    const { capabilities } = getPlatform(id);
    return Boolean(capabilities && capabilities.benchmark);
  });
}

/** ¿El benchmark de esta plataforma va por perfiles en lotes? Solo si lo pide BENCHMARK_MODE y el adapter sabe traerlos. */
function usesProfiles(adapter) {
  return BENCHMARK_MODE === 'details' && typeof adapter.fetchProfiles === 'function';
}

/** La lista en tandas de a `size`. */
function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** Clave de refresh_state con las veces seguidas que una cuenta no vino en la respuesta. */
function missKey(plataforma, account) {
  return `benchmark_sin_respuesta:${plataforma}:${String(account).toLowerCase()}`;
}

function forgetMisses(plataforma, account) {
  const key = missKey(plataforma, account);
  if (db.getRefreshState(key) != null) db.deleteRefreshState(key);
}

/**
 * Universo de cuentas de UNA plataforma para la carga manual
 * (scripts/recalc-account-stats.js --todas): la unión de las trackeadas
 * (config/monitoring.json) con TODAS las que ya aparecen en detected_posts
 * de esa plataforma (llegaron por hashtag, nunca se trackearon a propósito).
 * El ciclo automático NO recorre este universo: solo recalcula las cuentas
 * que aparecen con posteos nuevos (ver refreshStaleAccountStats).
 *
 * Dedupe case-insensitive: si la misma cuenta aparece con distinta
 * capitalización en config vs. en un post, se conserva la forma de config
 * (viene primero en el array de entrada).
 * @param {string} plataforma
 * @returns {string[]}
 */
function buildAccountUniverse(plataforma) {
  requirePlataforma(plataforma, 'buildAccountUniverse');
  const { accounts: tracked } = monitor.loadConfig(plataforma);
  const fromPosts = db.listDistinctPostAccounts(plataforma);
  const seen = new Map(); // lowercase -> forma "canónica" (la primera vista)
  for (const account of [...tracked, ...fromPosts]) {
    if (!account) continue;
    const key = account.toLowerCase();
    if (!seen.has(key)) seen.set(key, account);
  }
  return [...seen.values()];
}

/**
 * Modo posteos: una consulta de perfil de la cuenta (hasta
 * BENCHMARK_POST_LIMIT posteos recientes) con el actor del monitoreo. Los
 * seguidores salen de esos mismos posteos (Instagram con apidojo trae
 * owner.followerCount en cada uno) o, si ninguno los trae, de la consulta
 * aparte del adapter (actor oficial), que savePass hace al guardar.
 */
async function fetchOnePass(adapter, account) {
  const posts = await adapter.scrapeAccount(account, {
    resultsLimit: BENCHMARK_POST_LIMIT,
    lookback: undefined, // sin filtro de fecha en la fuente: el filtro de 3 meses se hace al guardar.
  });
  const withFollowers = posts.find((p) => p && p.followers != null);
  return withFollowers ? { posts, followers: withFollowers.followers } : { posts, fetchFollowers: () => adapter.fetchAccountFollowers(account) };
}

/**
 * Guarda una pasada de la cuenta: descarta los posteos de más de 3 meses,
 * agrupa por tipo de posteo y guarda una mediana por grupo con 5 posteos o
 * más. Los grupos con menos posteos no generan fila (esa cuenta/tipo queda
 * "sin referencia" al clasificar). Es la misma cuenta para los dos modos.
 *
 * Una sola pasada de la fuente hace tres cosas a la vez (no se paga tres
 * veces por la misma cuenta):
 *   1. Benchmark (medianas) — lo de siempre.
 *   2. Seguidores (si la plataforma los expone) — se cachean en
 *      account_followers Y se propagan a TODOS los posteos ya guardados de
 *      esa cuenta en detected_posts.
 *   3. Cruce por id contra detected_posts: los posteos que trae este mismo
 *      scraping son en gran parte los mismos que ya están guardados —
 *      si sus likes/comments cambiaron desde que se detectaron, se
 *      actualizan acá "gratis", sin una corrida aparte.
 *
 * Si la pasada no trae 5 posteos recientes (la cuenta publica poco, está
 * privada, o la fuente devolvió vacío), el intento igual deja marca: se
 * escribe la fila global con el n_posts real (< 5, incluso 0: clasifica
 * "sin referencia" igual que antes) solo si la cuenta no tenía fila global;
 * si ya tenía una referencia, se conserva tal cual y solo avanza su
 * computed_at (attemptOnly: true). Sin la marca, la cuenta volvería a la
 * cola de recálculo en cada ciclo en que tenga un posteo.
 *
 * @param {{ account: string, plataforma: string, posts: object[], followers?: number|null, fetchFollowers?: () => Promise<number|null> }} pass
 *   followers: los que trajo la pasada (null: no los trajo). fetchFollowers:
 *   la consulta aparte, si hace falta hacerla (solo modo posteos).
 * @returns {Promise<{ account: string, plataforma: string, fetched: number, recent: number, groupsSaved: number, attemptOnly: boolean, referenceKept: boolean, followersChecked: number, followersFound: boolean, postsUpdated: number }>}
 */
async function savePass({ account, plataforma, posts, followers: followersFromPass = null, fetchFollowers = null }) {
  const capabilities = getPlatform(plataforma).capabilities || {};

  // Cruce por id: actualiza likes/comments/post_type de los posteos que YA
  // estaban guardados (post_type solo si les faltaba) desde el mismo
  // scraping — sin corrida aparte. No inserta nada nuevo (eso lo hace
  // runMonitoringCycle) y no toca los posteos guardados que no vinieron en
  // esta respuesta (quedan con su último valor conocido — nunca se ponen en
  // 0/NULL ni se borran).
  let postsUpdated = 0;
  for (const post of posts) {
    if (db.updatePostMetricsIfChanged(post.id, { likes: post.likes, comments: post.comments, postType: post.postType })) {
      postsUpdated += 1;
    }
  }

  // Seguidores: solo si la plataforma los expone. Los que vinieron con esta
  // misma pasada (cero consultas extra) o, si no vinieron y hay consulta
  // aparte (modo posteos con el actor oficial), esa, que cuenta como
  // followersChecked. fetchAccountFollowers ya nunca tira (devuelve null sin
  // token/cuenta privada/etc.), pero el try/catch queda igual acá: si algo
  // inesperado fallara guardando la caché, no tiene que tirar abajo el
  // cálculo del benchmark — la cuenta simplemente sigue sin seguidores
  // cacheados (columna en "-" hasta el próximo recálculo).
  let followersChecked = 0;
  let followersFound = false;
  if (capabilities.followers) {
    try {
      let followers = followersFromPass;
      if (followers == null && typeof fetchFollowers === 'function') {
        followers = await fetchFollowers();
        followersChecked = 1;
      }
      if (followers != null) {
        db.upsertAccountFollowers({ account, plataforma, followers, updatedAt: new Date().toISOString() });
        db.updateFollowersForAccount(account, followers, plataforma);
        followersFound = true;
      }
    } catch (err) {
      console.error(`[accountStats] No se pudo traer seguidores de @${account}:`, err.message);
    }
  }

  const cutoffMs = Date.now() - BENCHMARK_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
  const recent = posts.filter((p) => p.postedAt && new Date(p.postedAt).getTime() >= cutoffMs);

  // Solo tipos reales acá — un posteo sin post_type detectado NO forma su
  // propio grupo "sin tipo": contribuye únicamente a la fila global de abajo.
  // Esto deja post_type=NULL con un único significado en account_stats ("la
  // mediana de fallback, todos los tipos juntos"), sin ambigüedad con "tipo
  // desconocido".
  const groupsByType = new Map();
  for (const post of recent) {
    if (!post.postType) continue;
    if (!groupsByType.has(post.postType)) groupsByType.set(post.postType, []);
    groupsByType.get(post.postType).push(post);
  }

  const computedAt = new Date().toISOString();
  let groupsSaved = 0;
  let attemptOnly = false; // no hubo 5 posteos recientes: solo quedó la marca del intento
  let referenceKept = false; // ...y había una referencia previa que se conservó

  const statsRow = (postType, group) => ({
    account,
    plataforma,
    postType,
    nPosts: group.length,
    // Sin Number(...) acá a propósito: p.likes/p.comments pueden ser null
    // (dato faltante, ej. el centinela -1 de Apify ya convertido a null en
    // normalizePost). Number(null) da 0, un "cero" inventado que
    // Number.isFinite deja pasar y contaminaría la mediana; pasando el
    // valor crudo, median() lo descarta con su propio filter(Number.isFinite).
    medianLikes: median(group.map((p) => p.likes)),
    medianComments: median(group.map((p) => p.comments)),
    computedAt,
  });

  for (const [postType, group] of groupsByType) {
    if (group.length < BENCHMARK_MIN_POSTS) continue;
    db.upsertAccountStats(statsRow(postType, group));
    groupsSaved += 1;
  }

  // Fila global de fallback (post_type NULL): la mediana de TODOS los
  // posteos recientes juntos, sin separar por tipo. Una referencia peor que
  // una por tipo, pero muchísimo mejor que "sin referencia" — cubre tanto
  // los posteos sin post_type propio como las cuentas/tipo sin 5 posteos
  // en ese tipo puntual. Mismo umbral BENCHMARK_MIN_POSTS para que valga
  // como referencia. Es además la marca de "último cálculo" de la cuenta
  // (db.listAccountBenchmarkActivity la lee), así que se escribe o se toca
  // en TODOS los intentos, con datos suficientes o sin ellos.
  if (recent.length >= BENCHMARK_MIN_POSTS) {
    db.upsertAccountStats(statsRow(null, recent));
    groupsSaved += 1;
  } else if (!db.getAccountStats(account, plataforma, null)) {
    // Sin datos suficientes y sin referencia previa: fila global con el
    // n_posts real (< 5). classifyValue la trata como "sin referencia".
    db.upsertAccountStats(statsRow(null, recent));
    attemptOnly = true;
  } else {
    // Sin datos suficientes pero con una referencia previa: no se pisa una
    // mediana válida con una muestra vacía o chica (una cuenta privada de
    // paso o un hipo de la fuente dejaría BENCHMARK_RECALC_DAYS de "sin referencia" en
    // toda la tabla). Solo avanza la fecha para que el intento cuente.
    db.touchAccountStatsComputedAt(account, plataforma, computedAt);
    attemptOnly = true;
    referenceKept = true;
  }

  return {
    account,
    plataforma,
    fetched: posts.length,
    recent: recent.length,
    groupsSaved,
    attemptOnly,
    referenceKept,
    followersChecked,
    followersFound,
    postsUpdated,
  };
}

/**
 * Benchmark de varias cuentas con UNA corrida de perfiles (modo details).
 * Guarda cada cuenta que vino; de las demás:
 *   - `vacia` (no existe, privada, sin publicaciones): queda la marca del
 *     intento, como siempre.
 *   - `incompleta` o ausente en una corrida que terminó bien: sigue en la
 *     cola y, a la segunda vez seguida, queda la marca del intento (si no,
 *     una cuenta que el actor no puede leer volvería a pagarse en cada ciclo).
 *   - ausente en una corrida que Apify cortó (`parcial`): sigue en la cola y
 *     no cuenta como una vez.
 * Tira si la corrida falla sin dejar nada: ninguna cuenta cambia.
 *
 * @param {string[]} accounts
 * @param {string} plataforma con fetchProfiles en su adapter
 * @returns {Promise<{ outcomes: { account: string, result?: object, pending?: boolean, marked?: boolean, failed?: boolean }[], results: number, parcial: boolean }>}
 *   outcomes en el orden pedido. `result` sin `marked` es una cuenta que
 *   vino; con `marked`, la que quedó con la marca por no venir dos veces.
 */
async function computeAccountStatsBatch(accounts, plataforma) {
  requirePlataforma(plataforma, 'computeAccountStatsBatch');
  const adapter = getPlatform(plataforma);
  const { profiles, parcial, results } = await adapter.fetchProfiles(accounts);
  const outcomes = [];
  for (const account of accounts) {
    const profile = profiles.get(String(account).toLowerCase());
    try {
      if (profile && profile.status !== 'incompleta') {
        const result = await savePass({ account, plataforma, posts: profile.posts, followers: profile.followers });
        forgetMisses(plataforma, account);
        outcomes.push({ account, result });
        continue;
      }
      // No vino (o vino sin sus publicaciones): los seguidores, si están, se
      // guardan igual; lo demás espera.
      if (profile && profile.followers != null) {
        db.upsertAccountFollowers({ account, plataforma, followers: profile.followers, updatedAt: new Date().toISOString() });
        db.updateFollowersForAccount(account, profile.followers, plataforma);
      }
      if (!profile && parcial) {
        outcomes.push({ account, pending: true });
        continue;
      }
      const misses = (Number(db.getRefreshState(missKey(plataforma, account))) || 0) + 1;
      if (misses < BENCHMARK_MISSES_TO_MARK) {
        db.setRefreshState(missKey(plataforma, account), String(misses));
        outcomes.push({ account, pending: true });
        continue;
      }
      const result = await savePass({ account, plataforma, posts: [] });
      forgetMisses(plataforma, account);
      outcomes.push({ account, result, marked: true });
    } catch (err) {
      // Una cuenta que no se pudo guardar no frena a las demás del lote.
      console.error(`[accountStats] (${plataforma}) No se pudo guardar @${account}:`, err.message);
      outcomes.push({ account, failed: true });
    }
  }
  return { outcomes, results, parcial };
}

/**
 * Benchmark de UNA cuenta, en el modo que indique BENCHMARK_MODE (ver
 * savePass, que es lo que guarda). En una plataforma sin benchmark no hace
 * nada (devuelve skipped: true): no se gasta una consulta que después no se
 * puede usar. En modo details, si la cuenta no vino en la respuesta
 * devuelve `pending: true` (sigue en la cola, no se guardó nada).
 *
 * @param {string} account
 * @param {string} plataforma
 * @returns {Promise<{ account: string, plataforma: string, fetched: number, recent: number, groupsSaved: number, attemptOnly: boolean, referenceKept: boolean, followersChecked: number, followersFound: boolean, postsUpdated: number, skipped?: boolean, pending?: boolean }>}
 */
async function computeAccountStats(account, plataforma) {
  requirePlataforma(plataforma, 'computeAccountStats');
  const adapter = getPlatform(plataforma);
  const nothing = { account, plataforma, fetched: 0, recent: 0, groupsSaved: 0, attemptOnly: false, referenceKept: false, followersChecked: 0, followersFound: false, postsUpdated: 0 };
  if (!(adapter.capabilities || {}).benchmark) {
    console.log(`[accountStats] ${plataforma} no tiene benchmark: no se calcula nada para @${account}.`);
    return { ...nothing, skipped: true };
  }
  if (!usesProfiles(adapter)) return savePass({ account, plataforma, ...(await fetchOnePass(adapter, account)) });
  const { outcomes } = await computeAccountStatsBatch([account], plataforma);
  const [outcome] = outcomes;
  if (outcome.failed) throw new Error(`No se pudo guardar el benchmark de @${account}.`);
  return outcome.result || { ...nothing, pending: true };
}

/**
 * Función pura (sin DB, sin fuente, sin reloj) que decide qué cuentas se
 * recalculan este ciclo a partir de lo que devuelve
 * db.listAccountBenchmarkActivity: las que tienen `eligibleSince`, en
 * orden de llegada (la que se volvió elegible primero sale primero) y como
 * mucho `maxPerCycle`. Por eso una cuenta que quedó afuera por el tope sale
 * en el ciclo siguiente antes que cualquiera que se volvió elegible
 * después, aunque en el medio aparezcan muchas cuentas nuevas. Separada de
 * refreshStaleAccountStatsFor para poder probar orden y tope con datos
 * sintéticos.
 *
 * @param {{account:string, lastDetectedAt:string, lastComputedAt:string|null, eligibleSince:string|null}[]} activityRows
 * @param {number} maxPerCycle
 * @returns {{ toProcess: object[], deferred: number, upToDate: number }}
 */
function selectAccountsForRecalc(activityRows, maxPerCycle) {
  const eligible = activityRows
    .filter((row) => Boolean(row.eligibleSince))
    .sort((a, b) => (a.eligibleSince < b.eligibleSince ? -1 : a.eligibleSince > b.eligibleSince ? 1 : a.account.localeCompare(b.account)));
  const toProcess = eligible.slice(0, Math.max(0, maxPerCycle));
  return {
    toProcess,
    deferred: eligible.length - toProcess.length,
    upToDate: activityRows.length - eligible.length,
  };
}

/**
 * Recalcula, para UNA plataforma, las cuentas que aparecieron con un posteo
 * nuevo en detected_posts y nunca se calcularon o cuyo último cálculo tiene
 * BENCHMARK_RECALC_DAYS o más días al momento de detectar ese posteo. Como
 * mucho `maxPerCycle` por corrida. Ver refreshStaleAccountStats.
 *
 * Las consultas (una por cuenta; en modo details, una por lote de
 * BENCHMARK_PROFILES_PER_RUN cuentas) se lanzan TODAS juntas con
 * Promise.allSettled — el orden de llegada de selectAccountsForRecalc decide
 * la prioridad del tope, no el orden de ejecución — y benchmarkLimiter
 * (propio de este módulo, NUNCA el apifyLimiter de src/apify.js: ver el
 * comentario junto a su declaración) regula cuántas corren a la vez, igual
 * que ya hace la detección con sus fuentes. Un flag compartido
 * (`quotaExceeded`) hace que, apenas una llamada devuelve cuota agotada,
 * ninguna tarea TODAVÍA no arrancada llegue a llamar a la fuente — las que
 * ya estaban en vuelo terminan igual. Un lote que falla deja a SUS cuentas
 * para el ciclo siguiente y no frena a los demás.
 */
async function refreshStaleAccountStatsFor(plataforma, { maxPerCycle = MAX_ACCOUNTS_PER_CYCLE } = {}) {
  const activity = db.listAccountBenchmarkActivity(plataforma, BENCHMARK_RECALC_DAYS);
  const { toProcess, deferred, upToDate } = selectAccountsForRecalc(activity, maxPerCycle);
  progress.startPhase('Calculando benchmark de cuentas', toProcess.length);

  const porLotes = usesProfiles(getPlatform(plataforma));
  const tandas = chunk(
    toProcess.map(({ account }) => account),
    porLotes ? BENCHMARK_PROFILES_PER_RUN : 1
  );
  const nombreDe = (accounts) => (accounts.length === 1 ? `@${accounts[0]}` : `@${accounts[0]} y ${accounts.length - 1} más`);

  let quotaExceeded = false;
  let skippedByQuota = 0;
  let quotaLoggedOnce = false;

  /** Una consulta a la fuente: una cuenta (modo posteos) o un lote (modo details). */
  const pasada = async (accounts) => {
    if (porLotes) return computeAccountStatsBatch(accounts, plataforma);
    const result = await computeAccountStats(accounts[0], plataforma);
    return { outcomes: [{ account: accounts[0], result }], results: result.fetched };
  };

  const settled = await Promise.allSettled(
    tandas.map((accounts) =>
      benchmarkLimiter.run(async () => {
        if (quotaExceeded) {
          skippedByQuota += accounts.length;
          return { outcomes: [], results: 0 };
        }
        try {
          const hecho = await pasada(accounts);
          for (const o of hecho.outcomes) progress.tick(1, { ok: Boolean(o.result) });
          return hecho;
        } catch (err) {
          if (isQuotaExceeded(err)) {
            quotaExceeded = true;
            if (!quotaLoggedOnce) {
              quotaLoggedOnce = true;
              console.log(`[accountStats] (${plataforma}) cuota de la fuente agotada, cortando la corrida en ${nombreDe(accounts)}.`);
            }
          } else {
            console.error(`[accountStats] (${plataforma}) No se pudo recalcular ${nombreDe(accounts)}:`, err.message);
          }
          progress.tick(accounts.length, { ok: false });
          return { outcomes: [], results: 0 };
        }
      }, nombreDe(accounts))
    )
  );

  let recalculated = 0;
  let attemptsOnly = 0;
  let resultsConsumed = 0;
  let followersChecked = 0;
  let postsUpdated = 0;
  let sinRespuesta = 0;
  const recalculatedAccounts = [];

  for (const outcome of settled) {
    const hecho = outcome.status === 'fulfilled' ? outcome.value : null;
    if (!hecho) continue;
    resultsConsumed += hecho.results;
    for (const { account, result, pending, marked } of hecho.outcomes) {
      if (pending) sinRespuesta += 1;
      if (!result) continue;
      recalculated += 1;
      if (result.attemptOnly) attemptsOnly += 1;
      followersChecked += result.followersChecked;
      postsUpdated += result.postsUpdated;
      // Una que quedó con la marca por no venir dos veces no trajo métricas:
      // el refresco de este ciclo no la saltea.
      if (!marked) recalculatedAccounts.push(account);
    }
  }

  // Resumen de la fase para la pantalla (src/monitoringProgress.js).
  const notDone = toProcess.length - recalculated;
  progress.setPhaseSummary('Calculando benchmark de cuentas', {
    label: 'Benchmark de cuentas',
    detail: `${recalculated} ${recalculated === 1 ? 'cuenta' : 'cuentas'}${notDone > 0 ? `, ${notDone} sin calcular` : ''}`,
    ok: recalculated > 0 || notDone === 0,
  });

  console.log(
    `[accountStats] (${plataforma}) ${activity.length} cuentas con posteos: ${recalculated}/${toProcess.length} recalculadas` +
      (porLotes ? ` en ${tandas.length} ${tandas.length === 1 ? 'lote' : 'lotes'} de perfiles` : '') +
      (attemptsOnly > 0 ? ` (${attemptsOnly} sin datos suficientes: solo quedó la marca del intento)` : '') +
      (sinRespuesta > 0 ? `, ${sinRespuesta} no vinieron en la respuesta y siguen en la cola` : '') +
      `, ${upToDate} al día` +
      (deferred > 0 ? `, ${deferred} quedan para el próximo ciclo (tope ${maxPerCycle})` : '') +
      `; ${resultsConsumed} resultados consumidos, ${followersChecked} consultas de seguidores, ` +
      `${postsUpdated} posteos actualizados` +
      (skippedByQuota > 0 ? `; ${skippedByQuota} cuenta(s) no se intentaron por corte de cuota` : '')
  );

  return {
    recalculated,
    attemptsOnly,
    resultsConsumed,
    followersChecked,
    postsUpdated,
    upToDate,
    deferred,
    withPosts: activity.length,
    recalculatedAccounts,
    quotaExceeded,
  };
}

/**
 * Recalcula el benchmark de las cuentas que lo necesitan en cada plataforma
 * con esa capability (opcionalmente solo las de `plataformas`). Pensada
 * para llamarse en cada ciclo de monitoreo (scheduler.js), DESPUÉS de
 * guardar los posteos nuevos: así el posteo de una cuenta nueva sale con
 * benchmark en ese mismo ciclo. "Actualizar ahora" en una solapa sin
 * benchmark no dispara ninguna consulta.
 *
 * Solo entran las cuentas que aparecieron con un posteo nuevo (ver el
 * encabezado del archivo). El tope por ciclo escalona el gasto cuando
 * aparecen muchas de golpe; las que quedan afuera siguen elegibles (la
 * condición vive en la base) y salen en los ciclos siguientes, en orden
 * de llegada.
 *
 * Devuelve `recalculatedAccounts` por plataforma para que el scheduler las
 * excluya del refresco de métricas de ese mismo ciclo: computeAccountStats
 * ya actualizó sus posteos con la misma pasada, no hay que pagarla dos
 * veces.
 *
 * @param {{ plataformas?: string[], maxPerCycle?: number }} [options]
 *   maxPerCycle: tope por plataforma (default MAX_ACCOUNTS_PER_CYCLE).
 */
async function refreshStaleAccountStats({ plataformas, maxPerCycle = MAX_ACCOUNTS_PER_CYCLE } = {}) {
  const totals = {
    recalculated: 0,
    attemptsOnly: 0,
    resultsConsumed: 0,
    followersChecked: 0,
    postsUpdated: 0,
    upToDate: 0,
    deferred: 0,
    withPosts: 0,
    recalculatedAccounts: {},
    porPlataforma: {},
    quotaExceeded: false,
  };
  for (const plataforma of benchmarkPlatformIds(plataformas)) {
    const result = await refreshStaleAccountStatsFor(plataforma, { maxPerCycle });
    totals.porPlataforma[plataforma] = result;
    totals.recalculatedAccounts[plataforma] = result.recalculatedAccounts;
    for (const key of ['recalculated', 'attemptsOnly', 'resultsConsumed', 'followersChecked', 'postsUpdated', 'upToDate', 'deferred', 'withPosts']) {
      totals[key] += result[key];
    }
    totals.quotaExceeded = totals.quotaExceeded || result.quotaExceeded;
  }
  return totals;
}

/** Todas las filas de account_stats en un Map, para clasificar N posteos sin hacer N queries. */
function buildAccountStatsMap() {
  const map = new Map();
  for (const row of db.listAllAccountStats()) {
    map.set(statsMapKey(row.account, row.plataforma, row.postType), row);
  }
  return map;
}

/**
 * Nivel de un valor contra la mediana de la cuenta. Sin referencia solo si
 * falta el valor, falta la mediana (likes ocultos: null) o la muestra es
 * chica (< BENCHMARK_MIN_POSTS). Una mediana de 0 SÍ es referencia: antes
 * contaba como "sin referencia" y dejaba sin benchmark a las cuentas chicas
 * que casi no reciben likes ni comentarios (97 posteos de 31 cuentas el
 * 25/9/2026). Para ellas 0 es lo normal.
 *
 * El nivel y la razón los da la regla del alcance (src/reachRule.js):
 * `ratio` es (valor + colchón) / (mediana + colchón), NO valor / mediana,
 * y cada métrica tiene su colchón y su piso (`cushion` y `floor` van en la
 * respuesta, para que la pantalla pueda decir con qué se calculó). "bajo"
 * quiere decir que el posteo no se despega de lo normal de su cuenta.
 *
 * Un valor null (dato faltante: likes ocultos por el autor, contador que no
 * llegó) NUNCA se compara como si fuera 0: queda "sin-referencia". `reason`
 * dice por qué, para que la tabla no muestre un motivo falso:
 *   - 'sin-dato': falta el valor de ESTE posteo.
 *   - 'muestra-chica': la cuenta tiene menos de BENCHMARK_MIN_POSTS posteos
 *     recientes (o ningún cálculo todavía).
 *   - 'sin-mediana': hay muestra, pero ningún posteo de la cuenta trae esta
 *     métrica (cuenta que oculta los likes).
 */
function classifyValue(metric, value, medianValue, nPosts, basis) {
  if (value == null || !Number.isFinite(medianValue) || medianValue < 0 || nPosts < BENCHMARK_MIN_POSTS) {
    const reason = value == null ? 'sin-dato' : nPosts < BENCHMARK_MIN_POSTS ? 'muestra-chica' : 'sin-mediana';
    return { level: 'sin-referencia', reason, nPosts: nPosts || 0 };
  }
  const { level, ratio, cushion, floor } = reachLevel(metric, value, medianValue, REACH_RULE);
  return { level, value, median: medianValue, ratio, cushion, floor, nPosts, basis };
}

/**
 * Clasifica los likes/comentarios de un posteo contra la mediana de su
 * cuenta, en dos pasos:
 *   1. (cuenta, post_type exacto) — la referencia más precisa, si existe.
 *   2. Si no hay (el posteo no tiene tipo detectado, o esa cuenta no tiene
 *      5+ posteos recientes de ese tipo puntual): cae a (cuenta, NULL), la
 *      fila "global" que promedia todos los posteos recientes de la cuenta
 *      sin separar por tipo — peor referencia que por tipo, pero mucho
 *      mejor que nada.
 * "sin-referencia" solo si ni siquiera existe la fila global (cuenta nunca
 * calculada, o con menos de 5 posteos recientes en total).
 *
 * Cada métrica devuelve basis: 'tipo' | 'global' (ausente si sin-referencia),
 * para poder mostrar cuál referencia se usó.
 *
 * @param {{ account: string, plataforma: string, postType?: string|null,
 *   likes: number|null, comments: number|null, statsMap?: Map }} params
 *   statsMap opcional (ver buildAccountStatsMap): evita una query por post
 *   cuando se clasifican muchos posteos seguidos (server.js).
 */
function classifyPostAgainstBenchmark({ account, plataforma, postType = null, likes, comments, statsMap }) {
  requirePlataforma(plataforma, 'classifyPostAgainstBenchmark');
  const lookup = (pt) =>
    statsMap ? statsMap.get(statsMapKey(account || '', plataforma, pt)) : account ? db.getAccountStats(account, plataforma, pt) : null;

  let stats = null;
  let basis = null;
  if (postType) {
    stats = lookup(postType);
    if (stats) basis = 'tipo';
  }
  if (!stats) {
    stats = lookup(null);
    if (stats) basis = 'global';
  }
  const nPosts = stats ? stats.nPosts : 0;

  const result = {
    likes: classifyValue('likes', likes, stats ? stats.medianLikes : null, nPosts, basis),
    comments: classifyValue('comments', comments, stats ? stats.medianComments : null, nPosts, basis),
  };
  result.top = highlightOf(result);
  return result;
}

const HIGHLIGHT_RANK = { bajo: 0, normal: 1, alto: 2 };

/**
 * Métrica que decide el alcance del posteo, entre las que tienen referencia:
 * la de mejor nivel (alto > normal > bajo) y, a igual nivel, la de mayor
 * razón. Es la misma combinación que hace la pantalla para la etiqueta de
 * alcance (postReach en public/js/monitoring.js): alto si alguna da alto,
 * bajo solo si las dos dan bajo. Con una sola métrica con referencia alcanza
 * (un posteo con likes ocultos por el autor se mide por sus comentarios).
 * Empate: comentarios, como siempre.
 *
 * `level` es el nivel de esa métrica. "Se despegaron" (las tarjetas
 * destacadas de la tabla de Monitoreo) muestra solo los `alto`: la regla
 * del alcance, con su colchón y su piso, decide qué se destaca. No alcanza
 * con mirar la razón: una métrica puede llegar al corte de alto sin llegar
 * a su piso.
 * @returns {{ metric: 'likes'|'comments', label: string, level: 'alto'|'normal'|'bajo', ratio: number, best: number }|null}
 *   null si ninguna de las dos métricas tiene referencia.
 */
function highlightOf({ likes, comments } = {}) {
  const usable = (m) => Boolean(m && typeof HIGHLIGHT_RANK[m.level] === 'number' && Number.isFinite(m.ratio));
  const hasLikes = usable(likes);
  const hasComments = usable(comments);
  if (!hasLikes && !hasComments) return null;
  const beats = (a, b) => {
    const byLevel = HIGHLIGHT_RANK[a.level] - HIGHLIGHT_RANK[b.level];
    return byLevel !== 0 ? byLevel > 0 : a.ratio >= b.ratio;
  };
  const useComments = hasComments && (!hasLikes || beats(comments, likes));
  const chosen = useComments ? comments : likes;
  return {
    metric: useComments ? 'comments' : 'likes',
    label: useComments ? 'comentarios' : 'likes',
    level: chosen.level,
    ratio: chosen.ratio,
    best: chosen.ratio,
  };
}

module.exports = {
  BENCHMARK_POST_LIMIT,
  BENCHMARK_MIN_POSTS,
  BENCHMARK_MAX_AGE_DAYS,
  BENCHMARK_RECALC_DAYS,
  BENCHMARK_MODE,
  BENCHMARK_PROFILES_PER_RUN,
  MAX_ACCOUNTS_PER_CYCLE,
  REACH_RULE,
  median,
  benchmarkPlatformIds,
  buildAccountUniverse,
  selectAccountsForRecalc,
  usesProfiles,
  computeAccountStats,
  computeAccountStatsBatch,
  refreshStaleAccountStats,
  buildAccountStatsMap,
  classifyPostAgainstBenchmark,
  highlightOf,
  // Para el heartbeat del ciclo (Cambio G, ver src/scheduler.js).
  benchmarkLimiter,
};
