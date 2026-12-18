// ==========================================================================
// platforms/instagram.js — Adapter de Instagram para el monitoreo.
// --------------------------------------------------------------------------
// Fachada: el resto de la app (monitor, accountStats, metricsRefresh, db,
// server, frontend) ve el contrato de platforms/index.js y no sabe qué
// actor de Apify hay abajo. Hay dos proveedores con la misma interfaz y la
// misma forma normalizada de posteo, elegidos por IG_ACTOR (ver igActor.js):
//   - instagramApidojo.js (default): apidojo/instagram-scraper-api. Cobra
//     por consulta, trae seguidores en cada posteo y busca por palabra
//     clave (scrapeSearch).
//   - instagramApify.js: apify/instagram-scraper, el de siempre. Cobra por
//     resultado, seguidores por consulta aparte, sin búsqueda.
// La dependencia va en un solo sentido: monitor.js importa este módulo,
// nunca al revés. Apify es un detalle interno: el orquestador solo ve
// capabilities, isConfigured() y errores con `code`.
//
// Los métodos se delegan en el momento de la llamada (no se copian las
// funciones) y son propiedades normales del objeto exportado, así los tests
// pueden stubear instagram.scrapeAccount & co. como siempre. scrapeSearch se
// expone solo si el proveedor sabe buscar: el orquestador decide por
// `typeof platform.scrapeSearch === 'function'`, no por el nombre del actor.
//
// Dos excepciones al "un proveedor por IG_ACTOR", que van SIEMPRE por
// instagramApify.js (cobra por resultado y acepta varias URLs en un run):
//   - fetchPostDetails, el detalle de posteos sueltos para completar los
//     resultados de búsqueda que llegan sin caption (0,0023 por posteo contra
//     0,005 de apidojo);
//   - fetchProfiles, los perfiles del benchmark (0,0023 por cuenta contra
//     0,0075 de la consulta de perfil de apidojo; ver src/benchmarkMode.js).
// ==========================================================================

const { resolveIgActor } = require('./igActor');

const PLATFORM_ID = 'instagram';

const PROVIDERS = {
  apidojo: require('./instagramApidojo'),
  apify: require('./instagramApify'),
};

// Se resuelve al cargar el módulo (como el resto de la configuración por
// entorno). Un valor inválido tira acá; server.js lo valida antes con un
// mensaje claro.
const PROVIDER_ID = resolveIgActor();
const provider = PROVIDERS[PROVIDER_ID];

function isConfigured() {
  return Boolean((process.env.APIFY_API_TOKEN || '').trim());
}

const adapter = {
  id: PLATFORM_ID,
  label: 'Instagram',
  // Metadata propia de este adapter, no parte del contrato genérico.
  provider: PROVIDER_ID,
  actorId: provider.ACTOR_ID,
  /**
   * Qué sabe hacer esta plataforma (ver platforms/index.js). Instagram tiene
   * benchmark por cuenta (mediana de likes/comentarios), seguidores y
   * refresco de métricas de posteos ya guardados, con los dos proveedores.
   * Desde septiembre 2026 la detección NO consulta los perfiles de las
   * cuentas trackeadas ni recorre páginas de hashtag: lo único que busca
   * publicaciones nuevas es la lista `searches` (la lupita, scrapeSearch).
   * Cuentas y keywords/hashtags del config quedan como guía para el
   * clasificador. scrapeAccount sigue existiendo para el benchmark, el
   * refresco y la validación.
   */
  capabilities: { benchmark: true, followers: true, metricsRefresh: true, detectAccounts: false, detectHashtags: false },
  isConfigured,
  validateAccount: (account) => provider.validateAccount(account),
  validateHashtag: (tag) => provider.validateHashtag(tag),
  scrapeAccount: (username, options) => provider.scrapeAccount(username, options),
  scrapeHashtag: (tag, options) => provider.scrapeHashtag(tag, options),
  normalizePost: (raw, context) => provider.normalizePost(raw, context),
  buildProfileUrl: (username) => provider.buildProfileUrl(username),
  fetchAccountFollowers: (username) => provider.fetchAccountFollowers(username),
  // Siempre el actor oficial, con cualquier IG_ACTOR (ver el encabezado).
  fetchPostDetails: (urls) => PROVIDERS.apify.fetchPostDetails(urls),
  // Igual: los perfiles del benchmark (BENCHMARK_MODE=details).
  fetchProfiles: (accounts) => PROVIDERS.apify.fetchProfiles(accounts),
  // Igual: los perfiles de "Revisar perfiles" del análisis (src/perfilesRevision.js).
  fetchProfileFacts: (accounts) => PROVIDERS.apify.fetchProfileFacts(accounts),
  /**
   * Qué métricas expone esta plataforma, para que el frontend arme las
   * columnas leyendo de acá en vez de hardcodearlas, y para que el
   * orquestador sepa qué campos guardar y refrescar. `label` es el nombre
   * que se muestra en la UI; `primary` marca LA métrica a destacar de la
   * plataforma (en Instagram son los likes; en TikTok va a ser playCount).
   */
  metrics: [
    { key: 'likes', label: 'Likes', primary: true },
    { key: 'comments', label: 'Coment.', primary: false },
  ],
};

if (typeof provider.scrapeSearch === 'function') {
  adapter.scrapeSearch = (term, options) => provider.scrapeSearch(term, options);
}

/**
 * Levanta una búsqueda que quedó esperando en Apify (ver recoverSearchRun
 * del proveedor). El proveedor se elige por el ACTOR que lanzó la corrida
 * (la fila lo guarda), no por IG_ACTOR: una corrida lanzada con apidojo se
 * tiene que poder levantar aunque después se haya cambiado el actor.
 * @param {{ actor?: string|null, apifyRunId: string, termino: string, desdeIso?: string|null }} row
 */
adapter.recoverSearchRun = async (row) => {
  const owner = Object.values(PROVIDERS).find((p) => p.ACTOR_ID === (row && row.actor) && typeof p.recoverSearchRun === 'function');
  if (!owner) return { estado: 'desconocido', error: new Error(`no hay proveedor que levante corridas del actor ${(row && row.actor) || '(sin actor)'}`) };
  return owner.recoverSearchRun(row);
};

module.exports = adapter;
