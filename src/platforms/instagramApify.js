// ==========================================================================
// platforms/instagramApify.js — Proveedor apify/instagram-scraper del
// adapter de Instagram (IG_ACTOR=apify).
// --------------------------------------------------------------------------
// Es el código que tenía src/platforms/instagram.js antes del cambio de
// actor (septiembre 2026), movido acá SIN cambios de lógica: con
// IG_ACTOR=apify el monitoreo se comporta exactamente como antes. La
// fachada instagram.js elige entre este proveedor y instagramApidojo.js y
// expone el mismo contrato hacia el resto de la app (platforms/index.js).
//
// Este actor cobra por resultado devuelto (item del dataset, incluidos los
// items de error no_items / not_found) y no ofrece búsqueda por palabra
// clave: por eso no exporta scrapeSearch.
//
// fetchPostDetails (detalle de posteos sueltos por URL) y fetchProfiles
// (perfiles, para el benchmark) son las dos funciones de este archivo que se
// usan también con IG_ACTOR=apidojo: la fachada las expone siempre desde acá
// (ver instagram.js).
//
// NOTA sobre nombres de campos: igual que en src/apify.js, los nombres que
// devuelve el actor pueden variar según la versión (ver README). Si algo
// aparece vacío, revisar una corrida real en el panel de Apify.
// ==========================================================================

const { runActorSync, isQuotaExceededError } = require('../apify');

const PROVIDER_ID = 'apify';
const ACTOR_ID = 'apify~instagram-scraper';
// Tope del run de perfiles en Apify (viaja en el POST: lo corta Apify y deja
// lo que alcanzó a traer). Menor que APIFY_CALL_TIMEOUT_MS (300 s): que el
// run termine antes de que se deje de esperarlo.
const PROFILES_RUN_TIMEOUT_SECS = 240;
// Lo que el actor responde cuando la cuenta no existe o no muestra nada: es
// una respuesta, no un fallo.
const EMPTY_PROFILE_ERRORS = ['not_found', 'no_items'];

function buildProfileUrl(username) {
  return `https://www.instagram.com/${username}/`;
}

function buildHashtagUrl(tag) {
  return `https://www.instagram.com/explore/tags/${tag}/`;
}

/**
 * Corre el actor de ESTE proveedor (mismo runActorSync genérico de apify.js).
 * apify.js ya marca `code` (AUTH_INVALID / RATE_LIMITED / QUOTA_EXCEEDED, ver
 * platforms/errors.js); acá queda el respaldo por texto para la cuota, por
 * si el error llegara por otro camino sin código.
 */
async function runActor(input, options = {}) {
  try {
    return await runActorSync(input, { ...options, actorId: ACTOR_ID, plataforma: 'instagram' });
  } catch (err) {
    if (err && !err.code && isQuotaExceededError(err)) err.code = 'QUOTA_EXCEEDED';
    throw err;
  }
}

/**
 * Chequea contra Apify que la cuenta/hashtag realmente exista antes de
 * guardarla, para no quedar cada 4hs consultando una página inexistente por
 * un typo. El actor no tira error HTTP para esto: devuelve un item con
 * "error": "not_found" (cuentas) o "no_items" (hashtags) en vez de datos
 * reales, así que basta con mirar ese campo. Cuesta un resultado.
 */
async function validateAccount(account) {
  const items = await runActor({
    directUrls: [buildProfileUrl(account)],
    resultsType: 'posts',
    resultsLimit: 1,
  });
  const first = Array.isArray(items) && items[0];
  if (first && first.error) {
    const e = new Error(`Cuenta no encontrada: ${account}`);
    e.userMessage = `No encontramos la cuenta @${account} en Instagram. Revisá que esté bien escrita.`;
    throw e;
  }
}

