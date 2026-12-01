// ==========================================================================
// platforms/index.js — Registro de adapters de plataforma.
// --------------------------------------------------------------------------
// Cada plataforma soportada por el monitoreo se registra acá con su adapter.
// El orquestador (src/monitor.js), el benchmark (src/accountStats.js), el
// refresco de métricas (src/metricsRefresh.js) y server.js recorren este
// registro: sumar una red es agregar el módulo al objeto PLATFORMS.
//
// CONTRATO DEL ADAPTER (ver instagram.js y x.js):
//   id            'instagram' | 'x' | ... — es el valor que se guarda en la
//                 columna `plataforma` y la clave de sección en
//                 config/monitoring.json.
//   label         Nombre para mostrar y para los prompts del clasificador.
//   capabilities  { benchmark, followers, metricsRefresh, detectAccounts,
//                 detectHashtags }: qué sabe hacer la plataforma ADEMÁS de
//                 detectar posteos, y con qué fuentes detecta. Con
//                 detectAccounts: false el orquestador NO consulta los
//                 perfiles de las cuentas trackeadas en la detección (son
//                 guía para el clasificador; Instagram desde septiembre
//                 2026); con detectHashtags: false no recorre páginas de
//                 hashtag. Ausentes valen true. Quien orquesta decide por
//                 acá, nunca por el nombre de la plataforma.
//   isConfigured() true si están las credenciales que necesita su fuente.
//                 Sin ellas, el ciclo la saltea con un aviso en vez de
//                 fallar fuente por fuente.
//   validateAccount(account), validateHashtag(tag)
//                 Tiran un Error con userMessage si no vale la pena guardar.
//   scrapeAccount(username, { resultsLimit, lookback })
//   scrapeHashtag(tag, { resultsLimit, lookback })
//   scrapeKeyword(keyword, { resultsLimit, lookback })   [opcional]
//   scrapeSearch(term, { resultsLimit, lookback })        [opcional]
//                 Búsqueda por palabra clave de la lista `searches` del
//                 config (Instagram con apidojo). Si el adapter no la
//                 expone, el orquestador avisa e ignora los términos.
//                 Devuelven posteos normalizados (ver normalizePost). Los
//                 dos parámetros son sugerencias del orquestador; cada
//                 adapter los traduce a su fuente o los pisa con su propio
//                 tope. Si la fuente devuelve cuota agotada / rate limit /
//                 credenciales inválidas, el error sale con `code` (ver
//                 platforms/errors.js): el orquestador lo trata como error
//                 de la plataforma entera, no de esa fuente.
//                 El orquestador pasa además, y cada adapter usa lo que
//                 entiende (lo demás lo ignora): `sinceIso` (el instante
//                 exacto desde el que pide esa fuente; `lookback` es lo
//                 mismo redondeado a días), `deadlineAt` (hasta cuándo se
//                 espera, uno para todas las fuentes de la red),
//                 `onRunStarted({ id })` (el id de la corrida, si la fuente
//                 es una corrida que se puede levantar después) y
//                 `onMeta({ rawItems, maxItems, until, parcial })` (lo que
//                 devolvió la consulta). Un error con `runPending` y
//                 `apifyRunId` dice que la corrida sigue y no se esperó más.
//   fetchProfiles(accounts)                               [opcional]
//                 Los perfiles de varias cuentas en una sola consulta, para
//                 el benchmark: { profiles: Map<cuenta en minúsculas,
//                 { status: ok | vacia | incompleta, followers, posts }>,
//                 parcial, results }. Una cuenta que no está en el mapa no
//                 vino en la respuesta. Sin este método, el benchmark usa
//                 scrapeAccount, cuenta por cuenta.
//   recoverSearchRun({ actor, apifyRunId, termino, desdeIso })   [opcional]
//                 Levanta una búsqueda que quedó esperando: { estado: ok |
//                 parcial | corriendo | perdida | desconocido, posts }.
//                 Nunca tira.
//   normalizePost(raw, { account, sourceType, sourceQuery })
//                 → { id, account, url, caption, hashtagsText, likes,
//                     comments, postedAt, postType, followers, imageUrl,
//                     sourceType, sourceQuery, ...métricas propias
//                     (retweets, views) }
//                 `followers`: seguidores del autor si la fuente los trae en
//                 el mismo posteo (Instagram con apidojo), si no null. El
//                 orquestador los usa como snapshot del posteo nuevo y para
//                 actualizar la caché account_followers (rememberFollowers).
//                 `imageUrl` [opcional]: link de la imagen del posteo (la
//                 foto, la portada de un reel, la primera de un carrusel;
//                 nunca un video), o null. El link vence: el orquestador lo
//                 usa enseguida para guardar la copia local
//                 (src/postImages.js, que además exige que el host esté en
//                 su lista para esa plataforma). Una plataforma que no lo
//                 manda no tiene fotos.
//                 `id` tiene que ser único ENTRE plataformas (X usa el
//                 prefijo "x:").
//                 sourceType le dice al orquestador cómo evaluar relevancia:
//                   'account'  posteo de una cuenta trackeada.
//                   'hashtag'  página/feed de descubrimiento (Instagram):
//                              trae todo lo que usa el tag, hay que filtrar.
//                   'keyword'  resultado de una búsqueda por término: la
//                              fuente ya lo validó, relevante sin que el
//                              clasificador decida. En X vale tanto para las
//                              keywords como para los hashtags (allá un
//                              hashtag es una búsqueda más), con el término
//                              en sourceQuery.
//                   'search'   búsqueda por palabra clave de Instagram
//                              (lista `searches`, scrapeSearch): Instagram
//                              asocia al término mucho contenido ajeno, así
//                              que se filtra como un hashtag (literal o
//                              semántica), con el término en sourceQuery.
//   fetchPostDetails(urls)                                [opcional]
//                 Detalle de posteos sueltos por URL, en una sola consulta:
//                 posteos normalizados con caption y métricas. El orquestador
//                 la usa para completar los resultados de 'search' que llegan
//                 sin caption (Instagram con apidojo) antes de evaluar
//                 relevancia; los cruza por id o por url. Tira si la consulta
//                 falla; un posteo que no vino simplemente falta.
//   buildProfileUrl(username)
//   fetchAccountFollowers(username) → number | null. Nunca tira. Es el
//                 camino de respaldo cuando los posteos no traen
//                 `followers`; un adapter cuya fuente los trae en cada
//                 posteo puede devolver null sin consultar nada.
//   metrics       [{ key, label, primary }]: qué métricas del posteo expone
//                 la plataforma. El orquestador guarda y refresca solo esas
//                 claves; el frontend va a armar las columnas leyendo de acá.
// ==========================================================================

const instagram = require('./instagram');
const x = require('./x');
const { platformForUrl } = require('./urlPlatform');

const PLATFORMS = { instagram, x };

const DEFAULT_PLATFORM_ID = 'instagram';

function getPlatform(id) {
  const platform = PLATFORMS[id];
  if (!platform) {
    const e = new Error(
      `Plataforma desconocida: "${id}". Soportadas: ${Object.keys(PLATFORMS).join(', ')}.`
    );
    e.userMessage = e.message;
    throw e;
  }
  return platform;
}

function listPlatformIds() {
  return Object.keys(PLATFORMS);
}

// platformForUrl vive en urlPlatform.js (sin dependencias, porque también lo
// usa db.js); se re-exporta acá para quien ya tiene el registro a mano.
module.exports = { getPlatform, listPlatformIds, DEFAULT_PLATFORM_ID, platformForUrl };
