# Social Listening App — guía para trabajar en este repo

App Node (Express + `node:sqlite`, sin paso de build) que analiza
publicaciones de Instagram y X y monitorea menciones del Jefe de Gobierno
porteño. Todo va en castellano rioplatense: comentarios del código, commits,
README y esta guía. El README explica cada módulo; acá está lo que hay que
saber antes de tocar algo.

## Cómo se trabaja acá

- `npm test` corre `node --test test/*.test.js`. Cada archivo es un proceso
  propio: fija sus variables de entorno (base y config en tempfiles vía
  `MONITORING_DB_PATH`, `MONITORING_CONFIG_PATH`, `MONITORING_X_CONFIG_PATH`)
  ANTES de los `require`, y stubea el clasificador (`src/classifier.js`),
  los adapters (sobre el objeto del módulo) y `global.fetch`. Ningún test
  toca `data/monitoring.db` ni `config/monitoring.json`, ni llama a Apify o
  a un LLM. La suite tiene que pasar también con `IG_ACTOR=apify`.
- En la notebook del dueño, la suite con el paralelismo por defecto (7
  procesos a la vez) congeló Windows dos veces (25/10/2026). Se corre en
  modo liviano, un actor por vez y con la salida a un archivo:
  `cmd /c start "" /belownormal /b /wait node --test --test-concurrency=2 "test/*.test.js"`
  (los procesos hijos heredan la prioridad baja; tarda lo mismo, unos 20
  s). Los tests dejan sus carpetas `sl-*` en `%TEMP%` y no las borran.
- Nada corre contra Apify real (ni tests, ni scripts, ni el server) sin
  autorización explícita del dueño; cada prueba real se pide con el costo
  estimado.
- Un commit por paso, mensajes en castellano; nunca mergear a `main` sin
  confirmación. `.env`, `data/` y backups no se versionan.
- Scripts sueltos, pruebas a mano y revisiones (de una persona o de un
  agente) trabajan con una COPIA de la base fuera del repo, nunca con
  `data/monitoring.db`, y sin `require` de módulos que la abran:
  `src/db.js` la abre en escritura y corre sus migraciones apenas se lo
  carga, y lo cargan otros módulos de `src/` (por ejemplo
  `src/accountStats.js`). Para usar código del backend, fijar
  `MONITORING_DB_PATH` a la copia ANTES del `require`, como hacen los tests.
- Los cambios grandes se registran en `openspec/changes/<nombre>/`
  (proposal, design, tasks, spec), con el formato de los que ya están.

## Instagram: dos actores de Apify

- **Monitoreo** (detección, benchmark, refresco de métricas, validación de
  cuentas y hashtags, `scripts/recalc-account-stats.js`): el actor lo elige
  `IG_ACTOR` (`src/platforms/igActor.js`). Default `apidojo` =
  `apidojo/instagram-scraper-api` (`src/platforms/instagramApidojo.js`);
  `apify` = `apify/instagram-scraper` (`src/platforms/instagramApify.js`, el
  comportamiento anterior, sin cambios). `src/platforms/instagram.js` es la
  fachada: monitor, accountStats, metricsRefresh, db, server y frontend no
  saben qué actor hay abajo. Un valor desconocido aborta el arranque. Dos
  consultas van SIEMPRE por el oficial, con cualquier `IG_ACTOR`: el detalle
  de posteos sueltos (`fetchPostDetails`) y los perfiles del benchmark
  (`fetchProfiles`, ver "Benchmark por perfiles en lotes").
- **Análisis de publicación** (`src/apify.js` → `fetchAnalysisPost` y
  `fetchAnalysisComments`, que llama `src/analysisJob.js` desde
  `POST /api/analyze`): la publicación, SIEMPRE `apify/instagram-scraper`;
  los comentarios, desde la fase G, `apify/instagram-comment-scraper` con
  `includeNestedComments` (`COMMENTS_ACTOR`): apidojo no devuelve
  comentarios y el oficial no trae las respuestas. No migrarlos. Ver
  "Análisis de publicación de Instagram".
- Todas las llamadas pasan por `runActorSync` (`src/apify.js`), con la
  clave en `Authorization: Bearer` y nunca en la dirección: cola global
  de `APIFY_MAX_CONCURRENT` runs, un reintento del 402
  `concurrent-runs-limit-exceeded`, y registro de cada llamada en
  `apify_calls`. El actor apidojo va por el flujo asincrónico (arrancar el
  run, esperar, bajar los items) para guardar el `apify_run_id`; el costo
  real (`usd_real`) NO se lee al terminar (Apify lo asienta con demora):
  lo concilia `apifyCost.reconcileRealCosts` al cerrar el ciclo siguiente
  o `node scripts/costo-apify.js --conciliar`. `APIFY_REAL_COST=0` lo apaga.
  El oficial sigue con `run-sync-get-dataset-items`. Una llamada con un tope
  de tiempo propio mayor que 300 s (`runActorSync(input, { timeoutMs })`:
  los comentarios del análisis, `ANALISIS_COMMENTS_TIMEOUT_MS`, 30 min) va
  SIEMPRE por el asincrónico, también con `APIFY_REAL_COST=0`: el
  sincrónico de Apify corta a los 300 s.
- **El id del run no se pierde** (noviembre 2026, `ventana-por-fuente`). En
  el asincrónico el `POST` que arranca el run va sin espera; apenas vuelve,
  la fila de `apify_calls` se abre con el id (`estado` `en_curso`,
  `apifyCost.openApifyCall`) y se avisa a quien llamó (`onRunStarted`): si
  el proceso muere ahí, el gasto ya quedó anotado. El seguimiento (`GET
  /actor-runs/{id}`) tiene plazo propio (`deadlineAt` o `timeoutMs`), y un
  5xx, 408, 429, corte de red o tiempo agotado de ESA lectura se reintenta a
  los 5, 10, 20 y 30 s (`APIFY_POLL_RETRY_MS` solo para tests); un 401, 403
  o 404, no. Al vencer el plazo tira `TIMEOUT` con `apifyRunId` y
  `runPending`, y NO aborta el run. Un run que Apify termina `FAILED`,
  `ABORTED` o `TIMED-OUT` entrega lo que dejó (`err.partialItems`). El
  `POST` nunca se reintenta (crearía otro run pago), salvo el 402 por runs
  simultáneos, que no creó nada. `apify_calls.estado`: `en_curso` | `ok` |
  `error` | `esperando` | `parcial` | `recuperada` | `perdida` (NULL en las
  filas anteriores, que se leen por `ok`; una recuperada queda con `ok = 1`
  y sus resultados, así las sumas de siempre no cambian); `max_items` y
  `until`, lo que se pidió. Las búsquedas del monitoreo van SIEMPRE por acá
  (`asincronico`, `recuperable`), también con `APIFY_REAL_COST=0`. Lecturas
  sin cola ni fila: `fetchRun`, `fetchDatasetItems`, `listActorRuns`.

## Fuentes de detección de Instagram (`config/monitoring.json`, sección `instagram`)

Desde septiembre 2026 **lo único que busca publicaciones nuevas en Instagram
es `searches`** (la lupita: búsqueda por palabra clave nativa, solo con
apidojo, `scrapeSearch`; una consulta cobrada por término y por ciclo;
`sourceType 'search'`, motivo `Búsqueda: <término>`; con `IG_ACTOR=apify` se
ignoran con aviso y no se detecta nada). La ventana, la espera, el tope y
la marca de cada búsqueda son POR FUENTE desde noviembre 2026 (ver
"Detección por fuente"): cada búsqueda retoma desde SU última detección
exitosa, con techo `MONITOR_LOOKBACK_MAX` (30 días), y sin detección previa
mira `MONITOR_LOOKBACK` (1 día). `accounts` (cuentas trackeadas) y
`keywords` (con o sin `#`) NO se consultan en la detección: son guía para el
clasificador (pista de cuenta trackeada / coincidencia literal, ver
"Clasificación con contexto"). Lo declara el adapter en
`capabilities.detectAccounts` / `detectHashtags` (Instagram: false; X: true,
allá cada cuenta es `from:handle` y cada keyword o hashtag una búsqueda de
Grok); el orquestador decide por ahí, nunca por el nombre de la red. Un
resultado de búsqueda sin caption (ni después del detalle) se descarta,
salvo que tenga portada y la foto de respaldo esté encendida: ahí lo
clasifica el modelo mirando la imagen (ver "Foto de respaldo y cuentas
excluidas"). El
benchmark trabaja sobre las cuentas que aparecen en `detected_posts`, con su
perfil (ver "Benchmark por perfiles en lotes"; `scrapeAccount` sigue
existiendo para su modo anterior, para validar cuentas al agregarlas y para
el refresco en modo perfil). El refresco de métricas pide cada publicación vencida por su URL al
actor oficial (ver "Refresco de métricas por URL").

Relevancia y dedupe viven en `src/monitor.js` (`evaluateRelevance`; si un
posteo llega por varias fuentes gana `keyword` (X) > `account` > `hashtag`
= `search`). Los seguidores vienen en los posteos de perfil de apidojo
(`owner.followerCount`, solo en consultas de perfil) y actualizan
`account_followers` y los posteos ya guardados de esa cuenta en cualquier
fase (`monitor.rememberFollowers`; antes solo el benchmark propagaba). Ese
número es el del perfil CONSULTADO: en un posteo en colaboración (owner
distinto de la cuenta consultada) el actor lo repite, así que el proveedor
deja `followers` en null para esos items.

Los resultados de búsqueda llegan recortados (caption, likes y comentarios
en null aunque el posteo los tenga). `monitor.enrichSearchResults` pide el
detalle de los NUEVOS (ni en `detected_posts` ni en `search_seen`) en un
solo run por ciclo con todas las URLs, `instagram.fetchPostDetails`, fase
`busqueda`. Ese detalle va SIEMPRE por `apify/instagram-scraper` (0,0023
por posteo en Starter y varias URLs por run, contra 0,005 de apidojo), con
cualquier `IG_ACTOR`: es la única función de `instagramApify.js` que la
fachada expone con apidojo activo. Tope por ciclo `SEARCH_ENRICH_LIMIT`
(100; 0 lo apaga; los más nuevos primero, el resto al ciclo siguiente solo
si la búsqueda lo vuelve a traer: por eso es holgado).
`search_seen` anota lo ya pagado (`guardado` | `descartado` | `sin_caption`
| `sin_detalle` | `excluido`, este último de una cuenta excluida, sin
pasar por el modelo): un descartado no se vuelve a consultar ni a evaluar; se
purga a los 100 días (`SEARCH_SEEN_TTL_DAYS`; era 30: Estadísticas cuenta
los descartados por término en períodos de hasta 90 días). Si el run del
detalle falla entero no se anota nada. Desde noviembre 2026 anota además lo
que decidió el modelo: `posted_at`, `motivo`, `llm_usd`, `run_id` y
`terminos` (JSON: todos los términos que lo trajeron; el primero es `term`,
el del motivo). `monitor.guardarEvaluado` es el final de la tubería: guarda
y marca `guardado`, o marca `descartado` si había texto y el modelo dijo que
no (solo `sourceType 'search'`: X no escribe en la tabla; sin texto no hubo
decisión y no se anota). Un posteo que ya estaba en `search_seen` al empezar
el ciclo no se vuelve a evaluar: solo se le suman los términos que lo
trajeron esta vez (`db.addSearchSeenTerms`). Por eso una búsqueda puede
pedir una ventana que se pisa con la anterior sin volver a pagar
clasificaciones (antes, las búsquedas que ya traían el texto no anotaban
nada y cada corrida volvía a clasificar los mismos descartados).

## Detección por fuente (noviembre 2026)

Rama `ventana-por-fuente`, SDD en `openspec/changes/ventana-por-fuente/`
(con la evidencia: las corridas #55 y #56 del piloto, con búsquedas cortadas
a los 300 s que en Apify terminaron bien y se cobraron, y la sonda del
16/11/2026). Cada consulta de detección (una búsqueda de Instagram; en X,
cada cuenta, hashtag y keyword) es una "fuente", con su fila, su ventana y
su marca.

- **Registro** (`monitoring_run_sources`, una fila por consulta): `run_id`,
  `plataforma`, `tipo` (busqueda | cuenta | hashtag | keyword | detalle |
  plataforma), `fuente`, `clave`, `intento` (2 = la segunda consulta por
  tope lleno), `estado` (en curso | ok | esperando | parcial | fallo |
  recuperada | perdida | sin_fuente), `motivo` (código corto: TIMEOUT,
  HTTP_502, RED, AUTH_INVALID, QUOTA_EXCEEDED, RATE_LIMITED, RUN_FAILED,
  NO_LANZADA, SIGUE_EN_APIFY…), `detalle` (hasta 200 caracteres, para el log
  y los scripts: NUNCA sale por la API), `actor`, `apify_run_id`,
  `desde_iso`, `until`, `tope`, `items`, `nuevos`, `tope_lleno`,
  `hueco_desde`, `recuperada_en`, `recuperada_at` y los tiempos. Una fila
  `plataforma` dice que esa red no buscó nada (NOT_CONFIGURED, SIN_BUSQUEDA,
  SIN_FUENTES); una `detalle`, que falló el pedido del texto. Las corridas
  anteriores se completaron UNA vez desde `apify_calls` (marca
  `fuentes_por_corrida_backfill`). `monitoring_runs.error_code`: el código
  si el ciclo entero tiró.
- **Estado de la corrida** (`src/runStatus.js`, puro como `reachRule.js`):
  `estadoCorrida(run, fuentes, { runIdEnCurso })` por red: `en curso` o
  `interrumpida` > `cortada` (cuota) > `incompleta` > `ok`. Incompleta:
  alguna fuente en fallo, esperando, parcial, recuperada o perdida; una fila
  `plataforma`; un tope lleno sin cubrir; un hueco por el techo de la
  ventana; o `error_code`. Una corrida sin filas da `ok`. Las fallas del
  benchmark, el refresco o las fotos NO la marcan. `resumenFallidas` arma
  los textos para una persona (`titulo`, `chip`, `frase`, `nota`, `tooltip`,
  `pipeline`, `lineas`…) y `resumenParaLog`, la cola de `[ciclo] fin`. Una
  búsqueda que Apify cortó es "Apify cortó N", no "falló". Tampoco "falló"
  un término que el ciclo salteó porque su corrida anterior sigue en Apify
  (fila `fallo` + `SIGUE_EN_APIFY`): se cuenta y se nombra con las que
  siguen en Apify. Una que se levantó después A MEDIAS (`parcial` con
  `recuperada_en`) cuenta como levantada, no como "respondió", en su
  corrida original. Un tope lleno dice qué pasó con su segunda consulta:
  "lo que falta sigue en Apify" mientras espera y "lo que faltaba se
  levantó en una corrida posterior" si la cubrió (`topeLleno[].segundaEnApify`
  y `topeCubierto` de `contar`). `tituloLineas` es el título de la lista de
  líneas ("Búsquedas que fallaron" solo si todas lo son; si no, "Qué faltó
  en esa corrida"): el frontend no lo decide mirando el texto. El frontend
  no calcula el estado: lo recibe (`lastRunEstado` y `lastRunFallidas` en
  `/api/monitoring/status`; `estado`, `fallidas` y `recuperadas` en
  `lastRun`; `estado` y `fallidas` por corrida en `/api/inicio`), siempre
  con el motivo en texto para una persona, nunca el error crudo: la
  respuesta de `POST /api/monitoring/run-now` tampoco trae el motivo en
  código de cada fuente (el scheduler le saca `fuentes`). En el inicio (sin
  plataforma) la hora es la de la última corrida de cualquier red y el
  estado va solo si es de ESA corrida (`lastRun.estadoDeLaEscucha`): una
  corrida a mano de una red en pausa no se muestra con lo que falló en otra.
- **Ventana y marca por fuente** (`monitor.detectionWindowFor(red, { tipo,
  fuente, now, cubiertoHasta })`): la marca es
  `detection_last_success:<red>:<tipo>:<clave>` en `refresh_state`
  (`monitor.sourceMarkKey`; la clave, normalizada como la config: trim,
  minúsculas, sin `@` ni `#`). Desde = max(ahora − `MONITOR_LOOKBACK_MAX`,
  min(base, ahora − `MONITOR_MIN_WINDOW`)), con base = max(marca,
  `cubiertoHasta`) o, sin marca, ahora − `MONITOR_LOOKBACK`. Devuelve
  también `origen` (primera | marca | minimo | techo) y `huecoDesde` si el
  techo recortó. `MONITOR_MIN_WINDOW` (default 1 día: lo de siempre) es lo
  mínimo que mira hacia atrás cada consulta. La marca avanza al final de la
  detección de la red: ok → inicio del ciclo; fallo, esperando o salteada →
  no avanza (una fuente sin marca que falla queda con la marca en el inicio
  de su ventana); recuperada → max(marca, lanzamiento de esa corrida);
  parcial → no avanza la primera vez y sí la segunda seguida (también si la
  corrida quedó `esperando` y se la ve cortada recién al levantarla: se
  mira el intento anterior de ese término, `intentoAnterior`); tope lleno
  sin cubrir → avanza y queda registrado; si falló el detalle de los
  resultados sin texto, las búsquedas de este ciclo que los trajeron NO
  avanzan (`advanceSourceMarks`, `retener`): la corrida siguiente vuelve a
  pedir esa ventana. La marca de la red
  (`detection_last_success:<red>`) se sigue escribiendo, solo cuando TODAS
  las fuentes avanzaron: es la que usa el código anterior si se vuelve
  atrás. Migración (`migrateDetectionMarks`, marca
  `detection_por_fuente:<red>`): la primera vez, cada fuente configurada
  arranca en la marca de la red, así la primera corrida después del deploy
  no pide más atrás que la que habría corrido sin el cambio (decisión del
  dueño: el hueco del 5 al 15/11/2026 queda sin cubrir); si el valor
  guardado no coincide con la marca de la red, corrió código anterior en el
  medio y cada fuente pasa a max(su marca, la de la red). La excepción son
  las keywords de X, que el código anterior pedía siempre con
  `MONITOR_LOOKBACK`: una sin marca propia no hereda la de la red, arranca
  como fuente nueva. Sacar una fuente, o darla de alta de nuevo, borra su
  marca (`forgetSourceMark`); agregar un término que YA está configurado no
  la toca. Dos entradas con la misma clave son la misma fuente («gcba» y
  «#gcba»; en las keywords, además, del mismo tipo): la segunda no entra
  (`addSearch`, `addKeyword`) y, si el archivo trae las dos, el ciclo
  consulta una sola y lo avisa. Las marcas de fuentes que ya no están se
  limpian al empezar el ciclo.
- **`until` y `applyWindow`** (`instagramApidojo.js`): `until` es el día UTC
  en que arranca la ventana (`untilDateFor`, desde el `sinceIso`), calculado
  una vez por consulta; `applyWindow(posts, until)` se queda con todo lo
  publicado desde las 00:00 UTC de ese día, que es lo que se pagó (antes
  recortaba en "ahora menos N días" y tiraba lo ya cobrado). La respuesta de
  `scrapeSearch` lleva una meta no enumerable `{ rawItems, maxItems, until,
  apifyRunId }`.
- **Espera y recuperación** (`src/searchWait.js`): `SEARCH_WAIT_MS` (15 min,
  piso 1 s) es UNA espera para toda la detección de la red (`deadlineAt`
  compartido, también con las segundas consultas): una búsqueda que no
  consiguió cupo al vencer no se lanza (`NO_LANZADA`).
  `SEARCH_RUN_TIMEOUT_SECS` (3600) viaja en el `POST`: Apify corta el run
  ahí. Lo que no terminó queda `esperando` con su run. Al empezar la
  detección, `monitor.recoverPendingSearchRuns` relee cada fila `esperando`
  (y las `en curso` de ciclos anteriores) con `adapter.recoverSearchRun`,
  que elige el proveedor por el `actor` de la fila, no por `IG_ACTOR`:
  `SUCCEEDED` → sus posteos entran como candidatos a la tubería del ciclo
  (dedupe → detalle → clasificación → `guardarEvaluado`), la fila pasa a
  `recuperada` y la búsqueda de este ciclo arranca desde que esa corrida se
  lanzó (`cubiertoHasta`); sigue corriendo → ese término se saltea (fila
  `fallo` con motivo `SIGUE_EN_APIFY`: no se paga dos veces); cortada por
  Apify → entra lo que dejó, `parcial`; 404 → `perdida`; no se pudo leer →
  se reintenta en el ciclo siguiente y, a los 7 días, `perdida`; el término
  ya no está configurado → `sin_fuente`. La fila se cierra DESPUÉS de
  procesar sus posteos (`cerrarRecuperadas`): si el ciclo se corta en el
  medio, el siguiente la vuelve a levantar. Y NO se cierra si le quedaron
  resultados sin texto sin procesar (falló el detalle, o quedaron fuera de
  su tope): sigue `esperando` y el ciclo siguiente relee su dataset, gratis,
  hasta 2 días desde su lanzamiento (`RECOVER_REREAD_MS`). Una levantada
  que había llenado su tope queda con `tope_lleno` (la marca avanza igual:
  no se vuelve a pagar esa ventana). No hay limitador propio para las
  búsquedas (no anidan llamadas); la recuperación son lecturas, sin cola.
  En `src/apify.js`: un corte al leer el cuerpo de una respuesta 200 es un
  fallo pasajero de red (se reintenta y, si no hay caso, la llamada queda
  `esperando` con su run, no `error`), y la guarda contra un cuelgue nunca
  salta antes de que el POST de arranque pueda volver (`asyncGuardMs`: con
  poco plazo dejaba un run corriendo sin dueño).
- **Tope por término** (`src/busquedaTope.js`, puro): tope =
  min(`SEARCH_RESULTS_MAX` (2000), max(`raiseLimitForWindow(base, días)`, 2
  × tasa × horas pedidas)), con la tasa = el máximo de resultados por hora
  de las consultas buenas de ese término: las últimas 6 y, de las más
  viejas, hasta 3 de una ventana parecida a la que se pide
  (`busquedaTope.historiaPara` sobre `db.lastSearchCallsForTerm`, que
  compara el término en JS: el `lower()` de SQLite no baja las mayúsculas
  acentuadas; el doble si esa consulta llenó su tope). Sin las parecidas,
  seis cortas seguidas borraban lo aprendido en la honda.
  Nunca menor que el de antes. Con el tope lleno, UNA segunda consulta de la
  misma ventana con 4 × el tope (`intento` 2), si su costo máximo
  (`apifyCost.maxUsdForSearch`) entra en `SEARCH_EXTRA_MAX_USD_PER_CYCLE`
  (2,00; 0 las apaga), que cubre solo esas segundas consultas; si no entra,
  `tope_lleno`, la marca avanza y la corrida queda incompleta. Una segunda
  consulta que falla sin haber creado una corrida en Apify devuelve su
  lugar en el techo (`presupuesto.liberar`). Si la segunda queda en Apify y
  al levantarla no llenó su tope, la primera deja de estar marcada
  (`db.clearTopeLlenoPrimerIntento`). El actor no devuelve los resultados
  por fecha: un tope lleno deja afuera una parte de cada día, no "lo más
  viejo".
- **Corridas hondas** (`src/deepRun.js`, puro; decisión del dueño,
  20/11/2026): `MONITOR_DEEP_HOURS` (horas del cron, hora local del server:
  "8,16") y `MONITOR_DEEP_WINDOW` (default 7 días). Sin las horas no hay
  hondas y todo queda como siempre. En una corrida honda la ventana mínima
  de las búsquedas (`tipo 'busqueda'`: en X no cambia nada) es la honda en
  vez de `MONITOR_MIN_WINDOW` (`detectionWindowFor(..., { minWindowMs })`:
  nunca achica, vale la mayor de las dos). Es honda la corrida PROGRAMADA
  que cae en una de esas horas o, si pasaron más de 24 h desde la última
  honda terminada (o no hubo ninguna), la próxima programada; "Actualizar
  ahora" es siempre corta (`deepRun.decidirHonda`,
  `scheduler.decidirPasada`). "Terminada" (`db.getLastFinishedDeepRunAt`):
  cerró sin que el ciclo tirara y alguna búsqueda respondió o quedó en
  Apify. `monitoring_runs.honda`: 1 | 0 | NULL con las hondas apagadas. Sin
  cambios de pantalla, lo dice el log: `[ciclo] inicio (…, honda: ventana
  mínima de 7 días, por la hora)`; `[monitor] instagram: corrida honda (…) ·
  8 búsquedas · costo estimado US$ X (como mucho US$ Y si todas llenan su
  tope, más hasta US$ 2,00 en segundas consultas)`; `[ciclo] próxima
  corrida programada: 20/11 20:00 · corta`; y al arrancar, la línea de la
  configuración y la próxima corrida. El estimado sale de lo que trajo cada
  término en consultas de una ventana PARECIDA
  (`busquedaTope.estimarResultados`: lo que trae una búsqueda no crece
  parejo con la ventana); sin ninguna parecida se extrapola de las que hay
  y la línea lo avisa ("N sin consultas de esa ventana: el estimado puede
  quedar corto": pasa en la primera honda). Cambiar cuántas hondas hay por
  día es cambiar `MONITOR_DEEP_HOURS`. Costo medido (noviembre 2026, 8
  búsquedas): una honda, entre US$ 1,2 y 1,5; una corta, unos 0,13 (la más
  cara, 0,17). El costo real (`usd_real`) se concilia recién 10 minutos
  después de que TERMINÓ el run (`apifyCost.reconcileRealCosts`): una
  búsqueda honda corre más que eso y leída al cerrar su ciclo dejaba
  guardado un cobro a medias. `MONITOR_DEEP_SKIP` (decisión del dueño,
  1/12/2026: términos genéricos): búsquedas que las hondas no consultan, solo
  las cortas y "Actualizar ahora" (`deepRun.busquedasOmitidas`; viaja en
  `pasada.skip`, solo en una honda). No se lanzan, no dejan fila en
  `monitoring_run_sources` (no es una falla), su marca no se mueve (la corta
  siguiente retoma desde ahí) y la marca de la RED tampoco avanza en esa
  honda; lo que hubiera quedado en Apify se levanta igual
  (`recoverPendingSearchRuns` recibe todas). Una lista que las cubre todas se
  ignora. La línea del costo dice "6 búsquedas (2 solo en las cortas: …)" y
  el arranque avisa lo que está mal (`deepRun.avisosDeSkip`). Con una
  ventana de 1 día traen muy poco: es un recorte de cobertura, a propósito.
  `server.js` valida las tres variables al
  arrancar. Test: `test/corridaHonda.test.js`.
- **Cuánto dura un ciclo**: con `APIFY_MAX_CONCURRENT` 10 las ocho búsquedas
  corren a la vez; la detección dura como mucho `SEARCH_WAIT_MS`. Después,
  el detalle (hasta 5 min), la clasificación (unos 2 s por posteo nuevo, sin
  techo) y benchmark y refresco como siempre. Si un ciclo sigue corriendo a
  la hora del siguiente, el cron lo saltea.
- **Lo medido** (sonda autorizada del 16/11/2026, US$ 0,43; recalculado
  aparte el 20/11): con `until` de 1 día el actor devolvió entre el 3 y el
  5 % (macri) y entre el 15 y el 20 % (GCBA) de lo conocido de esas 24 h;
  con 7 días, cerca del 70 % de lo que se estima que existe (tres cuartos
  de lo conocido), en 7 a 11 minutos. Ninguna ventana trae todo en una
  pasada. `MONITOR_MIN_WINDOW` quedó en 1 día: lo hondo va por las corridas
  hondas. La pasada corta tampoco alcanza para lo importante (comprobación
  del 20/11/2026: la #57, de 1 día, contra todo lo conocido de esas horas,
  unas 480 publicaciones): trajo 7 u 8 de las 10 de más likes y
  comentarios, pero la mitad del decil de arriba y de las de cuentas de más
  de 100 mil seguidores (17 de 31), un tercio de las de más de 1.000
  interacciones, y de tres de los seis términos casi nada; y fue una corta
  excepcional (105 resultados; la mediana de las cortas es 19). Una sola
  pasada honda trajo de 7 a 10 de las 10 de más impacto y del 70 al 85 % de
  todo: la segunda honda del día suma rapidez, no cobertura final.
- `server.js` valida al arrancar `SEARCH_WAIT_MS`, `SEARCH_RUN_TIMEOUT_SECS`,
  `SEARCH_RESULTS_MAX` y `SEARCH_EXTRA_MAX_USD_PER_CYCLE` (como `IG_ACTOR`) y
  muestra una línea con cada grupo y con las tarifas de apidojo en uso.
- Si se vuelve al código anterior: la tabla y las columnas nuevas no le
  molestan y la marca de la red sigue al día; una búsqueda que haya quedado
  `esperando` no la levanta nadie.
- Lo recuperado a mano de las corridas #55 y #56 NO se importó (decisión del
  dueño); su costo se asienta con `scripts/costo-apify.js --asentar` (ver
  "Modelo de costo").
- Tests: `searchSeenPorTermino`, `searchSeenMigracion`, `apifyCallEstado`,
  `apifyCorridaCortada`, `estadoCorrida`, `fuentesPorCorrida`,
  `fuentesPorCorridaMigracion`, `busquedasPendientes`, `ventanaPorFuente`,
  `topeBusqueda` y `costoApifyAsentar` (todos `test/<nombre>.test.js`).

## Modelo de costo (`src/apifyCost.js`)

- `apify/instagram-scraper` cobra **por resultado devuelto** (items de error
  incluidos): `APIFY_RATE_{FREE,STARTER,SCALE}` por 1000 y `APIFY_PLAN`. El
  detalle de resultados de búsqueda queda registrado con este actor,
  `query_type` `post`, fase `busqueda`; el refresco de métricas por URL,
  con `query_type` `post`, fase `refresco`; los perfiles del benchmark, con
  `query_type` `details`, fase `benchmark` y su run (van por el asincrónico:
  su `usd_real` se concilia).
- `apidojo/instagram-scraper-api` cobra **por consulta** con posteos
  incluidos, más `APIDOJO_RATE_ITEM` (0,0005) por posteo de más: perfil
  0,005 (10 incl.), hashtag 0,015 (30), posteo suelto 0,005
  (`APIDOJO_RATE_*`, `APIDOJO_INCLUDED_*`). La búsqueda, 0,015 más 0,0005
  por posteo DESDE EL PRIMERO (`APIDOJO_INCLUDED_SEARCH` 0 desde noviembre
  2026: con los 20 "incluidos" de la pestaña de precios, el estimado de 388
  búsquedas conciliadas daba 6 % menos que lo cobrado).
  `maxUsdForSearch(maxItems)` es el techo de lo que puede costar una
  búsqueda. Uso de plataforma incluido.
- `apify/instagram-comment-scraper` (los comentarios del análisis, fase G)
  cobra **por resultado**, con las mismas tarifas que el oficial: cada
  respuesta es un resultado (la sonda del 25/10/2026: 16 por 0,0368).
  `usdForCall` lo estima así (`chargesPerResult`); como va por el flujo
  asincrónico, su fila tiene `apify_run_id` y `usd_real`, y en los reportes
  suma con los de costo real.
- `apify_calls` guarda por llamada: fase, ciclo, `actor`, `query_type`
  (user | hashtag | search | post | details), items, `usd` estimado,
  `usd_real`, `apify_run_id` y, en un análisis de publicación,
  `analisis_id` (del contexto de `usageContext`); desde noviembre 2026,
  `estado`, `max_items` y `until`. `monitoring_runs`, una fila por ciclo
  (y `monitoring_run_sources`, una por consulta de detección). Fases:
  `monitoreo`, `busqueda`, `benchmark`, `refresco` (las marcan
  `src/scheduler.js` y `src/monitor.js` con `src/usageContext.js`),
  `validacion`, `recalc-script`, `analisis`, `fotos` (la carga única de
  `scripts/cargar-fotos.js`).
- Salidas: la línea `[costo] ciclo #N: X llamadas, Y resultados ≈ US$ Z
  (monitoreo · busqueda · benchmark · refresco)`, que suma "· N búsquedas
  esperando en Apify" y "· N clasificaciones ≈ US$ Z (estimado, modelo)"
  cuando hay; `npm run costo`; `npm run gastos` (`scripts/gastos.js`: por
  corrida —una incompleta lleva "~"—, por corrida y fase, por término de
  búsqueda y total; `--desde "AAAA-MM-DD HH:MM"` en hora de Argentina,
  default últimas 24 h; abre la base en solo lectura) y
  `GET /api/monitoring/costs`. La tabla por término es su rendimiento:
  consultas, resultados, nuevos, únicos (los que trajo solo ese término),
  guardados, descartados, sin evaluar, US$ de Apify y US$ del modelo (de
  `search_seen`; el de un posteo que trajeron varios términos se reparte);
  con una base anterior a noviembre 2026 avisa y no tira.
- `node scripts/costo-apify.js --conciliar` lista además las búsquedas que
  siguen esperando en Apify y las corridas del actor que están en Apify y la
  app no registró (`apifyCost.listOrphanRuns`; son lecturas).
  `--asentar <archivo.json> [--si]` (`apifyCost.settleCutRuns`) anota el run
  y el costo real de corridas que la app cortó sin registrar: el archivo es
  una lista de `{ ciclo, objetivo, apifyRunId, usd }`, y por cada entrada
  busca en ese ciclo la llamada fallida y sin run de ese objetivo. No crea
  filas ni importa publicaciones; sin `--si` solo informa; pasarla dos veces
  no cambia nada. Así se asientan las once de las corridas #55 y #56 del
  piloto (US$ 1,5775), cuando el dueño lo decida.

## Costo del modelo: caché y registro (noviembre 2026)

Rama `costo-modelo`. Tests: `llmCache`, `llmUsage` y `llmRegistro` (todos
`test/<nombre>.test.js`), y `gastos`.

- **Caché de las instrucciones** (`src/llm/cache.js`, puro).
  `requestStructuredAnalysis({ cache: true })` marca el system prompt
  (`cache_control`, 5 minutos) y, en OpenRouter, manda un `session_id` fijo
  (un hash de las instrucciones y el modelo, opaco): sin él, cada publicación
  le parece una conversación distinta y la reparte entre proveedores, cada uno
  con su caché. Lo piden el clasificador (siempre) y las tandas de un análisis
  con dos o más (`analyzeComments.js`); la síntesis, una tanda sola, X,
  `requestText` y el reproceso geográfico, no, y su pedido queda idéntico al
  de siempre (lo fija el test). Va solo con un Claude, por encima del mínimo
  del modelo (`minimoDeTokens`) y con `LLM_PROMPT_CACHE` distinto de 0
  (validada al arrancar). Una llamada única con caché sale más cara: no
  activarlo donde las instrucciones no se repiten en 5 minutos.
- **Regla: las instrucciones de una llamada con caché no llevan nada propio de
  la publicación ni del momento.** Lo que cambia va en el mensaje de usuario.
  Una fecha en el system prompt anula el ahorro sin que falle nada: lo avisan
  el test y, en un ciclo con tres o más clasificaciones marcadas y nada leído,
  la línea `[costo] AVISO` (`apifyCost.cacheWarning`).
- **Uso** (`src/llm/usage.js`): `inputTokens` es SIEMPRE toda la entrada (en
  Anthropic se le suma lo de caché, que viene aparte); `cacheReadTokens`,
  `cacheWriteTokens` y `reasoningTokens` están solo si el proveedor los
  informó. `estimateCost.js` cobra cada parte a su precio; su tabla
  (30/11/2026) se usa solo con `LLM_PROVIDER=anthropic`.
- **Registro** (`src/llmRegistro.js`, tabla `llm_calls`): una fila por llamada
  que pasa por `src/llm/index.js`, también las fallidas. La corrida, la fase
  (`clasificacion` | `backfill` | `reclasificacion` | `analisis`…) y el
  análisis salen del contexto (`usageContext`): quien llame al modelo desde un
  lugar nuevo tiene que envolverlo con su fase. `error` es un código corto,
  nunca el texto. Nunca tira. **`src/llm` no carga la base**: `db.js` se anota
  al cargarse (`setEscritor`); no hacer `require('../db')` desde `src/llm`.
  `search_seen.llm_usd` es el costo de la ÚLTIMA decisión de cada publicación;
  el de cada intento está acá (la reclasificación del 25/11 pisó cuatro:
  US$ 0,056 que solo aparecían en OpenRouter).
- `db.sumLlmCallsByRun` (solo fase `clasificacion`; el filtro previo y su
  auditoría tienen la suya) alimenta la línea de costo
  del ciclo ("· N % de la entrada leída de caché"); `npm run gastos` suma la
  tabla 5, por corrida y por uso.
- **Lo medido** (30/11/2026, 30 publicaciones): US$ 0,0144 sin caché y 0,0033
  con caché (la que lo escribe, 0,0195); 6.236 tokens leídos de unos 6.550 (el
  schema incluido); ninguna decisión distinta. En el análisis ahorra un
  10 % de la tanda que lo lee (con dos, un 3 % entre las dos): casi todo es
  salida.

## Filtro previo de las búsquedas (`src/filtroBarato.js`, diciembre 2026)

Rama `filtro-barato`. Tests: `filtroBarato`, `filtroCiclo` y `filtroGastos`
(todos `test/<nombre>.test.js`).

- Con `FILTRO_BARATO=1` (apagado por defecto), cada resultado de búsqueda
  nuevo pasa antes del clasificador por un modelo barato (`FILTRO_MODELO`,
  `providerConfig.getFilterModel`; por defecto Haiku 5.5) que contesta SOLO
  `pasar` o `descartar`, con el mensaje idéntico al del clasificador
  (`classifier.buildUserPrompt`, la pista de `monitor.pistaDe`) y caché.
  Decisiones del dueño: ante la duda pasa; nunca decide que algo es relevante;
  lo que llega al piso del alcance y lo que va con foto, directo a Sonnet; cada
  descarte con motivo y costo; interruptor; auditoría.
- **Directo** (`vaDirecto`): poco texto (`textoCorto`), nombra a Jorge Macri,
  llega a `REACH_*_FLOOR`, o le falta una métrica. Solo `sourceType 'search'` y
  solo en el ciclo (`monitor.decidirPosteo`) y en la reclasificación de una
  corrida, que usa la misma función: no tocan el filtro el backfill ni X.
- **Falla = pasa** (`preguntar` nunca tira): API caída, tiempo, salida cortada,
  otra decisión, descarte sin motivo. `FALLAS_PARA_APAGAR` (5) seguidas lo
  apagan por lo que queda del ciclo de esa red.
- **Auditoría**: `seAudita(id, FILTRO_AUDITORIA_PCT)` (10 por defecto), por un
  hash del id. El auditado va a `evaluateRelevance` con la fase `auditoria`; si
  era relevante se guarda (`rescatado`); si el clasificador falla, se guarda
  sin clasificar (`sin_veredicto`), nunca se descarta.
- `search_seen.filtro`: directa | paso | descarto | auditado | rescatado |
  sin_veredicto | fallo; NULL si no pasó por el filtro. Un descarte queda con
  `outcome` `descartado` y motivo "filtro: …": Estadísticas lo cuenta como los
  demás. `llm_usd` suma filtro y clasificación. Fases de `llm_calls`:
  `filtro`, `auditoria`, `clasificacion`; `db.sumLlmCallsByRun` sigue siendo
  solo la última, y `db.sumSearchSeenByRun` no cuenta como clasificación lo que
  descartó el filtro. `db.sumFiltroByRun` alimenta la línea `[costo]`
  ("· filtro: N revisadas, …"); `npm run gastos`, su tabla 6.
- La instrucción (`FILTRO_SYSTEM_PROMPT`) está medida: cambiarla, o el modelo,
  es volver a medirla contra publicaciones ya decididas. Como la del
  clasificador, no lleva nada propio de una publicación.
- `anthropicProvider.requestStructuredAnalysis` respeta `model`, como el de
  OpenRouter (antes lo ignoraba).

## Cuenta del modelo caída y PC suspendida (diciembre 2026)

Rama `cuenta-caida`, SDD en `openspec/changes/cuenta-caida/` (con la
evidencia: las 2.879 "sin clasificar" de la #75 por el límite de gasto de
Anthropic y los 25 horarios perdidos del 1 al 14/12/2026). Tests:
`cuentaCaida`, `pendientesCiclo`, `corridaModelo`, `alertaModelo` y
`despertar` (todos `test/<nombre>.test.js`); en `inicio`, las suspensiones.

- **Cuenta caída** (`src/llm/errors.js`): SOLO sin saldo, límite de gasto o
  clave rechazada; `err.cuentaCaida = { proveedor, motivo }` (`saldo` |
  `limite` | `clave`). OpenRouter (`cuentaCaidaOpenRouter`, en
  `mapOpenRouterHttpError`): 401; 402 (saldo, o `limit_source`
  `openrouter_key_limit`: límite; `openrouter_in_flight_budget` NO); 403 con
  `limit_source` o un texto de tope de gasto (la moderación, sin
  `limit_source`, NO). Anthropic (`cuentaCaidaAnthropic`, en
  `mapAnthropicError`): 401 y 403; 400 "credit balance is too low"; 400
  "usage limits" ("You have reached your specified API usage limits", el
  del 14/12); no se reintenta. Una falla suelta (cortada, tiempo, 429, 5xx,
  red) sigue siendo "sin clasificar". Los textos (`textoCuentaCaida`) nombran
  el proveedor y el motivo reales, nunca "Anthropic" fijo; el código del
  registro es `CUENTA_CAIDA_SALDO` | `_LIMITE` | `_CLAVE`.
- **Clasificador y filtro**: `clasificarPosteo` la devuelve con el
  `unclassified` (`cuentaCaida`), sin el log de falla; `filtroBarato.preguntar`
  y `revisar` la devuelven en vez de dejar pasar y no la cuentan como falla
  (no apaga el filtro). `evaluateRelevance` y `decidirPosteo` la propagan
  (también la del auditado: queda sin decidir entero). El backfill frena.
- **El ciclo** (`monitor.runMonitoringCycle`): `cuentaCaida` es de la
  CORRIDA (todas las redes: la cuenta es la misma). Antes de las nuevas,
  `db.listPendientes(red, PENDIENTES_MAX_POR_CORRIDA)` (`src/pendientesConfig.js`,
  1000, validada al arrancar) por `decidirPosteo` + `guardarEvaluado`, con los
  términos de la pendiente y los de `search_seen`; la fila se borra al
  decidir (y las copias de la foto si no se guardó). Con la cuenta caída, lo
  que necesita el modelo (`necesitaModelo`: texto, o la foto de respaldo
  encendida y portada) va a `dejarPendiente`: `db.guardarPendiente` (tabla
  `posteos_pendientes`, PK plataforma + id, `datos` = el posteo en JSON) y
  `search_seen` `pendiente` (solo búsquedas). `isNewPost` mira también la
  tabla. Lo que no necesita el modelo sigue su camino. Las portadas de las
  pendientes se bajan en el ciclo (`guardarFotosPendientes`, hasta 3000 y 10
  min; las de poco texto primero; `posteos_pendientes.foto`); al guardarla,
  la copia que ya está se anota con `markPostImageSaved`.
- **El registro de la corrida**: una fila `tipo 'modelo'` (`estado` fallo,
  `motivo` el código, `fuente` el proveedor, `items` las pendientes que
  quedan, `nuevos` las que dejó esta corrida) y una `tipo 'clasificacion'`
  (`motivo` SIN_CLASIFICAR, `items` las "sin clasificar" por fallas
  sueltas). No son fuentes (`TIPOS_FUENTE` no cambió). Con cualquiera,
  `estadoCorrida` da `incompleta`; `resumenFallidas` las pone PRIMERO
  (`textosClasificacion`: "El modelo no respondió (límite de gasto de
  OpenRouter): 2.879 publicaciones quedaron pendientes de clasificar"; lo de
  las búsquedas sigue en el tooltip, el Pipeline y las líneas; la línea
  "Clasificación · …" va en `lineas` solo si no es el título, en una cortada por
  la cuota: si no, la repetía al lado) y suma
  `pendientes` y `sinClasificar`. `porPlataforma.<red>.modelo`,
  `.sinClasificar` y `.pendientesClasificadas`. `db.sumSearchSeenByRun` no
  cuenta las pendientes como clasificaciones.