async function validateHashtag(tag) {
  const items = await runActor({
    directUrls: [buildHashtagUrl(tag)],
    resultsType: 'posts',
    resultsLimit: 1,
  });
  const first = Array.isArray(items) && items[0];
  if (first && first.error) {
    const e = new Error(`Hashtag no encontrado: ${tag}`);
    e.userMessage = `No encontramos contenido para el hashtag #${tag}. Revisá que esté bien escrito.`;
    throw e;
  }
}

/**
 * Tipo de posteo (reel|imagen|carrusel), para el benchmark de
 * src/accountStats.js. Probamos varios nombres de campo posibles del actor
 * y si ninguno aparece, devolvemos null (misma filosofía "pick" que ya usa
 * normalizePost acá y en apify.js).
 */
function derivePostType(raw) {
  const productType = String(raw.productType || '').toLowerCase();
  if (productType === 'clips') return 'reel';
  if (productType === 'carousel_container') return 'carrusel';

  const type = String(raw.type || '').toLowerCase();
  if (type === 'sidecar') return 'carrusel';
  if (type === 'video') return 'reel';
  if (type === 'image') return 'imagen';

  if (typeof raw.isVideo === 'boolean') return raw.isVideo ? 'reel' : 'imagen';

  return null;
}

// Apify (apify/instagram-scraper) devuelve -1 en likesCount cuando el autor
// ocultó el contador de "me gusta" del posteo — no es un dato real, es un
// centinela de "no disponible" (confirmado: es un comportamiento documentado
// del actor, no un error de parseo nuestro). Lo tratamos igual que "sin
// dato" — null, nunca -1 ni 0 — para no inventar un valor ni contaminar la
// mediana de account_stats. No hay documentación de que commentsCount use el
// mismo centinela, pero por las dudas (y porque un comentario negativo nunca
// puede ser real) se aplica el mismo criterio ahí también.
function nullIfMissingSentinel(value) {
  return typeof value === 'number' && value < 0 ? null : value;
}

/**
 * Link de la imagen del posteo, para la copia local (src/postImages.js,
 * openspec/changes/monitoreo-fotos). displayUrl es la foto si el posteo es
 * una imagen, la portada si es un reel y la primera imagen si es un
 * carrusel; de respaldo, la primera de `images` (las piezas de un carrusel).
 * Nunca videoUrl: no se bajan videos. null si la respuesta no trae imagen
 * (y entonces el posteo queda sin foto: no se pide nada más).
 */
function pickImageUrl(raw) {
  const isLink = (value) => typeof value === 'string' && /^https?:[/][/]/i.test(value.trim());
  if (isLink(raw.displayUrl)) return raw.displayUrl.trim();
  const first = Array.isArray(raw.images) ? raw.images.find(isLink) : null;
  return first ? first.trim() : null;
}

/**
 * Dado un item crudo del actor (resultsType: 'posts'), lo deja en el formato
 * predecible que espera el orquestador (ver platforms/index.js). Mismo estilo
 * defensivo ("pick" con varias alternativas) que normalizePost() en
 * src/apify.js.
 *
 * Este actor no trae seguidores a nivel de posteo: `followers` queda null y
 * el benchmark los consulta aparte (fetchAccountFollowers). `imageUrl` es
 * el link (que vence) de la imagen del posteo; ver pickImageUrl.
 */
function normalizePost(raw, { account, sourceType, sourceQuery = null }) {
  const pick = (...values) => values.find((v) => v !== undefined && v !== null && v !== '');
  const shortCode = pick(raw.shortCode, raw.code);
  const id = String(pick(raw.id, shortCode, raw.pk));
  const url = pick(raw.url, shortCode && `https://www.instagram.com/p/${shortCode}/`);
  const hashtags = Array.isArray(raw.hashtags) ? raw.hashtags.join(' ') : '';

  return {
    id,
    account: pick(raw.ownerUsername, raw.owner && raw.owner.username, account, 'N/D'),
    url,
    caption: pick(raw.caption, ''),
    hashtagsText: hashtags,
    likes: nullIfMissingSentinel(pick(raw.likesCount, null)),
    comments: nullIfMissingSentinel(pick(raw.commentsCount, null)),
    postedAt: pick(raw.timestamp, null),
    postType: derivePostType(raw),
    followers: null,
    imageUrl: pickImageUrl(raw),
    sourceType,
    sourceQuery,
  };
}