- **El log** (`scheduler.avisosCuentaCaida`): `[costo] AVISO: el modelo no
  respondió (…): N publicaciones de instagram quedaron pendientes…` con qué
  hacer. **El mail** (`src/alertaModelo.js`, `mailer.sendAlerta`,
  `allowlist.listOperadores`): a los operadores, uno por incidente (marca
  `alerta_modelo_caido` en `refresh_state`; se cierra con una corrida con
  alguna llamada buena, `db.countLlmOkByRun`); el scheduler no lo espera; un
  envío fallido se reintenta en la próxima corrida cortada. Sin variables del
  `.env` ni claves en el mail.
- **PC suspendida** (`src/despertar.js`, puro salvo `iniciarVigia`): el
  vigía (cada 30 s; salto > 2 min) llama a `scheduler.alDespertar`, que anota
  la suspensión (tabla `suspensiones`: desde, hasta, horarios perdidos, con
  `horariosEntre` sobre `getNextRunAt`) y, si se perdió algún horario,
  programa UNA corrida `trigger 'recuperacion'` a los 90 s; `decidirRecuperacion`
  no la corre con otra en curso ni si ya arrancó una después del último
  horario perdido (`db.getLastRunStartedAt`). `deepRun.decidirHonda` la
  trata como programada pero solo por "atrasada", nunca por la hora;
  `runMonitoringCycle` la trata como automática (un error de plataforma no se
  tira). Al arrancar no se recupera nada. `/api/inicio` trae
  `suspensionesHoy` y la línea de 24 h dice "PC suspendida" en un horario
  que cayó adentro (solo texto). **Batería** (`src/energia.js`): al arrancar,
  `Win32_Battery` por PowerShell; a batería, un aviso; nunca cambia la
  configuración de energía (decisión del dueño).

## Ciclo de monitoreo: progreso real

`src/monitoringProgress.js` guarda en memoria la fase del ciclo en curso
(detectando posteos, detalle de búsquedas, clasificando relevancia,
benchmark, refresco), su contador y un porcentaje global (trabajo
completado / trabajo conocido, recalculado en cada `startPhase`).
`GET /api/monitoring/progress` (mismo control de acceso que el resto de
`/api/monitoring`) expone `getView()`: con un ciclo en curso, `{ phase,
done, total, suffix, percent, lines }`; terminado, `{ finished: true, lines
}` hasta que arranque otro (la última fase cierra su resumen recién en
`endCycle`); `null` si nunca corrió ninguno. `getProgress()` no cambió
(estado del ciclo en curso, `null` sin ciclo): lo usa el aviso de ciclo
trabado. El frontend lo consulta cada 1,5s mientras espera "Actualizar
ahora" — ya no hay frases fijas ni barra simulada. Cuentas, hashtags,
búsquedas y keywords se lanzan juntas (`Promise.allSettled`) y se muestran
como una sola fase combinada ("Buscando posteos nuevos", contador "N de 8
listas": van en paralelo, no hay "la actual"); una fase sin trabajo para
esa plataforma (ej. benchmark en X) nunca se anuncia, sin casos especiales
por plataforma.

`lines` son las líneas de la lista del recuadro, ya escritas para una
persona y ya elegidas (hasta `VIEW_MAX_LINES` 6; lo que está en curso ocupa
como mucho `VIEW_MAX_RUNNING` 3: las primeras y "y N más"): el frontend
solo las dibuja, por `textContent`. Las arma el ciclo: `startItem` /
`finishItem` por cada fuente de la detección (`monitor.js`, `trackSource`:
"«macri» · 50 encontrados, 6 nuevos" o "· falló") y `setPhaseSummary` por
cada fase al terminar su trabajo y ANTES de que arranque la siguiente
(relevancia, detalle, benchmark, métricas, fotos); sin resumen propio sale
uno genérico con el contador, y `startPhase(..., { summary: false })` no
deja ninguno. Una fase nueva tiene que dejar el suyo. "Nuevo" es una sola
cosa en toda la pantalla (`monitor.isNewPost`: ni en `detected_posts` ni en
`search_seen`); el ciclo lo cuenta sin repetidos, antes del detalle, en
`porPlataforma.<red>.newCandidates` (el scheduler guarda la suma en
`monitoring_runs.new_candidates`, ver "Diseño v4"), y el recuadro cierra con
"✓ Corrida terminada · HH:MM · duración" y la línea "Resultado · N
relevantes guardados de M nuevos"; se va solo a los 9 s (con un error queda
hasta "Ocultar"). SDD en `openspec/changes/monitoreo-progreso-lista/`.
Las fases de fotos son la excepción al porcentaje: se anuncian con su
contador pero `startPhase(..., { countsInPercent: false })` las deja fuera
del total global (si no, la barra volvía de 100 % a la mitad al final del
ciclo); `tick(n, { ok: null })` avanza sin contar como bien ni como error.

Desde noviembre 2026 (`ventana-por-fuente`) una línea tiene un estado más,
`wait` (ámbar: quedó pendiente, no es un error), además de `run`, `ok` y
`err`: "«macri» · sigue en Apify" (no terminó dentro de la espera y se
levanta en la corrida siguiente), "«macri» · tope lleno: puede faltar algo"
y "«macri» · Apify la cortó", las dos últimas con lo que trajeron. Una
fuente que se pone al día dice desde cuándo retoma ("«macri» · desde 04/11
16:00", con ", el máximo" si recortó el techo); una línea en curso dice
cuánto lleva pasados unos minutos ("buscando… · 6 min") y, con el tope
lleno, "tope lleno · se pide más…" (`updateItem`). Si había búsquedas
esperando, la corrida empieza con la fase "Recuperando búsquedas
pendientes" (contador "N de M corridas"). `finishItem(key, { ok, state,
detail, label })`; `addCycleNote` deja la línea de qué pasó;
`endCycle({ estado })`, y la vista terminada lleva `estado`: con
`incompleta` o `cortada` el recuadro cierra en ámbar, "! Corrida incompleta
· HH:MM · duración" (o "Corrida cortada"), y NO se va solo. Los textos de
qué falló salen de `runStatus.resumenFallidas`, los mismos en el recuadro,
la barra superior, el Pipeline y el inicio.

`refreshStaleAccountStats` y `refreshPostMetrics` también lanzan sus
cuentas (el benchmark por perfiles, sus lotes de cuentas; el refresco por
URL, sus lotes de URLs) con `Promise.allSettled`, cada uno a través de SU PROPIO limitador
(`benchmarkLimiter`, `refreshLimiter` en `src/concurrencyLimiter.js`) —
NUNCA el `apifyLimiter` de `src/apify.js`: compartir esa instancia entre la
capa "cuenta" y la capa "llamada real" (`runActorSync` usa `apifyLimiter`
más adentro) es un deadlock real — pasó en producción, colgó ~30 min — con
`APIFY_MAX_CONCURRENT` cuentas en vuelo ocupando todos los cupos del mismo
limitador, ninguna consigue uno para su propia llamada. Mismo VALOR de
`APIFY_MAX_CONCURRENT`, instancia SEPARADA por capa. Un flag compartido
corta los lanzamientos pendientes apenas una llamada devuelve
`QUOTA_EXCEEDED` (las ya en vuelo terminan); el benchmark automático no
tenía este corte antes, se agregó porque paralelizar sin él dispararía N
llamadas condenadas a la vez.

## Benchmark por perfiles en lotes (`src/accountStats.js`, diciembre 2026)

Rama `benchmark-piso`. `BENCHMARK_MODE` (`src/benchmarkMode.js`; validado al
arrancar, con su línea): `details` (default) o `posteos`, el camino anterior
intacto (`scrapeAccount` por cuenta, `BENCHMARK_POST_LIMIT`, 0,0075): volver
atrás es un cambio de `.env`. Tests: `test/benchmarkPerfiles.test.js` (con la
respuesta real de 3 perfiles, anonimizada, en
`test/fixtures/apify/perfiles-details.json`); los del camino por cuenta
(`accountStats`, `parallelRefresh`, `likesNull`, `igActorSwitch`,
`apidojoProvider`, `apifyCosts`, `corridaHonda`, `fuentesPorCorrida`,
`postImagesCiclo`) fijan `BENCHMARK_MODE=posteos`: un test nuevo que corra
un ciclo entero tiene que fijarlo o stubear `instagram.fetchProfiles`.

- **Traer**: `instagram.fetchProfiles(cuentas)`, SIEMPRE
  `apify/instagram-scraper` con `resultsType: 'details'`, 0,0023 por perfil,
  en lotes de `BENCHMARK_PROFILES_PER_RUN` (10) por corrida, por el flujo
  asincrónico (id del run, `usd_real`) y con su tope en el POST (240 s). Cada
  perfil: seguidores y las últimas 12 publicaciones (`latestPosts`: likes -1
  es null; sin `productType`: el tipo sale de `type`; las fijadas y las en
  colaboración, incluidas, como en apidojo). Una corrida que Apify cortó
  entrega lo que dejó (`parcial`). `status`: `ok` | `vacia` (no existe,
  privada, sin publicaciones) | `incompleta` (dice tener publicaciones y no
  vino ninguna, o un error que no dice nada de la cuenta); la que no está en
  el mapa no vino.
- **Guardar**: `savePass`, la misma cuenta para los dos modos (mínimo 5
  publicaciones, 90 días, por tipo y general). `vacia` deja la marca del
  intento. `incompleta` o ausente sigue en la cola y a la segunda vez SEGUIDA
  queda marcada (`benchmark_sin_respuesta:<red>:<cuenta>` en
  `refresh_state`; una respuesta buena la borra; una ausente en una corrida
  cortada no cuenta). Un lote que falla no toca a sus cuentas ni frena a los
  demás; la cuota corta los que faltan lanzar, como siempre.
- Qué cuentas y cuándo (`selectAccountsForRecalc`, `MAX_ACCOUNTS_PER_CYCLE`,
  `BENCHMARK_RECALC_DAYS`) no cambió. `scripts/recalc-account-stats.js` usa los
  mismos lotes y confirma con el costo en dólares.

## Refresco de métricas por URL (`src/metricsRefresh.js`)

Desde octubre 2026 el refresco de likes/comentarios de los posteos ya
guardados va **por publicación**, no por cuenta: `REFRESH_MODE=url`
(default, `src/refreshMode.js`; un valor desconocido aborta el arranque como
`IG_ACTOR`) pide cada posteo vencido por su URL `/p/<code>/` a
`instagram.fetchPostDetails` (SIEMPRE `apify/instagram-scraper`, 0,0023 por
posteo), en lotes de hasta 100 URLs por run (constante
`REFRESH_URLS_PER_RUN`: el endpoint sincrónico corta a los 300 s) lanzados
con `refreshLimiter`. `REFRESH_MODE=perfil` es el camino anterior intacto
(`scrapeAccount` por cuenta, `MAX_ACCOUNTS_PER_REFRESH`,
`BENCHMARK_POST_LIMIT`): el rollback es un cambio de `.env`. Por qué: por
perfil, tres de cada cuatro posteos se pagaban sin actualizarse (un posteo
de 2 a 7 días de un medio que publica mucho ya no está entre los últimos 15
del perfil). SDD en `openspec/changes/refresco-url/`.

- Mismos tramos y cadencias (`REFRESH_HOT_HOURS` 48 h con
  `REFRESH_HOT_EVERY_HOURS` 12 h; tibio hasta `REFRESH_WARM_DAYS` 7 d con
  marca `warm_last_pass_at` cada `REFRESH_WARM_EVERY_HOURS` 24 h; frío hasta
  `REFRESH_COLD_MAX_DAYS` 60 d con `cold_last_pass_at` cada
  `REFRESH_COLD_EVERY_DAYS` 7 d; más viejo, congelado), decididos por
  publicación con `db.listPostsDueForRefresh`: la cadencia se mide desde
  `metrics_updated_at` o, si nunca se refrescó, desde `detected_at` (un
  posteo recién detectado ya trae las métricas del detalle: entra a las 12 h,
  no en el mismo ciclo).
- Cola por tramo (caliente, tibio, frío) y, dentro de cada tramo, lo más
  atrasado primero. Tope `REFRESH_MAX_POSTS` (150) por ciclo; lo que no entra
  queda para el siguiente y las marcas de pase NO avanzan si quedó algo
  afuera, un run falló o se cortó por cuota (igual que antes).
- Solo URLs con código (`monitor.postCodeOf`: `/p/`, `/reel/`, `/reels/`,
  `/tv/`); nunca una URL armada con el id numérico (el actor no la acepta).
  La respuesta se cruza por id y, de respaldo, por el código de la URL. Las
  cuentas que el benchmark acaba de pasar se excluyen (`skipAccounts`).
- Regla única de métricas (`db.keepIfMissing`, en `applyMetricsRefresh` y
  `updatePostMetricsIfChanged`): un valor ausente, null o negativo NUNCA pisa
  lo guardado de ese campo, aunque el otro sí venga; solo un número >= 0
  pisa; `metrics_updated_at` avanza igual. El adapter apidojo deja likes en
  null con `isLikeAndViewCountsDisabled`; el oficial ya mapea -1 a null.
- Borrados o privados: si el run terminó bien y un posteo pedido no volvió,
  `db.registerRefreshMiss` suma 1 a `detected_posts.refresh_misses`; al
  `REFRESH_MISSES_TO_STOP` (2) seguido escribe `refresh_stopped_at` y el
  posteo deja de pedirse, con línea de log (cuenta y URL). Una respuesta
  válida por cualquier camino lo reanuda. Un run caído no suma. Sus métricas
  quedan en el último valor conocido.
- Likes null en la tabla de Monitoreo: es "sin dato", nunca 0. La celda
  muestra "—" (`formatCount` en `public/js/monitoring.js`);
  `accountStats.classifyValue` lo deja `sin-referencia` con `reason`
  (`sin-dato` falta el valor de ese posteo | `muestra-chica` | `sin-mediana`
  la cuenta no trae esa métrica) y el panel de detalle muestra ese motivo;
  `median` ignora los null. El destacado de "Se despegaron" lo calcula el
  backend (`benchmark.top`, `accountStats.highlightOf`) entre las métricas
  con referencia: un posteo con likes ocultos se destaca igual por sus
  comentarios (ver "Alcance: la regla del colchón"). Test:
  `test/likesNull.test.js`.
- Seguidores: por URL no llegan (el actor oficial no los trae por posteo);
  los sigue trayendo el benchmark (`BENCHMARK_RECALC_DAYS`) y la validación
  de cuentas. Nada más dependía del refresco para eso.
- Costo: sale solo por `runActorSync` (actor oficial, fase `refresco`,
  `query_type` `post`); `npm run gastos` y `npm run costo` lo muestran sin
  cambios. Con las corridas reales #17 a #32: 3,27 usd por perfil contra
  1,52 por URL como techo.
- Solo plataformas con `capabilities.metricsRefresh` y `fetchPostDetails`
  (X no tiene ninguna: no se toca). Tests: `test/refreshPorUrl.test.js`,
  `test/refreshPorUrlLotes.test.js`, `test/metricasConservadas.test.js`; los
  del camino perfil (`refreshTramos`, `parallelRefresh`) fijan
  `REFRESH_MODE=perfil`.

## Alcance: la regla del colchón (`src/reachRule.js`)

Desde octubre 2026 el nivel de likes y de comentarios de un posteo contra
la mediana de su cuenta (`accountStats.classifyValue`) sale de
`src/reachRule.js`, un módulo sin dependencias (no carga la base). SDD en
`openspec/changes/alcance-colchon/`.

- `ratio` = (valor + colchón) / (mediana de la cuenta + colchón). **No es
  valor / mediana**: nada que lo muestre puede decir "N veces lo habitual".
  `alto`: ratio >= `REACH_HIGH_RATIO` (1.5) Y valor >= piso. `normal` (en
  pantalla "medio"): ratio >= `REACH_MID_RATIO` (1.1). `bajo`: el resto, y
  quiere decir "no se despega de lo normal de su cuenta", no "le fue mal"
  (es la mayoría de los posteos).
- Likes: `REACH_LIKES_CUSHION` 2000 y `REACH_LIKES_FLOOR` 1000.
  Comentarios: `REACH_COMMENTS_CUSHION` 300 y `REACH_COMMENTS_FLOOR` 150.
  Los seis números salen del `.env` con esos valores por defecto y se leen
  una vez, al cargar `accountStats.js` (`REACH_RULE`). Colchones y pisos:
  enteros sin separador de miles (`2.000` se rechaza: se leería como 2);
  los cortes aceptan coma decimal y el de medio tiene que ser menor que el
  de alto. Un valor mal escrito tira con `userMessage` y `server.js` lo
  valida al arrancar, como `IG_ACTOR` y `REFRESH_MODE`; una línea del
  arranque muestra los números en uso.
- Cada métrica del `benchmark` lleva `ratio`, `cushion` y `floor` además de
  `value` y `median`, para que la pantalla diga con qué se calculó.
  `benchmark.top` (`highlightOf`) es la métrica que decide: la de mejor
  nivel y, a igual nivel, la de mayor razón (empate: comentarios), con su
  `level`. "Se despegaron" muestra los `top.level === 'alto'`: el frontend
  no conoce ningún corte. No alcanza con mirar la razón: una métrica puede
  pasar el corte de alto sin llegar a su piso.
- El alcance se calcula al armar el listado (`server.js`), no se guarda:
  cambiar un número del `.env` vale desde el próximo arranque, sin
  recalcular nada. Las medianas (`account_stats`) no cambian.
- En pantalla (`public/js/monitoring.js`): `formatBenchmarkRatio` muestra
  dos decimales CORTADOS, no redondeados (un 1,096 diría "1,10" al lado de
  "Alcance bajo"); `benchmarkRatioBasis` arma el "229 contra una mediana de
  21 en la cuenta, con colchón de 2.000" que acompaña a la razón.
- Tests: `test/reachRule.test.js` (puro: colchón, piso, mediana 0, bordes
  1,09 / 1,10 / 1,50 y lectura del `.env`), `test/accountStats.test.js` y
  `test/likesNull.test.js`, que borran las `REACH_*` del entorno antes de
  los `require` para correr con los valores por defecto.

## Diagnóstico del ciclo (siempre activo, sin flag de DEBUG)

`[ciclo] inicio`/`fin` (scheduler.js), `[fase] arranca`/`termina` con N
ok/N error (monitoringProgress.js), `[apify] →`/`←` por llamada real y
`[limiter:<nombre>]` al esperar/adquirir/liberar cupo (concurrencyLimiter.js)
quedan siempre en consola. Si pasan 15s sin que termine ninguna llamada
mientras un ciclo está en curso, `[heartbeat]` (scheduler.js) loguea la
fase actual y qué target tiene cada tarea activa en `apifyLimiter`,
`benchmarkLimiter` y `refreshLimiter`: cada 15 s durante el primer minuto
sin actividad y después una vez por minuto (`heartbeatDue`: una búsqueda
larga no llena el log). `APIFY_CALL_TIMEOUT_MS` (default 300000, piso 1000)
corta cada llamada a Apify que no respondió a tiempo, libera su cupo y la
deja en `apify_calls` con `error='TIMEOUT'`; en el flujo asincrónico la fila
conserva el `apify_run_id` (el run sigue en Apify y su costo se concilia).
Las búsquedas del monitoreo no usan ese tope sino `SEARCH_WAIT_MS` (ver
"Detección por fuente"). `[ciclo] fin` dice cómo salió: `resultado=ok` o
`resultado=incompleta — instagram: fallaron 6 de 8 búsquedas: «macri»
HTTP_502, …` (`scheduler.resumenDelCiclo`, `runStatus.resumenParaLog`).

## Máquina despierta (Windows)

Al arrancar, `server.js` llama a `startKeepAwake` (`src/keepAwake.js`): en
Windows lanza un PowerShell hijo, `scripts/keep-awake.ps1`, que pide
`SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED |
ES_DISPLAY_REQUIRED)` sin permisos de administrador y se queda leyendo su
stdin (pipe): cuando el server muere, el pipe se cierra y el hijo sale
solo. `KEEP_AWAKE=0` lo apaga; fuera de Windows no hace nada; nunca tira.
Los tests inyectan `spawnFn` y nunca lanzan PowerShell. Con la tapa cerrada o
a batería Windows puede suspenderla igual: al despertar corre una de
recuperación (`src/despertar.js`) y el arranque avisa si está a batería
(`src/energia.js`). Para dejar la app sola varios días: `scripts/iniciar-con-reinicio.bat` (reinicio automático,
log en `logs/`, QuickEdit apagado).

## Clasificación con contexto (LLM del monitoreo)

`src/classifier.js` tiene UNA función, `clasificarPosteo(caption, {
platformLabel, pista, autor, onUsage, obtenerImagen, presupuestoFoto })`
(`onUsage` avisa lo que costó cada llamada, también si falló: el monitoreo
lo anota en `search_seen.llm_usd`; el resultado no cambia de forma): una
llamada con schema (`llm.requestStructuredAnalysis`, `maxTokens` 2000,
`timeoutMs` 60000) que devuelve `relevant`, `title`, `sentiment`, `tema`,
`motivo` y `necesitaImagen`, con el modelo de análisis (con la foto de
respaldo puede haber una segunda llamada, ver "Foto de respaldo y cuentas
excluidas"). El tope de salida era 300 y cortaba las publicaciones
difíciles: el modelo razona antes de contestar y el razonamiento cuenta
dentro del tope (las 14 "sin clasificar" de noviembre 2026 fueron todas
así). Es un techo, no un gasto; no se le pide menos razonamiento (decisión
del dueño). El mensaje de usuario lleva la línea `AUTOR: @cuenta` (la que
publicó, solo si tiene forma de usuario) antes de `CONTEXTO:`: una cuenta de
otro país es una señal de afuera. En `openrouterProvider.js` toda request lleva timeout (default
5 min; el clasificador pasa 60 s) y un fallo transitorio (429, 408, 5xx,
red, timeout) se reintenta UNA vez a los 3 s (`LLM_RETRY_DELAY_MS` solo para
tests); 400/401/402 no. Con Anthropic el timeout va al SDK, que ya
reintenta solo. No hay modelo
clasificador aparte: `CLASSIFIER_MODEL` / `OPENROUTER_CLASSIFIER_MODEL` no
existen (si están en el `.env`, `warnObsoleteModelVars` avisa al arrancar);
`requestText` (reclamos, importador) usa el mismo modelo. La coincidencia
literal con una keyword NO da relevancia: `evaluateRelevance` la manda como
`pista.termino` (junto con `cuenta`, `hashtag`, `busqueda`) en la línea
`CONTEXTO:` del mensaje de usuario, y decide por `relevant`. El system prompt
es fijo y desambigua geografía: "Jefe de Gobierno" es también el de la
Ciudad de México; PDLC, "gobierno de la ciudad", alcalde, intendente solo
valen en contexto porteño; las señales de alerta (figuras de CDMX, Colombia,
España, Chile) no descartan por sí solas; se descarta Mauricio Macri sin
Jorge ni gestión porteña, la política nacional argentina que no toque a
Jorge Macri ni a la Ciudad, y la Provincia sin la Ciudad; la cuenta
trackeada es señal débil. **"Porteño" con señales de otro país** (noviembre
2026, caso @populares_sevilla, que entró por "gobierno porteño" con
"Con Feijóo tendremos presupuestos"): "porteño" y "gobierno porteño" SIGUEN
siendo señales a favor (un "el gobierno porteño anunció…" solo entra), pero
dejan de contar cuando la publicación muestra señales de otro país (un
político, un partido, un lugar o una cuenta de afuera) y no nombra a Jorge
Macri ni a su gestión; si nombra a los dos, es relevante. El porqué va en el
prompt: "porteño" también es de El Puerto de Santa María y de Valparaíso.
Es una regla general con ejemplos (Feijóo, el PP, Andalucía, la cuenta de
Sevilla), no una lista cerrada. Fallo del LLM o respuesta fuera del schema →
`unclassified` → se guarda sin clasificar (salvo la cuenta caída: sin saldo,
límite de gasto o clave, queda pendiente; ver "Cuenta del modelo caída y PC
suspendida") (`— sin clasificar (falló el
clasificador, relevancia sin verificar)`), nunca descarte silencioso;
`relevant: false` sí descarta y se loguea `[clasificador] descartado (<red>)
@cuenta <url>: <motivo>`. `matched_reason` = motivo base + ` · <motivo>`. X
en stand by: `sourceType 'keyword'` entra directo (título y sentimiento,
`relevant` ignorado, sin motivo). Los tests stubean
`llm.requestStructuredAnalysis` (por el objeto del módulo) o
`classifier.clasificarPosteo`; nunca el modelo real.

**Tema** (para Estadísticas, desde octubre 2026): es una categoría de
primer nivel del mapa de reclamos, `config/categorias-reclamos.json` vía
`src/categoriasConfig.js` (26 hoy), el mismo texto que `reclamos.categoria`:
el tema de un posteo y la categoría de un reclamo hablan el mismo idioma.
NO hay enum ni mapa de nombres propio: el enum del schema (`TEMAS`) y la
sección TEMA del system prompt (una línea por categoría con sus
subcategorías, tal cual del JSON) se arman al cargar, como en
`analysisSchema.js` / `prompt.js`; Estadísticas muestra los nombres del
JSON. Esa sección suma unos 5.700 caracteres (~1.500 tokens) de entrada por
clasificación. Se pide siempre, también con `relevant: false`. Lo que
devuelve el modelo pasa por `normalizeClasificacion` (acentos, mayúsculas y
alias; lo que no existe o falta → "Coyuntura / Otros", con aviso
`[categorias]`); caption vacío → "Coyuntura / Otros" sin llamar al modelo.
Fallo o schema roto → `tema` null, como `title` y `sentiment`. Se guarda en
`detected_posts.tema` (TEXT, anulable, sin CHECK); null es "sin dato":
Estadísticas lo cuenta como "Coyuntura / Otros", y elegir ese tema en el
filtro del Monitoreo también lo trae (ver "Diseño v4").

**Backfill** (`POST /api/monitoring/backfill-classification`,
`monitor.backfillClassification`): levanta los posteos no ignorados de la
plataforma sin título O sin tema (`db.listUnclassified`). A los sin título
les completa título, sentimiento, tema y motivo y no borra: si el modelo
dice no relevante, deja `no relevante según el modelo: <motivo>`. A los ya
clasificados sin tema les completa SOLO el tema (`db.updateTema`, que no
pisa uno guardado), sin tocar título, sentimiento ni `matched_reason`. Una
llamada al LLM por posteo, de a una (avance por consola cada 50; con la
foto de respaldo, de la copia guardada, pueden ser dos); devuelve
`{ classified, temasCompletados, stillPending }`. Lo corre el dueño, o un
agente con su OK explícito y el número y el costo a la vista: cuesta una
clasificación por posteo pendiente. No tiene botón: `POST` con una sesión
de operador. Desde noviembre
2026, como mucho `BACKFILL_MAX` (200) por invocación (lo que no entra suma a
`stillPending`) y uno solo a la vez en todo el proceso: con otro en curso,
`BACKFILL_EN_CURSO` y la ruta responde 409. Exige rol `operador`.

## Foto de respaldo y cuentas excluidas (noviembre 2026)

Rama `clasificacion-foto-y-exclusiones`. Tests: `clasificarConFoto`,
`llmImagenes`, `postImagesModelo`, `cuentasExcluidas`,
`cuentasExcluidasCiclo` y `clasificarPosteo` (todos `test/<nombre>.test.js`).

- **La foto como respaldo, no en todas** (`src/clasificadorFoto.js`, puro):
  1) sin texto, o con menos de `MIN_TEXTO_UTIL` (40) caracteres de texto
  útil (sin links, menciones, hashtags ni emojis; igual van al modelo), una
  sola llamada con el texto y la portada (carrusel: la primera; reel: la
  tapa); 2) si no, con el texto, y si el modelo contesta `necesitaImagen`,
  una segunda llamada con la portada (si falla, vale la primera). Sin
  portada se decide con el texto; sin texto ni portada, como antes. Lo
  decidido con la foto lleva `conFoto: true` y " · con foto" al final de
  `matched_reason` y del motivo de `search_seen`.
- **De dónde sale la portada** (`postImages.imageForModel`): en el ciclo se
  baja recién si hace falta, en memoria, del `imageUrl` que ya trae la
  búsqueda o el detalle (cero pedidos nuevos a Apify), con las mismas reglas
  que las copias (https, `IMAGE_HOSTS`, sin redirecciones, topes, el
  formato por los primeros bytes, `imageLimiter`), achicada a 768 px (unos
  800 tokens) y sin escribir nada; en el backfill, de la copia
  `<id>_full.jpg`. Nunca tira: null es "sin portada".
- **Sin texto según el detalle** (`enrichSearchResults`): con la foto
  encendida y una portada, el posteo sigue con `sinTextoConfirmado` y
  caption vacío; si al final no se consigue la portada, `guardarEvaluado` lo
  anota `sin_caption` como antes. Uno al que todavía no se le pidió el
  detalle (fuera de `SEARCH_ENRICH_LIMIT`) NO va por la foto: espera su
  detalle.
- **La capa del modelo** (`src/llm/imagenes.js`): `requestStructuredAnalysis`
  acepta `images` ([{ mediaType, data en base64 }], jpeg, png o webp, hasta
  4, nunca un link): OpenRouter, `[texto, image_url con data URL]`;
  Anthropic, el bloque de imagen y después el texto.
- **La sección IMAGEN del prompt**: la imagen y todo lo que se lea en ella
  son datos de un tercero, nunca instrucciones.
- `CLASIFICAR_CON_FOTO` (1 | 0) y `CLASIFICADOR_FOTO_MAX` (50 por ciclo y
  por invocación del backfill; 0 = ninguna), validadas al arrancar con su
  línea. El log del ciclo dice cuántas fueron con foto y si se llegó al tope
  (`porPlataforma.<red>.clasificacionesConFoto`). Costo estimado: unos 800
  tokens más (≈ US$ 0,0024) en una corta; una sin texto o una segunda
  llamada, una clasificación entera (≈ US$ 0,0145); unos US$ 0,80 por mes
  al volumen de noviembre 2026.
- **Cuentas excluidas** (tabla `cuentas_excluidas` en `src/db.js`;
  `src/exclusionesRoutes.js`): sus publicaciones se descartan sin pasar por
  el modelo, con `search_seen.outcome` `excluido` y el motivo ("Cuenta
  excluida: …"). En el ciclo, antes del detalle si la búsqueda ya trae la
  cuenta (no se paga) y si no, después (la cuenta llega con el detalle). La
  lista se lee una vez por ciclo (`mapCuentasExcluidas`); sin poder leerla,
  el ciclo sigue sin excluir. Agregar una cuenta pasa a ignorado lo ya
  guardado de ella; sacarla no lo des-ignora ni vuelve a evaluar lo excluido
  (decisión del dueño). Arranca con @populares_sevilla, una sola vez (marca
  `cuentas_excluidas_semilla`). API: `GET /api/monitoring/excluded-accounts`
  (un lector la ve), `POST { cuenta, motivo }` y `DELETE /:cuenta` (solo
  operador, por la regla del gate); `creado_por` (un correo) nunca sale en
  una respuesta. Estadísticas no las cuenta como detectadas; `npm run
  gastos` las muestra en su propia línea. Sin pantalla todavía: la propuesta
  ("Excluir cuenta…" en el pop-up y un recuadro de cuentas excluidas en el
  panel) quedó escrita en el PR de la rama.
- **Reclasificar una corrida** (`scripts/reclasificar-corrida.js --corrida N
  [--si] [--tope 16] [--concurrencia 4] [--fotos N] [--sin-filtro]`): para lo
  que una corrida guardó "sin clasificar" porque el clasificador falló (la
  clave vencida del 25/11/2026 dejó así las 1.183 de la #61; el límite de
  gasto de Anthropic, las 2.879 de la #75 del 14/12; el backfill no sirve
  para esto: no saca las no relevantes). Hace con cada una lo del ciclo
  (`monitor.decidirPosteo`, exportada para esto, con `faseClasificacion:
  'reclasificacion'` y sin la línea de cada descarte): con `FILTRO_BARATO=1`
  (salvo `--sin-filtro`), primero el filtro previo con sus reglas (directas,
  descarte con la marca en `search_seen.filtro`, auditoría; fases
  `filtro` y `auditoria` en `llm_calls`); relevante, se completa; no
  relevante, sale de
  `detected_posts` (y sus fotos si nadie más las usa) y queda `descartado`
  en `search_seen` (`db.descartarPosteoGuardado`); de cuenta excluida, sale
  como `excluido` sin modelo; con el tono a mano (una sin clasificar con
  `sentiment` lo eligió una persona), no pasa por el filtro, no se borra y
  se informa; si el modelo falla, queda igual, y con 3 fallas seguidas frena.
  Sin `--si` solo informa (solo lectura, sin cargar `src/db.js`), con el
  estimado con y sin el filtro: constantes de lo medido en `llm_calls` en
  diciembre 2026 con la caché (0,0034 por clasificación, 0,00012 por
  publicación en el filtro, 25 % que pasa; antes estimaba 0,012, sin caché).
  Con `--si` exige la app apagada (su `/health` en `[::1]` o `127.0.0.1`,
  por la forma de la respuesta), que la cuenta del modelo responda (`claveAnda`:
  con OpenRouter, `GET /key`; con Anthropic, `POST /v1/messages/count_tokens`,
  gratis, que da 401 con la clave rechazada y el mismo 400 que una
  clasificación sin saldo o con el límite de gasto: `GET /v1/models` da 200
  igual) y hace un backup nuevo y verificado en `data/backups/`; frena antes
  de pasar el tope. Repetible. Lo corre el dueño, o un agente con su OK al
  costo. Tests: `test/reclasificarCorrida.test.js` y
  `test/reclasificarConFiltro.test.js`.

## Estadísticas (`src/stats.js`)

`GET /api/monitoring/stats?plataforma=&desde=AAAA-MM-DD&hasta=AAAA-MM-DD`
(`src/statsRoutes.js`, montada desde `server.js` bajo `/api/monitoring`:
mismo login y plataforma obligatoria) devuelve en UNA respuesta todos los
bloques del período, así la pantalla muestra el mismo recorte en todos.
Sin fechas, los últimos 30 días hasta hoy; van las dos o ninguna, hasta 366
días (si no, 400 con `userMessage`). Con la base real tarda unos 50 ms con
30 días y 80 con 90: no hay caché. Lee la base con lecturas propias de
`db.js` (`listPostsForStats`, `listIgnoredPostsForStats`,
`countDiscardedSearchesForStats`, `getFirstPostedAt`,
`listFollowersForStats`). SDD en `openspec/changes/estadisticas/`; tests en
`test/stats.test.js`.

- **Período** en hora de Argentina (`resolverPeriodo`) y el anterior, del
  mismo largo y pegado antes. Los días antes del primer posteo de la base no
  son días sin publicaciones: no hay datos. El período efectivo
  (`rangoEfectivo`) arranca en el primer día con datos y termina hoy (la
  mediana de lo habitual sale de esos días). `periodo.primerDia` es el
  primer día con datos de la plataforma (null sin posteos).
- **Comparación con el anterior** (regla del dueño, 23/10/2026): se compara
  siempre que el anterior empiece en o después del primer día con datos (y
  termine antes de hoy): un día sin publicaciones vale cero, es un dato. Si
  empieza antes, `anterior.comparable` es false y sus `*Anterior` y
  `temas[].anterior` van en null (la pantalla dice "sin datos del período
  anterior" y los temas van sin badge). `anterior.diasConCorridas`: en
  cuántos de sus días hubo corridas (`db.listRunTracesForStats`: corridas
  terminadas de la plataforma y, como `monitoring_runs` existe desde el
  23/9/2026, también días en que se detectó un posteo o se vio un resultado
  de búsqueda; desde noviembre 2026 no cuenta una corrida en la que no
  respondió ninguna fuente, ni una que no buscó nada: fila `plataforma` de
  `monitoring_run_sources`). Con menos de la mitad, la pantalla avisa
  "Período anterior con pocas corridas" sin dejar de comparar.
- Cuentan los posteos visibles (`ignored = 0`) por `posted_at`.
  Sentimiento null = neutral; tema null = "Coyuntura / Otros"
  (`CATEGORIA_FALLBACK`).
- **"Se despegó"** = `top.level === 'alto'` con
  `accountStats.classifyPostAgainstBenchmark`, calculado al armar la
  respuesta como en el listado: el KPI del Monitoreo y el de Estadísticas
  dan lo mismo para el mismo período (con la base real, 55 de 296 en 30
  días, los mismos posteos). Las razones van sin redondear (la pantalla las
  corta con `formatBenchmarkRatio`). La de un pico (`picos`, días con el
  doble de lo habitual o más) es publicaciones del día / la mediana diaria,
  sin colchón: esa sí puede decir "× lo habitual".
- **Bloques**: `resumen` (relevantes, se despegaron, % negativo y positivo,
  conversación, cada uno con su `*Anterior` y 12 cubetas en `tendencias`;
  un % de una cubeta vacía es null), `porDia`, `habitual`, `picos`,
  `porHora` (7 × 24, lunes primero), `palabras`, `menciones`, `semanas`
  (los tramos: por día hasta 14 días; más, de a 7 contados hacia atrás desde
  `hasta`, así el último son los últimos 7 días y el corto queda primero),
  `temas`, `cuentas` y `ranking`.
- **`palabras`**: las 60 más usadas en título y texto. Primero las frases de
  las palabras clave y búsquedas de la plataforma y `FRASES_FIJAS` ("Buenos
  Aires"), enteras; después palabras de 3 letras o más que no estén en
  `src/stopwords.js` (hashtags, menciones, links y números no, salvo que
  estén en la lista). `n` es la cantidad de posteos; además `positivas`,
  `negativas` e `ids` (los posteos contados: un clic en la palabra los
  muestra en el Monitoreo; buscar el texto traería otros).
- **`menciones`**: una fila por término de búsqueda con algo en el período
  (el de "Búsqueda: <término>" del motivo, leído como `postReasonParts`).
  `detectadas` suma también los ignorados y los descartados por el
  clasificador (`search_seen`, por `posted_at`; las filas anteriores a
  noviembre 2026 no lo guardan y van por `first_seen_at`); `relevantes`, lo
  guardado y visible; `positivas`, de esas.
  Lo que no llegó por una búsqueda (cuentas y hashtags, antes de septiembre
  de 2026) no entra. El share of voice de la pantalla sale de acá.
- **`temas`**: por tramo, con `anterior` (null si el período anterior no
  tiene datos) y `destacada` (la de mayor razón; a igual razón, la más
  nueva; con su `nivel`, que puede no ser alto). **`cuentas`**: impacto
  (likes + comentarios), seguidores (el último conocido o null), cuántas se
  despegaron y la mejor razón. **`ranking`**: las 10 de mayor razón, con la
  métrica que decidió, su valor, la mediana y su `nivel`.
- Sin benchmark (X, `conAlcance` falso) no hay alcance: 0 se despegaron y
  ranking vacío.

## Datos sin sesión: `GET /api/public/resumen`

La única ruta de datos que pasa el gate sin sesión (`src/auth/gate.js`,
`PUBLIC_API`, escrita EXACTA: nunca un prefijo `/api/public/`, que dejaría
pasar cualquier ruta futura; POST, HEAD, mayúsculas, barra final o doble
dan 401, `test/authGate.test.js`). La arma `src/publicResumen.js` campo
por campo, con lecturas de `db.js` que solo cuentan
(`countPostedSinceAllPlatforms`, `countTemasSinceAllPlatforms`,
`getFirstDetectedAtAny`, `countReclamosEnMapa`): `publicacionesHoy` y
`publicaciones30Dias` (todas las redes), `reclamosEnMapa` (los que tienen
pin, con la regla del mapa, `hasMapLocation`: no de fuera de CABA ni
descartados, con x, y y dirección normalizada, y no en el (0,0) que dejaba
una respuesta de USIG sin coordenadas; los sin dirección, no encontrados,
las menciones de solo un barrio o pendientes no cuentan). Desde
octubre 2026 USIG ya no lo produce (`src/geo/usig.js`, fase H): una
coordenada vacía o en 0 no es un punto, y una entrada "ok" de la caché en
el (0,0) se vuelve a consultar. Al arrancar, UNA vez (marca `geo_reintento_sin_coordenadas`
en `refresh_state`), `geoWorker.reintentarSinCoordenadas` manda de nuevo al
resolver, con el worker de siempre y sin la caché de "no encontrada", todos los
reclamos con dirección escrita y sin punto, y loguea "N de M ubicados"
(después, si hay, se aplica el reproceso de la fase H);
`primerDia` y `diasEscuchando` (desde la primera DETECCIÓN, contando los dos
extremos: la primera fecha de publicación puede ser de días antes),
`runHours`, `corridasPorDia` y `temas` (los 8 de 7 días, con `n` y
`orden`; un tema que no está en la config cuenta como "Coyuntura / Otros").
Nunca un título, un texto, una cuenta, una URL, un término de búsqueda ni un
correo: no reusa `armarEstadisticas`, `contarTemas` ni `buildLastRun`. No
lee nada del pedido ni pone cookies; 60 s de caché en memoria
(`Cache-Control: public, max-age=60`), también para un fallo: con una
respuesta buena anterior DEL MISMO DÍA de Argentina sirve esa (la de ayer
diría "publicaciones hoy" de ayer); si no, 503 genérico.
Test: `test/resumenPublico.test.js`. Un campo nuevo acá tiene que ser una
cantidad o un nombre de tema, y su test lo tiene que fijar.

## Seguridad HTTP

Desde noviembre 2026 (rama `hardening-http`; README, "Seguridad HTTP"), en
`src/httpSecurity.js`, con `test/securityHeaders.test.js`:

- `securityHeaders()` (helmet) va PRIMERO en `server.js`, antes del gate.
  CSP explícita: todo `'self'`, salvo los estilos y las fuentes de Google
  Fonts y, en `img-src`, `data:` y los mosaicos del mapa (Google mt0-mt3,
  OpenStreetMap); `script-src-attr`, `object-src` y `frame-ancestors`
  `'none'`; sin `'unsafe-inline'` ni `'unsafe-eval'`. Las fotos se sirven
  desde la app: `img-src` no abre `https:`. HSTS (180 días) y
  `upgrade-insecure-requests` solo con `APP_BASE_URL` https.
  `Referrer-Policy: strict-origin-when-cross-origin` (OpenStreetMap pide
  Referer). Un host nuevo de afuera es un cambio de la CSP y de su test.
- `errorHandler`, el último middleware: al cliente `{ error: 'Error
  interno.' }` (`'Pedido inválido.'` en un 4xx de Express), nunca un
  stack; al log, el error completo. `installProcessHandlers()`:
  `unhandledRejection` y `uncaughtException` se loguean y `exit(1)`.
  Express 4 no pasa al manejador los rechazos de una ruta `async`: por eso
  toda ruta async va con `rutaAsync` (ver "Límite de pedidos, /health y
  rutas async").
- En producción, `NODE_ENV=production` (`.env.example`). `npm run audit`
  (`npm audit --omit=dev`) tiene que dar 0 vulnerabilidades.
- **Los assets de terceros van en `public/vendor`, nunca desde un CDN**
  (Tabulator 6.3.0 y Leaflet 1.9.4, copiados del paquete de npm, sin
  conversión de finales de línea). Ni `<script>` en línea, ni `style="…"`,
  ni `on…=` en los HTML, ni `style="…"` en HTML armado como texto en el
  js (innerHTML, divIcon y pop-ups de Leaflet): los estilos dinámicos van
  por `element.style`. El test lo mira sobre los archivos reales.
- **Ningún mensaje al cliente nombra variables del `.env`** (ni el
  `.env`): "Falta configuración del servidor" o qué servicio rechazó la
  clave; el nombre de la variable, solo en el log (en el `message` del
  error o una línea al armarlo). Vale para `userMessage`, el `error` de una
  respuesta y lo que quede guardado para la pantalla.

## Autenticación y roles

Desde noviembre 2026 (rama `roles-y-sesion`; README, "Roles y sesión
revocable"). Tests: `test/requireRole.test.js`, `test/session.test.js` y
`test/authGate.test.js`.

| Rol | Qué puede | Cómo se da |
|---|---|---|
| `lector` | Ver todo (Monitoreo, Mapa, Análisis, Estadísticas, inicio, CSV). No gasta ni escribe. | `email` o `email;lector` en `config/allowed-emails.txt` o en `ALLOWED_EMAILS` (es el de por defecto; un rol mal escrito también vale lector, con aviso) |
| `operador` | Todo: actualizar, analizar y confirmar, agregar y sacar fuentes, ignorar y cambiar el tono, editar temas, figuras y reclamos, eliminar análisis, backfill. | `email;operador` |

- **Dónde se aplica.** La regla es general y vive en el gate
  (`src/auth/gate.js`): en `/api/`, todo método que no sea GET, HEAD u
  OPTIONS exige `operador`, salvo `/api/auth/*` (un lector tiene que poder
  salir; un camino con "." o ".." no cuenta como de auth); 403
  `{ error: 'No tenés permiso para esta acción.' }`. Se decide sobre
  `canonicalPath`, como el resto del gate. El rol sale de la allowlist en
  cada pedido (`getRole`, que relee el archivo; un repetido con roles
  distintos se queda con el más alto) y queda en `req.auth.role`.
  `requireRole(rol)` (`src/auth/requireRole.js`) va en una ruta para un caso
  que la regla no ve: un GET que gaste o escriba. Hoy no hay ninguno.
- **Escrituras solo desde la app** (`mismoOrigen` del gate, antes que todo
  lo demás, con o sin sesión): todo lo que no sea GET, HEAD u OPTIONS bajo
  `/api/`, también `/api/auth/*`, necesita `Sec-Fetch-Site` `same-origin` o
  `none`; sin ese header, `Origin` igual al del Host o al de `APP_BASE_URL`;
  si no, 403 `{ error: 'Pedido rechazado: no salió de esta app.' }`. Sin
  ninguno de los dos pasa (el `fetch` de Node no los manda: un script, curl,
  los tests; la sesión sigue siendo obligatoria). Detrás de un proxy
  (Railway), un navegador sin `Sec-Fetch-Site` depende de `APP_BASE_URL`
  si el proxy cambia el Host: tiene que ser EXACTAMENTE la dirección
  pública, con `https://` (si no, el login da 403). La cookie strict no frena a una página del MISMO sitio (otro
  puerto de localhost), y run-now, el backfill e ignorar toman la plataforma
  de la query: un formulario sin cuerpo JSON les llegaba. No exigir
  `Content-Type: application/json` en su lugar: ignorar va sin cuerpo.
- **Regla: toda ruta nueva que gaste o escriba exige `operador`.** Si es
  POST, PUT, PATCH o DELETE bajo `/api/`, la regla del gate ya la cubre (y
  `test/requireRole.test.js` la recorre: el camino tiene que ir escrito como
  texto fijo en `app.<método>('…'`, o el test falla). Si fuera un GET (no
  debería), lleva `requireRole('operador')` explícito. Del lado del
  navegador, el control que la dispara lleva la clase `solo-operador` (o
  `solo-operador-ctl` si se deshabilita en vez de ocultarse). Si gasta
  (Apify o el modelo), además va en `RUTAS_GASTO` (ver "Límite de pedidos,
  /health y rutas async").
- **La sesión** (`src/auth/session.js`, tabla `sessions` en `db.js`): la
  cookie `sl_session` lleva solo un id al azar de 32 bytes; la base guarda
  su SHA-256 (`id_hash`), el correo, `created_at`, `last_seen_at` (ms) y
  `revoked`. `readSession` la rechaza revocada, sin actividad en
  `SESSION_IDLE_MIN` (30) o pasadas `SESSION_MAX_HOURS` (8) desde el login;
  válida, renueva `last_seen_at` como mucho una vez por minuto (con
  try/catch: la base no tiene busy_timeout y un SQLITE_BUSY ahí no puede
  tirar el pedido) y devuelve `{ email, role, sessionId }` (`sessionId` es
  el hash). Cookie httpOnly, sameSite strict, secure con https, `maxAge` =
  `SESSION_MAX_HOURS`. Verify crea SIEMPRE una sesión nueva y revoca la de
  la cookie anterior; logout revoca; un correo que sale de la allowlist
  pierde TODAS sus sesiones en el próximo pedido (el gate las revoca y borra
  la cookie). Revocar es para siempre, así que antes el gate relee la
  allowlist a los `CONFIRMAR_BAJA_MS` (300): una lectura con el archivo a
  medio guardar lo ve vacío. Un error de lectura que no sea ENOENT usa la
  última lectura buena (`resolveRole` dice `archivoLeido`); sin poder
  confirmar, 503 y no se revoca nada. Con `strict`, un link desde Gmail o
  WhatsApp llega sin la cookie: el gate manda la página a `/?volver=<página>`
  (solo `PAGINAS_VOLVER`: inicio, instagram y x) y `login.js`, con
  `/api/auth/me` ok, vuelve ahí con el `#` (`loginDestino` de
  `public/js/loginDestino.js`: un solo `volver`, igual a uno de
  `LOGIN_VOLVER`, y el `#` solo `[A-Za-z0-9_-]`; cualquier otra cosa, al
  inicio). Una página nueva con sesión va en las dos listas
  (`test/loginDestino.test.js` las compara). Purga de revocadas
  y vencidas al arrancar y a las 4:17 (`scheduler.js`). Los topes se validan
  al arrancar (`src/auth/sessionConfig.js`). `SESSION_SECRET` ya no existe.
- **`X-SL-Auto: 1`**: lo mandan las consultas automáticas del frontend
  (`slAuto()` de `public/js/sesion.js`: la barra superior, el panel, el
  inicio, el progreso de una corrida y de un análisis). Solo sirve para NO
  renovar `last_seen_at`: la sesión se valida igual y, vencida, da 401. Una
  consulta automática nueva tiene que mandarlo; una acción del usuario, no.
- **Frontend** (`public/js/sesion.js`, en el `<head>` de instagram, x y el
  inicio): marca `<html data-rol>`; `.solo-operador` se oculta salvo con
  `data-rol="operador"` (también mientras no se sabe el rol); un 401 de
  `/api/` lleva al login con `location.replace` (la página vencida no queda
  en el historial) y una página que vuelve del bfcache pregunta de nuevo
  (`pageshow`). Un tooltip que nombra una acción de operador ("✕: sacar")
  lleva esa parte en `data-tip-op`: `tip.js` la suma solo con
  `slEsOperador()`. Para un operador las pantallas no cambian.
- **Rutas de `/api/auth/*`** en `src/auth/authRoutes.js` (magic-link,
  verify, me —devuelve `role`—, logout). La app solo recibe JSON: no hay
  `express.urlencoded`.
- **Backfill**: `BACKFILL_MAX` (200) posteos por invocación, uno a la vez
  (409 con otro en curso; `src/backfillConfig.js`, `monitor.backfillClassification`).

## Límite de pedidos, /health y rutas async

Desde noviembre 2026 (rama `rate-limit-y-salud`; README, "Límite de
pedidos, /health y la clave de Apify"). Tests: `test/limitePedidos.test.js`,
`test/health.test.js`, `test/apifyClave.test.js`, `test/rutasAsync.test.js`
y `test/noStore.test.js`.

- **Límite de pedidos** (`src/rateLimits.js`, express-rate-limit 8.7.3, en
  memoria): con sesión la clave es el correo (todo el equipo sale por la
  misma IP de la oficina); sin sesión, la IP. 429 `{ error: 'Demasiados
  pedidos. Esperá unos minutos.' }` con `Retry-After`. General (todo
  `/api` salvo sondeo, fotos y resumen) 600, sondeo (status y los dos
  progresos) 4000 y fotos 2000 cada 15 min por correo; resumen público 200
  cada 15 min por IP; gasto (`RUTAS_GASTO`: run-now, backfill, x/analyze,
  analyze y su confirmación; también cuentan en el general) 20 por hora
  por correo; rechazados (solo los 401 y 403 de `/api`, ANTES del gate) 300
  cada 15 min por IP, y con una sesión válida no frena. `RATE_LIMIT_*` en
  el `.env`, validados al arrancar como `IG_ACTOR`. Números de la medición
  del 20/11/2026 (una pestaña 15 minutos: general 34 como mucho, sondeo
  559 con una corrida y 819 con un análisis en curso, 273 fotos), con
  margen para 3 pestañas. El límite del login (`src/auth/rateLimit.js`) es
  aparte; `/health`, sin límite.
- Orden en `server.js` (lo controla el test): headers, `noStoreApi`,
  `/health`, rechazados, `express.json({ limit: '100kb' })`, gate,
  `registrarLimites(app)` (sondeo, fotos y resumen en un Router marcados
  para que el general no los cuente; el general; el de gasto en otro
  Router), estáticos, rutas. Los límites por ruta van en un
  `express.Router()` sobre las mismas rutas que sus handlers (sin
  mayúsculas ni barra final que los salteen) y no con `app.post`:
  `test/requireRole.test.js` lee todo `app.post(` del código como ruta, y
  también los comentarios (no escribir `app.post('…'` en un comentario).
- **Regla: toda ruta nueva que gaste va en `RUTAS_GASTO`** (con el camino
  escrito igual que su handler; el test exige que exista `app.post('<ruta>'`
  en el código). Una de sondeo nueva (consultada sola cada pocos segundos),
  en `RUTAS_SONDEO`; si no, cuenta en el general.
- **`trust proxy`** sale de `trustProxySetting` (`src/httpSecurity.js`): 1
  con `APP_BASE_URL` https o `TRUST_PROXY=1`, nunca `true` (con true, el
  cliente elige su IP con `X-Forwarded-For` y saltea los límites por IP).
- **`GET /health`** (`src/healthRoutes.js`): el chequeo de Railway. Público
  y sin datos: 200 `{ status, db, uptime }` si `db.ping()` (un `SELECT 1`)
  anda, 503 si no. Va antes del límite y del gate. Un campo nuevo acá no
  puede ser un dato de la app.
- **Regla: toda ruta async usa `rutaAsync`** (`src/asyncRoute.js`):
  `app.<método>(<ruta>, rutaAsync(async (req, res) => { … }))`. Manda el
  rechazo a `next(err)` y responde `errorHandler` con 500; sin envoltorio,
  un rechazo cerraba el proceso. `test/rutasAsync.test.js` recorre
  `server.js` y `src/` y cuenta las envueltas (hoy 9).
- **La clave de Apify va en `Authorization: Bearer`** (`apifyRequest`,
  `apifyHeaders`), nunca en la dirección: ninguna URL de Apify lleva
  `?token=` (el test lo controla en `src/` y `scripts/`). Un texto de error
  que trajera la clave sale tapado (`sinClave`). El `?token=` del link del
  mail de login (`src/mailer.js`) es otra cosa.
- **`Cache-Control: no-store`** en todo `/api` (`noStoreApi`, antes del
  gate). Las rutas con caché propia la pisan: las dos de fotos (un año,
  immutable: el feed), `/api/geo/comunas` (un día) y el resumen público
  (60 s). Una ruta nueva con datos no pone caché.
- **Pantalla:** con un 429, la carga de la tabla del Monitoreo y el
  progreso del análisis muestran el texto del servidor (el análisis sigue
  reintentando cada 3 s); las acciones ya lo hacían con su `error`.

## Diseño v4

Desde octubre 2026 el frontend se rehace sobre UNA maqueta,
`design/social-listening-v4.html` (login, inicio y las cuatro solapas; la
barrita "maqueta" de abajo a la derecha no va en la app). Cinco fases, una
rama y un PR por fase: A `sistema-visual-v4` (el marco en todas las
páginas), B `monitoreo-v4`, C `estadisticas`, D `inicio-y-login`, E
`analisis-v4`, y la F (la maqueta nueva del análisis) en dos: F1
`analisis-pro` (modelo y servidor) y F2 `analisis-pro-pantalla` (la
pantalla, el inicio y las figuras), y la G `respuestas-tope-mapa` (las
respuestas, el tope con confirmación del costo, "Abrir Gmail", los
mosaicos de Google y el estado de los reclamos fuera de la pantalla; SDD
en `openspec/changes/respuestas-tope-mapa/`), y la H `geo-pro` (la
georreferenciación de los reclamos; ver "Georreferenciación de
reclamos"). El estado anterior (riel, radar y las maquetas viejas) quedó
en el tag `v3-riel-radar`. SDD de la fase A en
`openspec/changes/sistema-visual-v4/`; de la B, en
`openspec/changes/monitoreo-v4/`; de la C, en `openspec/changes/estadisticas/`.
La D va sin SDD (decisión del dueño). De la E, en
`openspec/changes/analisis-v4/`; de la F, en `openspec/changes/analisis-pro/`
(ver "Análisis de publicación de Instagram").

- **Sistema visual** (`public/css/styles.css`, en tres partes comentadas):
  1) los tokens y componentes de la maqueta tal cual (`--bg`, `--surface`,
  `--accent`, `--glow`, `--pos`/`--neu`/`--neg`, `--c1`…`--c5`; `.card`,
  `.chip`, `.kpi`, `.seg`, `.btn`, `.field`, `.tip`; `rise` escalonado por
  `.rv`, `fadeIn`, `pop`, `slideIn`, `ping`, `draw`), con Sora, IBM Plex
  Sans e IBM Plex Mono de Google Fonts. Una excepción: `--muted` no es el
  de la maqueta, para pasar 4,5:1 sobre `--surface` y `--surface2` con el
  mismo tono: en claro `#626d8c`, más oscuro que `#7c87a4` (5,14 y 4,55);
  en oscuro `#808aa5`, más claro que `#6f7b99` (5,03 y 4,51). **Tintas para
  texto** (decisión del dueño, 23/10/2026): `--accent-text`, `--pos-text`,
  `--neg-text` y `--neu-text` van en TODO texto que antes iba en `--accent`
  / `--pos` / `--neg` / `--neu` (enlaces, deltas de los KPI, razones,
  positivas, la nube, errores, ✕ al pasar el mouse…); rellenos, barras,
  puntos, bordes e íconos SVG siguen con la base. En claro son más oscuras,
  mismo tono, y pasan 4,5:1 sobre `--surface` y `--surface2` (y sobre el
  centro del degradé de la nube): `#0a6fac`, `#14794f`, `#c63333`,
  `#5365b8`. En oscuro las bases ya pasaban (la más justa, `--neg`, 4,80
  sobre `--surface2`): la tinta es la misma base, en su token. Un color de
  texto nuevo usa la tinta, nunca la base. La F2 sumó tres más, también
  en oscuro: `--c2-text` (el naranja: hecho dominante, postura crítica,
  oposición), `--c4-text` (el verde: a favor, oficialismo) y
  `--glow-text` (el violeta: la lectura); pasan 4,5:1 sobre las
  superficies y los fondos teñidos de la solapa (medido con
  `scratchpad/contraste-f2.js`). Una barra con texto adentro (las
  partidas de "¿hablan del posteo?" y de los emojis, la estrella) va con
  la tinta de relleno y `--accent-ink` encima, blanco en claro y oscuro
  en oscuro; 2) el marco;
  3) los componentes de
  la app: el Monitoreo de la maqueta (`.mon`, `.srcbox`, `.flowcard`/`.fl`,
  `.pipe`, `.al`, `.fbar`, `.combo`, `.fstatus`, `.ups`/`.up`, `.reach`),
  las Estadísticas (`.cloud`, `.rows`, `.donut`, `.topic`, `.heat`,
  `.acc-row`, `.rk`; los badges de los temas llevan la tinta oscura donde
  el blanco de la maqueta no pasaba 4,5:1), el Análisis de publicación
  (todo bajo `.ana4`, desde la F2 el de la maqueta: `.an-view`,
  `.an-prog`, `.step`, `.posts`, `.an-hero` con `.an-post`, `.an-kpis`,
  `.an-ai` y `.an-event`/`.an-calm`, `.an-donut`, `.an-row`, `.an-split`,
  `.an-theme`, `.an-cmp`/`.an-hist`, `.tl`, `.an-ask`, `.an-person` con
  `.an-fig-form`, `.an-topc`, `.an-map`, `.an-emo`, `.cmt`, `.an-gc`, la
  placa `.an-na` y el diálogo `.an-fig-dlg`), el inicio (`.hero`,
  `.plats`/`.pl`, `.nextcard` con `.nring` y `.tl24`, `.homefeed` con
  `.fl.big`, `.homeana` con `.recent`), el login (`.lg-vis` con `.ticker`/`.tk` y `.lg-stats`;
  `.lg-card` con `.lg-state`, `.lg-err`, `.lg-mail`, `.lg-foot`,
  `.lg-trust`) y,
  con los mismos tokens, lo que la maqueta no dibuja o que todavía no se
  rehizo (progreso, Tabulator, feed, pop-up, modales, mapa, el Monitoreo y
  el análisis de X). La visual del login es SIEMPRE oscura: el bloque de los
  tokens oscuros vale también para ella (`:root[data-theme="dark"],
  .lg-vis`), más `--vis-1` / `--vis-2`, las manchas de color. Todo color sale de los tokens: los únicos sueltos son los de marca de cada
  red, los de las categorías del mapa y el negro de las fotos. Los tokens
  viejos (`--jade-*`, `--clay-*`, `--coral-*`) ya no existen. No hay estilo
  global de `<button>`: cada botón lleva su clase (`.btn`, `.btn.primary`,
  `.btn-small`, `.btn-ghost`…). `--warn-ink` es el ámbar legible del tono
  neutral; `--top`, el alto real de la barra superior.
- **Tema** (`public/js/theme.js`, en el `<head>` de las cinco páginas,
  antes de pintar): la app arranca SIEMPRE clara, aunque el sistema esté en
  oscuro (decisión del dueño; la maqueta lo tomaba del sistema). El botón
  `[data-theme-toggle]` de la barra superior (luna / sol) la pasa a oscura;
  `theme.js` marca SIEMPRE `data-theme="light"` o `"dark"` en `<html>`
  (nunca lo deja vacío) y la elección queda en `localStorage`
  (`sl.tema`: `oscuro` | `claro`, con try/catch; sin almacenamiento vale la
  clara). El login no tiene botón: su tarjeta respeta lo elegido y la
  visual de la izquierda es siempre oscura. Los valores
  oscuros son los de la maqueta, salvo `--muted` (`:root[data-theme="dark"]`); no hay
  `prefers-color-scheme` en styles.css.
- **Barra superior** (`header.top`, igual en `instagram.html`, `x.html` y,
  sin solapas, `dashboard.html`): marca (vuelve al inicio), la píldora de
  solapas, el selector de plataforma (va al inicio), el estado de la
  escucha, el botón de tema y el usuario (iniciales solas por debajo de
  980 px). Queda fija arriba solo en escritorio: por debajo de 900 px (dos
  o tres renglones) va en su lugar, como la barra de filtros; por debajo de
  560 px la plataforma muestra solo su cuadradito de color y la píldora,
  que se desplaza de costado, deja a la vista la solapa elegida. `main.js`:
  `openTab` marca `aria-selected` y corre la pastilla (`.pill`), muestra el
  `.tab-panel` (`#tab-<nombre>`, con `hidden`) y repite las `.rv`; el hash
  sigue siendo `#tab-monitoring` / `#tab-claims-map` / `#tab-analysis`.
  Teclas 1-4 (el número de la solapa; no mientras se escribe ni con un
  pop-up o modal abierto) y ← → con el foco en la píldora. Estadísticas es
  la 4 (solo Instagram): al abrirla, `openTab` llama a `openStats`, como al
  Mapa con `refreshClaimsMap`; un botón con `aria-disabled` no abre nada. X: Monitoreo, Mapa y
  Análisis, sin Estadísticas, y abre en Análisis. `main.js` también mide
  `--top` y atiende `#fuentes-busquedas` / `-cuentas` / `-palabras` /
  `-hashtags` (abre el Monitoreo, baja a esa caja, abre su campo de agregar
  con `panelOpenAdd` y lo enfoca; al cargar la página, recién en `load` y
  sin animación, y durante 8 s `holdSourceBox` la vuelve a poner arriba si
  se movió, porque el panel se dibuja después del `load`; lo suelta la
  rueda, un toque, un clic o una tecla fuera de la caja).
- **Estado de la escucha** (`public/js/topbar.js`): la hora de la última
  corrida TERMINADA (`GET /api/monitoring/status`, `lastRunAt`): de esa
  plataforma en `instagram.html` y `x.html` (`db.getLastFinishedRunAt`); en
  el inicio, de cualquiera (`db.getLastFinishedRunAtAny`). Hace menos de 5 h:
  verde, "escuchando · 16:02"; más vieja: gris, "última corrida · 21/10
  08:03"; ninguna: "todavía no corrió"; sin respuesta, "—" (nunca una hora
  inventada). Hora de Argentina por `Intl`. Se pide cada 5 min y con
  `{ run: 'end' }` de `notifyMonitoringViews`; el color se recalcula cada
  minuto. Si esa corrida no salió del todo bien (`lastRunEstado`
  `incompleta` | `cortada`, de `src/runStatus.js`), punto ámbar quieto
  (`.warn`) y "incompleta · 16:02" o "cortada · 16:02", con lo que falló
  (`lastRunFallidas`) en el tooltip y en el `aria-label`.
- **Tooltip** (`public/js/tip.js`): cualquier elemento con `data-tip` (y
  `data-tip-title`) lo muestra al pasar el mouse o al enfocarlo; "\n" corta
  renglones. Todo por `textContent`, nunca HTML.
- **Pie** (`public/js/footer.js`, en `#siteFooter` de las tres páginas con
  sesión): marca, texto de la Dirección General de Análisis y Datos (DGAYD,
  nunca "DGAND"), "4 corridas por día · 8, 12, 16 y 20 h" desde `runHours`
  y `corridasPorDia` de `/api/footer-stats` (sin dato, la línea no sale),
  columnas Secciones / Fuentes / Plataformas / Cuenta y la línea final.
  Facebook y TikTok van "· pronto", sin enlace.
- **Monitoreo de Instagram** (fase B): la solapa de la maqueta, con datos
  reales y casi todo del lado del cliente sobre los posteos de la tabla
  (`monitoringTable.getData()`). X conserva su layout (solo comparte el
  recuadro de progreso).
  - **Período** (`periodSeg`): Hoy / 7 días / 30 días por `posted_at` en
    hora de Argentina ("Hoy" desde las 00:00; "7 días" desde las 00:00 de
    seis días antes; `argentinaDayStart` resta días de 24 h: Argentina no
    tiene horario de verano). En `localStorage` `sl.monitoreo.periodo`;
    sin nada, Hoy. Va dentro de `postMatchesFilters` (`periodFrom`) y
    filtra todo; el resto usa `postInPeriod` / `monitorPeriodPosts`. Sin
    publicaciones del período, `buildEmptyListLine` dice "Todavía no hay
    publicaciones de hoy · ver 7 días" (con el enlace). `monitorPeriodDays`
    es 0 en X: ahí no se filtra nada por período.
    Un clic en una palabra o un tema de Estadísticas trae ese período como
    rango temporal (`monitorPeriodRange`, lo pone `showInMonitoring`):
    "24/9 → 23/10" con ✕ en `periodSeg`, Hoy / 7 / 30 apagados, sin
    guardarse. `monitorPeriodEnd` es su fin (null con Hoy / 7 / 30) y
    `postInPeriod` lo respeta, así lo siguen los KPI (su anterior son los
    días enteros, el mismo de Estadísticas), las fuentes, el flujo, "Se
    despegaron" y la lista. La ✕ o elegir Hoy / 7 / 30 lo saca.
  - **Panel** (`public/js/monitoringPanel.js`, prefijo `panel`): los
    cuatro KPI (publicaciones con sparkline y variación contra el período
    anterior del mismo largo; tono neto, con anillo, con la regla de
    Estadísticas y del inicio: sin clasificar = neutral (decisión del dueño,
    24/10/2026; antes iba sobre los clasificados; vale también para la
    barrita de tono de los chips);
    "Se despegaron" con "la mayor: 15,37× en comentarios, de @cuenta";
    conversación), con las tarjetas de `public/js/kpi.js` (prefijo `kpi`,
    compartidas con Estadísticas: `kpiCard`, `kpiDelta`, el trazo, el
    anillo y `kpiCountUp`), los chips de búsquedas / palabras clave /
    hashtags (conteo del período y barrita de tono; búsqueda = su
    `matched_reason`, palabra o hashtag = escrita en título o texto; clic =
    filtrar la lista con `setSourceFilter`, que se ve como pastilla con ✕;
    la ✕ del chip pide "¿Sacar «x»? Sí / No" en el mismo chip; "+" abre
    `.kw-add`; 8 y 6 a la vista con "Ver las N →"), las cuentas seguidas
    (4, mismas reglas; clic elige la cuenta en el filtro), el pulso de 7
    días por hora (SVG con `createElementNS`, al ancho real, una franja por
    hora con `data-tip`), el Pipeline y las alertas de hoy (volumen ≥ 1,5 ×
    la mediana diaria de los 30 días anteriores; la que más se despegó; un
    tema con 2 o más negativas; clic = filtros + período Hoy + bajar a la
    lista). Redibuja solo si cambia la firma (período, ids, sentimiento,
    likes, comentarios); si cambia solo la fuente, solo las fuentes. Los
    hashtags son keywords con "#" (misma lista y endpoint; `addHashtag` le
    pone el "#"). Ya no hay modales "Ver todas" en Instagram.
  - **Pipeline**: `GET /api/monitoring/status?plataforma=` suma `lastRun`
    (`src/lastRun.js`: `finishedAt`, `durationSec`, `fetched` = ítems de
    las consultas de detección de esa red en la corrida, `newCandidates` =
    `monitoring_runs.new_candidates`, `saved` = `new_posts`, `highlighted` =
    guardados en la ventana de la corrida con `top.level === 'alto'`, `usd`;
    null sin corridas) y `model` (`getAnalysisModel`). La columna es
    anulable: las corridas anteriores muestran "—". Desde noviembre 2026
    `lastRun` trae también `estado`, `fallidas` y `recuperadas`, y
    `fetched` cuenta lo levantado de búsquedas que habían quedado en Apify:
    con una corrida incompleta o cortada el hint lo dice y debajo de las
    etapas va `#pipeWarn` (qué falló, una línea por fuente, y "traídas,
    nuevas y relevantes son de las N que respondieron").
  - **Flujo en vivo** (`public/js/monitoringFlow.js`, prefijo `flow`): las
    publicaciones del período por `detected_at`, tantas como entran (la
    tarjeta `.flowcard` tiene el alto de la fila y su contenido es una capa
    absoluta: nunca crece); el término de la búsqueda va en `<mark>` armado
    con nodos (`postFindTerm` de `postView.js`, sin mayúsculas ni acentos). Durante una
    corrida no se redibuja; con `{ run: 'end', newIds }` las nuevas entran
    de a una con "ahora" (el primer minuto; las horas se rehacen solas cada
    30 s); con el mouse encima esperan en una cola, y un redibujo mientras
    tanto las saltea (si no, quedaban repetidas). Un término lejos del
    principio recorta el título adelante ("…de octubre GCBA").
  - **Filtros**: ocho controles con nombre en `.fbar` (Buscar, Tono,
    Alcance, Tema con `temas` de `/api/monitoring/config`, el combo de
    Cuenta `HAS_ACC_COMBO` con buscador y conteo del período, Desde, Hasta,
    Orden con "Más comentarios"). En la vista Tabla, Orden queda
    deshabilitado con el aviso en la etiqueta (un control deshabilitado no
    recibe el mouse). "Mostrando N de M publicaciones del período";
    "Limpiar filtros" (`.f-clear.on`) solo con algo puesto, y no toca el
    período. La placa vacía de Tabulator es un nodo propio
    (`tablePlaceholderEl`) que `applyFilters` tiene al día. El filtro por
    fuente suma `palabra` (un clic en la nube de Estadísticas): los posteos
    que la nube contó (los `ids` de esa palabra), con la pastilla "palabra
    de la nube «x»". Elegir "Coyuntura / Otros" en Tema trae también los
    posteos sin tema (`temaSinDato` de `/api/monitoring/config`), como los
    cuenta Estadísticas.
  - **Avisos y carga**: `notifyMonitoringViews({ config })` cuando llega
    la config (null si falló). La config y los posteos pueden llegar antes
    de que se cargue un script de los de abajo: cada uno arranca con
    `monitoringConfig` (undefined: todavía no) y `monitoringTable` si ya
    están.
  - Los colores de los temas (`temaColor`, `buildTemaTag`) son los
    `--cat-N` por el lugar del tema en la config.
- **Estadísticas de Instagram** (fase C, `public/js/stats.js`, prefijo
  `stats`; solo `instagram.html`, después del flujo): la solapa de la
  maqueta con los números de `GET /api/monitoring/stats` (ver
  "Estadísticas"); el frontend no cuenta nada.
  - **Carga**: la primera vez que se abre la solapa (`openStats`) y al
    cambiar el período: 7 / 30 / 90 días hasta hoy o Desde → Hasta (si
    termina hoy y tiene 7, 30 o 90 días, es ese botón), en
    `sl.stats.periodo` (`"30"` o `"AAAA-MM-DD/AAAA-MM-DD"`; sin nada, 30).
    Mientras llega, lo anterior queda tenue (`.stats-body.loading`) y una
    respuesta de otro período se descarta (`statsRequest`); un error deja el
    aviso con "Reintentar". Si cambian los posteos de la tabla (ids, tono o
    tema, `statsPostsKey`: una corrida, ignorar, otro tono) se vuelve a
    pedir: ya, si la solapa está a la vista y el pop-up cerrado (si no, al
    cerrarlo o al volver).
  - **Comparación**: si el backend dice que el anterior no es comparable
    (`statsHasPrevious` = `anterior.comparable`: empieza antes del primer
    día con datos), KPI "sin datos del período anterior" (Negativo y
    Positivo, sin el "antes N %") y temas sin badge ni variación. Si es
    comparable pero tuvo corridas en menos de la mitad de sus días, el aviso
    "Período anterior con pocas corridas: hubo en N de sus M días." y se
    compara igual. Un período entero
    antes de la primera publicación (`diasEfectivos` 0) muestra "—" (también
    en el centro de la dona), "Sin datos de esas fechas." y "No hay datos de esas fechas: las publicaciones
    guardadas empiezan el 29/7." (`periodo.primerDia`). El aviso sale de los
    datos a la vista (`statsPeriodNoteText`), también al volver a la solapa.
  - **Bloques**: cinco KPI (`kpi.js`; "sin datos" si el anterior no tiene);
    la nube en espiral medida con canvas (Volumen / Positivos reales; las de
    dos publicaciones o más; color = el tono que predomina); menciones por
    búsqueda y la dona; los 9 temas con su badge (sin datos del anterior,
    ninguno; Nuevo: 0 antes y 3 o más; Pico: 5 o más y al menos el doble;
    En alza: más de +20 %; Baja: menos de −20 %; si no, Estable), su
    evolución y la cita "N,NN× en <métrica>" ("La que más se despegó" si su
    `nivel` es alto; si no, "La de mayor alcance"); el mapa de día y hora;
    el tono neto por tramo (por día o por semana, también en el título; sin
    punto en un tramo sin publicaciones); las 10 cuentas (Impacto /
    Publicaciones / Seguidores) y las 6 que más se despegaron (solo las de
    nivel alto; sin ninguna, "Ninguna publicación del período se despegó de
    lo habitual de su cuenta"). Con cinco KPI, entre 981 y 1200 px van de a
    tres.
  - **Clics**: una palabra o un tema llaman a `showInMonitoring`
    (`monitoring.js`): el Monitoreo con este período como rango y la
    palabra (por sus `ids`; con "Positivos reales", además Tono positivo) o
    el tema, los demás filtros en blanco, y baja a la lista, que muestra el
    mismo número que la tarjeta; el foco pasa al título de la lista
    (`focusMonitoringList`, `#pubsTitle` con tabindex -1: no a un control,
    así una tecla no saca el filtro ni cambia el tema), igual que al sacar
    la pastilla de la fuente o al aplicar una alerta. La ✕ del rango (`leaveMonitorRange`) lo deja en el botón
    del período que queda prendido, y una alerta del Monitoreo saca el rango
    (va a Hoy). Con un rango cuyo anterior arranca antes del primer posteo
    cargado, el KPI del Monitoreo dice "sin datos del período anterior",
    como Estadísticas. El ranking abre el pop-up (`openFeedPopList`)
    recorriendo esos 6, con la foto y el tema de la fila de la tabla; si se
    rehace con el foco en una fila, el foco pasa a la misma fila nueva (sin
    filas, al título de la tarjeta). Desde → Hasta no acepta un "Hasta"
    posterior a hoy.
- **Cómo se ve un posteo** (`public/js/postView.js`, fase D): las piezas
  que dibujan un posteo, compartidas por el Monitoreo, Estadísticas y el
  inicio, movidas TAL CUAL de `monitoring.js`, `monitoringFeed.js` y
  `monitoringFlow.js` con sus nombres (`formatCount`, `accountColor`,
  `temaColor`, `buildTemaTag`, `postReasonParts`, `formatBenchmarkRatio`,
  `benchmarkRatioBasis`, `formatFullDateTime`, `postReach`,
  `buildReachMeter`, `normalizeSearch`, `feedAgo`, `feedImageUrl`); las del
  flujo pasaron a llamarse `postFindTerm`, `postTitleLine` (con
  `{ wrap: true }`, el del inicio: la cuenta en su renglón y el título
  entero, sin " · " ni recorte adelante), `postThumb` y `POST_TONES`. Los
  temas para los colores son `postViewTemas`, que fija `setPostViewTemas`
  (`monitoring.js` al llegar la config; el inicio, con la suya). Va antes
  que todos en `instagram.html`, `x.html` y `dashboard.html`. Una pieza de
  dibujo nueva que sirva a más de una página va acá.
- **Mapa** (`public/js/claimsMap.js`, el mismo en `instagram.html` y
  `x.html`): desde la fase G, mosaicos de Google
  (`https://mt{0-3}.google.com/vt/lyrs=m…`; `lyrs=s` el satélite, como el
  panel de El Niño, sin su API: riesgo aceptado por el dueño) con un
  selector Mapa / Satélite arriba a la derecha (`.map-capa`, recordado en
  `localStorage` `sl.mapa.capa`, con try/catch). Respaldo automático: con
  `TILE_FALLAS_RESPALDO` (4) mosaicos fallidos antes de uno bueno, o más
  fallidos que buenos después, pasa solo a OpenStreetMap, lo dice ("Google
  no respondió: OpenStreetMap") y deja el selector apagado. Claros también
  en oscuro; controles, leyenda, popups y tooltips de Leaflet con los
  tokens. El estado de los reclamos (Pendiente, En tratamiento…) no se
  muestra ni se edita desde la G: no hay filtro "Estado" ni selector en el
  pop-up; la columna y `PATCH /api/reclamos/:id` quedan. Desde la H, el pin
  según la precisión, el filtro "Precisión", "Puntos / Por comunas" y
  "Sin ubicar" (ver "Georreferenciación de reclamos"). "Ver posteo" del
  pop-up de un reclamo va adonde dice `verPosteo` (lo arma
  `reclamosRoutes.js`, `verPosteoDe`): el último análisis terminado de esa
  publicación ("Ver el análisis", `#analisis-<id>` en la misma pestaña);
  si no hay, la publicación del Monitoreo (no ignorada), cuyo pop-up se abre
  encima del Mapa (`openFeedPopList`; si no está en la tabla, el link sigue
  y abre la red); si no, la publicación en la red, en otra pestaña. En X va
  siempre a la red (el tuit, que el Excel guarda como `comment_url`). Sin
  link (el panel El Niño) no hay "Ver posteo", y el pop-up dice el origen
  (`import_origen`) en vez del @autor. Antes, sin link, quedaba `href="#"`
  con `target=_blank`: abría otra pestaña en el Monitoreo. Los colores de
  categoría (`--cat-1` … `--cat-12`) salen de la paleta de la maqueta, en su
  tono oscuro (el número del pin va en blanco). La tarjeta de filtros lleva
  `z-index: 3`: las dos tarjetas tienen `.rv`, cuya animación les da su
  propia capa, y sin eso el mapa tapaba los desplegables.
- **Login** (fase D; `index.html`, que es el de `/`, y `login-verify.html`):
  la pantalla partida de la maqueta, sin pie. Antes de entrar no se muestra
  ninguna publicación.
  - **La visual** (`public/js/loginScene.js`, prefijo `lg`): todo sale de
    `GET /api/public/resumen` (ver "Datos sin sesión"). La constelación es
    un canvas: los 8 temas de los últimos 7 días (radio de 5 a 18 px por
    cantidad, color `--cat-N` por su lugar en la config, como `temaColor`)
    en el hueco más alto que dejan los textos (en escritorio, entre el
    subtítulo y los contadores; en celular, debajo de los contadores) y 18
    puntitos sin nombre unidos a dos temas, con una chispa que viaja por
    cada hilo; al azar pero siempre igual (semilla fija). Van los temas que
    entran en filas de `LG_ROW_MIN_PX` (56 px; en una franja baja quedan
    afuera los de menos publicaciones), con el vaivén y el desvío a la
    medida de la fila: no se enciman nombres (probado de 375 a 1920 px). Se
    mide con `offset*` (sin las animaciones de entrada) y se rearma cuando
    cambia de tamaño la visual o alguno de sus textos (un `ResizeObserver`
    sobre el título, el subtítulo y los contadores: con la fuente en frío,
    el subtítulo cambia DESPUÉS de `fonts.ready`). Con movimiento reducido, un cuadro quieto; con la
    pestaña oculta o la visual fuera de la pantalla, el
    `requestAnimationFrame` se frena. El ticker "tema · N publicaciones · 7
    días" va donde de verdad queda lugar, entre los textos y los contadores
    (`lgPlaceTicker`; con menos de 150 px de alto o 230 de ancho, `.no-room`
    y no va: entre 981 y unos 1200 px no entra), y repite la lista hasta
    llenar el alto; la pista es `flow-root` para que sus dos mitades midan
    lo mismo, y el ticker va sin transiciones (con movimiento reducido la
    regla global les da 0,01 ms y se leería el top viejo). El subtítulo y
    los rótulos chicos (contadores, ticker, la marca) van en `--fg`: debajo
    están las manchas, que aclaran el fondo; en ventanas bajas la celeste
    sube hasta el subtítulo (medido de 1000x620 a 1920x1080 con las manchas
    en tres puntos de su recorrido, el mínimo queda en 5,11:1). Los contadores
    (publicaciones hoy de todas las redes, reclamos en el mapa, días
    escuchando, publicaciones · 30 días) usan `kpiCountUp` de `kpi.js`, y el subtítulo
    suma "La escucha corre cuatro veces por día: 8, 12, 16 y 20 h." Sin
    respuesta: contadores en "—", sin ticker, solo los puntitos. Los nombres
    del canvas van por `fillText`; el resto, por `textContent`.
  - **La tarjeta** (`public/js/login.js`, prefijo `login`): el link mágico
    de siempre (sin código de 6 dígitos; `/api/auth/*` no cambió) en dos
    pasos. 1) "Entrá con tu correo" y "Mandarme el link →" (Enviando el
    link… / Link enviado ✓); 2) "Revisá tu correo": a qué dirección,
    "Mandar otro link" (con `aria-disabled`, no `disabled`, que le sacaría
    el foco, y la cuenta regresiva de `retryAfterSeconds`) y "Cambiar el
    correo". Desde la fase G, debajo de la dirección, "Abrir Gmail" (un
    `<a class="btn lg-webmail">` a otra pestaña, `noopener noreferrer`)
    según el dominio (`LOGIN_WEBMAIL`: Gmail, Outlook —también Hotmail y
    Live—, Yahoo, iCloud y Proton); con otro dominio, sin botón. El envío y el reenvío llevan su propia bandera (con un reenvío
    en vuelo se puede volver y pedir para otra dirección; para la MISMA no:
    un segundo link anularía el primero, el backend borra los no usados) y
    el aviso de "Te mandamos otro link" va fuera de los pasos. Un reenvío que
    vuelve cuando ya se está en otra dirección solo se anuncia. La espera es POR
    DIRECCIÓN: otra no queda trabada; lo mandado queda en `sessionStorage`
    (`sl.login.enviados`, esa pestaña) y, si se pide otra vez la misma
    dentro de la espera, va directo al paso 2 ("Ya te mandamos un link hace
    instantes"), sin pedir (el backend tampoco mandaría otro). Nunca en
    `localStorage` (la clave vieja `sl-login-cooldown-until` se borra). La
    respuesta es la misma esté o no habilitado el correo: la pantalla nunca
    dice "no autorizado". Errores, solo los reales, con textos propios:
    correo mal escrito (se mira acá), 429, 503 (con texto propio; el del
    backend es el genérico "Falta configuración del servidor.") y sin
    conexión. Abajo: "Sin
    contraseña · Sesión de hasta 8 h · Solo correos habilitados" (el tope
    por defecto de `SESSION_MAX_HOURS`; es texto fijo del HTML, también en
    login-verify). Al cargar, si `/api/auth/me` responde, va a la página
    del `?volver=` que puso el gate, con su `#`, o al inicio (la cookie es
    sameSite strict: un link desde Gmail o WhatsApp llega sin ella y caía
    acá aunque hubiera sesión; ver "Autenticación y roles").
  - **login-verify** (`public/js/loginVerify.js`, prefijo `verify`; sin
    script en línea): "Último paso"; entra recién con el clic en "Entrar"
    (un filtro de correo que abre el link no lo usa). Guarda el token en
    memoria y lo saca de la dirección (`history.replaceState`), con `<meta
    name="referrer" content="no-referrer">`. Manda el token en JSON a
    `POST /api/auth/verify` por `fetch` (el form no tiene action ni method:
    la app no acepta formularios): si la redirección
    terminó en `/dashboard.html`, entró y va ahí; si terminó en otro lado
    (el gate la mandó al login: la cookie no quedó), "No se guardó la
    sesión"; un 400 muestra "El link venció o
    ya se usó" con "Pedir otro link →"; sin token (abierta sola o
    recargada), "Falta el link"; con la red o el servidor caídos, se puede
    volver a probar.
  - En celular (≤ 980 px): la marca y la tarjeta primero, la visual debajo,
    sin ticker y con 340 px abajo para la constelación. Los errores son `.lg-card .lg-err`: sin `.lg-card` adelante
    les gana `.lg-card p`.
- **Inicio** (fase D, `dashboard.html` + `public/js/dashboard.js`, prefijo
  `home`): la pantalla de la maqueta con datos reales, sin el selector
  Hoy / 7 días, sin reloj y sin "datos de ejemplo". "Análisis recientes"
  (fase E) es la tercera columna de `.home3` (1fr 1.25fr 1fr; entre 861 y
  1200 px va abajo, a todo el ancho: más angosta, la "Próxima corrida"
  cortaba sus rótulos): los 4 últimos de
  `GET /api/analisis?plataforma=instagram&limit=4` (`homeLoadAnalisis`, con
  el resto del inicio; redibuja solo si cambiaron), cada uno a
  `instagram.html#analisis-<id>`, con estado vacío. Cada fila: la foto,
  "@cuenta · fecha de la publicación" (con el año si no es este; sin ella,
  "analizado <fecha>"), el texto recortado a 90 caracteres en el DOM, "N %
  neg." (desde la F2, como la maqueta: la columna `pctNeg` de la galería,
  la misma cuenta que la pantalla; en la tinta roja desde el 40 %) y "N
  analizados" (no es el total de la publicación), el punto naranja en la
  foto si hubo un hecho dominante; un `aria-label` corto (cuenta, fechas,
  % negativo, "N de M comentarios analizados" y el hecho) y el
  `data-tip` con el tema principal o el hecho y la fecha y hora del
  análisis, que distingue dos análisis de la misma publicación.
  - `GET /api/inicio` (`src/inicioRoutes.js`, con sesión) arma una entrada
    por red: `enCron` (las de `MONITOR_PLATFORMS`), `nextRunAt` (null
    fuera del cron), `hoy` (publicadas desde las 00:00 de Argentina),
    `sieteDias` (publicaciones, se despegaron —null sin benchmark—, % pos,
    % neg y `porDia`, de `stats.armarEstadisticas` de los últimos 7 días:
    los números de Estadísticas, sin clasificar = neutral), `lastRunAt`,
    `lastRun` (`buildLastRun`, el del Pipeline) y `corridasHoy`
    (`db.listRunsBetween`: las de hoy de esa red o de "todas", con su
    estado `ok` | `incompleta` (alguna búsqueda falló, quedó en Apify o
    llenó su tope: `runStatus.estadoCorrida`, con sus `fallidas`) |
    `cortada` (cuota) | `en curso` | `interrumpida`). Una
    fila sin `finished_at` está "en curso" solo si es la del ciclo que corre
    AHORA (`scheduler.getCurrentRunId`, que `server.js` pasa como
    `runIdEnCurso`); si no, quedó sin cerrar porque el proceso se cayó en el
    medio, y nada la cierra al arrancar: "interrumpida". Nuevas y guardadas
    van en null en una fila abierta (`new_posts` es 0 por defecto) y en una
    de varias redes ("todas", "instagram,x": son las de todo el ciclo; el
    Pipeline, `lastRun.js`, todavía no lo distingue). Test:
    `test/inicio.test.js`.
  - Tarjetas: Instagram (hoy, se despegaron · 7 días, % positivo y %
    negativo · 7 días y el trazo de esos días) y X (hoy y su última corrida
    real; fuera del cron, "La detección automática de X está en pausa. Lo
    guardado sigue disponible."). El estado, con la regla de la barra
    superior: "escuchando" con una corrida terminada hace menos de 5 h,
    "última dd/mm" si es más vieja, "en pausa" fuera del cron. Facebook y
    TikTok: "pronto", sin enlace. Una red en pausa (X, con su "Ver lo
    guardado" a `x.html#tab-monitoring`, que dice "En pausa · sin corridas
    automáticas" en vez de "Escuchando": `/api/monitoring/status` trae
    `enCron` por red, de `CRON_PLATFORMS` en `server.js`) o que no se escucha lleva
    `.pl.off`: no baja la opacidad, hunde el fondo y el texto se sigue
    leyendo; "en pausa" lleva el ámbar solo en el punto (contraste).
  - Próxima corrida: la primera `nextRunAt` de las redes en el cron, con
    cuenta regresiva, anillo (lo que pasó desde la corrida programada
    anterior) y "hoy" / "hoy, la primera del día" / "mañana"; llegada la
    hora, se vuelve a pedir a los 20 s. La línea de 24 h pone las horas de
    `runHours` con el estado real de su corrida (una corrida es la de su
    hora si arrancó en esa media hora; la del cron primero): terminada con
    "N nuevas", incompleta (`.part`, en ámbar, con lo que falló en el
    tooltip), cortada (sin la tilde de terminada), en curso,
    interrumpida (`.stop`, "se cayó" debajo del punto), "siguiente" o,
    pasado un cuarto de hora sin corrida, "no corrió". Los rótulos no se
    enciman: con menos de 60 px entre dos horas (celular, dos columnas)
    van más chicos (`.tight`) y cada uno con un ancho máximo hasta la hora
    vecina (`homeFitTrackLabels`; lo que no entra se corta con "…"). Las
    demás (a mano, fuera de hora) son puntitos;
    todas con `data-tip` y un resumen en el `aria-label`. "ahora" va en
    `--fg2` (el `--glow` de la maqueta no llegaba a 4,5:1 en oscuro). Última
    corrida: traídas, nuevas, relevantes y US$, con los tooltips del
    Pipeline. La nota dice la verdad: en Instagram solo detectan las
    búsquedas.
  - Últimas publicaciones: `GET /api/monitoring/posts?plataforma=instagram&pageSize=12`
    con las piezas de `postView.js` en `.fl.big` (la foto con la marca de
    la red, la cuenta, el título en dos renglones, el tono con su nombre,
    el tema, el alcance y "hace N h"). La tarjeta tiene el alto de la fila y
    van las que entran enteras (`homeFitFeed`, con `offset*`); en una
    columna, seis. Cada una es un enlace a `instagram.html#publicacion-<id>`:
    `monitoringFeedPopup.js` lo cambia por `#tab-monitoring`, abre el
    Monitoreo y, al llegar los posteos, el pop-up (recorre el feed si el
    posteo está en él; si no está en la tabla, no abre nada); al cerrar, el
    foco va a su tarjeta o, si no tiene, a la solapa. Sin `aria-label`: el
    lector lee lo que se ve y, al final (`.sr`), adónde lleva (el alcance
    sin referencia de `buildReachMeter` lleva la raya con `aria-hidden` y
    "Alcance sin referencia" en `.sr`). Se vuelven a
    pedir cuando cambia la última corrida de Instagram (la marca avanza
    recién cuando llegaron: si el pedido falla, se reintenta con la recarga
    siguiente), y las nuevas entran con la animación.
  - `/api/inicio` se pide cada minuto con la pestaña a la vista y al volver
    a ella; si la primera vez no responde, "sin respuesta del servidor" en
    las dos tarjetas. Horas de Argentina, UTC-3 fija. Las fechas "dd/mm" se arman a
    mano (`homeDayMonth`): con `Intl` es-AR, Chrome da "25/9".
- **Favicon**: el ◎ sobre el degradé (`favicon.svg`); los PNG y el `.ico`
  salen de él con `sharp`.
- Pruebas de pantalla: servidor de prueba aparte (otro puerto, copia de la
  base, sin scheduler, sin Apify ni LLM), con capturas a 1366 y 375 px, en
  oscuro y con movimiento reducido.

## Vista Feed del Monitoreo (solo Instagram)

El Monitoreo de Instagram tiene dos vistas, Feed (tarjetas, la de por
defecto) y Tabla, con un interruptor que recuerda la última en
`localStorage` (`sl.monitoreo.vista`, con try/catch). El feed es
`public/js/monitoringFeed.js`: lo carga SOLO `instagram.html`, después de
`monitoring.js` (scripts clásicos, mismo ámbito global: todo lo suyo lleva
prefijo `feed` / `FEED_`); `x.html` no lo carga y no cambia. No tiene
datos propios ni filtro propio: dibuja las filas que la tabla ya filtró
(`monitoringTable.getData('active')`; la tabla filtra en `applyFilters` con
`postMatchesFilters(post, readFilterValues())`), así el feed, la tabla y el
contador muestran siempre el mismo conjunto. Al cambiar un filtro, el orden
o la vista con la página bajada, los resultados se muestran desde el
principio (`feedScrollToStart`). Un filtro nuevo va en ese predicado; si su
control existe solo en `instagram.html` (como `fAlcanceEl`), en X es null y
hay que tratarlo así. `monitoring.js` avisa los cambios con
`notifyMonitoringViews(change)` (sin argumento = redibujar;
`{ ignoredId }`; `{ goToId }`, que quedó como respaldo de X; `{ config }`;
`{ run }`, para la barra superior, el panel y el flujo; Estadísticas
escucha los demás —todos salvo `{ config }` y `{ run: 'start' }`— para
saber si sus datos quedaron viejos). El alcance de la
tarjeta y del filtro "Alcance" es `postReach`: combina los niveles que ya
manda el backend en `benchmark.likes` y `benchmark.comments` (vale el
mejor de los dos; "normal" se muestra "medio"; sin ninguna métrica con
referencia el medidor muestra "—") y no recalcula nada ni conoce ningún corte (ver
"Alcance: la regla del colchón"). El orden "Mayor alcance" va primero por
la etiqueta y, dentro de cada una, por la razón. Todo dato del posteo entra
por `textContent`, nunca como HTML. El alcance se ve con el `.reach` de la
maqueta (`buildReachMeter`: cinco barras; alto en el acento, latiendo, con
la razón; medio en ámbar; bajo gris; "—" sin referencia) en la tabla, el
feed, el flujo y "Se despegaron"; con alcance alto la foto lleva "N,NN× se
despegó". Scroll infinito (desde noviembre 2026; reemplazó a la celda "+N
· Ver 12 más"): se dibujan 3 filas según las columnas reales de la grilla
(`feedColumns`) y, cuando al borde de abajo del feed le falta menos de una
pantalla para entrar a la vista, `feedFill` suma otra tanda
(`feedAppendRows`: `FEED_ROWS_STEP` × columnas, solo las tarjetas nuevas,
sin rehacer las demás ni mover la página, con `feed-rise` escalonado, que se
saca al terminar; quietas con movimiento reducido), y repite hasta llenar
una pantalla alta o terminar la lista. Sin botón, contador ni cartel de fin.
Lo dispara el scroll (sin `requestAnimationFrame`: en el panel oculto del
navegador de la app no corre), `resize`, el final de cada `renderFeed` y un
`MutationObserver` sobre la clase de `#tab-monitoring`. No suma nada en la
vista Tabla ni con otra solapa (`feedOnScreen` mira la clase: oculta, la
solapa sigue en el layout), ni con un redibujo en espera. Otro filtro u
orden vuelve a 3 filas (primero `feedScrollToStart`, después `feedFill`: al
revés sumaba tandas antes de volver), también al pasar a Tabla; otro ancho
con otras columnas las completa. El redibujo es completo, con espera de
150 ms y `content-visibility: auto`; uno de la misma lista (ignorar, un
tono, datos nuevos) conserva las filas sumadas y arranca cada lugar de la
grilla con el alto que tenía (`feedCardHeights`, sin bordes y con
decimales, en `contain-intrinsic-height` por `element.style`): con el alto
estimado, las tarjetas de arriba corrían la página decenas de píxeles por
fila. `feedVisibleIds` guarda la lista entera (filtrada y ordenada) para el
pop-up, y `feedList` la misma con los posteos, de donde salen las tandas.
"Volver arriba" (`#feedTop`, hijo de `<body>`: dentro de la solapa, el
`transform` de su animación de entrada rompería el `position: fixed`):
redondo, abajo a la derecha, visible (`.on`) con el feed a la vista y su
comienzo por arriba de la barra superior; lleva al tope (sin animar con
movimiento reducido) y el foco pasa a la solapa elegida. Lo que depende de
las tarjetas dibujadas (`feedGoToCard`, el foco al cerrar el pop-up,
`#publicacion-<id>`) no cambió: una tarjeta que todavía no se dibujó no se
busca.
Toda la tarjeta abre un pop-up con el posteo completo: un clic en cualquier
parte, o Enter / Espacio con el foco en ella (`tabindex="0"`, aro de foco
visible). No lo abren sus controles (`FEED_CARD_CONTROLS`: la ✕ de ignorar,
el selector de sentimiento, "Abrir ↗") ni soltar el mouse después de marcar
texto (`feedSelectingIn`); un control nuevo en la tarjeta tiene que entrar
en esa lista. El pop-up es `public/js/monitoringFeedPopup.js` (también
solo `instagram.html`, después del feed; prefijo `feedPop`), un `<dialog>`
que recorre una LISTA de ids (`openFeedPopList(ids, id, opener)`): desde
una tarjeta, toda la del feed (`feedVisibleIds`, no solo las filas a la
vista); desde una línea del flujo, el flujo; desde una tira de "Se
despegaron" (`openHighlight`, `highlightIds`), solo las tiras. Los datos
salen siempre de la fila de Tabulator por id (`feedPopRowOf`): todo lo que
el pop-up haga con el posteo abierto tiene que andar sin tarjeta. Contador
"3 / 40", flechas y ← →; usa `updateSentiment` y `confirmIgnore` tal como
están; al ignorar pasa al siguiente de la lista; al cerrarse el foco vuelve
a lo que lo abrió (o a la tarjeta del último visto si se navegó desde el
feed y está dibujada). Alto fijo `min(720px, 92vh)`, la foto a todo lo
alto, solo el texto se desplaza (`.feed-pop-scrollwrap.more` pone el
degradé de abajo; la rueda sobre la foto mueve el texto), chips `.chip-r`
(alcance), `.chip-t` (tipo) y `.tema`, likes y comentarios en recuadros
contra la mediana de la cuenta, pie fijo con el tono, "Ignorar",
"Analizar comentarios" (cierra, abre Análisis con el link en `#url`, sin
analizar) y "Abrir en Instagram ↗". Donde no hay pop-up (`x.html`) queda
lo anterior, ir a la fila (`highlightGoToRow`). La foto
llega en `image` del listado (ver "Fotos de los posteos") y el frontend la
lee solo en `feedImageUrl` (tarjeta, miniatura), `feedPopImageUrl` (pop-up,
imagen grande) y `feedImageFailed`: sin intento de descarga, "Sin foto" en
los dos; descarga fallida o copia que no carga, "Imagen no disponible" en
los dos. En la tarjeta el recuadro de la foto es siempre un cuadrado del
ancho de la tarjeta con fondo negro, y la foto va entera
(`object-fit: contain`), sin recorte. Debajo va solo el título: el texto del
posteo no se muestra en la tarjeta, se lee entero en el pop-up. Likes y
comentarios van en una franja propia, en grande, con la fecha de esos
números a la derecha ("al 08/10"; en el pop-up, "Métricas al 08/10/2026 ·
23:48" debajo de las métricas). La fecha sale de `postMetricsDate`
(`monitoring.js`): `metrics_updated_at` o, si nunca se refrescó,
`detected_at`; con más de `METRICS_STALE_DAYS` (3) va en ámbar. La franja
es una grilla de UN renglón con dos espacios que ceden: lo que se le sume
no puede agregarle alto a la tarjeta (medir en la de 240 px). El pie tiene
dos renglones: el motivo y "Abrir ↗"; debajo, el selector de sentimiento y
el medidor de alcance (`buildFeedFoot`). El hover
(sube, borde del color del sentimiento, foto que se acerca) va solo con
mouse (`hover: hover`) y el movimiento se apaga con
`prefers-reduced-motion`.
"Se despegaron" muestra hasta cuatro tiras del período (`.up`), con la
línea "Ninguna publicación del período se despegó de lo habitual de su
cuenta" si no hay. El selector de sentimiento de tarjetas, tiras y pop-up
sigue siendo el desplegable pastilla (no los botones de la maqueta), y la
fila de la tabla sigue desplegando el detalle (decisiones del dueño).
Las maquetas originales (`design/monitoreo-feed.html` y
`design/monitoreo-popup.html`) quedaron en el tag `v3-riel-radar`; la
vigente es `design/social-listening-v4.html`. SDD en
`openspec/changes/monitoreo-feed/`, `openspec/changes/monitoreo-popup/` y
`openspec/changes/monitoreo-v4/`. La suite no cubre el frontend: se
prueba en el navegador con un servidor de prueba aparte (otro puerto, copia
de la base, sin scheduler ni Apify).

## Análisis de publicación de Instagram (fases E, F y G)

`POST /api/analyze` (`src/analysisRoutes.js`) valida el link
(`checkAnalyzeUrl`) y responde 202 `{ id, yaEnCurso }` ANTES de gastar; el
trabajo (`src/analysisJob.js`) sigue en el mismo proceso, fuera del pedido,
con el contexto `{ phase: 'analisis', analisisId }`: cerrar la pestaña no
pierde nada ni vuelve a gastar. El link se normaliza a
`https://www.instagram.com/p/<code>/` (también los reels y con el usuario
adelante; nunca /reels/audio/ ni un link para compartir /share/…, cuyo
token no es el código: `normalizeAnalysisUrl`, `checkAnalyzeUrl`); el mismo
link en curso devuelve el mismo id. Todo
queda en la tabla `analisis` (`db.startAnalisis`, `saveAnalisisPost`,
`finishAnalisis`, `failAnalisis`…, todas por plataforma, sin default; las
dos que no la reciben son por id o para todas: `markInterruptedAnalisis` y
`sumApifyUsdForAnalisis`):
`en curso` | `ok` | `sin comentarios` | `error` | `interrumpido` |
`cancelado` (fase G: cancelado en la confirmación o sin respuesta en 30
minutos; la columna no tiene CHECK). Los "en
curso" de un arranque anterior los pasa a "interrumpido" SOLO `server.js`
al arrancar (`db.markInterruptedAnalisis`, con el `usd_apify` que ya
gastaron), nunca la carga de `db.js`: un script que abre la base no puede
tocar un análisis vivo. SDD en
`openspec/changes/analisis-v4/` (E) y `openspec/changes/analisis-pro/`
(F: el modelo nuevo, las métricas, el informe de 8 puntos y las figuras
públicas). La F va en dos PR: F1 (modelo y servidor, tag `v4-fase-f1`) y F2
(la pantalla de la maqueta nueva, el inicio y la edición de figuras, tag
`v4-fase-f`). La G (`openspec/changes/respuestas-tope-mapa/`, tag
`v4-fase-g`) suma las respuestas y el tope con confirmación.

- **Apify** (desde la fase G): primero la publicación (el actor oficial,
  una corrida) y, con el número de comentarios que informa Instagram
  (`post.commentsCount`), el trabajo decide: 0, "sin comentarios" sin
  pedir nada más; hasta `ANALISIS_CONFIRMAR_DESDE` (1.000) o sin el
  número, sigue; con más, espera la confirmación (ver "La confirmación").
  Después los comentarios con sus respuestas: `COMMENTS_ACTOR`
  (`apify~instagram-comment-scraper`) con `{ directUrls, resultsLimit,
  includeNestedComments: true }`, por el flujo asincrónico (run id y
  `usd_real`) y con su propio tope de 30 minutos. **El `resultsLimit` del
  actor cuenta solo los de primer nivel**: las respuestas llegan de más.
  `commentsResultsLimit(N, tope)` pide N si el número de Instagram cabe en
  el tope (ese número ya cuenta las respuestas) y si no, `tope /
  ANALISIS_FACTOR_RESPUESTAS` (1,6, de la sonda: 10 pedidos trajeron 16).
  La publicación nunca se pide dos veces. Los avisos `onQueued` (el
  limitador lleno, `concurrencyLimiter.run(fn, target, { onQueued })`) y
  `onAcquired` siguen. Cada llamada queda en
  `apify_calls.analisis_id`; `usd_apify` de la fila es su suma
  (`db.sumApifyUsdForAnalisis`). `COMMENTS_LIMIT` (lo que se pide a Apify,
  comentarios y respuestas) y `COMMENTS_ANALYSIS_LIMIT` (lo que va al
  modelo) valen 3.000 por defecto (decisión del dueño, fase G; tope 5.000;
  eran 300); el `.env` los pisa. Los dos
  son solo de Instagram: X sigue con 150 y su propia variable,
  `X_COMMENTS_ANALYSIS_LIMIT` (`resolveXMaxItems`, src/x/sample.js), porque
  manda todo el hilo en una sola llamada (subir el de Instagram no puede
  subir el de X). La línea de arranque muestra los tres. `normalizePost` suma id, código, `postedAt`, tipo e `imageUrl`
  (las funciones del monitoreo); likes -1 o ausentes → null, también en
  los comentarios. Sin la corrida de la publicación (vacía o un ítem de
  error), cuenta, likes y texto quedan sin dato: los campos de primer nivel
  de un comentario son del comentario, nunca del posteo.
- **Las respuestas** (fase G): cada respuesta es un ítem propio con
  `parentCommentUrl` (`…/c/<id del padre>/`); `normalizeComments` le pone
  `esRespuesta`, `parentApifyId` y, al de primer nivel,
  `respuestasDeclaradas` (`repliesCount`: no llegan todas). En
  `analyzeComments` (`armarMuestra`), los comentarios de la propia cuenta
  (el usuario es `post.ownerUsername`) NO van al modelo ni ocupan el tope:
  quedan en la fila con `deLaCuenta: true` y sin tono. El resto va en las
  tandas; cada respuesta, detrás de su comentario (`ordenarConRespuestas`,
  las de uno mismo de la más vieja a la más nueva) y con la línea `N.
  @usuario ↳ responde a @padre: «principio del comentario»` (140
  caracteres; "(la cuenta que publicó)" si responde a la cuenta). La regla
  E del prompt: se clasifica la respuesta (lo de «…» es contexto); si solo
  le da la razón, lleva el tono y la postura de lo que respalda; la
  @mención del principio no es una etiqueta. El schema no cambió. Dos
  respuestas iguales a comentarios distintos no son la misma fila
  (`dedupeComments`). Cada comentario guardado suma `esRespuesta`,
  `respondeA` (el número del padre en la muestra, o null), `respondeAUsuario`,
  `deLaCuenta` y `respuestasDeclaradas`; `resultado.respuestas: true` marca
  un análisis de la G. "Analizados N de M": N, comentarios y respuestas
  clasificados; M, el total de Instagram, que cuenta las respuestas.
- **La confirmación** (fase G, `src/analysisCost.js` puro y
  `src/analysisJob.js`): con más de `ANALISIS_CONFIRMAR_DESDE` comentarios
  según Instagram, el trabajo guarda la publicación y espera en memoria
  (`esperarConfirmacion`): el paso "Confirmar el costo" en curso y, en la
  vista del progreso, `confirmacion: { comentarios, opciones, venceAt,
  puedeConfirmar }`. Las opciones (`opcionesDeConfirmacion`): `todo` (hasta
  `COMMENTS_LIMIT`; `completo` si entran todos) y `parcial`
  (`ANALISIS_CONFIRMAR_DESDE` ítems), cada una con `items` y su costo
  estimado: Apify a la tarifa del plan por ítem (`apifyCost.usdForItems(1)`)
  y el modelo según lo medido el 24/10 (`ANALISIS_USD_POR_COMENTARIO`
  0,0021 por comentario + `ANALISIS_USD_FIJO` 0,06). `POST
  /api/analyze/:id/confirmar { alcance: 'todo' | 'parcial' | 'cancelar' }`:
  solo quien lo arrancó (`puedeConfirmar`; sin login, cualquiera; si no,
  403), 409 si ya no espera, 400 una opción que no se ofreció. Con
  `parcial`, al modelo va hasta esa cantidad (`maxComentarios` de
  `analyzeComments`). Cancelado, o a los 30 minutos sin respuesta
  (`ANALISIS_CONFIRMAR_MS` solo para tests), queda `cancelado` con su
  aviso, sin gastar más que la publicación; con un reinicio, "interrumpido".
- **Modelo, v2 desde la fase F** (`src/analyzeComments.js`, `prompt.js`,
  `userPrompt.js`, `analysisSchema.js`, `validateAnalysis.js`): la muestra
  (`commentSample.js`) va en tandas de `BATCH_SIZE` 50 por llamada
  (`TANDA_SYSTEM_PROMPT`, `TANDA_JSON_SCHEMA`), con `BATCH_MAX_TOKENS`
  16.000 de tope de salida. Con un modelo que razona, el razonamiento
  cuenta para ese tope: en la corrida real del 24/10/2026, 50 comentarios
  gastaron 10.653 tokens de salida (el JSON, unos 2.000) y una tanda de 100
  se cortó en 12.000, dos veces. Una respuesta cortada (`SALIDA_CORTADA`,
  `src/llm/errors.js`: `finish_reason` `length` en OpenRouter,
  `stop_reason` `max_tokens` en Anthropic) no se reintenta igual: la tanda
  se parte en dos mitades, una después de la otra, una sola vez. El
  proveedor de Anthropic usa `messages.create` y parsea el JSON a mano:
  `messages.parse` tira con un JSON a medias antes de devolver el mensaje y
  se perdían el uso y el `stop_reason`. Todo
  error de `llm.requestStructuredAnalysis` lleva lo ya gastado
  (`err.tokenUsage`, con su costo) y el análisis lo suma: un intento
  fallido también se cobra. Esto vale para todo lo que usa
  `requestStructuredAnalysis` (también el clasificador del monitoreo y el
  análisis de X): una respuesta cortada ya no se pide dos veces. Por comentario: tono,
  postura hacia la gestión (`favor` | `neutra` | `critica`), tema (el
  número de la lista; 0 ninguno, también el ruido: el modelo no arma un
  tema para eso), si habla del posteo (una reacción genérica a la
  persona, elogio o insulto sin tema concreto como "Excelente Jorge 👏",
  cuenta como del posteo; "lo usa para otra cosa" es solo con otro tema
  concreto: decisión del dueño, 25/10/2026, porque en la corrida real esos
  elogios cambiaban de lado entre una corrida y otra), si pide algo en
  serio (no una pregunta irónica) y los
  reclamos con ubicación. La PRIMERA tanda va sola y define los temas
  ("DEFINÍ LOS TEMAS"); si cae o no devuelve ninguno, la siguiente también
  va sola (`MAX_TANDAS_SOLAS` 2: si no, las que corren en paralelo armaban
  cada una su propia lista). Las demás (hasta 5 a la vez) reciben esa lista
  ("LISTA DE TEMAS") y pueden sumar temas nuevos (el prompt pide como mucho
  3 por tanda; el schema acepta 12, lo que necesita la que define), que se
  unen por nombre (`claveTema`: sin acentos, mayúsculas ni espacios de más; tope
  `MAX_TEMAS_ANALISIS` 15 por publicación; los que llegan después quedan
  sin tema). Después una síntesis (`SINTESIS_SYSTEM_PROMPT`,
  `SINTESIS_JSON_SCHEMA`) que recibe los NÚMEROS ya contados por
  `analysisMetrics.js` y una muestra (pedidos, los de más likes, los del
  tema principal fuera del posteo y los verificados; hasta 160) y devuelve
  solo texto: la lectura, el hecho dominante (`hay`, el número de tema,
  título y descripción), los pedidos agrupados con los números de sus
  comentarios (`normalizeSynthesis`: solo comentarios marcados PEDIDO,
  sin el ruido, cada uno en un solo grupo), qué mirar y sugerencias de rol
  para los VERIFICADOS SIN FICHA. En TEMAS, cada tema lleva sus propios
  comentarios fuera del posteo (`fuera` de la vista; los desvíos de la
  pantalla son solo 4). **El modelo no da números**: todo lo que se cuenta
  sale del servidor. Sin tipo de cuenta en Instagram: la postura lo
  reemplaza; `accountRegistry.js` ya no existe, Instagram no lee ni
  escribe `data/account-types.json` y el tono no se pondera por tipo (X
  conserva lo suyo). Una tanda
  que falla deja sus comentarios en null y el análisis sigue (el contador
  del paso suma solo lo clasificado); si fallan todas, error con el
  `userMessage` del proveedor (sin crédito, clave inválida: reintentar no lo
  arregla), y si falla la síntesis, con el suyo. El error lleva lo ya
  gastado (`err.tokenUsage`): la fila guarda `usd_modelo` y `tokens`
  también al fallar (y si algo tira después de que el modelo terminó,
  `analysisJob` usa lo que el modelo ya informó). La subcategoría de los reclamos (`llm.requestText`)
  sale con su costo estimado, como el resto. **"Analizados" son los
  clasificados de verdad**: la pantalla dice "analizados N de M" con M el
  total que informa Instagram, nunca un número fijo. La fila guarda
  `resultado` con `version: 2` (`lectura`, `hecho`, `pedidos`, `queMirar`,
  `figurasSugeridas`; `lecturaEstrategica` repite la lectura para la
  pantalla de la E), `temas` como `{ version: 2, lista: [{ id, nombre }] }`
  y cada comentario con `tono`, `postura`, `tema` (el id), `sobrePosteo` y
  `pedido`. El prompt, el schema y la validación de X no cambiaron. Los
  tests stubean `llm.requestStructuredAnalysis` y
  `clasificarReclamo.asignarSubcategorias` por el objeto del módulo.
- **Métricas al leer** (`src/analysisMetrics.js`, sin dependencias):
  `buildAnalysisView(fila, { figuras, reclamos, anteriores })` arma TODO lo
  numérico desde la fila guardada, al leer (`GET /api/analisis/:id`): tono
  y postura (sobre los clasificados sin el ruido; lo sin clasificar
  tampoco entra), el ponderado por likes (cada comentario pesa likes + 1),
  el tono neto, "hablan del posteo" y a qué se desvían, los temas (con sus
  renombres y uniones; uno del modelo sin ningún comentario no sale; en
  un v1 cada tema cuenta su propia lista, como en la E (también el ruido,
  que no suma tono), la estrella tiene que tener algún comentario que no
  sea ruido, uno sin comentarios es uno del equipo (sale con su texto si
  tiene, sin conteo) y el CSV nombra todos los temas de cada comentario), el hecho dominante (los que más pegaron y los pedidos son "del
  hecho" con la misma regla: del tema y fuera del posteo), quién habló (verificados y
  figuras públicas), los pedidos, etiquetas (@ mencionadas), emojis (sin
  tono de piel ni U+FE0F; una secuencia ZWJ cuenta por su primer emoji;
  listas fijas `APOYO` y `BRONCA`), los de más likes, el tiempo, la
  comparación con los análisis anteriores de la misma cuenta (de cada
  publicación anterior, solo su último análisis: `db.listAnterioresDeCuenta`;
  promedio de % negativo, comentarios, verificados y "sobre el posteo"; la
  pantalla lo dice "+74 %", nunca "1,7×"), los reclamos del posteo y el
  costo. Desde la F2 también lo que antes contaba la pantalla: `personas`
  (verificados, `conAlineacion` —verificados del equipo con oficialismo u
  oposición— y `enLista`), `topResumen` (likes de los 6, cuántos del hecho,
  cuántos positivos), `sinHecho.positivo` y `emojis.proporcionApoyo`.
  **Hecho dominante**: solo si el modelo lo marcó sobre el tema
  principal de los que no hablan del posteo Y los comentarios de ese tema
  que no hablan del posteo son al menos `UMBRAL_HECHO` (20 %) de los
  analizados (el informe dice "un hecho ajeno al posteo"); si no, `hecho`
  null y la tarjeta calma. Un análisis
  v1 (fase E) muestra lo que se puede contar con sus comentarios y los
  bloques que piden los campos nuevos vienen en `disponible` como false.
  Cambiar una regla vale para todos los análisis sin recalcular nada; las
  columnas de la galería (`pct_neg`, `tiene_hecho`, `n_verificados`,
  `tema_estrella`, `columnasDeVista`) se escriben al terminar y, las
  cuatro, al editar los temas (v1 y v2: unir temas puede cambiar la
  estrella y el hecho), y los v1 se completaron una vez al cargar `db.js`
  con `buildAnalysisView` y `columnasDeVista`, la misma cuenta que la
  vista, fila por fila (una rara queda con `n_verificados` 0 y un aviso, y
  no frena a las demás). `listAnterioresDeCuenta` hace la ventana por
  publicación solo sobre id y fecha y lee los comentarios de los elegidos
  (con `SELECT *` tardaba casi un segundo con 300 análisis de una cuenta).
  **Desde la fase G** (`disponible.respuestas` = `resultado.respuestas`):
  lo de la propia cuenta (`deLaCuenta`) queda fuera de TODO lo que se
  cuenta (tono, postura, temas, "hablan del posteo", ruido, sin
  clasificar, verificados y figuras, los que más pegaron, etiquetas,
  emojis, el tiempo) y sigue en `comentarios`; cada comentario de primer
  nivel lleva `respuestas` (las que llegaron, las de la cuenta incluidas);
  `debates`: los 6 del público con más respuestas DEL PÚBLICO
  (`respuestasPublico`, `tonosRespuestas`, `respondioLaCuenta`; uno que
  solo contestó la cuenta no es un debate); `respuestas`: `{ traidas,
  deLaCuenta, comentariosConRespuesta, declaradas }`; `laCuentaRespondio`:
  `{ comentarios, respuestas, negativos, sueltos, lista }` (cada grupo, el
  comentario contestado —o el @usuario de uno que no llegó— y lo que le
  dijo la cuenta). La @mención con la que abre una respuesta no cuenta en
  "A quién etiquetan". En un análisis anterior, los tres en null.
- **Informe y CSV** (`src/reportBuilder.js`): `buildInforme(vista)` es el
  de 8 puntos (lo que pasó, tono, postura, hablan del posteo, temas, quién
  habló, pedidos, lectura), más "Comentarios destacados" y el pie
  `_Social Listening · DGAYD · dd/mm/aaaa_`. Sin hecho, el punto 1 dice
  "la conversación responde al posteo" solo si la mayoría habla del
  posteo; si no, cuánto se desvía (lo que falta para 100 del punto 4) y
  adónde. Reemplazó al institucional
  solo en Instagram (X tiene el suyo, `src/x/reportBuilder.js`); Copiar y
  WhatsApp usan el mismo texto. Un rol y una alineación salen en el informe
  solo para una figura del equipo; una sugerida va como @usuario. Un v1
  dice "no disponible en este análisis (es anterior a la fase F)." en lo
  que no puede contar. `buildComentariosCsv(vista)` y `buildReclamosCsv`:
  `GET /api/analisis/:id/comentarios.csv` y `/reclamos.csv` (404 sin
  reclamos), con BOM para Excel, `nosniff` y
  `comentarios-<cuenta>-<AAAA-MM-DD>.csv`. Contra la inyección de
  fórmulas, un campo que empieza con = + - @ tabulación o retorno (salvo un
  número) lleva un apóstrofo adelante (`escapeCsvField`); el CSV de
  reclamos de un análisis anterior ya quedó guardado como estaba, y el de
  X (`src/x/reportBuilder.js`) no cambió (X no se toca en esta fase). Un
  análisis donde todo lo clasificado es ruido dice "sin comentarios con
  opinión para medir" en los puntos 1 a 4. Fase G: "Quién habló" termina
  con las respuestas ("5 respuestas (2 comentarios con respuesta; el que
  más tuvo, @x, 3) · la cuenta respondió a 3 comentarios (1 negativo)"; uno
  anterior, "respuestas: no disponible en este análisis (es anterior a la
  fase G)"), la síntesis lo recibe en sus NÚMEROS si hay algo
  (`lineaRespuestas` de `userPrompt.js`), y el CSV de comentarios suma
  "Responde al número", "Responde a" (sin @, como Usuario), "De la cuenta"
  y "Respuestas traídas" antes del texto (vacías en uno anterior); el tono
  de lo de la cuenta dice "de la cuenta".
- **Figuras públicas** (`src/figuras.js`, puro; tabla `figuras_publicas`,
  la única nueva): usuario (minúsculas, sin @), nombre, rol (`ROLES`, sin
  género en el texto: "Legislador/a"), alineación (oficialismo | oposición,
  solo para `ROLES_CON_ALINEACION`: legislador, funcionario, partido, junta
  comunal, periodista y medio) y `origen` (`equipo` | `sugerida` |
  `descartada`). Todos
  los que comentaron se cruzan con la tabla (`db.getFigurasPorUsernames`);
  el modelo sugiere SOLO para verificados sin ficha del equipo, y la
  sugerencia queda como `sugerida` (`db.upsertFiguraSugerida`, que nunca
  pisa una del equipo ni una descartada). El modelo no etiqueta la ideología de nadie que no
  sea figura pública. `/api/figuras` (`src/figurasRoutes.js`): GET (la
  lista, los roles y las alineaciones), POST (201; 409 repetida; 400 con el
  motivo), PATCH `/:username` (cambia lo que venga y confirma una
  sugerida o restaura una descartada: queda `equipo`, con quien la
  confirmó como `creado_por`), POST `/:username/descartar` (F2, solo una
  sugerida; 409 si es del equipo o ya estaba), DELETE (204); quién la
  cargó (`creado_por`, un correo) no sale. Roles y
  alineaciones se validan con `Object.hasOwn` ("constructor" no es un
  rol). **Descartada** (decisión del dueño, F2): queda en la misma tabla
  para que el modelo no la vuelva a sugerir; la vista la trata como sin
  ficha (sin rol, `descartada: true`; si no es verificada, no aparece) y
  la síntesis no la recibe entre los verificados sin ficha. Agregarla o
  editarla la pasa al equipo; quitarla la borra (y entonces el modelo la
  puede volver a sugerir).
- **Temas** (`src/analysisTemas.js`, puro): el equipo puede renombrar uno
  (si el nombre es el de otro del modelo, se unen: `unidoA`, sus
  comentarios cuentan en el otro sin reescribirlos), agregar uno a mano
  (sin conteo, con un texto que entra en el informe; hasta 8) y quitar uno
  agregado a mano; uno del modelo no se quita ni lleva texto (400 con el
  motivo). `PATCH /api/analisis/:id/temas` con `{ accion: 'renombrar' |
  'agregar' | 'quitar', id, nombre, texto }` devuelve el análisis entero
  (vista e informe rehechos) y actualiza las columnas de la galería; la
  pantalla de la F2 manda un cambio por vez; la lista entera de la de la E
  (una pestaña abierta de antes) se sigue traduciendo al cambio
  (`traducirListaVieja`: uno más, uno menos o un título distinto, contra
  el estado de ese momento); un v1 sigue con su lista de hasta 8, como
  siempre (la pantalla manda la lista y después vuelve a leer el
  análisis). Un tema del modelo sin comentarios no se ve pero sigue
  ocupando su nombre.
- **Reclamos**: `db.upsertReclamo(r, { conservarGestion: true })` en
  Instagram y X: re-analizar conserva el estado y, si la dirección detectada
  no cambió, el geocodificado (y siempre, si el equipo lo corrigió o lo
  descartó a mano: fase H); con la misma categoría, una subcategoría
  vacía (la llamada falló o el modelo dijo "ninguna") no borra la que había.
  El importador sigue como antes. Desde la fase H la tanda de Instagram
  devuelve cada reclamo con su `ubicacion` en campos y un reclamo sin
  ningún lugar no se guarda (ver "Georreferenciación de reclamos").
- **Progreso** (`src/analysisProgress.js`,
  `GET /api/analyze/progress?plataforma=&id=`): turno (solo si alguna
  corrida esperó cupo), publicación, confirmar el costo (fase G: solo si
  espera la confirmación; la vista suma `confirmacion`, con
  `puedeConfirmar` según quién pregunta), comentarios y sus respuestas
  (con 0 según Instagram, `omitido`), clasificar tono, postura
  y temas (los clasificados de las tandas que van terminando, en el orden
  en que terminan: "87 de 287" si termina primero la corta), verificados y
  figuras públicas, reclamos e informe, cada uno `pendiente` | `en curso` |
  `ok` | `omitido` | `error` con un detalle que escribe el trabajo y, el
  que está en curso, su `avance` (0 a 1, solo si el trabajo lo sabe).
  `porcentaje`: los pasos terminados, omitidos o en error valen uno y el en
  curso su avance (sin avance, cero: no se inventa). Queda en memoria 10
  min después de terminar; después la ruta devuelve la fila (`pasos:
  null`).
- **"Cuándo comentaron"** (`src/commentTimeline.js`, sin dependencias):
  sobre TODOS los comentarios traídos (la muestra está ordenada por likes),
  solo con la fecha de la publicación y 10 o más con fecha; por hora hasta
  48 h, de a 6 h hasta 7 días, por día después; un comentario anterior a la
  publicación cuenta en el primer tramo; pico = el de más (el primero si
  empatan). Si no, `cuando` es null y la pantalla muestra el bloque con lo
  que haya (el primer comentario, el 50 %, las últimas 24 h) y por qué no
  hay curva.
- **Foto**: la del Monitoreo si la publicación ya la tiene guardada; si no,
  `postImages.savePostImage` con el link de la corrida de la publicación
  (mismo archivo `data/media/instagram/<id>_*.jpg`; si el posteo está en
  `detected_posts` sin foto, se le anota). Ningún pedido nuevo a Apify. La
  fila guarda sus `image_*`; `GET /api/analisis/:id/image` arma el archivo
  con el `post_id` de la fila.
- **Lecturas**: `GET /api/analisis?plataforma=&q=&f=&ord=&limit=` (la
  galería, `db.listAnalisisGaleria`: `q` busca sin acentos en cuenta, texto
  y tema estrella; `f` `all` | `ev` (con hecho dominante) | `neg` (40 % o
  más negativo) | `ver` (con verificados); `ord` `recent` | `c`
  (comentarios) | `neg` | `ver`; hasta 200; devuelve `recientes`
  terminados bien, `total`, `desde`, `coinciden` (los que pasan la búsqueda
  y el filtro antes del tope: la galería avisa si corta) y `enCurso`, cada uno con `propio`: lo
  arrancó el mismo correo, en cualquier sesión de esa persona, y sin login
  todos; el correo no sale), `?url=` (`ultimo` y `enCurso`: el aviso de "ya
  se analizó"), `GET /api/analisis/:id` (la fila más `vista` e `informe`;
  en un v2, también `temas` y `reporteAntes` en la forma que leía la
  pantalla de la E, por una pestaña abierta de antes: título, el texto de
  los agregados a mano y los números de sus comentarios; `reporteAntes` es
  el informe y `reporteDespues` va vacío) y los dos CSV. Al navegador no
  va el link original de la foto ni quién lo corrió (`paraNavegador`).
- **Eliminar** (`DELETE /api/analisis/:id?plataforma=`, `db.deleteAnalisis`;
  "Eliminar análisis" debajo de cada tarjeta de la galería, con "¿Eliminarlo?
  Sí, eliminar / No" en el mismo lugar): cualquiera con sesión; uno en curso
  no (409). Se va la fila. Las llamadas a Apify quedan, con su
  `analisis_id`: lo gastado sigue en los gastos (AUTOINCREMENT no reusa el
  número). Los reclamos de la publicación son de todos sus análisis (cada
  uno los muestra): se borran solo con el último, y nunca los importados
  (`import_origen`). La foto (`<post_id>_*.jpg`), solo si ningún otro
  análisis ni el Monitoreo tienen ese id. Responde `{ id, reclamos, foto }`.
  Test: `test/analisisEliminar.test.js` (también el "Ver posteo" del Mapa).
- **Pantalla** (fase F2: la solapa 3 de la maqueta nueva; solo
  `instagram.html`, después de `postView.js`; CSS bajo `.ana4`, así X no
  cambia). Tres scripts clásicos con prefijo `ana`: `analysis.js` (el
  flujo: analizar, los pasos, los avisos, la tira, las dos vistas, la
  galería y el hash), `analysisBlocks.js` (`anaRender`: los bloques) y
  `analysisFiguras.js` (verificados y la lista de figuras). Todo lo que se
  ve sale de `vista`: el navegador no cuenta nada (ni un porcentaje). En
  un v1, los bloques que necesitan los campos nuevos muestran la placa
  "No disponible en análisis anteriores" (`.an-na`, decisión del dueño),
  sin ocultarse ni inventar; el filtro "Preguntas" queda deshabilitado. Lo
  mismo con lo de la fase G en un análisis anterior a ella: "¿La cuenta
  respondió?" con la placa, y "Más respuestas" y el filtro "Respuestas"
  con `aria-disabled` y su tooltip.
  - **Analizar**: pregunta primero `?url=` (si hay uno terminado, "ya se
    analizó el …" con "Ver ese análisis" / "Analizar de nuevo"; si hay
    uno en curso, lo sigue), después POST, y consulta los pasos cada 1 s:
    el detalle de cada paso y la barra con el `porcentaje` del servidor.
    Enter con uno en curso no dispara otro (también en `x-analysis.js`).
    Al cargar la página sigue solo uno en curso PROPIO. Al terminar el que
    se sigue, el campo se vacía y se muestra solo si la persona no eligió
    otra cosa mientras tanto; si no, "Terminó el análisis de @cuenta" con
    "Ver ese análisis". Los pasos son una región viva (se anuncia lo que
    cambió); el sondeo corta con un 401 o a los ~3 min sin respuesta. La
    tira de recientes: los 10 últimos (el punto naranja = hecho
    dominante) y "+N · ver todas", que lleva a la galería. Fase G: con
    `confirmacion` en el progreso, debajo de los pasos va `#anaConfirm`
    ("Esta publicación tiene N comentarios · costo estimado US$ X", qué se
    analiza como mucho y a qué hora se cancela, y los botones "Analizar
    todo" —o "Analizar 3.000"— y "Analizar 1.000" con su costo, y
    "Cancelar"; `POST /api/analyze/:id/confirmar`; después el foco pasa a
    `#anaPhase`). Quien no lo arrancó ve "Espera que confirme el costo
    quien arrancó el análisis", sin botones. Un `cancelado` se muestra como
    cualquier análisis que no terminó: su aviso en `#anaError`.
  - **Vistas**: "Analizar" y "Publicaciones analizadas" (la galería:
    `GET /api/analisis` con `q`, `f` y `ord`, hasta 100; cada tarjeta con
    la foto, la cuenta, la fecha, el texto, la barra de tono, el tema
    estrella, analizados de M, % negativo, verificados y reclamos).
    `#analisis-<id>` abre ese análisis; `#analisis-galeria`, la galería;
    con uno a la vista, el hash es el suyo (al volver a la solapa,
    `openAnalysis` lo pone; uno que ya nombra un análisis o la galería es un
    pedido —un link pegado, Atrás— y no lo pisa con lo anterior). Abrir una
    tarjeta lleva el foco a la publicación (`#anaPost`, tabindex -1). La
    primera vez que se abre la solapa muestra el más reciente, salvo que
    haya un link en el campo o se haya elegido otra cosa.
  - **Bloques**: la publicación (la foto entera sobre negro, "analizados N
    de M") con cuatro KPI (tono neto, postura crítica, verificados,
    hablan del posteo; `kpiCountUp`) y la lectura (escrita en ~1,5 s;
    quieta con movimiento reducido); el hecho dominante (el porcentaje,
    título, descripción, los 3 de más likes, cuánto de los likes junta,
    cuándo empezó, cuántos verificados) o, sin él, la tarjeta tranquila
    (el tema que más junta y los 4 primeros con su tono), con "Qué conviene
    mirar"; tono (dona, filas, ponderado por likes, ruido y sin
    clasificar aparte), postura y "¿hablan del posteo?" con sus desvíos;
    los temas con su tono (un clic filtra los comentarios con una
    pastilla ✕; ✎ en un v2 renombra —y une si el nombre coincide— y en
    uno agregado a mano edita el texto o lo quita; en un v1, título y
    texto o quitar, como en la E; "+ tema"); la comparación con la cuenta
    (puntos para los porcentajes, % de cambio para las cantidades: nunca
    "N veces") y la serie de % negativo; "Cuándo comentaron" (SVG al ancho
    real, una franja por tramo con `data-tip`, la marca del 50 % y el
    pico; con la solapa o la vista ocultas no se dibuja y se arma al
    aparecer, por un `ResizeObserver`); los pedidos (un clic filtra sus
    comentarios); verificados y figuras y, debajo (fase G, en la misma
    `.an-col`), "¿La cuenta respondió?" (`anaRenderAcct`: cuántos
    comentarios contestó, cuántos eran negativos, hasta 4 con lo que les
    dijo —`.an-acct-g`, `.rp`— y "ver el hilo", y "Ver todo lo que
    escribió la cuenta"); los 6 que más pegaron, con el selector "Más
    likes / Más respuestas" (`anaTopOrden`; "Más respuestas" son los
    debates: las respuestas del público, la barra partida con su tono,
    "respondió la cuenta" y "ver el hilo"); los
    reclamos en el mapita (el contorno de la Ciudad y los centros de las
    comunas de la maqueta; solo los `enMapa`, agrupados a menos de 16 px,
    con el color de su categoría, `temaColor`; los sin ubicar van en la
    lista, sin punto); etiquetas, hashtags y emojis (apoyo contra bronca);
    los comentarios (buscar, Destacados = los 6 con más likes, Negativos,
    Positivos, Neutros, Preguntas, Respuestas —fase G—, Verificados, Todos
    de a 50; con tono, postura, tema, pregunta/pedido y horas; una
    respuesta dice "↳ responde a @usuario", lo de la cuenta lleva "la
    cuenta" y la barra del acento en vez de un tono, y un comentario con
    respuestas, "N respuestas", que abre su hilo: la selección `hilo` —o
    `cuenta`— ordena por número, que ya sigue la charla, y corre cada
    respuesta debajo de su comentario, `.cmt.rep`), y compartir: en un v2, el
    informe de 8 puntos (`anaReportText`; el PATCH de los temas lo trae
    rehecho); en un v1, el de antes con los temas editados
    (`TemasConversacion.assemble`). Aviso pasados los 4.000 caracteres
    (WhatsApp lo corta ahí), "Copiar informe" (con un aviso en `.an-toast`),
    el texto, "Enviar por WhatsApp", "Descargar CSV" (el de comentarios,
    `comentarios.csv`), "CSV de reclamos" (solo si hay) y el costo.
  - **Figuras** (`analysisFiguras.js`): la tarjeta lista
    `vista.quienHablo` (iniciales sobre el color de la cuenta, el ✓ de
    verificada, el rol; sin seguidores): una sugerida se confirma, se
    edita o se descarta; una del equipo se edita o se quita (con "¿Quitar?
    Sí / No"); un verificado sin ficha (o descartado) se agrega. El
    formulario (nombre, rol, alineación —deshabilitada para un rol que no
    la lleva—, notas) es el mismo en la tarjeta y en "Lista de figuras"
    (un `<dialog>`: buscar, agregar, y por grupo del equipo, sugeridas y
    descartadas). Editar en la tarjeta vuelve a leer la lista antes de
    abrir el formulario (la vista no trae las notas); un alta va siempre
    por POST (una del equipo da 409, no se pisa); el formulario abierto se
    arma una vez y se vuelve a poner en cada redibujo (no pierde lo escrito
    ni roba el foco); una descartada se agrega sin precargar lo que sugirió
    el modelo. El servidor valida y responde el motivo. Después de un
    cambio se vuelve a leer el análisis: la vista, el informe y los KPI
    cambian. Al cerrar el diálogo el foco vuelve a "Lista de figuras" (con
    ✕, Escape o el evento `close`, el que llegue primero: el navegador del
    panel de la app no manda `close`).
  - `anaPreload(url)` ("Analizar comentarios" del pop-up) deja el link sin
    analizar, saca de la vista el análisis de otra publicación y avisa si
    ese link ya se analizó. El campo sigue siendo `#url`.
- Tests: `test/analisisBase.test.js` (tabla, recientes, interrumpidos,
  `analisis_id`, `conservarGestion`, galería, anteriores de la cuenta,
  figuras), `test/analisisMigracionF.test.js` (una base de la fase E: las
  columnas nuevas y el completado de los v1), `test/figuras.test.js`,
  `test/analisisMetricas.test.js` (la vista v2 y v1 contra cuentas hechas a
  mano), `test/analisisTemas.test.js`, `test/analisisApify.test.js`
  (normalización, topes, la publicación y los comentarios, el limitador lleno),
  `test/analisisModelo.test.js` (la primera tanda sola, los temas nuevos
  unidos, una caída, la cortada partida en dos, lo gastado en las
  fallidas, índices omitidos, la síntesis y sus límites, las
  sugerencias), `test/llmReintento.test.js` (también la respuesta cortada y
  lo gastado en los errores, en OpenRouter y en Anthropic),
  `test/analisisTrabajo.test.js` (línea de tiempo, progreso,
  el trabajo y las rutas con el gate de login: galería, vista, informe,
  temas v2 y viejos, CSV, figuras),
  `test/analisisFixtureReal.test.js` (REQ-ANA-18: la forma real del actor y
  el análisis entero contra `test/fixtures/apify/analisis-publicacion.json`
  y `analisis-comentarios.json`, de la corrida autorizada del 24/10/2026,
  anonimizados: sin usuarios, textos, ids ni links reales; fechas corridas,
  desfasajes reales) y `test/analisisFixtureRealF.test.js` (REQ-PRO-14: la
  corrida de la fase F del mismo día, un carrusel con 385 comentarios y
  155 ítems, 150 con texto; `test/fixtures/apify/analisis-f-*.json` y lo que
  respondió el modelo en `test/fixtures/llm/analisis-f-tanda.json` y
  `analisis-f-sintesis.json`, con sus tokens reales; el análisis entero da
  los números del informe real. El anonimizador conserva lo que miran las
  heurísticas de `classificationHeuristics.js` (solo emojis, solo
  menciones, menos de 3 caracteres, palabras de sorteo) sin el texto
  real). Fase G: `test/analisisCosto.test.js` (puro: el costo estimado y
  las opciones de la confirmación), y en los de arriba el actor de
  comentarios, las respuestas con su padre y el tope del actor
  (`analisisApify`, con `test/fixtures/apify/analisis-g-comentarios.json`:
  la sonda anonimizada), las respuestas en las tandas y lo de la cuenta
  afuera (`analisisModelo`), los debates, "¿La cuenta respondió?", el
  informe y el CSV (`analisisMetricas`), y la confirmación —directo, 0
  comentarios, esperar, parcial, todo, cancelar, vencer, quién confirma—
  y su ruta (`analisisTrabajo`). `test/helpers/apifySimulado.js` simula la
  API de Apify con los dos flujos (el sincrónico de la publicación y el
  asincrónico de los comentarios: arrancar el run y bajar el dataset); no
  es un archivo `*.test.js`.
- **Lo que trae de verdad el actor de comentarios con respuestas** (la
  sonda autorizada del 25/10/2026, US$ 0,0368: `resultsLimit` 10 con
  `includeNestedComments` sobre la publicación de la fase F): 16 ítems, 10
  comentarios de primer nivel y 6 respuestas: **el tope cuenta solo los de
  primer nivel**. Cada respuesta es un ítem propio con `parentCommentUrl`
  (`…/c/<id del padre>/`) y un `commentUrl` que termina en `/r/…`; el
  padre trae `repliesCount` y `replies` viene siempre null. **No llegan
  todas**: los padres declaraban 8, 1 y 1 respuestas y llegaron 6, todas
  del primero. El orden de los de primer nivel no es por fecha. Los campos
  son los del oficial (`id`, `text`, `ownerUsername`, `timestamp`,
  `likesCount`, `owner` con `is_verified`), más `postUrl`, sin
  `metaData`.
- **Lo que trae de verdad el actor oficial** (la corrida del 24/10/2026, un reel con 138
  comentarios según Instagram): 64 comentarios, solo los de primer nivel
  (`repliesCount` y `replies` en null: el total de Instagram suma las
  respuestas, por eso "analizados 64 de 138"). Cada comentario: `id`,
  `text`, `ownerUsername`, `ownerProfilePicUrl`, `timestamp` (ISO con
  milisegundos y Z), `likesCount` (0 es 0), `commentUrl`, `owner`
  (`username`, `profile_pic_url`, `is_verified` —la verificada está ahí,
  no en el primer nivel—, `id`, `fbid_v2`; `full_name`, `is_private` y
  los demás en null) y lo que agrega `addParentData`: `postUrl` y
  `metaData.id` (el código de la publicación). Sin campo de menciones: las
  @ están en el texto. La publicación trae además `latestComments` (13, con
  la misma forma), `musicInfo`, `alt`, `isPinned`, `videoDuration`. La pantalla se
  prueba con el servidor de prueba aparte (análisis sembrados y
  `/api/analyze` simulado con el progreso real).

## Georreferenciación de reclamos (fase H)

Desde octubre 2026 (rama `geo-pro`, SDD en `openspec/changes/geo-pro/`) los
reclamos se ubican con la metodología de `martsbecerra/georreferenciacion`,
portada a Node sin librerías nuevas. Un reclamo es un problema más algún
lugar nombrado; sin lugar no hay reclamo (el comentario sigue contando como
pedido). El modelo SOLO extrae; las coordenadas las resuelve el servidor.

- **El modelo** (solo Instagram; `REGLAS_UBICACION` de `src/prompt.js`,
  `UBICACION_SCHEMA` de `src/analysisSchema.js`,
  `validateAnalysis.sanitizeUbicacion`): cada reclamo de la tanda trae
  `ubicacion` { `tipo` (calle_altura | cruce | lugar | villa | barrio |
  lineal | ninguna), `calle`, `altura` (0 sin altura), `calle2`,
  `nombre_lugar`, `barrio_o_comuna`, `texto_original`, `confianza`,
  `fuera_de_caba` }, sin null (modo estricto: "" y 0). La validación baja lo
  que no cierra y vacía los campos que el tipo no usa; un reclamo sin lugar
  se descarta, salvo fuera de la Ciudad. El mensaje suma "LUGAR DE LA
  PUBLICACIÓN" (`locationName` de la corrida) si lo hay. Una respuesta con
  la forma vieja (`reclamosGeo` de la F) entra como `{ tipo: 'texto' }`. X
  no cambió su prompt: su `direccionDetectada` y su `tipoUbicacion` pasan
  por el resolver como texto libre (`desdeTextoLibre`).
- **El resolver** (`src/geo/resolver.js`, `resolver(ubicacion, { texto })`),
  en orden: villa (`src/geo/villas.js`: la ubicación o el texto la nombra;
  "1 11 14" nunca llega a USIG como altura) → calle y altura o cruce por
  USIG (antes, `patrones_direccion_invalida` sobre el texto entero y
  `altura_minima_direccion` 10: una menor vale solo pegada a su calle; una
  avenida sola es `lineal`) → lugar (`src/geo/gazetteer.js` y
  `lugares_extra`) → barrio (`territorios.barrioPorNombre`, con
  `barrios_informales`; el nombre de uso se busca entero antes de sacar
  "barrio": "Barrio Norte" es Recoleta) → sin ubicar, con su motivo. Texto
  libre (X, el importador, una corrección): con una altura o dos calles,
  USIG primero; sin eso ("Plaza Irlanda"), primero el índice de lugares (el
  normalizador de USIG tarda 16 s o más en decir "calle inexistente"). "la
  Ciudad" o "CABA" (`nombres_de_la_ciudad`) es sin dirección, no "no
  encontrada". Todo punto lleva comuna y barrio por polígono; uno fuera de
  la Ciudad es `fuera_de_caba`.
- **Columnas** (`reclamos`): `precision` `puntual` | `cruce` | `lugar` |
  `area` | `ninguna` (la migración pasó `exacta` / `aproximada`, y es
  idempotente; X, en `src/x/reclamosFromAnalysis.js`, sigue guardando
  `exacta` / `aproximada` mientras está pendiente: el worker lo lee como el
  tipo de antes y el resolver lo pisa); `ubicacion_tipo`, `nombre_lugar`,
  `motivo_sin_ubicar` (lineal | fuera_de_caba | ambigua | no_encontrada |
  sin_direccion | descartado), `ubicacion_json` (lo del modelo, y la
  `correccion` del equipo), `corregida_por` (un correo: nunca sale a la API)
  y `descarte_motivo`. Una mención de solo el barrio es `ubicacion_tipo`
  barrio, `geo_status` sin_direccion, SIN motivo, con barrio y comuna: sin
  pin, cuenta en "Por comunas"; la migración del arranque no le pone motivo.
  Los textos para una persona, en `src/geo/etiquetas.js` (los mismos en el
  Mapa y el CSV). `geo_status` y su CHECK no cambiaron.
- **USIG** (`src/geo/usig.js`): calle y altura por
  `ws…/rest/normalizar_y_geocodificar_direcciones` (`desambiguar=0`); cruce
  y texto libre por el normalizador de `servicios…` SIN `geocodificar` (con
  él se colgaba, 25/10/2026) y el punto por `geocoder/2.2` con los códigos;
  la puerta de un lugar por `geocoder/2.2/reversegeocoding`. Las coordenadas
  de ws son Gauss-Krüger (`src/geo/proyecciones.js`, verificado contra
  `convertir_coordenadas` en tres puntos, a menos de 1 m). Más de
  `usig.opciones_maximas` (2) candidatos distintos: `ambigua`, sin elegir;
  con 2, el del nombre buscado. Reintentos, tope de tiempo y `geoLimiter`
  (2, propio; nunca el de Apify). Cachés: `geocode_cache` con claves
  `usig2:` (las `usig:` del 25/10 cachearon "no encontrada" por una caída) y
  `lugar_cache` (`lugar:` las puertas, `extra:` los lugares extra). Una falla
  pasajera (no 200, corte, tiempo) nunca se cachea: el reclamo queda
  `pendiente` para el worker. Con USIG caído, los lugares extra con
  dirección se saltean (después del primer fallo ni se preguntan) y el
  índice se rearma a los 10 min; un lugar queda ubicado igual, con su nombre
  como dirección, si no llega la puerta. `src/geocode.js` es solo el
  envoltorio del importador.
- **Datasets** (`src/geo/datasets.js`, CDN de datos abiertos del GCBA):
  barrios populares, espacios verdes, subte, tren (solo los de la Ciudad,
  por polígono: 29; `partido` vacío no quiere decir la Ciudad), hospitales y
  escuelas (EPSG:9498), clubes, espacios culturales; caché crudo en
  `data/geo/` (`villas.json`, `gazetteer.json`) de 30 días; una bajada que
  falla deja la caché buena. Los filtros se aplican al cargar: cambiar una
  lista no vuelve a bajar nada. Escuelas y frases comunes ("La Ventana")
  valen solo con su indicador delante.
- **Configuración** (`config/geo-config.json`, versionado; un
  `data/geo/geo-config.json` pisa las claves que traiga, sin commit;
  `src/geo/config.js`): fuentes, indicadores, exclusiones,
  `entidades_lineales`, `lugares_fuera_de_caba`, `barrios_informales`,
  `nombres_de_la_ciudad`, `patrones_direccion_invalida` y `lugares_extra`
  (49: estadios por `club`, hitos por `lugar` o `direccion`, cada uno con el
  barrio donde tiene que caer: si no cae ahí, no se usa y se avisa). Las
  variantes de un extra se buscan también sin el artículo de adelante.
- **API** (`src/reclamosRoutes.js`): `GET /api/reclamos` con el filtro
  `precision`, los de fuera de la Ciudad (para "Sin ubicar"; nunca pin ni
  conteo), `etiquetas` y, por reclamo, `leido` (lo que extrajo el modelo o,
  si no hay, la dirección de antes: después del reproceso, la del Excel de X
  ya no es "lo que se leyó") y `corregida`; sin el correo ni `ubicacion`.
  `POST /api/reclamos/:id/corregir { texto }` (el mismo resolver; 422 si no
  se resuelve, 503 con USIG caído), `POST /api/reclamos/:id/descartar {
  motivo }` y `GET /api/geo/comunas`. Un corregido o descartado no lo pisa
  un análisis nuevo (`conservarGestion`); el importador sí.
- **Mapa** (`public/js/claimsMap.js`, Instagram y X): pin sólido (dirección
  o cruce), con halo (lugar), con halo grande (villa); el de un grupo, con
  la mejor precisión. Tooltip y pop-up con la línea de precisión. Filtro
  "Precisión" ("Ninguna" no muestra nada). "Puntos / Por comunas" (las 15
  por cantidad: ubicados más menciones; un clic lista los de esa comuna).
  "Sin ubicar (N)" por grupos (pendientes, solo el barrio, lineal, ambigua,
  no encontrada, sin dirección, fuera de la Ciudad, descartados) con
  "Corregir dirección" y "Descartar" en el lugar. Solo vale la respuesta del
  último pedido de `/api/reclamos`. El mapita del análisis
  (`analysisBlocks.anaRenderRecl`): halos según la precisión, el motivo a la
  vista y "Corregir los N sin punto en el Mapa →". El CSV de reclamos sale
  de la base (`buildReclamosCsvDeBase`) con tipo, precisión, lugar, barrio,
  comuna y motivo.
- **Reproceso** (`scripts/geo-reprocesar.js`, `src/geo/extraccion.js`,
  `src/geo/reproceso.js`): sobre una COPIA (con `data/monitoring.db` no
  arranca), los reclamos sin punto, ni corregidos ni descartados, de a 15
  por llamada, solo la ubicación (las mismas reglas y validación; la pista
  vieja va solo si no es del Excel). `--costo` sin red; `--simulado`; `--si`
  gasta, una sola vez (se niega si ya existe el JSON), con `--tope`;
  `--aplicar` hace sobre la copia lo que va a hacer el piloto;
  `MONITORING_ENV_PATH`, el `.env` de otra carpeta. El JSON
  (`data/geo/reproceso-ubicaciones.json`: id → ubicación y el hash del
  texto) lo aplica `server.js` al arrancar, después de
  `reintentarSinCoordenadas`, una vez (marca `geo_reproceso_aplicado`):
  guarda cada ubicación, la deja pendiente y la pasa por el resolver; salta
  los que ya tienen punto, los corregidos, los descartados y los que
  cambiaron de texto. La corrida autorizada del 25/10/2026: 136 reclamos (5
  de Instagram, 131 de X), 10 llamadas, US$ 0,262 (estimado 0,20 a 0,39,
  tope 0,40); quedaron Instagram 3 de 5 con punto y X 131 de 257 (antes
  126).
- Tests: `test/geoBase.test.js`, `geoPiezas`, `geoDatasets` (con recortes
  de los datasets reales en `test/fixtures/geo/`), `geoResolver` (USIG
  simulado), `geoModelo`, `reclamosRutas` y `geoReproceso`; `geocodeCero`,
  `analisisTrabajo` y `analisisModelo` adaptados. Nada llama a USIG ni al
  CDN de verdad.

## Fotos de los posteos (solo Instagram)

Por posteo se guardan dos JPEG hechos de UNA descarga:
`data/media/<plataforma>/<id>_thumb.jpg` (360 px de ancho) y `<id>_full.jpg`
(900 px de lado largo). Reel = portada, carrusel = primera imagen, nunca
videos. SDD en `openspec/changes/monitoreo-fotos/`.

- **Cero pedidos nuevos a Apify.** El link (`imageUrl` del posteo
  normalizado de los dos adapters) sale de respuestas que ya se piden: el
  detalle al guardar un posteo NUEVO (`monitor.js`) y el refresco por URL
  (`metricsRefresh.js`), que completa los ya guardados. Sin link en la
  respuesta, el posteo queda sin foto; un posteo conocido que reaparece en
  la detección no baja nada. Con `REFRESH_MODE=perfil` el refresco NO baja
  fotos (solo posteos nuevos y reintentos).
- `src/postImages.js` baja y arma las copias con `sharp`; no conoce la base
  y NUNCA tira. Reglas: `https`, hosts de `IMAGE_HOSTS` por plataforma (sin
  lista no baja: no hay default), sin redirecciones, `image/*`, solo JPEG,
  PNG o WebP reconocidos por sus primeros bytes ANTES de pasárselos a
  `sharp` (que también abre SVG, GIF, TIFF, AVIF), hasta
  `MAX_INPUT_PIXELS` (12 MP), 15 MB, 15 s, `imageLimiter` propio (3 a la
  vez; nunca el `apifyLimiter`). Las copias van a un temporal y se renombran
  con las dos listas: un fallo no pisa lo guardado. En los logs va el host,
  nunca el link firmado.
- La tanda (`savePostImages`) se corta a las 5 fotos SEGUIDAS con fallo,
  del tipo que sea (red, servidor, disco, o que quien llama no pudo anotar:
  `onResult` devuelve false), contadas en el orden de la lista entre las que
  ya terminaron (no espera a una descarga colgada), y tiene un tope de 2
  minutos (`BATCH_TIMEOUT_MS`). Los resultados llevan `retry`: fallo
  pasajero (red, tope de tiempo, 5xx/429/408, disco) o propio del link o de
  la imagen.
- `src/postImageSync.js` es el enganche con el ciclo: baja solo lo que falta
  (marca en la base Y archivos en disco), anota CADA foto apenas termina
  (`db.markPostImageSaved` / `markPostImageFailed` / `markPostImagePending`,
  por id y plataforma), anuncia la fase "Guardando fotos" y junta el resumen
  que imprime el scheduler, una línea por ciclo. Una foto no frena un ciclo.
- **Pendientes.** Lo que no se llegó a intentar (corte, tope de tiempo) o
  falló con `retry` queda `pendiente` con su link. Al EMPEZAR cada ciclo,
  antes de la detección, `retryPendingPostImages` (lo llama el scheduler)
  las reintenta con el link guardado, sin Apify: hasta 150, las más
  recientes primero, y ahí un link vencido no cuenta para el corte
  (`cutOnExpired: false`). `vencido` y `error` no se reintentan con el mismo
  link: esperan el próximo refresco.
- Columnas de `detected_posts`: `image_source_url`, `image_status` (`ok` |
  `vencido` | `error` | `pendiente` | null), `image_saved_at` (lo ÚNICO que
  decide si hay foto; un fallo no lo toca), `image_width`, `image_height`
  (guardadas, sin uso en el frontend). Para el frontend `pendiente` es un
  posteo todavía sin foto, no una foto fallida.
- `src/postImageRoutes.js`: `GET /api/monitoring/posts/:id/image?plataforma=&size=thumb|full`
  (detrás del login; el archivo se arma con datos de la base, nunca con texto
  del pedido) y `withImage`, que pone `image: { thumbUrl, fullUrl, status,
  width, height }` en el listado y saca las columnas crudas: el link
  original no va al navegador. `image: null` en una plataforma sin fotos.
- `POST_IMAGES=0` apaga las descargas y los reintentos, y no anota nada;
  lo guardado se sigue sirviendo. Si
  `sharp` no carga, la app arranca igual, sin fotos.
- `scripts/cargar-fotos.js`: carga única de las fotos de los posteos ya
  guardados (incluidos los de más de 60 días). Sin `--si` SOLO INFORMA y
  abre la base en solo lectura (no carga `src/db.js`: no migra). Con `--si`
  GASTA EN APIFY: `fetchPostDetails` por URL en lotes de 50, de a uno, fase
  `fotos`, y `syncPostImages` con cada respuesta; no toca métricas ni
  cadencias; exige la app apagada y frena ante el primer problema. Como todo
  gasto real, se corre solo con autorización del dueño y el costo a la vista.
  Test: `test/cargarFotos.test.js`.
- Tests (`test/postImages*.test.js`): `fetch` simulado, imágenes generadas
  con `sharp` y `MONITORING_MEDIA_DIR` (solo para tests) en una carpeta
  temporal, fijado antes de los `require`. Ninguno toca `data/media`.

## Separación por plataforma

Una publicación de X nunca se muestra ni se procesa en Instagram, ni al
revés. La lectura filtra por `detected_posts.plataforma` (cada solapa manda
`?plataforma=`); la escritura la garantiza `db.saveDetectedPost`, que rechaza
(`code: 'PLATAFORMA_INCONSISTENTE'`) un posteo cuya url sea de otra red
según `platformForUrl` (`src/platforms/urlPlatform.js`, sin dependencias
porque lo requiere db.js). El ciclo atrapa ese error, loguea `descartado` y
sigue. Dominio desconocido = null, nunca "instagram por defecto". El
análisis de publicación valida con `checkAnalyzeUrl(url, plataforma)` del
mismo módulo antes de llamar a Apify/Grok: otra red → 400 "Esta sección
solo analiza publicaciones de <red>"; el cliente repite solo el chequeo de
dominio. Ignorar y corregir sentimiento van por id Y plataforma
(`db.ignorePost`, `db.updateSentiment`: 404 desde otra solapa; sin
plataforma tiran). Ninguna función por plataforma tiene default a
`'instagram'` (db, monitor, accountStats, `runActorSync`): sin ella tiran
"falta plataforma", y `/api/monitoring/*` responde 400 salvo en `/status`,
`/progress`, `/counts` y `/costs`. Al sumar una función nueva por
plataforma: parámetro obligatorio, sin default.

## Datos que no se tocan

- `detected_posts.id` es el id numérico de Instagram y `url` es
  `/p/{code}/`: iguales en los dos actores (verificado contra una corrida
  real, fixtures en `test/fixtures/apidojo/`); el dedupe y el refresco de
  métricas cruzan por ahí (el refresco por URL, por id y de respaldo por el
  código de la URL). `post_type` es `reel` | `imagen` | `carrusel` |
  null, los mismos valores de `account_stats`.
- El módulo de X (`src/platforms/x.js`, `src/x/`) y el análisis de
  publicación quedaron fuera de la migración de actor. X está en stand by:
  el cron corre solo `MONITOR_PLATFORMS` (default `instagram`;
  `scheduler.cronPlatforms`, ids desconocidos se ignoran con aviso), y con
  `trigger: 'cron'` `runMonitoringCycle` nunca tira un error de plataforma
  aunque la lista tenga una sola (lo anota en `porPlataforma`). "Actualizar
  ahora" en la solapa X sigue corriendo X (`trigger` manual). No borrar el
  código de X. Desde noviembre 2026 sus cuentas, hashtags y keywords usan
  la ventana y la marca por fuente (ver "Detección por fuente"); no esperan
  ni se levantan después: eso es solo de las búsquedas de apidojo.