/**
 * Solo scrapea — el filtrado de relevancia se hace después, en el
 * orquestador (runMonitoringCycle).
 *
 * `lookback` usa la sintaxis del actor ("1 day"); `undefined` = sin filtro
 * de fecha (camino del benchmark, que filtra los 3 meses por su cuenta).
 */
async function scrapeAccount(username, { resultsLimit, lookback }) {
  const items = await runActor({
    directUrls: [buildProfileUrl(username)],
    resultsType: 'posts',
    resultsLimit,
    onlyPostsNewerThan: lookback,
    skipPinnedPosts: true,
  });

  // Cuando no hay posteos nuevos (o la cuenta no tiene datos en esa
  // ventana), el actor devuelve un item con "error": "no_items"/"not_found"
  // en vez de un posteo real — hay que descartarlo, si no queda guardado
  // como si fuera un posteo (con el link del perfil en vez de uno real).
  return (Array.isArray(items) ? items : [])
    .filter((raw) => !raw.error)
    .map((raw) => normalizePost(raw, { account: username, sourceType: 'account' }));
}

async function scrapeHashtag(tag, { resultsLimit }) {
  const items = await runActor({
    directUrls: [buildHashtagUrl(tag)],
    resultsType: 'posts',
    resultsLimit,
  });

  return (Array.isArray(items) ? items : [])
    .filter((raw) => !raw.error)
    .map((raw) => normalizePost(raw, { account: null, sourceType: 'hashtag' }));
}

/**
 * Cantidad de seguidores de una cuenta. Los items de "posts" de este actor
 * NO traen este dato (solo ownerFullName/ownerUsername/ownerId a nivel de
 * posteo) — hace falta una corrida aparte con resultsType "details" sobre
 * la URL del perfil, que devuelve followersCount en el nivel superior del
 * item. La llama accountStats.computeAccountStats con la cadencia del
 * benchmark, solo cuando los posteos no trajeron el dato.
 *
 * Nunca tira: sin token de Apify, cuenta privada, actor caído o cualquier
 * otro error, devuelve null (la columna de seguidores queda en "-", el
 * resto del ciclo de monitoreo sigue sin verse afectado).
 * @returns {Promise<number|null>}
 */
async function fetchAccountFollowers(username) {
  try {
    const items = await runActor({
      directUrls: [buildProfileUrl(username)],
      resultsType: 'details',
      resultsLimit: 1,
    });
    const raw = (Array.isArray(items) && items[0]) || null;
    if (!raw || raw.error) return null;
    const value = Number(raw.followersCount);
    return Number.isFinite(value) ? value : null;
  } catch (err) {
    console.error(`No se pudieron traer los seguidores de @${username}:`, err.message);
    return null;
  }
}

/**
 * Detalle de posteos sueltos por URL (caption, hashtags, contadores), todos
 * en UN solo run: un item por URL. Lo usa el orquestador para completar los
 * resultados de la búsqueda por palabra clave de apidojo, que llegan sin
 * caption ni contadores (enrichSearchResults en src/monitor.js). Es el mismo
 * input que usa el análisis de publicación para los datos del posteo.
 *
 * Va con ESTE actor aunque IG_ACTOR sea apidojo: cobra por resultado (0,0023
 * por posteo en Starter contra 0,005 de la consulta de posteo suelto de
 * apidojo) y acepta varias URLs en un run. Verificado con el mismo reel por
 * los dos actores (test/fixtures/apify/post-detail.json).
 *
 * Los items de error (posteo borrado o privado) se descartan: quien llama
 * cruza por id o por url y ve cuáles faltan. Tira si el run falla.
 * @param {string[]} urls URLs de posteos (/p/{code}/)
 * @returns {Promise<object[]>} posteos normalizados, sourceType 'search'
 */
async function fetchPostDetails(urls) {
  const unique = [...new Set((Array.isArray(urls) ? urls : []).map((u) => String(u || '').trim()).filter(Boolean))];
  if (unique.length === 0) return [];
  const items = await runActor({
    directUrls: unique,
    resultsType: 'posts',
    resultsLimit: 1,
  });
  return (Array.isArray(items) ? items : [])
    .filter((raw) => raw && !raw.error && (raw.id || raw.shortCode || raw.code || raw.pk))
    .map((raw) => normalizePost(raw, { account: null, sourceType: 'search' }));
}

/** Nombre de usuario de una URL de perfil, en minúsculas; null si no lo es. */
function usernameOfProfileUrl(url) {
  const m = /^https?:[/][/](?:www[.])?instagram[.]com[/]([A-Za-z0-9._]+)[/]?(?:[?#].*)?$/i.exec(String(url || '').trim());
  return m ? m[1].toLowerCase() : null;
}

/** De qué cuenta PEDIDA es un item de perfil: por la URL con la que se lo pidió y, de respaldo, por su nombre. */
function requestedAccountOf(raw, pedidas) {
  const candidatas = [usernameOfProfileUrl(raw.inputUrl), usernameOfProfileUrl(raw.url), String(raw.username || '').trim().toLowerCase()];
  return candidatas.find((c) => c && pedidas.has(c)) || null;
}

/** Un item de perfil, en la forma que usa el benchmark (ver fetchProfiles). */
function profileOf(raw, account) {
  if (raw.error) {
    return { status: EMPTY_PROFILE_ERRORS.includes(String(raw.error)) ? 'vacia' : 'incompleta', followers: null, posts: [] };
  }
  const n = raw.followersCount === null || raw.followersCount === undefined ? NaN : Number(raw.followersCount);
  const followers = Number.isFinite(n) && n >= 0 ? n : null;
  const posts = (Array.isArray(raw.latestPosts) ? raw.latestPosts : [])
    .filter((p) => p && !p.error && (p.id || p.shortCode))
    .map((p) => normalizePost(p, { account, sourceType: 'account' }));
  if (posts.length > 0) return { status: 'ok', followers, posts };
  if (raw.private === true) return { status: 'vacia', followers, posts };
  return { status: Number(raw.postsCount) > 0 ? 'incompleta' : 'vacia', followers, posts };
}

const PROFILE_RANK = { incompleta: 0, vacia: 1, ok: 2 };

/**
 * Perfiles de varias cuentas en UN solo run (resultsType 'details'), para el
 * benchmark (src/accountStats.js, BENCHMARK_MODE=details). Va SIEMPRE por
 * este actor, con cualquier IG_ACTOR: cada perfil es un resultado (0,0023 en
 * Starter) y trae los seguidores y las últimas 12 publicaciones con sus
 * números (contra 0,0075 de la consulta de perfil de apidojo, 15 posteos).
 *
 * Flujo asincrónico: el id del run queda en apify_calls y, si Apify corta el
 * run, se usa lo que alcanzó a traer (`parcial: true`). Tira si el run falla
 * sin dejar nada, con el mismo `code` de siempre (cuota, clave…).
 *
 * `status` de cada cuenta:
 *   - 'ok'         trajo publicaciones (y los seguidores).
 *   - 'vacia'      no existe, es privada o no publicó nada.
 *   - 'incompleta' el perfil dice que tiene publicaciones y no vino ninguna,
 *                  o el item es un error que no dice nada de la cuenta.
 * Una cuenta que no está en `profiles` no vino en la respuesta.
 * @param {string[]} accounts
 * @returns {Promise<{ profiles: Map<string, { status: string, followers: number|null, posts: object[] }>, parcial: boolean, results: number }>}
 *   `profiles`, por cuenta en minúsculas; `results`, lo que cobra el actor.
 */
async function fetchProfiles(accounts) {
  const { pedidas, items, parcial } = await runProfiles(accounts);
  const profiles = new Map();
  for (const raw of items) {
    const key = raw && typeof raw === 'object' ? requestedAccountOf(raw, pedidas) : null;
    if (!key) continue;
    const profile = profileOf(raw, pedidas.get(key));
    const previo = profiles.get(key);
    if (!previo || PROFILE_RANK[profile.status] > PROFILE_RANK[previo.status]) profiles.set(key, profile);
  }
  return { profiles, parcial, results: items.length };
}

/** UN run de perfiles (resultsType 'details'): lo comparten fetchProfiles y fetchProfileFacts. */
async function runProfiles(accounts) {
  const pedidas = new Map();
  for (const account of Array.isArray(accounts) ? accounts : []) {
    const name = String(account || '').trim();
    if (name && !pedidas.has(name.toLowerCase())) pedidas.set(name.toLowerCase(), name);
  }
  if (pedidas.size === 0) return { pedidas, items: [], parcial: false };

  let items;
  let parcial = false;
  try {
    items = await runActor(
      { directUrls: [...pedidas.values()].map(buildProfileUrl), resultsType: 'details', resultsLimit: 1 },
      { asincronico: true, runTimeoutSecs: PROFILES_RUN_TIMEOUT_SECS }
    );
  } catch (err) {
    // Apify cortó el run: lo que dejó se cobró, que no se pierda.
    if (!(err && Array.isArray(err.partialItems) && err.partialItems.length > 0)) throw err;
    items = err.partialItems;
    parcial = true;
  }
  return { pedidas, items: Array.isArray(items) ? items : [], parcial };
}

function numeroONull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Los datos de perfil de varias cuentas en UN run, para "Revisar perfiles"
 * del análisis de publicación (src/perfilesRevision.js, diciembre 2026).
 * Mismo actor y misma tarifa que fetchProfiles (0,0023 por perfil); acá no
 * interesan las publicaciones sino lo que dice el perfil.
 * @param {string[]} accounts
 * @returns {Promise<{ perfiles: Map<string, object>, parcial: boolean, results: number }>}
 *   Por cuenta en minúsculas: `{ existe, seguidores, seguidos, posteos,
 *   privada, verificada, conFoto, nombre, bio, links }` (los números, null
 *   sin dato). Una cuenta que no vino no está en el mapa; una que no existe
 *   o no se pudo leer, `existe: false`.
 */
async function fetchProfileFacts(accounts) {
  const { pedidas, items, parcial } = await runProfiles(accounts);
  const perfiles = new Map();
  for (const raw of items) {
    const key = raw && typeof raw === 'object' ? requestedAccountOf(raw, pedidas) : null;
    if (!key) continue;
    if (raw.error) {
      if (!perfiles.has(key)) perfiles.set(key, { existe: false, error: String(raw.error).slice(0, 60) });
      continue;
    }
    perfiles.set(key, {
      existe: true,
      seguidores: numeroONull(raw.followersCount),
      seguidos: numeroONull(raw.followsCount),
      posteos: numeroONull(raw.postsCount),
      privada: raw.private === true,
      verificada: raw.verified === true,
      conFoto: Boolean(raw.profilePicUrl || raw.profilePicUrlHD),
      nombre: typeof raw.fullName === 'string' ? raw.fullName.slice(0, 120) : '',
      bio: typeof raw.biography === 'string' ? raw.biography.slice(0, 300) : '',
      links: Array.isArray(raw.externalUrls) ? raw.externalUrls.length : 0,
    });
  }
  return { perfiles, parcial, results: items.length };
}

module.exports = {
  id: PROVIDER_ID,
  ACTOR_ID,
  buildProfileUrl,
  buildHashtagUrl,
  validateAccount,
  validateHashtag,
  scrapeAccount,
  scrapeHashtag,
  normalizePost,
  derivePostType,
  pickImageUrl,
  fetchAccountFollowers,
  fetchPostDetails,
  fetchProfiles,
  fetchProfileFacts,
};
