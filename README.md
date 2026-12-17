# 🔍 Social Listening App

App web que:

1. Recibe el link de una publicación de Instagram, extrae los comentarios y
   los datos del posteo con **Apify**, y los analiza con un **LLM** (Anthropic
   Claude u **OpenRouter**) siguiendo una metodología de análisis político.
   El análisis corre en el servidor (cerrar la pestaña no lo corta) y queda
   guardado: la solapa muestra sus pasos reales, el tono de los comentarios,
   los temas con su cantidad, cuándo comentaron, los comentarios y un
   **reporte ejecutivo** listo para WhatsApp, con los **temas emergentes**
   editables (se guardan con el análisis).
2. Recibe el link de una publicación de **X**, trae el hilo y lo clasifica
   con **Grok** vía OpenRouter (`OPENROUTER_X_MODEL`, no Apify ni el Claude
   de Instagram) y arma el reporte con la plantilla de X (solapa Análisis
   en `x.html`). El mapa de X usa el mismo Leaflet, filtrado por plataforma.
3. Monitorea automáticamente, a las 8, 12, 16 y 20 h, si aparece algún posteo nuevo de
   las cuentas trackeadas o que mencione las palabras clave/hashtags
   configurados, en todas las redes registradas en `src/platforms/`: cada
   red tiene su **adapter** (Instagram trae con Apify, X trae con Grok) y el
   resto — relevancia, título y sentimiento con el clasificador compartido,
   dedupe, guardado — es el mismo para todas. Cuentas y keywords de cada red
   viven en su sección de `config/monitoring.json`. Ya no se mandan mails de
   alerta del monitoreo.
4. Muestra la solapa "Mapa de reclamos" (Leaflet) **por plataforma**: cada
   página pide `GET /api/reclamos?plataforma=instagram|x`. Círculos por
   dirección normalizada, con filtros combinables por categoría y subcategoría
   (esquema de dos niveles del cliente, en `config/categorias-reclamos.json`),
   barrio/comuna, rango de fechas y texto libre. Desde la fase G el mapa usa
   los mosaicos de Google, con un selector Mapa / Satélite; si no cargan,
   pasa solo a OpenStreetMap y lo dice. El estado de cada reclamo (Pendiente,
   En tratamiento…) ya no se muestra ni se edita en la pantalla: la columna
   sigue en la base. Se alimenta de dos
   fuentes: el análisis de una publicación (`/api/analyze` e `/api/x/analyze`
   guardan reclamos con ubicación en `geo_status = 'pendiente'`; un worker los
   ubica después, sin bloquear la respuesta) y el importador genérico de
   Excel/CSV (`scripts/import-reclamos.js`). Desde la fase H
   (georreferenciación, ver "Georreferenciación de reclamos" más abajo) cada
   pin dice qué tan preciso es (dirección exacta, cruce, lugar con nombre o
   villa), hay una vista "Por comunas" y una lista "Sin ubicar" con el motivo
   de cada uno, donde el equipo corrige la dirección o lo descarta.
5. Muestra la solapa **Estadísticas** de Instagram: para un período (7, 30
   o 90 días, o Desde → Hasta) y contra el anterior del mismo largo, las
   publicaciones relevantes, cuántas se despegaron de lo habitual de su
   cuenta, el tono, la conversación, la nube de palabras, qué trajo cada
   búsqueda, de qué temas se habla, cuándo y quién (`GET
   /api/monitoring/stats`).

---

## 📁 Estructura del proyecto

```
social_listening_app/
├── server.js                 # Servidor web (Express). Punto de entrada.
├── src/
│   ├── apify.js              # Extrae comentarios y datos del posteo desde Apify.
│   ├── analysisJob.js        # El análisis de publicación en el servidor (Apify → modelo → la fila).
│   ├── analysisProgress.js   # Los pasos de cada análisis, en memoria (GET /api/analyze/progress).
│   ├── analysisRoutes.js     # Rutas del análisis: POST /api/analyze, progreso, galería, temas, CSV, foto.
│   ├── analysisMetrics.js    # Todo lo numérico del análisis, calculado al leer la fila (fase F).
│   ├── analysisTemas.js      # Renombrar, unir, agregar y quitar temas de un análisis.
│   ├── analyzeComments.js    # El modelo: tandas de 50 comentarios, figuras públicas y síntesis.
│   ├── figuras.js            # Figuras públicas: roles, alineaciones y validación.
│   ├── figurasRoutes.js      # /api/figuras: la lista de figuras públicas.
│   ├── commentTimeline.js    # "Cuándo comentaron": comentarios por tramo desde la publicación.
│   ├── x/                    # Análisis de publicación de X: Grok fetch, KPIs, reporte, padrón.
│   ├── platforms/            # Adapters del monitoreo por red (instagram.js con dos proveedores: instagramApidojo.js e instagramApify.js, elegidos por igActor.js; x.js) + registro y contrato.
│   ├── llm/                  # Proveedores: anthropicProvider, openrouterProvider.
│   ├── prompt.js             # La metodología de análisis (los system prompts de tanda y síntesis).
│   ├── temasConversacion.js  # Temas emergentes del reporte (IG y X).
│   ├── reclamosQuery.js      # Query del mapa: plataforma obligatoria + filtros.
│   ├── db.js                 # SQLite: posteos detectados, reclamos del mapa y análisis de publicación.
│   ├── reclamosAddress.js    # Obsoleto (heurística del seed viejo); sin uso.
│   ├── tematica.js           # Normaliza etiquetas libres del CSV de reclamos (legacy).
│   ├── categoriasConfig.js   # Carga y valida config/categorias-reclamos.json.
│   ├── categoriaReclamo.js   # Estado (4) cerrado del mapa; re-exporta categorías.
│   ├── clasificarReclamo.js  # Paso 2: subcategoría (1 llamada por análisis).
│   ├── importers/            # Lectura de tablas, fechas y extracción de ubicación.
│   ├── addressClean.js       # Limpieza de direcciones antes de geocodificar (USIG).
│   ├── geocode.js            # Envoltorio de geo/usig.js (texto libre) con geocode_cache, para el importador.
│   ├── territorios.js        # Comuna/barrio por punto-en-polígono y por nombre (GeoJSON GCBA).
│   ├── geoWorker.js          # Ubica los reclamos 'pendiente' con el resolver (cron + post-análisis).
│   ├── reclamosRoutes.js     # GET /api/reclamos, corregir, descartar y GET /api/geo/comunas (fase H).
│   ├── geo/                  # Fase H: texto, proyecciones, config, datasets del GCBA, villas,
│   │                         #   índice de lugares (gazetteer), USIG, el resolver, las etiquetas,
│   │                         #   la extracción del reproceso y su aplicación.
│   ├── reclamosFromAnalysis.js # reclamosGeo de Claude -> filas para la tabla reclamos.
│   ├── monitor.js            # Orquestador del monitoreo (todas las redes) + config.
│   ├── accountStats.js       # Benchmark por cuenta (solo redes con esa capability).
│   ├── benchmarkMode.js      # Interruptor BENCHMARK_MODE (details | posteos), validado al arrancar.
│   ├── reachRule.js          # Regla del alcance: razón con colchón, piso y cortes (REACH_* del .env), validada al arrancar.
│   ├── metricsRefresh.js     # Refresco de métricas de posteos ya guardados: por URL con el actor oficial (REFRESH_MODE=url) o por perfil.
│   ├── refreshMode.js        # Interruptor REFRESH_MODE (url | perfil), validado al arrancar.
│   ├── postImages.js         # Fotos de los posteos: descarga segura y las dos copias JPEG (sharp). No toca la base.
│   ├── postImageSync.js      # Fotos dentro del ciclo: baja las que faltan y anota el resultado en la base.
│   ├── postImageRoutes.js    # Ruta de la imagen (detrás del login) y el campo image del listado de posteos.
│   ├── classifier.js         # Relevancia + título + sentimiento + motivo de cada posteo (una llamada, mismo modelo que el análisis; con la portada de respaldo si el texto no alcanza), para todas las redes.
│   ├── mailer.js             # Envío de emails: el magic link y la alerta del modelo caído.
│   ├── auth/                 # Allowlist con roles, magic link, sesión en SQLite (y sus topes), rate limit, gate, requireRole y las rutas de /api/auth.
│   ├── backfillConfig.js     # BACKFILL_MAX: el tope de posteos por invocación del backfill.
│   ├── envEntero.js          # Lee un entero positivo del .env (los chequeos del arranque).
│   ├── notify.js             # Orquesta las notificaciones (email + WhatsApp a futuro).
│   ├── scheduler.js          # Agenda el monitoreo (node-cron; default 8, 12, 16 y 20 h).
│   ├── lastRun.js            # Resumen de la última corrida (traídas, nuevas, guardadas, destacadas, costo) para el Pipeline.
│   ├── runStatus.js          # Estado de una corrida (ok | incompleta | cortada…) y los textos de qué falló, por fuente.
│   ├── searchWait.js         # Espera de las búsquedas del monitoreo (SEARCH_WAIT_MS, SEARCH_RUN_TIMEOUT_SECS), validada al arrancar.
│   ├── deepRun.js            # Corridas hondas: en qué horas del cron las búsquedas miran 7 días (MONITOR_DEEP_HOURS, MONITOR_DEEP_WINDOW) y qué búsquedas no van en ellas (MONITOR_DEEP_SKIP).
│   ├── busquedaTope.js       # Tope de resultados por término y techo de las segundas consultas (SEARCH_RESULTS_MAX, SEARCH_EXTRA_MAX_USD_PER_CYCLE).
│   ├── stats.js              # Estadísticas: todos los bloques de un período (y el anterior) desde la base.
│   ├── statsRoutes.js        # GET /api/monitoring/stats.
│   ├── inicioRoutes.js       # GET /api/inicio: las tarjetas de cada red, las corridas de hoy y la última corrida.
│   ├── publicResumen.js      # GET /api/public/resumen (sin sesión): solo cantidades y temas, para el login.
│   ├── stopwords.js          # Palabras vacías que no cuentan en la nube de Estadísticas.
│   ├── keepAwake.js          # Windows: lanza scripts/keep-awake.ps1 para que la máquina no se suspenda.
│   ├── httpSecurity.js       # Seguridad HTTP: helmet con la CSP, no-store en /api, trust proxy, el manejador de errores y los handlers del proceso.
│   ├── rateLimits.js         # Límite de pedidos (express-rate-limit): general, sondeo, fotos, resumen, gasto y rechazados.
│   ├── filtroBarato.js       # Filtro previo de las búsquedas con un modelo barato: solo aparta lo que con seguridad no interesa, con auditoría.
│   ├── pendientesConfig.js   # PENDIENTES_MAX_POR_CORRIDA: cuántas pendientes (la cuenta del modelo estaba caída) clasifica cada corrida.
│   ├── alertaModelo.js       # El mail a los operadores cuando la cuenta del modelo no responde (uno por incidente).
│   ├── despertar.js          # La PC suspendida: el vigía del reloj, los horarios que no corrieron y la corrida de recuperación.
│   ├── energia.js            # ¿La notebook está a batería? (solo lee; el aviso del arranque).
│   ├── clasificadorFoto.js   # La foto de respaldo del clasificador: cuándo (texto útil < 40), el tope por ciclo y su config.
│   ├── exclusionesRoutes.js  # Cuentas excluidas: GET (lector), POST y DELETE (operador).
│   ├── healthRoutes.js       # GET /health (sin sesión ni límite): el chequeo de Railway.
│   ├── asyncRoute.js         # rutaAsync: el rechazo de una ruta async va al manejador de errores.
│   ├── concurrencyLimiter.js # Cola FIFO para los runs simultáneos de Apify.
│   ├── usageContext.js       # En qué ciclo y fase estamos (AsyncLocalStorage), para medir Apify.
│   ├── apifyCost.js          # Tarifas de los dos actores, registro de cada llamada a Apify (estimado y real) y reporte de gasto.
│   └── notifiers/
│       └── whatsapp.js       # Placeholder para notificación por WhatsApp (no implementado).
├── config/
│   ├── monitoring.json       # Cuentas, palabras clave/hashtags y búsquedas por palabra clave, una sección por red (instagram, x).
│   ├── categorias-reclamos.json # Categorías y subcategorías del cliente (26/85).
│   ├── geo-config.json       # Listas de la georreferenciación (fase H); data/geo/geo-config.json las pisa.
│   ├── x-influencers/        # CSV ANTIK-PRO (padrón de actores de X).
│   └── allowed-emails.example.txt  # Plantilla de emails que pueden entrar.
├── data/
│   ├── monitoring.db         # Base SQLite (se crea sola, no se versiona).
│   ├── media/                # Fotos de los posteos: dos JPEG por posteo (se crea sola, no se versiona).
│   └── geo/                  # Cachés del GCBA (comunas, barrios, villas, lugares; 30 días) y el JSON del reproceso.
├── public/
│   ├── index.html            # Login: la visual (temas y contadores) y el link mágico en dos pasos.
│   ├── login-verify.html     # Último paso del link: clic en "Entrar" (POST, un solo uso).
│   ├── dashboard.html        # Inicio: las redes, la próxima corrida, las últimas publicaciones y los análisis recientes.
│   ├── instagram.html        # App Instagram: monitoreo + mapa de reclamos + análisis + estadísticas (píldora de solapas).
│   ├── x.html                # App X: análisis (Grok) + monitoreo + mapa de reclamos.
│   ├── css/styles.css        # Estilos del diseño v4 (tokens claro / oscuro de design/social-listening-v4.html).
│   ├── vendor/               # Tabulator 6.3.0 y Leaflet 1.9.4, copiados del paquete de npm (nunca desde un CDN).
│   └── js/
│       ├── theme.js          # Tema: clara de origen, botón para pasar a oscura (va en el <head>).
│       ├── sesion.js         # La sesión en el navegador: el rol (oculta lo de operador), el 401 al login y X-SL-Auto (va en el <head>).
│       ├── platform.js       # window.SL_PLATFORM desde el data-platform del <body> (instagram.html, x.html).
│       ├── main.js           # Píldora de solapas (teclas 1-4, hash) + menú del usuario (sesión / logout).
│       ├── topbar.js         # "escuchando · HH:MM" de la barra superior (última corrida terminada).
│       ├── tip.js            # Tooltip global ([data-tip], siempre por textContent).
│       ├── footer.js         # Arma el pie de las páginas con sesión.
│       ├── login.js          # Tarjeta del login: link mágico en dos pasos (pedir, revisar el correo, reenviar).
│       ├── loginDestino.js   # Adónde vuelve el login con sesión (?volver=): solo las páginas de la app.
│       ├── loginScene.js     # Visual del login: constelación, ticker y contadores (GET /api/public/resumen).
│       ├── loginVerify.js    # Último paso del login: verify por fetch y el aviso del link vencido.
│       ├── dashboard.js      # El inicio (GET /api/inicio, las últimas publicaciones y los análisis recientes).
│       ├── postView.js       # Cómo se ve un posteo (piezas compartidas por el Monitoreo, Estadísticas y el inicio).
│       ├── analysis.js       # Solapa "Análisis de publicación" de Instagram: el flujo (pasos, recientes, galería, hash).
│       ├── analysisBlocks.js # Los bloques del análisis a la vista (todo desde `vista`).
│       ├── analysisFiguras.js # Verificados y figuras públicas: la tarjeta y la lista.
│       ├── x-analysis.js     # Análisis de publicación de X (`/api/x/analyze`).
│       ├── temasEditor.js    # Temas emergentes editables (antes de copiar/WhatsApp).
│       ├── monitoring.js     # Monitoreo en vivo (parametrizado por data-platform).
│       ├── monitoringFeed.js # Vista Feed del Monitoreo (tarjetas con scroll infinito y "Volver arriba"). Solo Instagram.
│       ├── monitoringFeedPopup.js # Pop-up del posteo (feed, flujo y "Se despegaron"). Solo Instagram.
│       ├── monitoringPanel.js # KPI, fuentes, pulso, pipeline y alertas del Monitoreo. Solo Instagram.
│       ├── monitoringFlow.js # Flujo en vivo del Monitoreo. Solo Instagram.
│       ├── kpi.js            # Tarjetas KPI (número, trazo, anillo, variación) del Monitoreo y Estadísticas; el login usa su contador.
│       ├── stats.js          # Solapa Estadísticas (GET /api/monitoring/stats). Solo Instagram.
│       └── claimsMap.js      # Mapa de reclamos (Leaflet, filtrado por plataforma).
├── scripts/
│   ├── import-reclamos.js       # Importador genérico de Excel/CSV (solo CLI).
│   ├── migrate-categorias.js    # Migra categorías viejas al esquema de dos niveles.
│   ├── costo-apify.js           # Gasto en Apify por ventana, fase y actor (npm run costo); --conciliar y --asentar.
│   ├── reclasificar-corrida.js  # Clasifica de nuevo lo que una corrida guardó sin clasificar (sin --si solo informa).
│   ├── gastos.js                # Gasto por corrida, fase y término de búsqueda (npm run gastos).
│   ├── cargar-fotos.js          # Carga única de las fotos de los posteos ya guardados (sin --si solo informa).
│   ├── geo-reprocesar.js        # Fase H: ubicación de los reclamos sin punto, una vez y sobre una copia (--costo, --simulado, --si, --aplicar).
│   ├── stop-server.js           # Mata el proceso que ocupa el puerto (npm run stop).
│   ├── iniciar-con-reinicio.bat # Arranca la app en bucle (reinicio solo) con log a archivo.
│   ├── quickedit-off.ps1        # Apaga QuickEdit en la consola del .bat (un clic no congela).
│   └── keep-awake.ps1           # Pide a Windows no suspender ni apagar la pantalla (lo lanza el server).
├── CLAUDE.md                  # Guía corta del proyecto para trabajar con Claude Code.
├── .env.example               # Plantilla de las claves (copiala a .env).
├── .gitignore                 # Evita subir node_modules, .env y data/.
└── package.json                # Dependencias y scripts del proyecto.
```

### Qué hace cada archivo

- **`server.js`**: levanta el servidor, sirve la web y expone las rutas de la
  API (análisis puntual + monitoreo). Arranca el cron al iniciar.
- **`src/apify.js`**: habla con la API de Apify. Para el análisis trae la
  publicación con el actor `apify/instagram-scraper` (endpoint
  **sincrónico** `run-sync-get-dataset-items`) y, desde la fase G, los
  comentarios con sus respuestas con `apify/instagram-comment-scraper`
  (`includeNestedComments`, flujo asincrónico, hasta 30 minutos). También
  expone `runActorSync` para que el adapter de Instagram
  (`src/platforms/instagram.js`) lo reuse, y marca los errores de clave,
  rate limit y cuota con `code` (ver `src/platforms/errors.js`). La clave
  va en el encabezado `Authorization: Bearer`, nunca en la dirección.
- **`src/analysisJob.js`**: el análisis de publicación de Instagram. Abre su
  fila en la tabla `analisis`, trae primero la publicación y, con el número
  de comentarios que informa Instagram, decide: si son más de 1.000, espera
  que la persona confirme el costo estimado (`src/analysisCost.js`) antes
  de traer los comentarios. Guarda la foto sin pedir nada más, llama al
  modelo, arma "Cuándo comentaron" y deja todo en la fila con el gasto. Lo
  arranca `POST /api/analyze` (`src/analysisRoutes.js`), que responde el id
  sin esperar.
- **`src/analyzeComments.js`**: muestra estable, tandas de 50 comentarios
  por llamada al modelo (tono, postura hacia la gestión, tema, si habla del
  posteo, si pide algo y reclamos; la primera tanda define los temas), el
  cruce con las figuras públicas y una síntesis que escribe la lectura, el
  hecho dominante y los pedidos con los números que ya contó el servidor.
- **`src/analysisMetrics.js`**: todo lo numérico del análisis, calculado al
  leer desde la fila guardada (tono, postura, temas, hecho dominante,
  comparación con la cuenta…). **`src/reportBuilder.js`** arma con eso el
  informe de 8 puntos y los CSV; **`src/figuras.js`** y
  `src/figurasRoutes.js`, la lista de figuras públicas.
- **`src/prompt.js`**: contiene la metodología completa de análisis (los
  "system prompts" de tanda y de síntesis). Separado para que sea fácil de
  ajustar.
- **`public/index.html` + `dashboard.html` + `instagram.html` + `css/` + `js/`**: la
  interfaz (login con magic link → dashboard → app Instagram con tabs), separada en
  estructura/estilo/comportamiento.

### Login (allowlist + magic link)

Solo entran emails de la allowlist. El archivo
`config/allowed-emails.txt` (no se versiona; copiá el `.example.txt`) se puede
editar a mano, un email por línea, con su rol: `email;rol` (`lector` u
`operador`; sin rol, `lector`). En producción (Railway) usá también
`ALLOWED_EMAILS` en las variables de entorno, con el mismo formato separado
por comas: un email entra si está en el archivo **o** en el env. Los cambios
al archivo aplican en el próximo pedido, sin reiniciar: un cambio de rol vale
ya, y sacar a alguien le corta la sesión (ver "Roles y sesión revocable" en
las decisiones técnicas).

Flujo: la persona pone su email → si está autorizado se manda un link (15 min,
un solo uso) → abre el mail, toca el link y, en la página que se abre, hace
clic en **Entrar**. La respuesta de la API es la misma aunque el email no
esté en la lista (no se enumeran los autorizados), y la pantalla tampoco dice
nada distinto: "Revisá tu correo", con "Mandar otro link" (espera 2 minutos
por dirección) y "Cambiar el correo"; con un correo de Gmail (u Outlook,
Yahoo, iCloud o Proton), también "Abrir Gmail" (o el que corresponda), que
abre ese webmail en otra pestaña. Antes de entrar no se ve ninguna
publicación: la parte de la izquierda muestra solo temas y cantidades de
`GET /api/public/resumen`.

Hace falta `APP_BASE_URL` (p. ej. `http://localhost:3000`); `SESSION_SECRET`
ya no se usa (la sesión vive en SQLite). El SMTP es el mismo de las alertas
(`SMTP_*`). Las rutas de `/api/auth/*` están en `src/auth/authRoutes.js`.

Qué pide sesión lo decide `src/auth/gate.js`, que corre antes que todo lo
demás: `/api/` (salvo las cuatro rutas de `/api/auth/` y `GET
/api/public/resumen`, cinco en total, escritas exactas) y cualquier página
`.html` que no sea la de login. En `/api/`, además, todo lo que no sea GET,
HEAD u OPTIONS exige el rol `operador` (salvo `/api/auth/*`) y tiene que
salir de una página de la app (`Sec-Fetch-Site` u `Origin`, también en
`/api/auth/*`). Una página sin sesión va al login con `?volver=`. Lo público se
reconoce por el camino exacto; lo protegido, por el camino **decodificado y en minúsculas, con las barras
unificadas**, porque Express no distingue mayúsculas en las rutas y el disco
de Windows tampoco: hasta octubre de 2026 el gate comparaba el camino tal
como llegaba y `/API/...` pasaba sin sesión hasta el handler. Test:
`test/authGate.test.js` (mayúsculas, doble barra, caracteres codificados).

### Monitoreo automático — archivos nuevos explicados

- **`config/monitoring.json`**: qué se monitorea, con una sección por red
  registrada en `src/platforms/` (`instagram`, `x`), cada una con sus
  `accounts` (usuarios de esa red a trackear), `keywords` (palabras clave o
  hashtags, estos últimos empezando con `#`) y, en Instagram, `searches`
  (búsquedas por palabra clave). Se puede editar a mano, o desde la propia
  web (solapa "Monitoreo en vivo" → agregar/quitar; cada solapa escribe su
  sección). Formato y semántica de cada campo en `config/README.md`. La
  relevancia de lo que traen esas fuentes se decide igual para todas las
  redes (ver `src/monitor.js` más abajo).

  **Qué busca publicaciones en Instagram** (desde septiembre 2026, una sola
  fuente) y qué queda como guía:
  1. **Búsquedas por palabra clave** (`searches`, actor apidojo; la "lupita"
     de la solapa): la búsqueda nativa de Instagram para ese término, una
     consulta por término y por ciclo. Es **lo único que trae publicaciones
     nuevas**. Lo que trae lo filtra el clasificador. Pocos términos,
     elegidos a mano. La búsqueda devuelve los posteos recortados (sin
     caption ni contadores): a los resultados nuevos se les pide el detalle
     en una sola consulta por ciclo antes de filtrarlos (ver "Detalle de los
     resultados de búsqueda").
  2. **Cuentas trackeadas** (`accounts`): NO se consultan en la detección
     (antes era una consulta de perfil por cuenta y por ciclo). Quedan como
     guía para el clasificador y como universo del benchmark. El adapter lo
     declara con `capabilities.detectAccounts: false`.
  3. **Palabras clave y hashtags** (`keywords`, con `#` o sin él): NO se
     buscan ni se recorren páginas de hashtag (`detectHashtags: false`). Una
     coincidencia literal con una de ellas viaja como pista al clasificador,
     que decide por el contenido (ver "Clasificación con contexto").

  El benchmark por cuenta consulta el perfil de las cuentas que aparecen en
  `detected_posts` (ver "Benchmark por perfiles en lotes"). El refresco de métricas pide cada
  publicación vencida por su URL al actor oficial (ver "Refresco de métricas
  por URL" más abajo).

  En X es distinto: cada cuenta es una búsqueda `from:handle` y cada keyword,
  con `#` o sin él, una búsqueda de Grok con costo por corrida; no hay lista
  `searches`. **X está en stand by** (su detección no funciona hoy): el
  ciclo automático corre solo las plataformas de `MONITOR_PLATFORMS`
  (default `instagram`; `instagram,x` la vuelve a sumar). Su código sigue
  ahí y "Actualizar ahora" en la solapa X la corre igual.

- **`src/db.js`** — ¿qué es SQLite y por qué lo usamos así?: SQLite es una
  base de datos que vive en **un solo archivo** (`data/monitoring.db`), sin
  necesidad de instalar ni correr ningún servidor de base de datos aparte
  (a diferencia de Postgres/MySQL). Para este volumen (unos pocos posteos
  nuevos por corrida) es más que suficiente. En vez de la librería
  `better-sqlite3` usamos el módulo **`node:sqlite`**, que viene incluido en
  Node desde la versión 22.5 — esto evita tener que compilar código nativo
  (que en Windows requiere Visual Studio Build Tools, algo que esta PC no
  tenía instalado). Acá vive la tabla `detected_posts`, que guarda cada
  posteo relevante ya visto para no volver a notificarlo dos veces. La cruz
  de cada fila **ignora** el posteo (la fila queda con `ignored = 1`): deja
  de verse en la tabla, pero sigue bloqueando una re-detección de la misma
  URL.

- **`src/monitor.js`**: el orquestador del monitoreo, agnóstico de red. Por
  cada plataforma registrada en `src/platforms/` lee su sección de
  `config/monitoring.json` y le pide a su adapter los posteos recientes de
  las fuentes que ese adapter declara consultar (`capabilities`): en
  Instagram solo las búsquedas por palabra clave (`searches`); en X cada
  cuenta trackeada, cada hashtag y cada keyword. Compara todo contra `src/db.js` para
  no volver a evaluar ni guardar algo que ya se vio. Antes de guardar una
  cuenta o hashtag nuevo (al agregarlo desde la interfaz) el adapter valida
  lo que puede: Instagram consulta a Apify que exista (el actor no tira un
  error HTTP, devuelve un item con `"error": "not_found"` o `"no_items"`);
  X solo chequea el formato del handle, porque un modelo no puede afirmar
  que una cuenta no existe.

  **Cómo decide si un posteo es relevante** (en `evaluateRelevance`, igual
  para todas las redes):
  1. Si llegó por una **búsqueda por término** (hoy solo X: sus keywords y
     también sus hashtags, porque en X un hashtag es una búsqueda más, no una
     página de descubrimiento como en Instagram) → relevante directo: la
     búsqueda ya lo encontró para ese término, descartarlo después sería
     perder lo que la búsqueda validó. Solo se le ponen título y sentimiento.
  2. Todo lo demás (cuenta trackeada, hashtag, búsqueda de Instagram) lo
     decide **Claude** en una sola llamada (`clasificarPosteo` en
     `src/classifier.js`, con el mismo modelo que el análisis): ¿habla de
     Jorge Macri o de la gestión de CABA? Si el caption/hashtags contienen
     una palabra clave configurada, eso NO lo da por relevante: viaja como
     **pista de contexto** ("el texto contiene el término X de nuestra lista
     de seguimiento"), junto con la cuenta trackeada (señal débil), el
     hashtag o la búsqueda, y el modelo decide. Así se detectan menciones
     indirectas (una política de vivienda que no lo nombra) y se frenan las
     colisiones geográficas: "Jefe de Gobierno" es también el título del
     titular de la Ciudad de México, y "gobierno de la ciudad" o PDLC son
     ambiguos entre ciudades; el prompt lo dice explícitamente (ver
     "Clasificación con contexto" en las decisiones técnicas). El modelo
     devuelve además un `motivo` corto que queda en `matched_reason`.
     Un posteo sin caption (nada que evaluar) solo se acepta si viene de una
     cuenta trackeada — de un hashtag o una búsqueda se descarta, porque no
     hay ninguna señal de que se relacione con el tema. Desde noviembre
     2026, si el detalle confirma que no tiene texto pero sí portada, el
     modelo lo clasifica mirando la imagen (ver "Foto de respaldo, «porteño»
     de otro país y cuentas excluidas").
     **Detalle de los resultados de búsqueda**: la búsqueda por palabra clave
     de apidojo devuelve objetos recortados, con `caption`, likes y
     comentarios en null aunque el posteo los tenga (verificado con el mismo
     reel pedido por URL). Antes de evaluar relevancia,
     `enrichSearchResults` junta los resultados de búsqueda sin texto que
     son NUEVOS (no están en `detected_posts` ni en la tabla `search_seen`)
     y pide su detalle en **un solo run por ciclo** de
     `apify/instagram-scraper` con todas las URLs (`fetchPostDetails`, fase
     `busqueda`), porque cobra por resultado (0,0023 por posteo en Starter)
     contra 0,005 de la consulta de posteo suelto de apidojo. El caption,
     los hashtags y los contadores del detalle se vuelcan sobre el mismo
     posteo, que sigue siendo de la búsqueda (`Búsqueda: <término>`), y
     recién ahí corre el filtro de siempre. `SEARCH_ENRICH_LIMIT` (default
     100, `0` lo apaga) es el tope por ciclo: van los más nuevos y el resto
     entra en el ciclo siguiente solo si la búsqueda lo vuelve a traer (por
     eso el tope es holgado: solo cuesta si hay volumen). Cada posteo se
     paga una sola vez:
     `search_seen` anota lo consultado con su resultado (`guardado`,
     `descartado`, `sin_caption`, `sin_detalle`) y un descartado no se vuelve
     a consultar ni a evaluar; la tabla se purga a los 100 días. Si el run de
     detalle falla entero no se anota nada y se reintenta en el próximo
     ciclo. Desde noviembre 2026 la tabla anota también lo que decidió el
     modelo (fecha de publicación, motivo, costo de la clasificación,
     corrida y todos los términos que lo trajeron): un posteo ya evaluado no
     se vuelve a clasificar aunque otra búsqueda, o una ventana que se pisa
     con la anterior, lo vuelva a traer.
     La búsqueda por palabra clave de Instagram (`searches`) NO entra por el
     camino 1: Instagram asocia al término mucho contenido ajeno, así que sus
     resultados pasan por el 2 y el 3 como los de un hashtag, con el motivo
     `Búsqueda: <término>`. Si el mismo posteo llega por una cuenta trackeada
     y por una búsqueda en el mismo ciclo, queda como de la cuenta trackeada.

- **`src/platforms/`**: un adapter por red, con el contrato documentado en
  `index.js` (`id`, `label`, `capabilities`, `isConfigured`, `scrapeAccount`,
  `scrapeHashtag`, `scrapeKeyword` opcional, `normalizePost`, `metrics`,
  errores con `code`). Sumar una red es escribir su adapter y registrarlo.
  - **`instagram.js`**: fachada sobre dos proveedores con la misma interfaz,
    elegidos por `IG_ACTOR` (`src/platforms/igActor.js`): `instagramApidojo.js`
    (default, actor `apidojo/instagram-scraper-api`: cobra por consulta, trae
    los seguidores en cada posteo de perfil y busca por palabra clave con
    `scrapeSearch`) e `instagramApify.js` (actor `apify/instagram-scraper`, el
    de siempre: cobra por resultado, seguidores por consulta aparte, sin
    búsqueda). Tiene todas las capabilities: benchmark por cuenta, seguidores
    y refresco de métricas. Ver "Septiembre 2026: cambio de actor de
    monitoreo" en las decisiones técnicas.
  - **`x.js`**: trae con **Grok** (búsqueda en X vía OpenRouter o xAI):
    `from:handle` por cuenta, `#hashtag` y el texto literal de cada keyword;
    hashtags y keywords son búsquedas por término, así que lo que traen es
    relevante directo (ver arriba). Tope `X_MONITOR_RESULTS_LIMIT` (default
    30, máximo 50) por fuente. No usa Apify. Grok **solo extrae**: título y
    sentimiento van por el mismo `src/classifier.js` que Instagram (y por lo
    tanto por `LLM_PROVIDER`). Métricas propias: respuestas (en el lugar de
    comentarios), RTs y vistas. Sin seguidores ni refresco de métricas por
    ahora.

  El cron recorre todas las redes; "Actualizar ahora" en una solapa corre
  solo esa red, y el benchmark y el refresco de métricas corren solo para las
  redes cuyo adapter declara esa capability (hoy Instagram).

  Si una red falla entera —clave inválida, rate limit o cuota agotada, que
  los adapters marcan con `code` (ver `src/platforms/errors.js`)— "Actualizar
  ahora" en esa solapa muestra ese error en vez de un "0 nuevos" engañoso;
  lo que las otras fuentes sí trajeron queda guardado igual y el mensaje lo
  aclara. En el cron la red se anota como incompleta y se sigue con las
  demás. Un fallo puntual de una sola fuente (cuenta privada, etc.) solo se
  loguea, como siempre.

  **Pendiente — benchmark de X.** El adapter de X declara
  `capabilities.benchmark: false`: la tabla de X muestra sus métricas pero
  sin la referencia "alto/normal/bajo" contra la mediana de la cuenta. Los
  datos están (likes, respuestas, RTs y vistas por posteo, y `account_stats`
  acepta filas de X sin tipo de posteo); falta decidir la fuente de la
  mediana (una búsqueda de Grok por cuenta) y sumar medianas de RTs/vistas.
  Cuando se haga, alcanza con activar la capability en `src/platforms/x.js`.

- **`src/accountStats.js`**: el **benchmark por cuenta** (solo en redes cuyo
  adapter declara `capabilities.benchmark`, hoy Instagram): la mediana de
  likes y comentarios de los últimos 3 meses de ESA cuenta, por tipo de
  posteo más una global de fallback, contra la que cada posteo de la tabla
  se clasifica como alto/normal/bajo. Se guarda en `account_stats`. Una
  mediana de 0 (cuentas chicas que casi no reciben likes ni comentarios) es
  una referencia válida: 0 es lo normal. "Sin referencia" queda solo cuando
  falta la mediana (likes ocultos) o la cuenta tiene menos de 5 posteos
  recientes.

  **Alcance: la regla del colchón** (`src/reachRule.js`, octubre 2026; SDD
  en `openspec/changes/alcance-colchon/`). Likes y comentarios se miran por
  separado, cada uno contra la mediana de su cuenta, y ninguno pesa más que
  el otro:

  ```
  razón = (valor + colchón) / (mediana de la cuenta + colchón)
  ```

  | | Colchón | Piso | Alto | Medio | Bajo |
  |---|---|---|---|---|---|
  | Likes | 2000 | 1000 | razón ≥ 1,5 y valor ≥ piso | razón ≥ 1,1 | el resto |
  | Comentarios | 300 | 150 | razón ≥ 1,5 y valor ≥ piso | razón ≥ 1,1 | el resto |

  Antes la razón era valor / mediana, con cortes en 1,5 y 0,5: contra una
  mediana de 2 likes, 100 likes eran 50 veces lo habitual y 202 de 473
  posteos salían "alto". Con el colchón, una cuenta con mediana 0 llega a
  medio con 200 likes o 30 comentarios y a alto con 1000 likes o 150
  comentarios, y una cuenta grande se mide casi igual que antes. "Bajo"
  cambió de significado: ya no es "le fue mal", es "no se despega de lo
  normal de su cuenta" (la mayoría de los posteos). El piso es el mínimo
  absoluto para ser alto: con estos colchones no llega a actuar, y empieza
  a contar si el colchón se achica o el piso se sube. La etiqueta del
  posteo combina las dos métricas como siempre (alto si alguna da alto,
  bajo solo si las dos dan bajo) y "Se despegaron" muestra los alto, los de
  mayor razón primero (`benchmark.top` trae la métrica que decide y su
  nivel). Con los posteos del 9/10/2026: 41 alto, 42 medio, 378 bajo y 12
  sin referencia.

  Los seis números van en el `.env` (`REACH_LIKES_CUSHION`,
  `REACH_LIKES_FLOOR`, `REACH_COMMENTS_CUSHION`, `REACH_COMMENTS_FLOOR`,
  `REACH_HIGH_RATIO`, `REACH_MID_RATIO`), con esos valores por defecto:
  se calibra sin tocar código y sin recalcular nada (el alcance se calcula
  cada vez que se muestran los posteos; las medianas guardadas no cambian).
  Colchones y pisos son enteros sin separador de miles (`2000`, no `2.000`,
  que se leería como 2); un valor mal escrito no deja arrancar la app, y al
  levantar una línea muestra los números en uso.

  **Cuándo se calcula.** Una cuenta se (re)calcula SOLO cuando aparece con
  un posteo nuevo en el monitoreo (`detected_posts`) y, además, nunca se
  calculó o ese posteo se detectó `BENCHMARK_RECALC_DAYS` (default 30; era
  90 y seguidores y mediana quedaban tres meses viejos) o más días después
  del último cálculo. Vale igual para trackeadas y para
  cuentas llegadas por hashtag: scrapear una trackeada sin guardar ningún
  posteo relevante no dispara nada; agregar una cuenta trackeada tampoco
  (queda sin referencia hasta su primera publicación relevante, y ahí se
  calcula en ese mismo ciclo); una cuenta que no vuelve a aparecer conserva
  su mediana sin volver a pagarla. La condición sale de la base (fecha de
  detección del posteo contra fecha del último cálculo), no de estado en
  memoria. El benchmark corre después de guardar los posteos del ciclo, así
  el posteo de una cuenta nueva ya sale con referencia en la tabla.

  Tope `MAX_ACCOUNTS_PER_CYCLE` (default 50; era 10 y con la detección por
  búsquedas, donde casi cada posteo es de una cuenta distinta, la cola no se
  vaciaba nunca) por ciclo: si aparecen muchas cuentas pendientes de golpe,
  las que quedan afuera siguen pendientes y salen en los ciclos siguientes,
  en orden de llegada. Un intento que no
  trae 5 posteos recientes (cuenta privada, publica poco, la fuente
  devolvió vacío) no borra la referencia anterior: la conserva y solo
  anota la fecha, para no reintentar en cada ciclo. La misma pasada trae
  los seguidores de la cuenta y actualiza métricas de sus posteos ya
  guardados, así que `BENCHMARK_RECALC_DAYS` es también la cadencia máxima
  de seguidores; una cuenta que no reaparece no los actualiza.

  Carga manual o recálculo forzado, sin este criterio:
  `node scripts/recalc-account-stats.js <cuenta>`, `--todas` o
  `--pendientes` (ver el encabezado del script).

- **`src/classifier.js`**: acá vive el llamado al LLM del monitoreo, una
  sola función, `clasificarPosteo`: en una llamada con schema (structured
  outputs) devuelve `relevant`, `title`, `sentiment`, `tema` y `motivo`, con
  el mismo modelo que el análisis de publicación (Sonnet; ya no hay un modelo
  clasificador aparte). El `tema` es una categoría del mapa de reclamos
  (ver "Clasificación con contexto"). Todo a partir del caption, no de los
  comentarios de la gente (eso sigue siendo un análisis aparte, manual, en
  "Análisis de publicación"). Si el clasificador falla, el posteo no se descarta: se
  guarda marcado como "sin clasificar" para revisarlo a mano (ver "Cuando
  falla el clasificador del monitoreo", más abajo).

- **`src/scheduler.js`** — ¿qué es un "cron" y por qué `node-cron`?: un cron
  es simplemente "una tarea que se repite sola cada tanto tiempo", sin que
  nadie tenga que apretar un botón. Usamos la librería **node-cron** porque
  es chica, no necesita base de datos propia ni configuración compleja: solo
  le decís un horario (acá, `0 8,12,16,20 * * *` = a las 8, 12, 16 y 20 h,
  hora local; configurable con `MONITOR_CRON`) y una función para
  correr. Vive dentro del mismo proceso de `server.js`. Qué plataformas
  corre lo decide `MONITOR_PLATFORMS` (default `instagram`: X quedó en
  stand by y fuera del ciclo automático; `instagram,x` la suma de nuevo).
  En el cron un error de plataforma nunca corta el ciclo, aunque quede una
  sola: se anota y siguen benchmark y refresco.

  > ⚠️ **Esto SOLO funciona mientras el servidor esté corriendo sin cortes.**
  > Hoy la app corre con `npm start` en esta PC — si cerrás la terminal o la
  > PC se suspende, esa corrida del monitoreo se saltea en silencio. Para
  > dejarla sola varios días, usá `scripts\iniciar-con-reinicio.bat` y
  > apagá la suspensión (ver "Dejarla corriendo sola varios días" en
  > Instalación y uso). El día que se despliegue a un hosting siempre
  > encendido (Render, Railway, un VPS, etc.), no hace falta cambiar nada
  > de este código.
  >
  > **¿Por qué no usar los "Schedules" de Apify en vez de esto?** Apify puede
  > disparar el actor en su propia nube aunque tu PC esté apagada, pero el
  > resultado solo te lo puede avisar vía un **webhook HTTPS público** —
  > `localhost` no puede recibir eso. Es decir, en la práctica igual
  > necesitarías un servidor accesible desde internet, así que no evita el
  > problema del hosting, solo lo movería. El costo de scraping (por
  > resultado) es el mismo en ambos casos.

- **`src/mailer.js`**: manda el email con **Nodemailer + Gmail SMTP**
  (recomendado para arrancar: gratis, confiable, solo requiere generar una
  ["contraseña de aplicación"](https://myaccount.google.com/apppasswords) en
  tu cuenta de Google — la contraseña normal no funciona para SMTP). Límite
  ~500 emails/día, de sobra para este uso.

- **`src/notifiers/whatsapp.js`** y **`src/notify.js`**: `notify.js` orquesta
  el envío (hoy: email, mañana: también WhatsApp); `whatsapp.js` es un
  placeholder sin implementar todavía, a la espera de definir el proveedor
  (WhatsApp Business API, Twilio, etc.).

### 💸 Costo en Apify del monitoreo

El monitoreo de Instagram corre con el actor que elija `IG_ACTOR`
(`apidojo/instagram-scraper-api` por defecto; `apify/instagram-scraper` con
`IG_ACTOR=apify`). Cobran distinto:

- **apify/instagram-scraper** cobra **por resultado devuelto** (item del
  dataset, incluidos los items de error `no_items` / `not_found`): entre
  US$ 1,90 y 2,70 por cada 1.000 según el plan (`APIFY_RATE_*`).
- **apidojo/instagram-scraper-api** cobra **por consulta**, con posteos
  incluidos, más US$ 0,0005 por cada posteo de más (`APIDOJO_*` en el
  `.env`): perfil 0,005 con 10 incluidos, hashtag 0,015 con 30, posteo
  suelto 0,005. La búsqueda por palabra clave, 0,015 más 0,0005 por cada
  resultado desde el primero: no incluye ninguno (medido en noviembre 2026
  sobre 388 búsquedas conciliadas; con los 20 "incluidos" de la pestaña de
  precios el estimado daba 6 % menos que lo cobrado). Uso de plataforma
  incluido.

Con los topes por defecto (`MONITOR_ACCOUNT_LIMIT=10`,
`MONITOR_HASHTAG_LIMIT=30`, `SEARCH_RESULTS_LIMIT=100`,
`BENCHMARK_POST_LIMIT=15`), una llamada por fuente y el oficial en plan
Starter (2,30 por 1.000):

| Operación | apify/instagram-scraper | apidojo/instagram-scraper-api |
|---|---|---|
| Cuenta trackeada por ciclo, con posteos nuevos | hasta 0,0345 (15 res.) | 0,005 (10 incl.) |
| Cuenta trackeada por ciclo, sin novedades | 0,0023 (1 item de error) | 0,005 |
| Hashtag por ciclo | 0,0345 | 0,015 (30 incl.) |
| Búsqueda por palabra clave: 0,015 + 0,0005 por resultado (con 13 resultados, 0,0215; con 100, 0,065; con el tope máximo de 2.000, 1,015) | no existe | 0,065 con 100 resultados |
| Detalle de un resultado de búsqueda nuevo (una sola vez por posteo) | 0,0023, siempre con este actor | — (0,005 si se pidiera acá) |
| Benchmark de una cuenta (`BENCHMARK_MODE=details`, default: 12 publicaciones + seguidores) | 0,0023, siempre con este actor | — |
| Benchmark de una cuenta (`BENCHMARK_MODE=posteos`: 15 posteos + seguidores) | 0,0368 (+1 consulta de perfil) | 0,0075 |
| Refresco de métricas, por publicación (`REFRESH_MODE=url`, default) | 0,0023 por posteo vencido, siempre con este actor | — |
| Refresco de métricas de una cuenta (15 posteos, `REFRESH_MODE=perfil`) | 0,0345 | 0,0075 |
| Validar una cuenta / un hashtag al agregarlos | 0,0023 / 0,0023 | 0,005 / 0,015 |

Desde septiembre 2026 la detección de Instagram son **solo las búsquedas**
(cuentas y hashtags no se consultan): con 8 términos, 8 × 0,015 = 0,12 por
ciclo más 0,0005 por cada resultado (la corrida #57 del piloto, del
16/11/2026: 105 resultados entre las 8, 0,17). El tope de cada búsqueda ya
no es fijo (ver "Detección por fuente", más abajo): con una ventana de
varios días una sola búsqueda puede traer cientos de resultados (500 son
0,265), y si llena su tope se hace una segunda consulta, con un techo de
`SEARCH_EXTRA_MAX_USD_PER_CYCLE` (2,00) por ciclo para esas segundas
consultas. A eso se suma el detalle de los resultados nuevos, como
mucho `SEARCH_ENRICH_LIMIT` × 0,0023 por ciclo (0,23 con el default de 100)
y en régimen mucho menos (unos 6 posteos nuevos por ciclo en septiembre
2026): solo se paga por posteos que la búsqueda trae por primera vez. La búsqueda por palabra clave solo existe en apidojo. El
benchmark paga 0,0023 por cuenta y el refresco paga 0,0023 por
publicación vencida (ver abajo). Para
bajar el costo: menos búsquedas, topes más chicos, o espaciar el cron
(`MONITOR_CRON`).

El benchmark por cuenta (`src/accountStats.js`) solo gasta cuando una cuenta
aparece con un posteo nuevo y nunca se calculó o pasaron
`BENCHMARK_RECALC_DAYS` desde el último cálculo, como mucho
`MAX_ACCOUNTS_PER_CYCLE` cuentas por ciclo. Los seguidores vienen en esa
misma consulta (en modo `posteos` con el actor oficial, en una aparte). Una
cuenta que no vuelve a aparecer no cuesta nada. Con 50 cuentas por ciclo, un
techo de 0,115 (0,375 en modo `posteos`).

El refresco de métricas (`src/metricsRefresh.js`, `REFRESH_MODE=url`) paga
0,0023 por publicación vencida, en un run por ciclo (lotes de hasta 100
URLs) y como mucho `REFRESH_MAX_POSTS` (150) por ciclo: techo 0,345. Con
las corridas reales #17 a #32 (28/09 al 2/10/2026, 659 posteos a refrescar):
3,27 usd por perfil contra 1,52 por URL como techo (0,85 contra 0,39 por
día), y por URL se actualiza el 100 % de lo pedido. En régimen: un ciclo
solo caliente pide 11 a 47 posteos (0,03 a 0,11), el pase tibio diario 60 a
125 (0,14 a 0,29) y el pase frío semanal 242 a 339 (0,56 a 0,78, repartido
en 2 o 3 ciclos). Ver "Refresco de métricas por URL".

#### Medir lo que se gasta de verdad

Lo de arriba es la estimación; la app además **registra cada llamada a
Apify** (`src/apifyCost.js`, todas pasan por `runActorSync`):

- `apify_calls`: una fila por llamada, con la fase, el ciclo (`run_id`), el
  `actor`, el tipo de consulta (`query_type`: `user`, `hashtag`, `search`,
  `post`, `details`), qué se pidió (`target`), cuántos items devolvió Apify,
  si salió bien, el error si no (`QUOTA_EXCEEDED` cuando fue la cuota), la
  duración, el `usd` estimado y, para el actor apidojo, `usd_real` (lo que
  Apify cobró por ese run, `usageTotalUsd`) y `apify_run_id`.
- `monitoring_runs`: una fila por ciclo (cron o "Actualizar ahora"), con
  posteos nuevos, llamadas, resultados, usd y si alguna llamada cortó por
  cuota. Al cerrar cada ciclo el server imprime
  `[costo] ciclo #N: X llamadas, Y resultados ≈ US$ Z (monitoreo A · busqueda B · benchmark C · refresco D)`,
  con el total ESTIMADO en dólares (el real se concilia después, ver abajo)
  y el desglose en resultados por fase.

Las fases son `monitoreo`, `busqueda`, `benchmark` y `refresco` dentro del
ciclo (`src/scheduler.js` y `src/monitor.js` las marcan con
`src/usageContext.js`), y fuera de él `validacion` (agregar cuenta o
hashtag), `recalc-script` (`scripts/recalc-account-stats.js`) y `analisis`
(análisis de una publicación). Una llamada sin fase conocida queda como
`desconocida`.

**Costo real.** El endpoint sincrónico de Apify no devuelve el id del run,
y lo que Apify cobró de verdad solo se lee del objeto del run. Por eso las
llamadas al actor apidojo van por el flujo asincrónico (arrancar el run,
esperar y bajar sus items: dos o tres requests en vez de una, sin costo
extra) y la fila guarda el `apify_run_id`. El cobro NO está asentado cuando
el run termina: en el primer ciclo real, leído en ese momento, 10 de 29
llamadas daban 0 y a las demás les faltaban los posteos extra; minutos
después el total era 0,1945 usd y no 0,125. Por eso `usd_real` se
**concilia después**: al cerrar cada ciclo el scheduler relee los runs de
las llamadas de más de 10 minutos (`apifyCost.reconcileRealCosts`, lecturas
gratis de la API, no son runs), guarda `usageTotalUsd` y corrige el usd del
ciclo en `monitoring_runs`. `node scripts/costo-apify.js --conciliar` hace
lo mismo a mano. `APIFY_REAL_COST=0` lo apaga (vuelve al endpoint
sincrónico, sin run id). El actor oficial sigue con el sincrónico y sus
filas no tienen `usd_real`. Dato del ciclo real: la consulta de perfil
cobró posteos extra recién a partir del 13 (15 posteos = 0,0065), y la
búsqueda se cobra como consulta de hashtag (`tag-query`).

Tarifas en el `.env`: `APIFY_RATE_FREE` (2.70), `APIFY_RATE_STARTER`
(2.30), `APIFY_RATE_SCALE` (1.90) y `APIFY_PLAN` (default `starter`) para el
oficial; `APIDOJO_RATE_USER` (0.005), `APIDOJO_RATE_HASHTAG` (0.015),
`APIDOJO_RATE_SEARCH` (0.015), `APIDOJO_RATE_POST` (0.005),
`APIDOJO_RATE_ITEM` (0.0005) y `APIDOJO_INCLUDED_USER` (10), `_HASHTAG`
(30), `_SEARCH` (0: la búsqueda no incluye posteos) para apidojo. El
reporte recalcula las filas del oficial desde los resultados con las tres
tarifas a la vez (cambiar de plan no invalida el histórico) y para apidojo
usa `usd_real` cuando existe:

```bash
npm run costo
```

```bash
node scripts/costo-apify.js --dias 90
```

Muestra hoy, últimos 7 días y últimos N días (30 por defecto) con llamadas,
resultados y usd, desglosado por actor (las tres columnas por plan solo
aplican al oficial; apidojo muestra estimado y real) y por fase, más la
proyección mensual (promedio diario de los últimos 7 días × 30).
`GET /api/monitoring/costs?days=30` devuelve lo mismo en JSON. Nada de esto
llama a Apify.

Desde noviembre 2026, `--conciliar` lista además lo que quedó sin cerrar:
las búsquedas que siguen esperando en Apify (se levantan solas en la
próxima corrida) y las corridas del actor que están en Apify y la app no
registró. Y hay una opción para asentar el costo de corridas que la app
cortó sin registrar (antes de noviembre 2026, un corte por tiempo dejaba la
llamada fallida, con costo 0 y sin run, aunque la corrida terminara y se
cobrara):

```bash
node scripts/costo-apify.js --asentar corridas.json
```

```bash
node scripts/costo-apify.js --asentar corridas.json --si
```

El archivo es una lista de `{ "ciclo", "objetivo", "apifyRunId", "usd" }`
(el número de corrida, el término de la búsqueda o el usuario del perfil, el
id del run en Apify y lo que cobró). Sin `--si` solo informa lo que haría;
con `--si` anota el run y el costo en la llamada fallida de ese ciclo y
corrige el total de la corrida. No crea filas ni importa publicaciones, y
pasarlo dos veces no cambia nada.

#### Gasto corrida por corrida: `npm run gastos`

Para seguir la prueba piloto día a día, `scripts/gastos.js` muestra en la
consola, con la app andando:

```bash
npm run gastos
```

```bash
node scripts/gastos.js --desde "2026-09-25 08:00"
```

Cinco tablas, ninguna de más de 80 columnas para que no se corten:

1. **Por corrida**: número, inicio y fin en hora de Argentina, duración,
   llamadas a Apify, resultados, USD estimado y USD real. `#N*` es una
   corrida manual ("Actualizar ahora"), `#N!` una en la que alguna llamada
   cortó por cuota y `#N~` una incompleta (alguna búsqueda falló, quedó en
   Apify o llenó su tope); una corrida sin cierre figura "en curso" (si es la
   última y empezó hace menos de 3 horas) o "sin cierre".
2. **Por corrida y fase**: búsqueda (las consultas por término), detalle
   (el detalle de los resultados nuevos vía `apify/instagram-scraper`),
   benchmark, refresco y otras (con la fase real entre paréntesis:
   `monitoreo` de las corridas viejas, `validacion`, `recalc-script`,
   `analisis`), con llamadas, resultados y USD.
3. **Por término de búsqueda**, su rendimiento en el período: consultas y
   resultados (de Apify), cuántos eran nuevos, cuántos trajo solo ese
   término ("únicos"), cuántos se guardaron, cuántos descartó el
   clasificador y cuántos quedaron sin evaluar (sin texto), con lo que
   costó en Apify y en el modelo (el de un posteo que trajeron varios
   términos se reparte). Sirve para decidir si un término vale lo que
   cuesta. Con una base anterior a noviembre 2026 avisa que faltan datos.
4. **Total del período** en Apify, con el desglose por fase.
5. **Modelo**, desde noviembre 2026 (tabla `llm_calls`): por corrida y por
   uso (clasificación, backfill, reclasificación, tandas y síntesis del
   análisis, texto), las llamadas, los tokens de entrada, qué parte de ellos
   se leyó de caché, los de salida y lo que costó. Las fallidas cuentan: se
   cobran igual. Con una base sin la tabla lo dice y no tira.

`--desde "AAAA-MM-DD HH:MM"` (hora de Argentina; también vale solo la
fecha) fija el inicio del período, que termina ahora; sin la opción son las
últimas 24 horas. Las corridas son las iniciadas en el período, con todas
sus llamadas; los términos y el total son las llamadas con fecha en el
período, así que el total puede sumar llamadas "fuera de corridas"
(validación, `recalc-script`, análisis) o "de corridas iniciadas antes del
período": se informan aparte. `USD est.` es la columna `usd`; `USD real`
es `usd_real` para apidojo y, para el oficial (que cobra por resultado y no
tiene run por llamada), el estimado; un `*` avisa que a esa fila le faltan
llamadas por conciliar. Abre `data/monitoring.db` en solo lectura: nunca
escribe ni llama a Apify.

#### Consultas SQL listas sobre `apify_calls`

Cada llamada a Apify queda en `data/monitoring.db`, tabla `apify_calls`, con
lo que hace falta para auditar el gasto: `at` (UTC), `run_id` (ciclo),
`phase` (fase), `query_type` (`search` = búsqueda de la lupita, `details` =
detalle de resultados de búsqueda, `user` = perfil de una cuenta, `hashtag`,
`post`), `target` (el término de la búsqueda, o el usuario/URL consultado),
`items` (resultados que devolvió), `usd` (estimado), `usd_real` (lo que Apify
cobró, apidojo, conciliado minutos después), `ok` y `error`. Las fases del
ciclo: **`busqueda` = detección** (la lupita y el detalle de sus resultados;
desde septiembre 2026 Instagram no detecta por otra vía, así que `monitoreo`
solo aparece en filas viejas), **`benchmark`**, **`refresco`** (refresco de
métricas); fuera del ciclo, `validacion`, `recalc-script` y `analisis`.
Abrí la base con cualquier cliente SQLite (DB Browser for SQLite, o
`sqlite3 data/monitoring.db`) con la app apagada o en modo solo lectura.
`at` está en UTC: `datetime(at, '-3 hours')` la pasa a hora argentina.

Gasto por fase y por día (real cuando existe, si no el estimado):

```sql
SELECT substr(datetime(at, '-3 hours'), 1, 10) AS dia,
       phase AS fase,
       COUNT(*) AS llamadas,
       SUM(items) AS resultados,
       ROUND(SUM(COALESCE(usd_real, usd)), 4) AS usd
FROM apify_calls
GROUP BY dia, fase
ORDER BY dia DESC, fase;
```

Resultados y gasto por término de búsqueda (cuántos trajo cada uno, por ejemplo "blackri"):

```sql
SELECT target AS termino,
       COUNT(*) AS consultas,
       SUM(items) AS resultados,
       ROUND(AVG(items), 1) AS promedio_por_consulta,
       ROUND(SUM(COALESCE(usd_real, usd)), 4) AS usd
FROM apify_calls
WHERE query_type = 'search'
GROUP BY target
ORDER BY resultados DESC;
```

Un término, día por día:

```sql
SELECT substr(datetime(at, '-3 hours'), 1, 10) AS dia,
       COUNT(*) AS consultas,
       SUM(items) AS resultados,
       ROUND(SUM(COALESCE(usd_real, usd)), 4) AS usd
FROM apify_calls
WHERE query_type = 'search' AND target = 'blackri'
GROUP BY dia
ORDER BY dia DESC;
```

Gasto por ciclo (una fila por corrida, con lo que trajo):

```sql
SELECT id AS ciclo, datetime(started_at, '-3 hours') AS inicio, trigger,
       new_posts AS nuevos, calls AS llamadas, results AS resultados,
       ROUND(usd, 4) AS usd
FROM monitoring_runs
ORDER BY id DESC
LIMIT 30;
```

---

## ⚙️ Instalación y uso (paso a paso)

### 1. Instalar Node.js

Necesitás **Node.js 22.5 o superior** (trae `fetch` y el módulo `node:sqlite`
incorporados, usado por el monitoreo). Verificá con:

```powershell
node --version
```

### 2. Instalar las dependencias

Parada en la carpeta del proyecto:

```powershell
npm install
```

Entre las dependencias está `sharp`, la librería que achica las fotos de los
posteos: baja un binario ya compilado para Windows, sin instalar nada más.

### 3. Configurar las claves

Copiá `.env.example` a `.env` y completá tus claves:

```powershell
Copy-Item .env.example .env
```

Abrí `.env` y pegá:

- `APIFY_API_TOKEN` → https://console.apify.com/account/integrations
- **Anthropic (default):** `LLM_PROVIDER=anthropic`, `ANTHROPIC_API_KEY` → https://console.anthropic.com/settings/keys
- **OpenRouter:** `LLM_PROVIDER=openrouter`, `OPENROUTER_API_KEY` → https://openrouter.ai/settings/keys
  (los modelos ya vienen con default equivalente al de Anthropic, no hace falta setearlos).
  La misma clave sirve para **traer posteos e hilos de X con Grok** (`OPENROUTER_X_MODEL`,
  default `x-ai/grok-4.3`). Instagram no usa ese modelo. La clasificación del
  monitoreo (título y sentimiento) va por `LLM_PROVIDER` para todas las redes,
  así que monitorear X necesita, además de la clave de Grok, el proveedor de
  `LLM_PROVIDER` configurado.
- `XAI_API_KEY` → opcional; solo si no usás OpenRouter y querés pegarle directo a https://console.x.ai/
- `SMTP_USER` / `SMTP_PASS` → tu Gmail y una
  ["contraseña de aplicación"](https://myaccount.google.com/apppasswords)
  (alertas del monitoreo y magic link de login)
- `ALERT_EMAIL_TO` → a quién avisar cuando aparezca un posteo relevante
- `APP_BASE_URL` → **exactamente** la dirección pública de la app, la que
  se escribe en el navegador, con su esquema (en Railway, `https://…`) y sin
  barra final. El link del mail se arma con esto (no con el header Host);
  con `https://` la cookie va `secure`, la app confía en el proxy y manda
  HSTS; y es contra lo que el gate compara el `Origin` de un login o de una
  escritura cuando el navegador no manda `Sec-Fetch-Site` y el proxy cambió
  el Host. Mal escrita (otro dominio, `http://` en vez de `https://`), el
  link del mail lleva a otro lado y, en esos navegadores, nadie puede
  iniciar sesión (403 "Pedido rechazado: no salió de esta app.").
- `ALLOWED_EMAILS` → opcional; emails extra separados por coma, con el mismo
  formato que el archivo (`ana@x.gob.ar;operador,juan@x.gob.ar`)
- `SESSION_IDLE_MIN` → opcional; minutos sin actividad que cortan la sesión
  (30). Las consultas automáticas de la pantalla no cuentan como actividad.
- `SESSION_MAX_HOURS` → opcional; horas desde el login que la cortan aunque
  haya actividad (8)
- `BACKFILL_MAX` → opcional; posteos que clasifica como mucho una invocación
  del backfill (200)
- `SESSION_SECRET` **ya no se usa**: si está en tu `.env`, borralo.

La allowlist (`config/allowed-emails.txt`, copiada de
`config/allowed-emails.example.txt`) lleva un correo por línea con su rol:

```
ana@buenosaires.gob.ar;operador
juan@buenosaires.gob.ar
```

`lector` (el rol si no ponés nada) ve todo pero no gasta ni escribe: no
actualiza, no analiza, no agrega ni saca fuentes, no ignora ni cambia el
tono, no edita temas, figuras ni reclamos. `operador` puede todo. Un rol mal
escrito vale `lector` y se avisa en el log. Los valores mal escritos de
`SESSION_IDLE_MIN`, `SESSION_MAX_HOURS` y `BACKFILL_MAX` frenan el arranque
con un mensaje claro.

El geocoding del mapa de reclamos usa USIG (servicio del GCBA) y los datos
abiertos del GCBA (villas, plazas, estaciones, hospitales, clubes,
espacios culturales, escuelas), y no necesita ninguna clave.

### 4. Arrancar la app

```powershell
npm start
```

Vas a ver: `✅ Servidor listo en http://localhost:3000`

Para cortar el proceso (también si quedó huérfano y el puerto 3000 no se libera):

```powershell
npm run stop
```

Abrí esa dirección en el navegador, pedí un magic link con un email de la
allowlist, entrá, y en Instagram pegá el link de una publicación y hacé clic
en **Analizar publicación**. En el dashboard, **X** abre el mismo flujo para
un posteo de x.com (hace falta `OPENROUTER_API_KEY`, la misma de siempre).

El padrón ANTIK-PRO se carga solo al arrancar si la tabla está vacía, desde
`config/x-influencers/`. Para forzar un reimport:

```powershell
npm run import-x-influencers
```

#### Dejarla corriendo sola varios días

`npm start` en una terminal no alcanza para un piloto de varios días: si el
proceso muere por un error no atrapado nadie lo levanta, un clic adentro de
la ventana de la consola (modo QuickEdit de Windows) congela el proceso
hasta que alguien aprieta una tecla, y si la PC se suspende el cron no
corre. Para eso está `scripts\iniciar-con-reinicio.bat`:

0. La suspensión la evita el propio server: mientras corre, en Windows
   lanza un PowerShell hijo (`scripts\keep-awake.ps1`) que le pide a
   Windows no suspender el sistema ni apagar la pantalla
   (`SetThreadExecutionState`, sin permisos de administrador). Hace falta
   sobre todo en una notebook con **Modern Standby (S0)**: ahí, apenas se
   apaga la pantalla, la máquina entra en reposo y frena la app aunque
   `powercfg` diga "nunca suspender". Al terminar el server, el hijo sale
   solo y Windows vuelve a su política normal. En el log aparece
   `[keep-awake] keep-awake: activo.`; `KEEP_AWAKE=0` en el `.env` lo apaga.
   La pantalla queda encendida todo el tiempo: bajale el brillo o
   cerrá la tapa solo si la tapa está configurada para "no hacer nada".

1. Igual, como red de seguridad, que la PC no se suspenda ni hiberne
   mientras está enchufada (una sola vez, en cualquier consola; `-ac` es
   "con corriente"):

   ```powershell
   powercfg /change standby-timeout-ac 0
   powercfg /change hibernate-timeout-ac 0
   ```

   Para volver a como estaba, el mismo comando con los minutos que quieras
   (ej. `powercfg /change standby-timeout-ac 60`). Apagar la pantalla no
   molesta (`monitor-timeout-ac` puede quedar como está).

2. Arrancar con el script, desde el explorador (doble clic) o desde una
   consola:

   ```powershell
   scripts\iniciar-con-reinicio.bat
   ```

   Qué hace: corre `node server.js`; si el proceso termina por lo que sea,
   lo vuelve a levantar a los 10 segundos; toda la salida va a
   `logs\server.<fecha>_<hora>.log` (un archivo por arranque, la carpeta no
   se versiona) y en la ventana solo se ven los arranques y las caídas;
   apaga QuickEdit en esa consola (`scripts\quickedit-off.ps1`, solo esa
   ventana, no cambia nada en Windows). Si el arranque falla (por ejemplo,
   puerto ocupado), reintenta cada 10 segundos: el motivo queda en el log.

3. Para pararla de verdad: **Ctrl+C en esa ventana** (cmd pregunta si
   terminar el trabajo por lotes: sí) o cerrar la ventana. `npm run stop`
   mata el `node`, pero el bucle lo vuelve a levantar.

Para leer el log del arranque actual mientras corre:

```powershell
Get-Content (Get-ChildItem logs\server.*.log | Sort-Object LastWriteTime | Select-Object -Last 1) -Tail 50 -Wait
```

### 5. Reclamos del mapa

El mapa se alimenta solo: cada vez que analizás una publicación
("Análisis de publicación"), los comentarios que reportan un problema en un
lugar quedan guardados como reclamos en `geo_status = 'pendiente'` (en
Instagram, con la ubicación ya separada en campos por el modelo), y se
ubican poco después (sin bloquear la respuesta del análisis). También corren
en cada corrida del cron de monitoreo, por si algo quedó pendiente por una
falla transitoria de USIG.

Para cargar un lote desde un Excel o CSV está el **importador genérico**, que
detecta las columnas solo y no depende del formato de un archivo puntual:

```powershell
npm run import-reclamos -- data/import/archivo.xlsx --dry-run --muestra 20
npm run import-reclamos -- data/import/archivo.xlsx --muestra 20
```

Ver **"Importar reclamos desde Excel o CSV"** más abajo para las opciones,
qué hace con cada fila y cómo revertir una importación.

---

## 🧠 Decisiones técnicas (para tener en cuenta)

### ¿Por qué el endpoint sincrónico de Apify?

Usamos `run-sync-get-dataset-items`: una sola llamada HTTP que espera el
resultado. Es **mucho más simple** que el flujo asincrónico (arrancar el run →
consultar el estado en un bucle → pedir el dataset). Para los comentarios de un
posteo suele terminar en 1-2 minutos, debajo del límite (~5 min) que Apify
mantiene la conexión abierta.

> Si algún posteo tuviera tantísimos comentarios que el scraping superara ese
> límite, la corrida se cortaría. Para ese caso extremo convendría el flujo
> asincrónico. Para este uso, el sincrónico es la opción correcta.

### ¿Por qué dos corridas de Apify?

Una de la publicación (`apify/instagram-scraper` en modo `posts`: caption,
likes, comentarios totales, reproducciones, autor) y otra de los
comentarios. Desde la fase G van **una después de la otra**: primero la
publicación, porque su número de comentarios decide cuántos pedir y si
hay que confirmar el costo antes (con más de 1.000); después los
comentarios con sus respuestas (`apify/instagram-comment-scraper` con
`includeNestedComments`). Si la publicación no trae nada, queda sin cuenta,
likes ni texto: los datos de primer nivel de un comentario son del
comentario, nunca del posteo. Las dos pasan por la cola de runs
simultáneos (abajo).

### Runs simultáneos de Apify (cola global)

Apify limita los **Actor runs simultáneos** (y la memoria total) según el
plan: se ve en la consola, Settings → Limits. La detección del monitoreo
lanza todas las fuentes juntas, y en su momento, con el plan Free (5 runs),
12 cuentas más hashtags fallaban sin control con `402
concurrent-runs-limit-exceeded` y esas fuentes se perdían ese ciclo. Todas las
llamadas a Apify de la app (detección, benchmark, refresco de métricas,
análisis a demanda, validación de cuentas y hashtags) pasan por una cola
única en `src/apify.js` (`runActorSync`, con `src/concurrencyLimiter.js`):
como mucho `APIFY_MAX_CONCURRENT` corridas en vuelo (default 10; era 3,
pensado para el plan Free: con el plan pago, 10 en vuelo corrieron ciclos
reales sin un solo 402 y el ciclo dura la mitad; ajustalo al tope de tu
plan), el resto espera su turno en orden de llegada. El lugar se retiene mientras dura el run, porque
el endpoint sincrónico mantiene la conexión abierta hasta que el actor
termina.

Si igual llega un 402 por runs simultáneos (otro proceso con el mismo token,
o el tope del `.env` demasiado alto), esa llamada espera
`APIFY_RETRY_DELAY_MS` (default 5 s) y reintenta **una sola vez** sin soltar
su lugar; si vuelve a fallar, sale como error `RATE_LIMITED`: en "Actualizar
ahora" se muestra, después de guardar lo que sí llegó, y en el cron se anota
y se sigue.

Efecto en el tiempo: con 13 fuentes y tope 3, un ciclo de Instagram pasa de
un minuto a unos 3-5 (cada corrida de 15 posteos tarda 30-60 s). El botón
"Actualizar ahora" espera esa respuesta, como siempre.

### Progreso real de "Actualizar ahora"

Mientras el ciclo corre, `src/monitoringProgress.js` guarda en memoria la
fase actual (detectando posteos nuevos, detalle de búsquedas, clasificando
relevancia, benchmark de cuentas, refrescando métricas), cuánto de esa fase
se completó y un porcentaje global = trabajo completado / trabajo conocido
hasta ese momento (se recalcula cada vez que una fase arranca y suma su
propio total). `GET /api/monitoring/progress` (mismo control de acceso que
el resto de `/api/monitoring`) devuelve lo que dibuja la pantalla
(`getView`): `{ phase, done, total, suffix, percent, lines }` con un ciclo
en curso, `{ finished: true, lines }` cuando terminó (hasta que arranque
otro) y `null` si nunca corrió ninguno. El frontend
(`public/js/monitoring.js`) lo consulta cada 1,5 s mientras espera la
respuesta de "Actualizar ahora" — no hay frases fijas rotando ni una barra
que avanza sola.

**Lo que se ve** (octubre 2026, SDD en
`openspec/changes/monitoreo-progreso-lista/`):

- Arriba, la fase con su contador: "Buscando posteos nuevos · 5 de 8
  listas", "Clasificando relevancia · 3 de 11", "Guardando fotos · 4 de 12".
- La barra, a todo el ancho.
- Debajo, hasta 6 líneas escritas para una persona (no el log): una por
  búsqueda ("✓ «macri» · 50 encontrados, 6 nuevos", "✕ «policía de la
  ciudad» · falló"), las que siguen en curso con su ruedita, y un resumen
  por cada fase que termina
  ("✓ Relevancia · 4 relevantes, 7 descartados", "✓ Métricas · 148
  actualizadas, 2 sin respuesta"). Las líneas las arma y las elige el
  backend; el frontend solo las dibuja.
- Al terminar: "✓ Corrida terminada · 16:02 · 3 min 12 s", las líneas y,
  al final, "Resultado · 4 relevantes guardados de 11 nuevos". Se va solo
  a los 9 s (antes con "Ocultar"; si el mouse o el foco están encima,
  espera). Si falla, "✕ La corrida falló · …" queda hasta "Ocultar".
- Cada línea lleva un punto (en curso late; verde, bien; rojo, falló) y
  toma el ancho de su texto: si no entra baja de renglón, nunca se corta.
- Desde noviembre 2026 hay un color más, ámbar, para lo que no es un error
  pero quedó pendiente: "«macri» · sigue en Apify" (la búsqueda no terminó
  dentro de la espera y se levanta en la corrida siguiente), "«macri» ·
  tope lleno: puede faltar algo", "«macri» · Apify la cortó". Una búsqueda
  que se pone al día dice desde cuándo retoma ("«macri» · desde 04/11
  16:00"). Si había búsquedas esperando de la corrida anterior, la corrida
  empieza con "Recuperando búsquedas pendientes". Y si alguna búsqueda
  falló, quedó en Apify o llenó su tope, el recuadro cierra con "! Corrida
  incompleta · 16:02" y qué pasó ("Fallaron 2 de 8 búsquedas · se retoman
  solas"), y no se va solo. Lo mismo dicen la barra superior ("incompleta ·
  16:02"), el Pipeline y la línea de 24 h del inicio.

"Nuevos" quiere decir lo mismo en todos lados: posteos que no estaban
guardados ni se habían evaluado antes (`monitor.isNewPost`). Cada búsqueda
cuenta los suyos; el ciclo los cuenta sin repetidos y los devuelve en
`porPlataforma.<red>.newCandidates`.

Cuentas, hashtags, búsquedas por palabra clave y keywords (X) se lanzan
todas juntas (`Promise.allSettled`), no son fases secuenciales de verdad:
se muestran combinadas en una sola fase visible, "Buscando posteos nuevos",
con un tick y una línea por cada llamada que termina. Como van en paralelo
no hay "la búsqueda actual": la cabecera cuenta cuántas terminaron y lo que
está en curso ocupa como mucho 3 líneas (las dos primeras y "y N más ·
buscando…"). Una fase sin trabajo (ej. benchmark en un ciclo de solo X, que
no tiene esa capability) nunca se anuncia — no hace falta ningún caso
especial por plataforma: la solapa de X muestra el mismo recuadro, con una
línea por cuenta, hashtag o keyword, y simplemente no pasa por las fases
que su adapter no tiene.

### Refresco de métricas por URL (octubre 2026)

Hasta octubre 2026 el refresco de métricas consultaba el PERFIL de cada
cuenta con posteos vencidos (apidojo, últimos 15 posteos, 0,0065 por
cuenta). Reconstruido desde la base para las corridas #9 y #14: de 79 y 97
posteos a refrescar se actualizaron ~18 y ~30; el resto se pagó sin tocarlo,
porque un posteo de 2 a 7 días de un medio que publica mucho ya no está
entre los últimos 15. Y el 84 % de las cuentas tenía un solo posteo a
refrescar: 15 resultados pagados para actualizar 1.

Ahora (`REFRESH_MODE=url`, default; `src/refreshMode.js`, validado al
arrancar como `IG_ACTOR`) cada publicación vencida se pide por su URL
`/p/<code>/` a `instagram.fetchPostDetails` — siempre
`apify/instagram-scraper`, 0,0023 por posteo, el mismo camino del detalle de
búsqueda — en un run por ciclo, en lotes de hasta 100 URLs (el endpoint
sincrónico de Apify corta a los 300 s; el detalle de 17 URLs tardó 19 s)
lanzados con `refreshLimiter`. `REFRESH_MODE=perfil` deja el camino anterior
exactamente como estaba: el rollback es un cambio de `.env`. Una diferencia a
tener en cuenta: en modo perfil el refresco **no baja fotos**, así que los
posteos ya guardados que no tienen foto no la reciben (ver "Fotos de los
posteos").

- **Decidido por publicación**, con los mismos tramos y cadencias de
  siempre (`db.listPostsDueForRefresh`). La cadencia se mide desde la última
  escritura de métricas o, si nunca se refrescó, desde la detección: un
  posteo recién detectado ya trae las métricas del detalle y entra a las
  12 h, no en el mismo ciclo. Las marcas de pase de tibio y frío siguen en
  `refresh_state`.
- **Cola por tramo** (caliente, tibio, frío: lo caliente es lo que detecta
  saltos) y, dentro de cada tramo, lo más atrasado primero. **Tope
  `REFRESH_MAX_POSTS`** (150) por ciclo: lo que no entra queda para el
  siguiente y las marcas no avanzan hasta un pase completo (ni si un run
  falló o se cortó por cuota). 150 porque el pase tibio más grande visto fue
  125 posteos; el pase frío (278 a 339) se reparte en 2 o 3 ciclos seguidos.
- **Solo URLs con código** (`monitor.postCodeOf`): el actor no acepta URLs
  con el id numérico y nunca se arma una. Las 474 publicaciones de la base
  (6/10/2026) la tienen. La respuesta se cruza por id y, de respaldo, por el
  código de la URL.
- **Regla única de métricas** (`db.keepIfMissing`): un likes o comentarios
  ausente, null o negativo nunca pisa lo guardado, aunque falte solo uno de
  los dos; solo un número >= 0 pisa. Antes `likes ?? null` escribía NULL
  encima de un valor real. El adapter apidojo deja likes en null cuando
  `isLikeAndViewCountsDisabled` es true (22 posteos tenían 0 likes con
  comentarios: contadores ocultos guardados como 0).
- **Borrados o privados**: si el run terminó bien y un posteo pedido no
  volvió, suma 1 a `detected_posts.refresh_misses`; al segundo seguido
  (`REFRESH_MISSES_TO_STOP`) se escribe `refresh_stopped_at`, deja de pedirse
  y queda en el log con cuenta y URL. Una respuesta válida lo reanuda. Costo
  máximo por posteo borrado: 0,0046.
- **Seguidores**: el actor oficial no los trae por posteo, así que el
  refresco ya no los actualiza; siguen por el benchmark
  (`BENCHMARK_RECALC_DAYS`, hasta 30 días para las cuentas que reaparecen) y
  por la validación al agregar una cuenta.
- **Costo**: fase `refresco`, `query_type` `post`, actor oficial; `npm run
  gastos` y `npm run costo` lo muestran sin cambios. Línea de log:
  `[metricsRefresh] (instagram) H posteos en tramo caliente, W en tibio, C en frío → P pedidos por URL en R run(s): A respondieron, U con cambios, M sin respuesta (S dejan de refrescarse), J saltos detectados`.
- SDD en `openspec/changes/refresco-url/`; tests en
  `test/refreshPorUrl.test.js`, `test/refreshPorUrlLotes.test.js` y
  `test/metricasConservadas.test.js`.

### Diseño v4 (octubre 2026)

El frontend se rehace en cinco fases sobre una sola maqueta,
`design/social-listening-v4.html` (login, inicio y las cuatro solapas). La
fase A (`openspec/changes/sistema-visual-v4/`) cambia el marco de todas las
páginas; las siguientes rehacen el Monitoreo (B), suman Estadísticas (C),
el inicio y el login (D) y el análisis de publicación (E). Lo anterior (el
riel lateral, la franja con el radar y las maquetas viejas) quedó guardado
en el tag `v3-riel-radar`.

- **Aspecto nuevo**: Sora, IBM Plex Sans e IBM Plex Mono; tarjetas, chips,
  botones y campos de la maqueta. Los textos de color (enlaces, variaciones,
  razones, tonos, la nube) van en tintas un poco más oscuras en claro, para
  leerse bien (4,5:1 o más). La app arranca **siempre clara**; el botón
  luna / sol de la barra superior la pasa a oscura y la elección queda en
  ese navegador. Tabulator, Leaflet, los modales y los formularios de X van
  con los mismos colores, también en oscuro (los mosaicos del mapa quedan
  claros).
- **Barra superior**, igual en Instagram y X: la marca (vuelve al inicio),
  la píldora con las solapas (Monitoreo, Mapa, Análisis de publicación y
  Estadísticas; teclas 1 a 4), la
  plataforma (va al inicio), "escuchando · HH:MM" y el usuario. La hora es
  la de la última corrida terminada: verde si fue hace menos de 5 horas;
  si no, en gris "última corrida · dd/mm HH:MM", o "todavía no corrió". En
  el inicio cuenta cualquier red. X tiene las mismas solapas sin
  Estadísticas y sigue abriendo en Análisis.
- **Monitoreo de Instagram** (fase B, `openspec/changes/monitoreo-v4/`): la
  solapa de la maqueta con datos reales.
  - Arriba, **Hoy / 7 días / 30 días** (por la fecha de publicación, en
    hora de Argentina; se recuerda en el navegador y filtra toda la solapa)
    y "▶ Actualizar ahora" con su recuadro de progreso, que al terminar
    dice "✓ Corrida terminada · HH:MM · duración" y se va solo a los 9 s.
  - **Cuatro KPI** del período: publicaciones (con su curva y la variación
    contra el período anterior), tono neto, cuántas se despegaron ("la
    mayor: 15,37× en comentarios, de @cuenta") y conversación (likes +
    comentarios).
  - **Izquierda**: búsquedas, palabras clave y hashtags como chips, con
    cuántas publicaciones del período trajo cada uno y una barrita con su
    tono. Un clic filtra la lista; la ✕ pide confirmación en el mismo chip;
    el "+" abre el campo de agregar. Palabras clave y hashtags muestran 8 y
    6, con "Ver las N →" (desplegadas, la lista se desplaza adentro).
  - **Centro**: el **flujo en vivo**, una línea por publicación (la última
    detectada arriba), con el término de la búsqueda resaltado; al terminar
    una corrida las nuevas entran de a una con "ahora", y las horas se
    actualizan solas. Pasar el mouse lo pausa; un clic abre la publicación.
  - **Derecha**: el pulso del tono (por hora del día, últimos 7 días), el
    **Pipeline** de la última corrida (traídas por las búsquedas, nuevas
    que clasificó el modelo, relevantes guardadas, cuántas se despegaron y
    el costo; "—" donde una corrida vieja no tiene el dato), las
    **alertas** de hoy (volumen alto, la que más se despegó, un tema con
    negativas) y las cuentas seguidas.
  - "Se despegaron" con hasta cuatro tiras del período y la lista con Feed
    | Tabla y ocho filtros con nombre (Buscar, Tono, Alcance, Tema, Cuenta
    con buscador, Desde, Hasta, Orden).
  - Al llegar desde Estadísticas (un clic en una palabra o un tema), el
    período es el de allá, "24/9 → 23/10" con una ✕ para volver a Hoy / 7
    / 30, y todo lo sigue; la lista muestra exactamente las publicaciones
    que contó la tarjeta (la palabra, como "palabra de la nube", o el
    tema). Elegir "Coyuntura / Otros" en Tema trae también las que no
    tienen tema.
- **Estadísticas de Instagram** (fase C, `openspec/changes/estadisticas/`):
  la solapa de la maqueta con los números de `GET /api/monitoring/stats`.
  - Arriba, **7 / 30 / 90 días** o **Desde → Hasta** (se recuerda en el
    navegador). Todo va sobre el mismo período y se compara con el anterior
    del mismo largo, siempre que ese anterior empiece en o después del
    primer día con datos (un día sin publicaciones cuenta como cero); si
    empieza antes, dice "sin datos del período anterior" (no 0). Si el
    anterior tuvo corridas en menos de la mitad de sus días, avisa
    "Período anterior con pocas corridas" y compara igual. Si el período
    arranca antes de la primera publicación guardada, lo avisa; si es entero
    de antes, dice desde cuándo hay datos.
  - **Cinco KPI**: publicaciones relevantes, cuántas se despegaron (las
    mismas que en el Monitoreo), % negativo, % positivo y conversación.
  - **Nube de menciones** (Volumen o Positivos reales; "Jorge Macri",
    "Buenos Aires" y las frases de las palabras clave y búsquedas cuentan
    como una), **menciones por búsqueda** (detectadas, relevantes y
    positivas de cada término) y la **dona** con lo que se lleva cada
    búsqueda.
  - **De qué se habla**: los 9 temas con más publicaciones, con su badge
    (Pico, En alza, Nuevo, Baja o Estable contra el período anterior), su
    tono, su evolución y la publicación de mayor alcance.
  - **Cuándo se habla** (día y hora), el **tono neto** por día (hasta 14
    días) o por semana, **quién
    habla de nosotros** (por impacto, publicaciones o seguidores) y **las 6
    que más se despegaron** (solo las de alcance alto), que abren el pop-up
    del posteo.
  - Un clic en una palabra o un tema abre el Monitoreo con ese período y
    esas publicaciones.
- **El pie** (`public/js/footer.js`): la marca, el texto de la Dirección
  General de Análisis y Datos, "4 corridas por día · 8, 12, 16 y 20 h" (de
  la expresión del cron real), Secciones, Fuentes (cada una baja a su caja
  del Monitoreo), Plataformas y Cuenta.
- **Login** (fase D): la pantalla partida de la maqueta. A la izquierda,
  siempre oscura, una constelación con los temas de los últimos 7 días (más
  grande el que más publicaciones tuvo), un ticker "tema · N publicaciones"
  y cuatro contadores (publicaciones hoy, reclamos con pin en el mapa, días
  escuchando desde la primera detección y publicaciones de 30 días): solo
  temas y cantidades, nunca una publicación. El ticker va donde hay lugar:
  en pantallas medianas (de unos 1000 a 1200 px) no se muestra. A la derecha, el link mágico en dos pasos: "Mandarme el link
  →" y "Revisá tu correo", con "Mandar otro link" (con su cuenta regresiva)
  y "Cambiar el correo". El link abre "Último paso": un clic en **Entrar** y
  al inicio; si venció o ya se usó, lo dice y ofrece pedir otro. Sin
  movimiento si el sistema lo pide; en el celular, la tarjeta primero.
- **Inicio** (fase D): "Qué se dice hoy de la Ciudad". Una tarjeta por red:
  Instagram con las publicaciones de hoy, las que se despegaron y el tono de
  los últimos 7 días (los mismos números de Estadísticas) y su curva; X en
  pausa, con su última corrida real; Facebook y TikTok, "pronto". La
  **próxima corrida** con cuenta regresiva y anillo, la línea del día con las
  corridas de hoy (terminada, cortada, en curso, interrumpida —arrancó y el
  proceso se cortó—, la siguiente o la que no corrió) y la última corrida
  (traídas, nuevas, relevantes y costo). Las
  **últimas publicaciones** de Instagram: un clic abre esa publicación en el
  pop-up del Monitoreo. Se actualiza solo cada minuto. Los **análisis
  recientes** (fase E): los 4 últimos, cada uno abre su análisis.
- **Análisis de publicación** (fases E, F y G): la solapa de la maqueta. Ver
  "Análisis de publicación en el servidor" más abajo.
- **Favicon** nuevo: el ◎ de la marca.

### Análisis de publicación en el servidor (octubre 2026)

Pegás el link, apretás **Analizar** y el pedido vuelve enseguida con el id
del análisis: el trabajo sigue en el servidor. Cerrar la pestaña no pierde
nada ni vuelve a gastar, y el resultado queda en la tabla `analisis` y en
"Recientes" (en la solapa y en el inicio). SDD en
`openspec/changes/analisis-v4/`.

- **Antes de gastar**: si ese link ya tiene un análisis terminado, la solapa
  lo dice con su fecha y ofrece verlo o analizar de nuevo. Si hay uno en
  curso, lo sigue. Enter con un análisis en curso no dispara otro.
- **Pasos reales**: esperar turno en Apify (solo si había otras corridas
  ocupando los lugares), traer la publicación, confirmar el costo (solo con
  más de 1.000 comentarios), traer los comentarios y sus respuestas,
  clasificar tono, postura y temas (los clasificados de las tandas que van
  terminando: "87 de 287", "187 de 287"…), detectar verificados y figuras
  públicas, ubicar los reclamos y armar el informe. Cada detalle lo escribe
  el trabajo; nada es una frase fija ni un porcentaje simulado.
- **Con más de 1.000 comentarios** (fase G, `openspec/changes/respuestas-tope-mapa/`):
  la publicación ya se trajo, pero antes de traer los comentarios la
  pantalla muestra "Esta publicación tiene N comentarios · costo estimado
  US$ X" con "Analizar todo" (o "Analizar 3.000", si tiene más) y
  "Analizar 1.000", cada uno con su costo, y "Cancelar". El costo es un
  estimado: Apify a 0,0023 por ítem y el modelo según lo medido en una
  corrida real. Solo confirma quien lo arrancó; si nadie elige en 30
  minutos, se cancela. La publicación no se vuelve a pedir.
- **Las respuestas** (fase G): los comentarios llegan con sus respuestas, y
  cada respuesta se clasifica como un comentario más, sabiendo a quién
  responde. Las de la propia cuenta no se clasifican ni cuentan en nada:
  van a "¿La cuenta respondió?" (a cuántos comentarios contestó, cuáles y
  qué les dijo). "Los que más pegaron" se ve por likes o por respuestas
  (los debates, con el tono de sus respuestas); en la lista, cada respuesta
  dice "↳ responde a @usuario", un comentario con respuestas abre su hilo
  y hay un filtro "Respuestas". El informe lo dice en "Quién habló" y el
  CSV suma a qué número y a quién responde cada una. No llegan todas las
  respuestas que declara Instagram: "analizados N de M" dice lo que llegó.
- **Cuántos comentarios**: `COMMENTS_LIMIT` (lo que se pide a Apify:
  comentarios y respuestas) y `COMMENTS_ANALYSIS_LIMIT` (lo que va al
  modelo) valen **3.000** por defecto desde la fase G (tope 5.000); un
  valor en el `.env` los pisa. Valen solo para Instagram: X
  sigue con 150 y su propia variable, `X_COMMENTS_ANALYSIS_LIMIT`, porque
  manda todo el hilo en una sola llamada. Se clasifican en **tandas de
  50** por llamada (así no se choca con el tope de salida del modelo, que
  también cuenta lo que el modelo razona: en la corrida real del 24/10/2026
  una tanda de 100 se cortó): la primera sola, que define los temas de la
  publicación, y las demás con esa lista, hasta 5 a la vez. Si una
  respuesta igual se corta, esa tanda se parte en dos en vez de pedirse
  igual otra vez, y lo que gastó el intento cortado se suma al costo. Después una síntesis escribe la lectura, el hecho dominante y
  los pedidos. "Analizados" es lo que el modelo clasificó de verdad: si una
  tanda falla, sus comentarios no cuentan y el análisis sigue. La pantalla
  dice "analizados N de M" con M el total que informa Instagram.
- **Los números no los da el modelo** (fase F, octubre 2026,
  `openspec/changes/analisis-pro/`): tono, postura, "hablan del posteo",
  temas, verificados, pedidos, emojis y la comparación con los análisis
  anteriores de la cuenta se cuentan en el servidor al leer el análisis
  (`src/analysisMetrics.js`), así un análisis viejo muestra lo que se puede
  contar con sus comentarios. El ruido (bots, spam) va aparte. El hecho
  dominante sale solo si el tema de fuera del posteo junta al menos el
  20 % de los analizados. Ya no hay tipo de cuenta en Instagram: la postura
  hacia la gestión lo reemplaza.
- **Figuras públicas**: todos los que comentaron se cruzan con la tabla
  `figuras_publicas` (`/api/figuras`). El modelo solo sugiere rol para
  verificados que no tienen ficha, y la sugerencia queda como "sugerida"
  hasta que el equipo la confirma; nunca pisa una del equipo. Desde la
  pantalla (fase F2) una sugerida se confirma, se edita o se **descarta**
  (queda en la tabla como "descartada" y el modelo no la vuelve a
  sugerir), una del equipo se edita o se quita y un verificado sin ficha
  se agrega; "Lista de figuras" las muestra todas, con buscar y agregar.
- **Temas**: los define el modelo, cada uno con la cantidad de comentarios
  que hablan de él. Un clic muestra esos comentarios; ✎ cambia el nombre
  (si coincide con otro, se unen); "+ tema" agrega uno a mano, sin conteo,
  con un texto para el informe; solo los agregados a mano se quitan.
- **Cuándo comentaron**: la curva, solo si la publicación trae su fecha y
  al menos 10 comentarios traen la suya (si no, el bloque dice por qué).
  Por hora hasta 48 h, de a 6 h hasta 7 días y por día después, con el
  pico y el momento en que llegó la mitad de los comentarios marcados.
- **La foto** sale de la misma corrida de la publicación (ningún pedido más
  a Apify); si la publicación ya está en el Monitoreo con foto, se usa esa.
- **Reclamos**: re-analizar una publicación (Instagram o X) ya no les borra
  el estado ni, si la dirección no cambió, la ubicación.
- **Compartir**: el informe de 8 puntos (lo que pasó, tono, postura,
  hablan del posteo, temas, quién habló, pedidos y lectura, con los
  comentarios destacados), el mismo para Copiar y WhatsApp (aviso si pasa
  los 4.000 caracteres, donde WhatsApp lo corta), y los CSV de comentarios
  y de reclamos (este, solo si hubo).
- **Gasto**: cada llamada a Apify del análisis queda en `apify_calls` con
  su `analisis_id`; la fila guarda lo de Apify y lo del modelo.
- Si el servidor se reinicia con un análisis en curso, al arrancar queda
  como "interrumpido".
- "Analizar comentarios" del pop-up del Monitoreo deja el link en el campo
  sin analizar, y `instagram.html#analisis-<id>` abre un análisis guardado.
- **La pantalla nueva** (fase F2, la solapa 3 de la maqueta): arriba, la
  publicación con cuatro números (tono neto, postura crítica, verificados
  y cuántos hablan del posteo) y la lectura; al lado, el hecho dominante
  (o, sin él, el tema que más junta). Después tono, postura y "¿hablan
  del posteo?", los temas con su tono, la comparación con los análisis
  anteriores de la cuenta, cuándo comentaron, los pedidos (un clic muestra
  sus comentarios), verificados y figuras, los que más pegaron, los
  reclamos en un mapita de la Ciudad (solo los ya ubicados), a quién
  etiquetan, los emojis, los comentarios con buscador y filtros, y
  compartir. "Publicaciones analizadas" es la galería de todos los
  análisis, con buscador, filtros (con hecho dominante, más críticas, con
  verificados) y orden (`instagram.html#analisis-galeria`). Un análisis
  de antes de la fase F dice "No disponible en análisis anteriores" en lo
  que no tiene. En el inicio, "Análisis recientes" muestra el % negativo y
  marca los que tuvieron un hecho dominante.

### Estadísticas: `GET /api/monitoring/stats` (octubre 2026)

`GET /api/monitoring/stats?plataforma=instagram&desde=AAAA-MM-DD&hasta=AAAA-MM-DD`
devuelve en una sola respuesta todos los bloques de un período (sin fechas,
los últimos 30 días; hasta 366), con el mismo login que el resto de
`/api/monitoring`. Lo arma `src/stats.js` leyendo la base; nada se guarda
y no hay caché (unos 50 ms con 30 días). Las reglas:

- Fechas en hora de Argentina, por la fecha de publicación; cuentan las
  publicaciones visibles (no ignoradas). Sin tono = neutral; sin tema =
  "Coyuntura / Otros".
- El período anterior tiene el mismo largo. Los días antes de la primera
  publicación guardada no cuentan como días sin publicaciones: no hay
  datos, y si el anterior queda entero ahí, sus números van en null.
- "Se despegó" es la misma regla del alcance del listado y del Monitoreo
  (`top.level === 'alto'`, con colchón): los dos dan el mismo número.
- La nube cuenta, por palabra, en cuántas publicaciones aparece (título y
  texto), con las frases de las palabras clave y búsquedas y "Buenos Aires"
  enteras, sin palabras vacías (`src/stopwords.js`) y sin hashtags,
  menciones, links ni números salvo los que están en la lista de palabras
  clave (como "#JorgeMacri"); trae los ids de esas publicaciones.
- Las menciones van por término de búsqueda: `detectadas` suma también lo
  que el clasificador descartó (`search_seen`, que por eso se purga a los
  100 días) y lo ignorado; `relevantes` y `positivas`, lo guardado.
- Los temas y el tono neto van por tramo: por día hasta 14 días; más, por
  semanas contadas hacia atrás desde "hasta".
- Tests en `test/stats.test.js`.

### Vista Feed del Monitoreo de Instagram (octubre 2026)

La solapa "Monitoreo en vivo" de Instagram se puede ver como **Feed** (una
tarjeta por publicación, con la cuenta, la foto, el título, likes,
comentarios, el sentimiento y el medidor de alcance) o como **Tabla** (la
de siempre). El texto del posteo no va en la tarjeta: se lee entero en el
pop-up. El interruptor está arriba de los resultados y recuerda la última
vista elegida en ese navegador; sin nada guardado, el Feed.

- **Mismos datos y mismos filtros.** El feed no pide nada al servidor:
  dibuja los posteos que la tabla ya trajo y ya filtró
  (`postMatchesFilters` en `public/js/monitoring.js`). El período, Tono,
  Alcance, Tema, Cuenta, Desde / Hasta, el buscador, el filtro por fuente y
  el contador "Mostrando N de M publicaciones del período" valen para las
  dos vistas. Si se filtra, se ordena o se cambia de vista con la página
  bajada, los resultados se muestran desde el principio.
- **Scroll infinito.** El feed arranca con tres filas (según cuántas
  columnas entran) y, al acercarse al final, suma solo otras tres, hasta
  terminar la lista: sin botón, sin contador y sin cartel de fin; la última
  fila puede quedar incompleta y después sigue el pie. En una pantalla alta
  suma hasta llenarla. Otro filtro u orden (o volver desde la Tabla)
  arranca otra vez con tres filas. Con la página más abajo que el comienzo
  del feed aparece el botón redondo "Volver arriba", abajo a la derecha.
- **Alcance (alto / medio / bajo).** Sale del benchmark que calcula el
  backend para likes y para comentarios, con la regla del colchón (ver
  `src/accountStats.js` más arriba): alto desde 1,5 y medio desde 1,1 sobre
  la razón con colchón; bajo quiere decir que el posteo no se despega de lo
  normal de su cuenta. Vale el mejor de los dos: alto si alguno da alto,
  bajo solo si los dos dan bajo, medio en el resto. Si una métrica no tiene
  referencia (likes ocultos, cuenta con pocos posteos) decide la otra; si
  ninguna la tiene, el medidor muestra "—" y el posteo solo aparece con el
  filtro "Alcance" en blanco. El nivel se ve con el medidor de cinco barras
  de la maqueta (`buildReachMeter`): en alto laten las cinco en el color de
  acento y al lado va la razón, en medio van tres en ámbar, en bajo quedan
  grises; con alcance alto la foto de la tarjeta lleva "N,NN× se despegó".
  La tarjeta muestra la razón ("1,10×") al lado
  de la métrica que decidió la etiqueta, con dos decimales cortados (no
  redondeados), para que el número nunca quede del otro lado del corte que
  su etiqueta.
- **Orden** (solo en Feed): más recientes, mayor alcance (primero la
  etiqueta y, dentro de cada una, la razón), más likes o más comentarios.
  La tabla sigue ordenando por encabezado: ahí "Orden" queda apagado.
- **Acciones**: corregir el sentimiento e ignorar, con los mismos endpoints
  y el mismo cartel de confirmación que la fila de la tabla.
- **La tarjeta.** Likes y comentarios van en una franja propia, con su
  ícono y el número en grande; la razón del alcance queda chica al lado del
  número que la disparó. A la derecha de esa franja, en el mismo renglón,
  la fecha de esos números ("al 08/10"); en el pop-up va entera, debajo de
  las métricas ("Métricas al 08/10/2026 · 23:48"). Es la última vez que se
  refrescaron likes y comentarios (`metrics_updated_at`) o, si el posteo
  nunca se refrescó, la fecha en que se detectó. Con más de 3 días sale en
  naranja. En el pie, el motivo de detección y "Abrir ↗" (el posteo en
  Instagram) y, debajo, el selector de sentimiento y el medidor de alcance.
  Al pasar el
  mouse la tarjeta sube, toma el borde del color de su sentimiento y la
  foto se acerca apenas; con `prefers-reduced-motion` no se mueve nada.
- **Pop-up del posteo.** Un clic en cualquier parte de la tarjeta lo abre;
  con el teclado, Tab lleva el foco a la tarjeta (con un aro visible) y
  Enter o Espacio la abren. No lo abren la ✕ de ignorar, el selector de
  sentimiento ni "Abrir ↗", ni soltar el mouse después de marcar texto.
  Muestra el posteo completo, con alto fijo: la foto a todo lo alto a la
  izquierda y, a la derecha, el alcance, el tipo y el tema, el texto entero
  (lo único que se desplaza, con un degradé abajo cuando sigue; la rueda
  del mouse sobre la foto también lo mueve), likes y comentarios contra la
  mediana de la cuenta con su razón, la fecha de las métricas, el motivo
  completo de detección y el perfil. Se pasa al posteo anterior y al
  siguiente de la lista desde la que se abrió (contador "3 / 40") con las
  flechas o con ← →, y se cierra con la ✕, con Esc o con un clic afuera.
  El pie queda fijo: el sentimiento, "Ignorar" (la confirmación va adentro;
  al ignorar pasa al siguiente), "Analizar comentarios" (cierra, abre la
  solapa Análisis con el link ya cargado y no gasta nada hasta que se
  aprieta Analizar) y "Abrir en Instagram ↗". En celular ocupa la pantalla
  completa.
- **Las tres listas del pop-up.** Desde una tarjeta recorre toda la lista
  del feed (no solo las filas a la vista); desde una línea del flujo, el
  flujo; desde "Se despegaron", solo esas tiras. Al cerrar, el foco vuelve
  a lo que lo abrió.
- **Imagen**: la tarjeta muestra la miniatura de la foto guardada y el
  pop-up la imagen grande (ver "Fotos de los posteos", acá abajo). En la
  tarjeta el recuadro es un cuadrado del ancho de la tarjeta, igual para
  todas, con fondo negro: la foto va entera y centrada, sin recorte, y lo
  que sobra queda negro. Si el posteo no tiene foto, la tarjeta y el pop-up
  dicen "Sin foto" sobre un recuadro rayado. Si la descarga falló o la copia
  no carga, los dos dicen "Imagen no disponible". El frontend lee el dato en
  tres puntos: `feedImageUrl` y `feedImageFailed` en
  `public/js/monitoringFeed.js`, y `feedPopImageUrl` en
  `public/js/monitoringFeedPopup.js`.
- Código en `public/js/monitoringFeed.js` y
  `public/js/monitoringFeedPopup.js` (los carga solo `instagram.html`);
  las maquetas originales quedaron en el tag `v3-riel-radar` (la vigente es
  `design/social-listening-v4.html`); SDD en `openspec/changes/monitoreo-feed/` y
  `openspec/changes/monitoreo-popup/`.

### Fotos de los posteos (octubre 2026)

Las tarjetas del Feed y el pop-up del posteo muestran la foto de cada posteo
de Instagram. Los links de imagen de Instagram vencen a los pocos días, así
que la app no guarda solo el link: baja la imagen una vez y deja **dos
copias propias en JPEG**, hechas de esa única descarga.

- **Qué se guarda.** Una miniatura de 360 px de ancho para la tarjeta y una
  imagen de 900 px de lado largo para el pop-up, en
  `data/media/instagram/<id>_thumb.jpg` y `<id>_full.jpg` (hasta unos 125 KB
  por posteo entre las dos). De un reel se guarda la portada y de un
  carrusel la primera imagen; nunca videos. Una imagen chica no se agranda.
- **Cuándo se baja.** Al guardar un posteo nuevo (el link viene en el
  detalle que ya se pide) y en el refresco de métricas por URL, si el posteo
  todavía no tiene copia y la respuesta trae link. Así los posteos ya
  guardados se completan solos en los ciclos siguientes, a medida que les
  toca el refresco. Con la copia guardada no se vuelve a bajar. Con
  `REFRESH_MODE=perfil` (el refresco anterior, por cuenta) los posteos ya
  guardados **no** se completan: en ese modo solo se bajan las fotos de los
  posteos nuevos y los reintentos de pendientes.
- **Carga única de los posteos ya guardados** (`scripts/cargar-fotos.js`).
  El ciclo completa las fotos de a 150 posteos y nunca llega a los de más de
  60 días; este script las trae todas de una vez. Es lo único de las fotos
  que **sí gasta en Apify**, y solo si se lo pide:
  - `node scripts/cargar-fotos.js` **solo informa**: cuántos posteos no
    tienen foto, en cuántos lotes se pedirían, el costo y el tiempo. No
    llama a nada, no baja nada y abre la base en solo lectura.
  - `node scripts/cargar-fotos.js --si --max 5` prueba con cinco posteos;
    `node scripts/cargar-fotos.js --si` hace la carga completa. Pide cada
    posteo por su URL al actor oficial (0,0023 usd por posteo en Starter, el
    mismo camino del refresco), en lotes de 50 y de a uno, y baja las fotos
    con el código de la app. Las llamadas quedan con la fase `fotos`.
  - Con la app apagada: si algo responde en su puerto, no arranca.
  - No cambia likes, comentarios ni las cadencias del refresco.
  - Frena si un pedido a Apify falla, si se agota la cuota, si el actor no
    devuelve ninguno de los posteos pedidos o si no se pudo guardar ninguna
    foto de un lote. Se puede volver a correr: saltea los que ya tienen foto.
- **Lo que no sale queda pendiente.** Si una foto no se llegó a intentar (la
  tanda se cortó o llegó a su tope de tiempo) o falló por algo pasajero (la
  red, un error del servidor de imágenes, la escritura en disco), queda con
  su link guardado y el estado `pendiente`, y **se reintenta al empezar el
  ciclo siguiente**, antes de la detección, sin pedirle nada a Apify (hasta
  150 por ciclo, las más recientes primero). No espera al próximo refresco
  del posteo, que en el tramo frío es a los 7 días. Un link vencido o una
  imagen rechazada no se reintentan con el mismo link: esperan a que un
  refresco traiga uno nuevo.
- **Cero gasto nuevo en Apify.** No se hace ningún pedido que no se hiciera
  antes. Si una respuesta no trae imagen, el posteo queda sin foto. Los
  posteos de más de 60 días ya no se refrescan (`REFRESH_COLD_MAX_DAYS`): los
  que ya tenían esa edad cuando llegó este cambio quedan sin foto, salvo que
  se corra la carga única (el punto siguiente).
- **Reglas de la descarga.** Solo `https`; solo servidores de imágenes de
  Instagram y Facebook (hosts terminados en `.cdninstagram.com` o
  `.fbcdn.net`); sin seguir redirecciones; solo respuestas `image/*` y solo
  archivos JPEG, PNG o WebP (reconocidos por sus primeros bytes, no por lo
  que diga el servidor), de hasta 12 megapíxeles; tope de 15 MB y de 15
  segundos por imagen; tres a la vez, con un limitador propio
  (`imageLimiter`, nunca el de Apify).
- **Cuándo se corta una tanda.** Tras cinco fotos seguidas con fallo, del
  tipo que sea (la red, el servidor de imágenes, la carpeta que no se puede
  escribir, la base que no puede anotar), y en cualquier caso a los 2
  minutos: ahí no arranca ninguna descarga más y las que están en vuelo
  terminan. Lo que no se intentó queda pendiente.
- **Una foto nunca frena un ciclo.** El módulo no tira: cada foto queda
  anotada apenas termina, como `ok`, `vencido` (el servidor respondió 403,
  404 o 410), `error` (no es una imagen, formato o tamaño no permitidos) o
  `pendiente`, y el ciclo sigue. Un intento fallido no pisa ni borra una
  copia que ya estaba: las copias se escriben a un archivo temporal y se
  renombran recién cuando las dos están completas.
- **En la base.** `detected_posts` suma `image_source_url` (el link del
  último intento), `image_status` (`ok`, `vencido`, `error`, `pendiente`, o
  vacío si nunca hubo intento), `image_saved_at` (cuándo se guardaron las
  copias: es lo único que decide si hay foto), `image_width` e
  `image_height` (medidas de la original). La migración es aditiva y corre
  sola al arrancar.
- **Detrás del login.** `data/media/` no está dentro de `public/`. Las fotos
  salen por
  `GET /api/monitoring/posts/:id/image?plataforma=instagram&size=thumb|full`,
  que exige sesión como el resto de `/api/`. El archivo se arma con el id
  guardado en la base y un tamaño de lista cerrada, nunca con texto del
  pedido. El listado de posteos manda `image` (`thumbUrl`, `fullUrl`,
  `status`, `width`, `height`); el link original de Instagram no sale del
  servidor.
- **En pantalla.** Con copia: la foto. Sin intento, o con la foto
  pendiente: "Sin foto", en la tarjeta y en el pop-up.
  Con el link vencido o la imagen rechazada, o si la copia no carga: "Imagen
  no disponible".
- **Apagarlo.** `POST_IMAGES=0` en `.env` apaga las descargas sin tocar
  código; lo ya guardado se sigue viendo. Si `sharp` no carga, la app
  arranca igual y lo avisa en el log: no baja fotos y el resto funciona.
- **Logs.** Una línea por ciclo (`[imagenes] fotos del ciclo: 12
  guardada(s), 140 ya estaban, 3 pendiente(s) para el próximo ciclo.`) y un
  renglón por cada foto que falla, con el motivo y el host (nunca el link
  completo). Mientras se bajan, "Actualizar ahora" muestra la fase
  "Guardando fotos" (o "Guardando fotos pendientes", al principio) con su
  contador; esas fases no mueven el porcentaje global, que queda donde lo
  dejó la fase anterior.
- **Backup.** `data/monitoring.db` se respalda como siempre. `data/media/`
  se copia aparte, como cualquier carpeta, aun con la app corriendo (cada
  archivo se escribe una vez y no cambia más). Si se restaura la base sin la
  carpeta no se rompe nada: las fotos que faltan muestran "Imagen no
  disponible" y el refresco por URL las vuelve a bajar mientras el posteo
  tenga menos de 60 días. La carpeta se puede borrar entera sin afectar el
  resto de la app. No hay borrado automático de fotos viejas.
- Código en `src/postImages.js` (descarga y copias), `src/postImageSync.js`
  (enganche con el ciclo y la base) y `src/postImageRoutes.js` (ruta y
  listado); tests en `test/postImages*.test.js` (red simulada e imágenes
  generadas: ni Apify ni descargas reales); SDD en
  `openspec/changes/monitoreo-fotos/`.

### Benchmark por perfiles en lotes (`BENCHMARK_MODE`)

Desde diciembre 2026 las publicaciones con las que se calculan las medianas
de una cuenta salen de su perfil con `apify/instagram-scraper`
(`resultsType: 'details'`), siempre con ese actor y con cualquier
`IG_ACTOR`: cada perfil es UN resultado, 0,0023 usd contra los 0,0075 de la
consulta de perfil de apidojo (15 posteos), y trae los seguidores y las
últimas 12 publicaciones con sus likes, comentarios, tipo y fecha (prueba
real del 30/11/2026 con 3 cuentas, 16 segundos; un "me gusta" oculto llega en
-1 y queda sin dato). `BENCHMARK_MODE=posteos` (`src/benchmarkMode.js`,
validado al arrancar) deja el camino anterior intacto: volver atrás es
cambiar una línea del `.env`.

- Las cuentas van en lotes de 10 por corrida (`BENCHMARK_PROFILES_PER_RUN`),
  por el flujo asincrónico (la fila de `apify_calls` tiene el id del run y su
  costo se concilia) y con `benchmarkLimiter`. El run lleva su tope (240 s):
  si Apify lo corta, se usa lo que alcanzó a dejar.
- Las medianas se calculan igual que antes (5 publicaciones o más, 90 días,
  por tipo y general; los seguidores y las métricas de lo ya guardado salen
  de la misma respuesta). Con 12 publicaciones en vez de 15, algunas cuentas
  se quedan sin la mediana de un tipo y usan la general. A cuáles se les
  calcula y cada cuánto no cambió.
- Una cuenta privada, inexistente o sin publicaciones deja la marca del
  intento, como siempre. Una que NO vino en la respuesta (o vino sin sus
  publicaciones) sigue en la cola y recién a la segunda vez seguida queda
  marcada (`benchmark_sin_respuesta:…` en `refresh_state`). Un lote que falla
  deja a sus cuentas para el ciclo siguiente y no frena a los demás.
- `scripts/recalc-account-stats.js` usa los mismos lotes y muestra el costo en
  dólares antes de confirmar.

### Benchmark y refresco de métricas en paralelo

`refreshStaleAccountStats` (`src/accountStats.js`) y `refreshPostMetrics`
(`src/metricsRefresh.js`) lanzan todas sus cuentas (el benchmark por
perfiles, sus lotes de cuentas; el refresco por URL, sus lotes de URLs) juntas
con `Promise.allSettled`, igual que la detección con sus fuentes, en vez de un
`for` secuencial. Cada uno regula cuántas llamadas van a la vez con SU
PROPIO limitador (`benchmarkLimiter`, `refreshLimiter`; mismo valor de
`APIFY_MAX_CONCURRENT`, instancia separada del `apifyLimiter` de
`src/apify.js` — ver más abajo "Cuelgue real (~30 min)..." para por qué
NUNCA tiene que ser la misma instancia). Los topes por ciclo
(`MAX_ACCOUNTS_PER_CYCLE`, `MAX_ACCOUNTS_PER_REFRESH`),
la prioridad de posteos recientes del refresco, `rememberFollowers`, el
registro de costos, las escrituras a la base y el detector de saltos
siguen igual; solo cambia que las cuentas se piden en paralelo. Corte por
cuota: apenas una llamada devuelve `QUOTA_EXCEEDED`, un flag compartido
hace que ninguna cuenta todavía no arrancada llegue a llamar a la fuente
(las que ya estaban en vuelo terminan). El benchmark automático (antes solo
lo tenía el refresco) ahora también corta así, en vez de reintentar cada
cuenta igual hasta agotar la lista.

### Cuelgue real (~30 min) y diagnóstico: dos limitadores nunca deben ser el mismo

Un ciclo real quedó colgado ~30 minutos y hubo que matar el proceso a mano.
Causa: la primera versión de "benchmark y refresco en paralelo" (arriba)
envolvía cada cuenta en el MISMO `apifyLimiter` que usa `runActorSync` más
adentro. Con `APIFY_MAX_CONCURRENT` cuentas en vuelo ocupando **todos** los
cupos de ese limitador, cuando cada una intenta su propia llamada real a
Apify, esa llamada pide OTRO cupo del mismo limitador — que ya está
agotado por las propias cuentas que están esperando esa llamada. Ninguna
termina nunca: un deadlock real, no un cuelgue de red.

**Arreglo**: `accountStats.js` y `metricsRefresh.js` tienen su propio
limitador (`benchmarkLimiter`, `refreshLimiter`; mismo valor de
`APIFY_MAX_CONCURRENT`, instancia **separada** de `apifyLimiter`). Compartir
el número entre capas está bien; compartir la cola no. `src/concurrencyLimiter.js`
documenta esto en su encabezado, y `test/concurrencyLimiter.test.js`
reproduce el deadlock con capas iguales y confirma que capas separadas no
cuelgan.

**Diagnóstico agregado** (siempre activo, sin flag de `DEBUG`):
- `[ciclo] inicio`/`[ciclo] fin` (trigger, plataforma, duración, resultado) en `src/scheduler.js`.
- `[fase] arranca`/`[fase] termina` (duración, N ok, N error) en `src/monitoringProgress.js`, cada vez que una fase empieza o cede lugar a la siguiente.
- `[apify] →`/`[apify] ←` por cada llamada real (fase, target, actor; al resolver, ok/error, duración, items) en `src/apify.js`.
- `[limiter:<nombre>]` cuando una tarea espera cupo, lo adquiere o lo libera (activos/cola), en cualquier `createLimiter`.
- `[heartbeat]`: si pasan 15s sin que termine ninguna llamada mientras un ciclo está en curso, un snapshot de la fase actual y qué target tiene cada tarea activa en `apifyLimiter`, `benchmarkLimiter` y `refreshLimiter` — se repite cada 15 s durante el primer minuto sin actividad y después una vez por minuto (una búsqueda larga no llena el log).
- `APIFY_CALL_TIMEOUT_MS` (default 300000, piso 1000; era 120000 y hubo consultas reales de más de 100 s que quedaban al borde): cada llamada a Apify se corta a los ms configurados si no respondió, libera su cupo y queda en `apify_calls` con `error='TIMEOUT'`, sin tirar abajo el resto del ciclo. El tope es contra el cuelgue, no contra una consulta lenta. Desde noviembre 2026, en el flujo asincrónico la fila conserva el id del run (el run sigue en Apify y su costo se concilia), y las búsquedas del monitoreo no usan este tope sino `SEARCH_WAIT_MS`: lo que no termina a tiempo queda esperando y se levanta en la corrida siguiente (ver "Detección por fuente").
- `[ciclo] fin` dice cómo salió la corrida: `resultado=ok`, o `resultado=incompleta — instagram: fallaron 6 de 8 búsquedas: «macri» HTTP_502, …`.

### Detección por fuente: ventana, espera y estado de la corrida (noviembre 2026)

Rama `ventana-por-fuente`, SDD en `openspec/changes/ventana-por-fuente/`.

**Qué pasó.** El 6 y el 16 de noviembre de 2026 (corridas #55 y #56 del
piloto, la segunda después de diez días apagado) las búsquedas tuvieron que
mirar varios días hacia atrás y tardaron más que los 300 s que la app las
esperaba: se cortaron cuatro de ocho y seis de ocho. Tres cosas salieron
mal a la vez:

- La corrida figuró como buena y la marca de "última detección exitosa",
  que era una sola para toda la red, avanzó igual: la corrida siguiente ya
  no volvió a pedir esos días. Quedó un hueco del 5 al 15/11.
- Las búsquedas cortadas siguieron en Apify, terminaron bien y se cobraron
  (US$ 1,58 en once corridas), pero la app no había guardado su id: ni las
  publicaciones ni el gasto quedaron en ningún lado.
- Lo que el clasificador descartaba no quedaba anotado: cada corrida volvía
  a clasificar los mismos descartados.

**Qué cambió.** Cada consulta de detección (una búsqueda de Instagram; en
X, cada cuenta, hashtag y keyword) es una "fuente" con su propio registro:

- **Marca por fuente.** Cada búsqueda guarda su última detección exitosa
  (`detection_last_success:<red>:<tipo>:<clave>` en `refresh_state`) y
  retoma desde ahí (`monitor.detectionWindowFor`): si una falla, solo ella
  vuelve a pedir esos días. Sin detección previa mira `MONITOR_LOOKBACK` (1
  día); nunca más atrás que `MONITOR_LOOKBACK_MAX` (30 días) ni menos que
  `MONITOR_MIN_WINDOW` (1 día). La marca avanza solo si la búsqueda
  respondió y sus publicaciones quedaron procesadas. Sacar un término, o
  darlo de alta de nuevo, borra su marca. La marca de la red se sigue
  escribiendo (cuando todas las fuentes avanzaron) para poder volver al
  código anterior.
- **Espera larga, y lo que no termina se levanta después.** Las búsquedas
  comparten UNA espera de `SEARCH_WAIT_MS` (15 minutos) por corrida. La app
  guarda el id de cada corrida de Apify apenas arranca; si una búsqueda no
  terminó a tiempo queda "esperando" y, al empezar la corrida siguiente, la
  app baja su resultado y lo pasa por el mismo camino de siempre (detalle,
  clasificación, guardado). No se pierde ni se paga dos veces: mientras esa
  corrida siga en Apify, ese término no se vuelve a buscar. Apify corta
  cada búsqueda a la hora (`SEARCH_RUN_TIMEOUT_SECS`), y si la corta se usa
  lo que dejó.
- **Tope por término.** El tope de resultados de cada búsqueda sale de lo
  que ese término suele traer (el doble de su mejor hora reciente, por las
  horas que se piden), entre `SEARCH_RESULTS_LIMIT` y `SEARCH_RESULTS_MAX`
  (2.000). Si igual lo llena, se hace una segunda consulta con cuatro veces
  el tope, mientras entre en `SEARCH_EXTRA_MAX_USD_PER_CYCLE` (US$ 2 por
  corrida). El actor no devuelve los resultados por fecha: un tope lleno no
  deja afuera "lo más viejo" sino una parte de cada día.
- **Lo pagado no se tira.** Al actor solo se le puede pedir "desde tal día"
  (`until`, un día entero): la app se queda con todo lo publicado desde ese
  día, que es lo que se pagó. Antes recortaba en "ahora menos N días" y
  descartaba el resto.
- **La corrida dice cómo salió.** Cada consulta deja una fila en
  `monitoring_run_sources` (estado, motivo, ventana, tope, resultados,
  nuevos, id de la corrida de Apify) y `src/runStatus.js` saca de ahí el
  estado de la corrida: `ok`, `incompleta` (alguna búsqueda falló, quedó en
  Apify, la cortó Apify o llenó su tope), `cortada` (cuota), `en curso` o
  `interrumpida`. La pantalla lo muestra en el recuadro de "Actualizar
  ahora", la barra superior, el Pipeline y el inicio, con qué búsquedas
  fallaron y por qué, en palabras ("no respondió a tiempo", "Apify
  respondió con un error (502)"). Un fallo del benchmark, del refresco o de
  las fotos no marca la corrida como incompleta.

**Cuánto puede durar una corrida.** Con `APIFY_MAX_CONCURRENT=10` las ocho
búsquedas corren a la vez y la detección dura como mucho `SEARCH_WAIT_MS`
(15 minutos, también con las segundas consultas). Después vienen el detalle
(hasta 5 minutos), la clasificación (unos 2 segundos por publicación nueva)
y el benchmark y el refresco de siempre. Para acortarla, bajar
`SEARCH_WAIT_MS`: lo que no llegue queda esperando y entra en la corrida
siguiente.

**Lo que está medido y todavía no se decidió.** Sonda autorizada del
16/11/2026 (US$ 0,43), búsquedas "macri" y "GCBA":

| Ventana pedida | De lo conocido de las últimas 24 h, trajo | Tardó | Costó |
|---|---|---|---|
| 1 día | 3 a 5 % y 15 a 20 % | 27 y 84 s | 0,017 y 0,021 |
| 3 días | 10 % y 2 % | 62 y 20 s | 0,025 y 0,015 |
| 7 días | cerca del 75 % | 7 y 11 min | 0,21 y 0,14 |

(Los rangos son de dos cuentas hechas por separado, con universos apenas
distintos. "Lo conocido" es la unión de todas las pasadas: lo que el actor
no devuelve nunca no se ve, así que los porcentajes son techos.)

Con la ventana de 1 día (la de siempre) el actor devuelve una fracción
chica de lo publicado; con 7 días, cerca del 70 % de lo que se estima que
existe por pasada, y dos pasadas juntas, entre el 91 y el 95 %. Ninguna
ventana trae todo de una vez. Y lo que se le escapa a la pasada corta no es
solo lo chico (comprobación del 20/11/2026, la corrida #57 de 1 día contra
todo lo conocido de esas horas, unas 480 publicaciones): trajo 7 u 8 de las
10 de más likes y comentarios, pero la mitad del decil de arriba y de las
de cuentas de más de 100 mil seguidores (17 de 31), un tercio de las de más
de 1.000 interacciones, y de tres de los seis términos casi nada. Y la #57
fue una corta excepcional: trajo 105 resultados, cuando la mediana de las
cortas del piloto es 19. Una sola pasada honda trajo de 7 a 10 de las 10 de
más impacto de su término y del 70 al 85 % de todo: una segunda honda en el
día suma rapidez (lo que una pasada no trajo aparece en la siguiente), no
cobertura final.

**Corridas hondas.** Una búsqueda de 7 días cuesta bastante más (se paga
cada resultado, también los ya vistos, que no se vuelven a clasificar), así
que no todas las corridas son hondas: se elige en qué horas del cron
(`src/deepRun.js`).

- `MONITOR_DEEP_HOURS=8,16`: las horas (hora local del server, como
  `MONITOR_CRON`) en las que la corrida programada es honda. Cambiar cuántas
  hondas hay por día es cambiar este valor ("8", "8,16", "8,12,16,20"). Sin
  esta variable no hay corridas hondas y todo queda como siempre.
- `MONITOR_DEEP_WINDOW=7 days`: la ventana honda. En una corrida honda es la
  ventana mínima de todas las búsquedas, en vez de `MONITOR_MIN_WINDOW`.
- `MONITOR_DEEP_SKIP=gobierno porteño, gobierno de la ciudad`: búsquedas que
  las hondas no consultan; van solo en las cortas y en "Actualizar ahora". No
  cuentan como falla, y la corta siguiente retoma desde su última detección.
  Vacía, las hondas consultan todas. Es para términos genéricos: del 24 al
  30/11/2026 esas dos trajeron 525 de las 900 publicaciones nuevas por día y
  solo por ellas llegó el 17 % de lo relevante (el 3 % de lo que nombra a Jorge
  Macri). En las cortas traen poco: es un recorte de cobertura, a propósito.
- Si pasaron más de 24 horas desde la última corrida honda terminada (la
  máquina estuvo apagada, o todavía no hubo ninguna), la próxima corrida
  programada es honda aunque no sea su hora.
- "Actualizar ahora" es siempre corta.
- No cambia nada en pantalla. El log dice de cada corrida si es honda o
  corta y cuánto se estima que cuestan sus búsquedas, y cuándo es la próxima
  programada y de qué tipo:

```
[ciclo] inicio (trigger=cron, plataforma=instagram, honda: ventana mínima de 7 días, por la hora)
[monitor] instagram: corrida honda (ventana mínima de 7 días, por la hora) · 8 búsquedas · costo estimado US$ 1,38 (como mucho US$ 5,72 si todas llenan su tope, más hasta US$ 2,00 en segundas consultas)
[ciclo] próxima corrida programada: 20/11 12:00 · corta
```

Costo estimado (medido en noviembre 2026 con 8 búsquedas): una corrida
honda, entre US$ 1,2 y 1,5; una corta, unos 0,13 (la más cara, 0,17). Con
hondas a las 8 y a las 16 y cortas a las 12 y a las 20, entre US$ 80 y 110
por mes en búsquedas (con las cuatro cortas eran unos 16 a 20); cada honda
diaria son unos US$ 37 a 41 por mes. La primera honda llena los topes y
hace hasta dos segundas consultas (unos US$ 0,5 más, una sola vez; esa
corrida queda "incompleta", con dos o tres búsquedas en "tope lleno");
después el tope de cada término ya sale de su volumen. A eso se suma
clasificar lo nuevo: la primera honda manda al modelo casi todo lo de 7
días (unas 1.900 publicaciones, más de una hora) y después son unas 200 a
350 por día. En esa primera honda el log avisa que el estimado puede quedar
corto ("N sin consultas de esa ventana"): todavía no hay ninguna consulta
de 7 días de la que sacarlo.

**Lo que corrigió la revisión antes del PR** (20/11/2026, por áreas, con un
segundo agente intentando refutar cada hallazgo; 20 confirmados, un commit
por arreglo):

- *Marcas*: agregar una búsqueda que ya está no le borra la marca; dos
  términos con la misma clave («gcba» y «#gcba») son la misma fuente; las
  keywords de X no heredan la marca de la red; si falla el detalle de los
  resultados sin texto, la búsqueda que los trajo no avanza.
- *Lo que queda en Apify*: una corrida que Apify corta siempre también
  cuenta para "parcial dos veces seguidas"; una levantada que había llenado
  su tope queda marcada; no se cierra si le quedaron resultados sin
  procesar; un corte al leer la respuesta de Apify se reintenta en vez de
  pagar de nuevo; la guarda no deja un run sin dueño; el costo real no se
  concilia con el run recién terminado.
- *Tope*: la historia de un término incluye consultas de una ventana
  parecida (seis cortas no borran la honda) y no depende del `lower()` de
  SQLite; una segunda consulta que no llegó a arrancar devuelve su lugar en
  el techo; un tope lleno dice si lo que falta sigue en Apify o ya se
  levantó.
- *Textos*: un término salteado porque sigue en Apify no cuenta como
  "falló"; una levantada a medias no cuenta como "respondió"; el tooltip
  del Pipeline no dice "que fallaron" si nada falló; en el inicio el estado
  es el de la corrida de esa hora; "Actualizar ahora" no devuelve motivos
  en código; el log avisa cuando el costo estimado sale extrapolado.

**Lo que quedó afuera.** Las publicaciones recuperadas a mano de las
corridas #55 y #56 no se importaron (decisión del dueño); su costo se puede
asentar con `node scripts/costo-apify.js --asentar` (ver "Costo en Apify
del monitoreo").

**Para volver atrás.** El código anterior funciona con la base ya migrada
(las columnas y la tabla nuevas no le molestan) y encuentra la marca de la
red al día. Una búsqueda que hubiera quedado esperando ya no la levanta
nadie.

### Separación por plataforma: la url manda

Regla del producto: una publicación de X nunca se muestra ni se procesa en
la solapa de Instagram, ni al revés. Toda la app ya filtra por la columna
`plataforma` de `detected_posts` (cada solapa manda `?plataforma=` y cada
consulta la usa), pero eso protege la lectura; lo que garantiza que la
etiqueta sea correcta es el guard al **escribir**:
`src/platforms/urlPlatform.js` (`platformForUrl(url)` → `'instagram'` |
`'x'` | `null` por el dominio, subdominios incluidos) y `db.saveDetectedPost`,
que rechaza con `code: 'PLATAFORMA_INCONSISTENTE'` un posteo cuya url es de
otra red que su `plataforma`. Un dominio desconocido no se valida (no es
"Instagram por defecto"). El ciclo (`runMonitoringCycle`) atrapa ese error,
loguea `descartado` y sigue con los demás posteos: un adapter que devolviera
un link ajeno no tira abajo la corrida ni contamina la otra solapa. El
módulo no tiene dependencias porque lo requiere `db.js` (el registro de
adapters lo re-exporta).

**Análisis de publicación**: el mismo módulo tiene `checkAnalyzeUrl(url,
plataforma)`, que `POST /api/analyze` corre con `'instagram'` y
`POST /api/x/analyze` con `'x'` **antes** de pedirle nada a Apify o a Grok.
Un link de otra red responde 400 con "Esta sección solo analiza
publicaciones de Instagram." (o "…de X."), más "Usá la solapa de X/Instagram"
si el dominio es de la otra red conocida; un link de la red pero que no es
una publicación (perfil, story) recibe el mensaje de formato con ejemplo, y
lo que no es una url también. El cliente (`analysis.js`, `x-analysis.js`)
repite solo el chequeo de dominio para avisar al instante sin request; el
server es quien manda.

**Acciones de la tabla**: ignorar (`POST /api/monitoring/posts/:id/ignore`)
y corregir sentimiento (`PATCH /api/monitoring/posts/:id`) van por id **y**
plataforma (`db.ignorePost(id, plataforma)`, `db.updateSentiment(id,
sentiment, plataforma)`): un id de otra red responde 404 y no toca nada,
aunque los ids ya sean únicos entre redes. Sin plataforma, las funciones
tiran: no hay default a Instagram.

**Sin defaults a Instagram, en ningún lado.** Antes, varias funciones
asumían `'instagram'` cuando no les pasaban la plataforma
(`saveDetectedPost`, `listDistinctPostAccounts`, `updateFollowersForAccount`,
`listAccountsDueForRefresh`, `get/is/markSearchSeen`, `loadConfig` y las
altas/bajas de cuentas, keywords y búsquedas, `backfillClassification`,
`computeAccountStats`, `classifyPostAgainstBenchmark`, `buildAccountUniverse`,
`runActorSync`, y el middleware de `/api/monitoring`). Era la única vía
realista para que algo de X terminara etiquetado como Instagram: un llamador
nuevo que olvidara el parámetro. Ahora todas tiran `"<función>: falta
plataforma (instagram | x); no hay default."` y el middleware responde 400
`Falta el parámetro plataforma` — salvo en las rutas que no filtran por
plataforma (`/status`, `/progress`, `/counts`, `/costs`), que la aceptan pero
no la exigen. `scripts/recalc-account-stats.js` (solo Instagram) la pasa
explícita. Las lecturas "todas las plataformas" (`listDetectedPosts` y
`listUnclassified` sin `plataforma`, `countRecentPosts(days)`) siguen
existiendo para el dashboard y scripts: no defaultean a una red, devuelven
todas. Test: `test/plataformaObligatoria.test.js`.

### Septiembre 2026: cambio de actor de monitoreo

El monitoreo de Instagram pasó de `apify/instagram-scraper` a
`apidojo/instagram-scraper-api` (rama `actor_apidojo`). **Por qué**: el actor
oficial cobra por resultado (2,30 usd por 1.000 en plan Starter, y un
hashtag paga siempre el tope completo) y no tiene búsqueda por palabra
clave, que es la fuente que faltaba para ver menciones fuera de las cuentas
y hashtags que ya conocíamos. apidojo cobra por consulta con posteos
incluidos (una cuenta o un hashtag cuestan lo mismo traigan lo que traigan),
no necesita login ni cookies, trae los seguidores del autor en cada posteo
de perfil y tiene la búsqueda nativa de Instagram.

**Qué se conservó**:

- El análisis de una publicación (comentarios, `src/apify.js`) siguió con
  `apify/instagram-scraper`: apidojo no devuelve comentarios. Desde la fase
  G la publicación sigue con ese actor y los comentarios van con
  `apify/instagram-comment-scraper`, el único que trae las respuestas.
- La forma de los datos: `detected_posts.id` (id numérico de Instagram) y
  `url` (`/p/{code}/`) son los mismos en los dos actores, verificado contra
  una corrida real; el dedupe y el refresco de métricas siguen matcheando y
  `post_type` usa los mismos valores (`reel`, `imagen`, `carrusel`). No se
  migró ningún dato.
- El contrato del adapter: el orquestador, el benchmark, el refresco, la
  base y el frontend no saben qué actor hay abajo. `IG_ACTOR=apify` vuelve
  al actor anterior con el comportamiento exacto de antes
  (`src/platforms/instagramApify.js` es el código viejo movido sin cambios).
- La cola de runs simultáneos, el reintento del 402 y el registro de costo,
  que ahora distingue actor y tipo de consulta y guarda el costo real.

**Qué cambió al pasar**: `until` (fecha) en vez de `onlyPostsNewerThan`, con
descarte del lado nuestro de lo anterior a la ventana real y de los fijados
viejos; topes por tipo de fuente (`MONITOR_ACCOUNT_LIMIT`,
`MONITOR_HASHTAG_LIMIT`, `SEARCH_RESULTS_LIMIT`) en vez de
`MONITOR_RESULTS_LIMIT`; seguidores desde los posteos en cualquier fase en
vez de una consulta de perfil aparte; la lista `searches` y la fase
`busqueda`. Validar una cuenta o un hashtag al agregarlos cuesta 0,005 y
0,015 usd respectivamente (antes, un resultado cada uno).

**Lo que quedó en el actor oficial además del análisis**: el detalle de los
resultados de búsqueda. La búsqueda de apidojo devuelve los posteos sin
caption ni contadores; se probó pedir el mismo reel por URL a los dos
actores y los dos traen el texto, pero el oficial cobra 0,0023 por posteo y
acepta varias URLs en un run, contra 0,005 por posteo de apidojo. Por eso
`fetchPostDetails` va siempre por `apify/instagram-scraper`, con cualquier
`IG_ACTOR` (`SEARCH_ENRICH_LIMIT`, tabla `search_seen`).

**Para volver al actor anterior**: `IG_ACTOR=apify` en el `.env` y reiniciar
el server. Las búsquedas por palabra clave configuradas quedan guardadas
pero se ignoran (con un aviso por ciclo) hasta volver a apidojo.

### ¿Qué modelo usa cada tarea?

Desde septiembre 2026 hay **un solo modelo** para todo el LLM (análisis de
publicación, clasificación del monitoreo, subcategoría de reclamos e
importador):

| `anthropic` | `openrouter` |
|---|---|
| `claude-sonnet-5` | `anthropic/claude-sonnet-5` |

Es **el mismo modelo** en ambos proveedores: OpenRouter sólo cambia el
formato del id (prefijo del proveedor). Cambiar `LLM_PROVIDER` no cambia qué
modelo se usa.

Para pisarlo: `CLAUDE_MODEL` con `anthropic`, `OPENROUTER_MODEL` con
`openrouter`. Tiene que soportar structured outputs (el análisis y el
clasificador los usan) — verificalo en https://openrouter.ai/models (debe
listar `structured_outputs`). `CLASSIFIER_MODEL` y
`OPENROUTER_CLASSIFIER_MODEL` (el modelo clasificador aparte, Haiku, de
antes) ya no existen: si siguen en el `.env` se ignoran, con un aviso al
arrancar.

`LLM_PROVIDER` sólo acepta `anthropic` u `openrouter`: cualquier otro valor
aborta el arranque en vez de caer en un default silencioso. Lo mismo si falta
la clave del proveedor elegido. Al arrancar, el servidor imprime el proveedor
activo y el modelo.

`OPENROUTER_BASE_URL` (default `https://openrouter.ai/api/v1`) permite apuntar
a cualquier gateway compatible con OpenAI, no sólo a OpenRouter.

El costo por análisis es bajo: son unos pocos miles de tokens de entrada
(comentarios) y ~2-3 mil de salida (el reporte).

> **Pendiente — costo estimado en la UI con OpenRouter.**
> `finalizeLlmUsage` (`src/llm/estimateCost.js`) sólo aplica la tabla de
> tarifas cuando el proveedor es `anthropic`. Con `openrouter` el costo sale
> del campo `cost` que devuelve la API; si esa respuesta no lo trae, la UI
> muestra el costo vacío en vez de estimarlo. Workaround: setear
> `LLM_INPUT_USD_PER_MTOK` / `LLM_OUTPUT_USD_PER_MTOK` en `.env`, que tienen
> prioridad sobre todo lo demás. Queda para resolver aparte.

> **Pendiente — la `tematica` de los reclamos no se persiste.**
> `RECLAMO_GEO_SCHEMA` (`src/analysisSchema.js`) obliga al LLM a devolver una
> `tematica` por reclamo: una etiqueta libre y corta ("bache profundo", "luz
> quemada"), más específica que la `categoria`, que es un enum cerrado. Pero la
> tabla `reclamos` no tiene columna para ella: se usa para armar el reporte y
> se descarta al guardar. Si se quisiera filtrar o agrupar por temática fina en
> el mapa, hay que agregar la columna con el mismo patrón incremental que ya
> usa `src/db.js` y pasarla en `buildReclamosFromAnalysis`. Queda para resolver
> aparte.
>
> Distinto es el caso de las columnas del Excel de X (`visualizacion`,
> `c_likes`, `c_retweets`, `c_replies`, `reclamo_reiterado`, `sentimiento`):
> ésas **se descartan a propósito** al importar y no hay intención de guardarlas.

### Categorías y subcategorías de reclamos

El esquema es de **dos niveles**: categoría (26) + subcategoría (85). Vive en
**`config/categorias-reclamos.json`**, no en el código — lo define el cliente y
va a cambiar. El archivo fuente es [`design/CATEGORIAS.pdf`](design/CATEGORIAS.pdf).

Para agregar, sacar o renombrar una categoría **alcanza con editar ese JSON**.
No hay que tocar código ni migrar la base, porque:

- `categoria` y `subcategoria` **no tienen `CHECK`** en la tabla. SQLite no sabe
  alterar un `CHECK`: si la lista estuviera en el esquema, cada cambio del
  cliente obligaría a reconstruir la tabla.
- La validación vive en `src/categoriasConfig.js`, y todo lo que se guarda pasa
  por `normalizeClasificacion()`, llamada desde `db.upsertReclamo()`.

`estado`, `plataforma` y `geo_status` **sí** conservan su `CHECK`: son listas
cortas, estables y definidas por el equipo, no por el cliente.

Reglas de validación, en orden:

| Caso | Resultado |
|---|---|
| Par (categoría, subcategoría) válido | Se guarda tal cual |
| Difiere en mayúsculas o acentos | Se resuelve al texto canónico |
| Categoría del esquema viejo | Se traduce por alias (tabla en `categoriasConfig.js`) |
| Subcategoría que no pertenece a esa categoría | Categoría + **subcategoría vacía** |
| Categoría inexistente | **`Coyuntura / Otros`** |

Todo ajuste se loguea con el id de la fila, para poder rastrearlo.

> **Por qué los alias son una tabla explícita y no una normalización.** El
> archivo histórico trae `"Recuperción de Propiedes "` — dos typos y un espacio
> final — que plegado da `recupercion de propiedes`, distinto de
> `recuperacion de propiedades`. Trim + minúsculas + sin acentos **no** las une:
> el error está en las letras. Por eso los dos textos crudos están mapeados a
> mano a `Seguridad`.

#### Migrar reclamos del esquema viejo

`scripts/migrate-categorias.js` traduce las filas que quedaron con las 9
categorías viejas. Guarda el estado anterior en la tabla `categorias_backup`,
así el revert no depende de acordarse del mapeo:

- `node scripts/migrate-categorias.js --dry-run` — muestra qué haría
- `node scripts/migrate-categorias.js` — migra
- `node scripts/migrate-categorias.js --revert` — vuelve atrás

Es idempotente: correrlo dos veces no duplica ni rompe nada.

### Importar reclamos desde Excel o CSV

```
node scripts/import-reclamos.js data/import/<archivo> [--dry-run] [--muestra N] [--limit N] [--si]
```

- `--dry-run` procesa todo y muestra el resultado **sin escribir en la base**
  (tampoco en la caché de geocoding).
- `--muestra N` toma **N filas válidas por categoría** en vez de importar todo.
  "Válida" = el LLM le encontró una dirección accionable. Si una fila no la
  tiene, sigue buscando hasta juntar las N o llegar al tope de **5N filas
  evaluadas** por categoría; si no llegó, avisa cuántas consiguió.
- `--limit N` procesa sólo las primeras N filas (para probar barato).
- `--si` saltea la confirmación (para correr desatendido).
- `--map campo=Columna` fuerza el mapeo de una columna.

Antes de llamar al LLM muestra el **costo estimado** y pide confirmación.

**El resumen distingue por qué cada fila llega o no al mapa**, que es lo que
permite ver si el pipeline anda bien o si hay algo roto:

| Motivo | Qué significa |
|---|---|
| con pin | Geocodificada ok, aparece en el mapa |
| sin dirección accionable en el texto | El texto no menciona un lugar al que mandar una cuadrilla |
| con dirección detectada, USIG no la resolvió | Había dirección, pero USIG no le pudo dar un punto |
| con dirección detectada, USIG no la resolvió | Había dirección, pero USIG no le pudo dar un punto (`no_encontrada`) |
| fuera de CABA | Dirección real, de otro partido |
| geocoding pendiente | Falla transitoria de USIG; lo reintenta el worker |

Que **la mayoría de las filas no termine en pin es lo esperable** con este tipo
de dato: las direcciones vienen incompletas, ambiguas o directamente no hay. Un
20–30% de pines sobre el total es normal. El importador geocodifica durante la
corrida (no deja todo en `pendiente`) justamente para poder informar el motivo
de cada fila en el momento, y muestra ejemplos de cada uno.

En modo `--muestra`, las filas evaluadas que quedaron afuera se reportan aparte
con ejemplos: son las que dicen si el criterio de "ubicación accionable" está
bien calibrado o si está descartando de más.

**Detección de columnas.** Busca por nombre tolerando variantes
(`texto|comentario|contenido|mensaje|hit_sentence`, `fecha|date|mes`,
`autor|usuario|cuenta`, `link|url|enlace`, más `direccion`, `categoria`,
`x`, `y`, `comuna`). Si falta alguna obligatoria, **lista las que encontró y
pide el mapeo**, sin escribir nada.

**Qué hace con cada fila:**

| Problema del archivo | Qué hace el importador |
|---|---|
| Texto en mojibake (`QuÃ©`) | Lo repara. Si más del 10% no es reparable, **aborta**: texto corrupto clasifica mal y queda mal para siempre |
| Coordenadas sin punto decimal | Prueba el valor tal cual; si no cae en CABA, inserta el decimal; si tampoco, descarta y manda a USIG |
| Categorías viejas o con typos | Las traduce por la tabla de alias de `categoriasConfig` |
| Fecha con sólo el mes (`ABRIL`) | Guarda el día 1 y marca `precision_fecha = 'mes'` |
| Fecha completa | `precision_fecha = 'exacta'` |
| Columna `direccion` poco confiable | La usa como **pista**; manda el texto y deja que el LLM decida |

**Ninguna fila se pierde.** Las que no llegan al mapa se guardan igual, con el
`geo_status` que explica por qué — incluidas las que en modo `--muestra` quedaron
fuera de la muestra. Saber qué proporción de reclamos **no** es geolocalizable
es un dato en sí mismo, y si algún día mejora la extracción hay contra qué medir
sin volver al archivo.

Se distinguen dos motivos que antes colapsaban en uno:

- `sin_direccion` — el texto no menciona un lugar accionable.
- `no_encontrada` — había una dirección, pero USIG no le pudo dar un punto.

La dirección original del archivo se guarda igual en `direccion_detectada`,
aunque el modelo la descarte, para poder auditar si el criterio está
descartando de más.

**Deshacer una importación.** `--revert` borra las filas que vinieron de ese
archivo, sin tocar el resto de la base:

```
node scripts/import-reclamos.js data/import/<archivo> --revert [--dry-run]
```

Cada fila importada guarda su archivo de origen en `import_origen`. Lo detectado
por el monitoreo o por el análisis de publicaciones tiene ese campo en `NULL` y
nunca se ve afectado, así que revertir una importación que salió mal no exige
restaurar un backup entero.

> **Por qué la columna `direccion` es una pista y no la verdad.** En el
> histórico de X, esa columna salió de un extractor ingenuo: "hasta las **18h**"
> produjo *"Carreras, Santiago de las 18"*, "antes de las **7am**" produjo
> *"...de las 7"*, y "mi hijo vive en **España**" produjo *"España Av."*. En el
> 28% de las filas el nombre de calle **no aparece en ningún lado del texto**, y
> 178 filas comparten la misma calle inventada por la frase "las N". Importarla
> tal cual llenaría el mapa de pines precisos en lugares equivocados.

**Idempotencia y dedupe.** La clave es **link + dirección + categoría**, no sólo
el link: un mismo tuit puede citar varias direcciones, y también aparecer dos
veces con categorías distintas (un texto puede tocar higiene y seguridad a la
vez). Correr el importador dos veces hace upsert, no duplica.

### Georreferenciación de reclamos (fase H)

Un reclamo es un **problema en algún lugar con nombre**: una calle con
altura, un cruce, una plaza, una estación, una villa, un barrio. Sin ningún
lugar no hay reclamo (el comentario sigue contando como pedido en el
análisis). El modelo **solo extrae** el lugar; las coordenadas las resuelve
el servidor, nunca el modelo. Metodología de
`martsbecerra/georreferenciacion`, portada a Node; el registro completo está
en `openspec/changes/geo-pro/`.

En Instagram el modelo devuelve la `ubicacion` ya separada en campos
(`tipo`: `calle_altura` | `cruce` | `lugar` | `villa` | `barrio` | `lineal`
| `ninguna`, con `calle`, `altura`, `calle2`, `nombre_lugar`,
`barrio_o_comuna`, `texto_original`, `confianza` y `fuera_de_caba`). X y el
importador siguen mandando el texto de siempre (`tipoUbicacion`), que pasa
por el mismo resolver como texto libre.

El resolver (`src/geo/resolver.js`) prueba en este orden:

| Qué nombra | Cómo se ubica | `precision` | En el mapa |
|---|---|---|---|
| Una villa o barrio popular ("la 1-11-14", "la 31") | Centroide del área (datos abiertos del GCBA) | `area` | Pin con halo grande |
| Calle y altura ("Juramento 3109") | USIG | `puntual` | Pin sólido |
| Un cruce ("Nazca y Rivadavia"; un tramo, por su primera esquina) | USIG | `cruce` | Pin sólido |
| Un lugar ("plaza Constitución", "la cancha de Huracán") | Índice de lugares: plazas, estaciones de subte y tren de la Ciudad, hospitales, clubes, espacios culturales, escuelas (solo con "escuela", "colegio"…) y `lugares_extra` (estadios, hitos) | `lugar` | Pin con halo |
| Solo un barrio o una comuna ("los locales de Once") | Barrio oficial (con los nombres de uso: Once → Balvanera) | `ninguna` | Sin pin; cuenta en "Por comunas" |

Lo que no se ubica queda con su motivo (`motivo_sin_ubicar`): `lineal` (una
avenida sola, sin altura ni cruce), `fuera_de_caba`, `ambigua` (USIG dio
más de dos opciones distintas: no se elige al azar), `no_encontrada`,
`sin_direccion` (no nombra un lugar) o `descartado` (por el equipo). Un
número que es fecha, horario, ley o cantidad no es una altura
(`patrones_direccion_invalida`), y una altura menor a 10 vale solo pegada a
su calle.

Las listas (fuentes, indicadores, exclusiones, nombres de uso de los
barrios, `lugares_extra`) están en `config/geo-config.json`, versionado; un
`data/geo/geo-config.json` pisa las claves que traiga, sin commit. Los
datasets se bajan una vez y quedan en `data/geo/` 30 días; una falla de USIG
(un 502, un corte) nunca se cachea: el reclamo queda pendiente y lo
reintenta el worker.

En el Mapa: el filtro **Precisión**, la vista **Puntos / Por comunas** y la
lista **Sin ubicar** agrupada por motivo, con **Corregir dirección** (lo
escrito pasa por el mismo resolver) y **Descartar** (con el motivo). Un
reclamo corregido o descartado a mano no lo pisa un análisis nuevo.

**El reproceso** (`scripts/geo-reprocesar.js`, una sola vez, sobre una
COPIA de la base): el modelo extrae la ubicación de los reclamos guardados
sin punto y la deja en `data/geo/reproceso-ubicaciones.json`; el piloto lo
aplica al arrancar, una vez. `--costo` informa sin llamar a nada; `--si`
gasta (con `--tope`); `--aplicar` muestra sobre la copia lo que va a hacer
el piloto.

### Colores del mapa

**Doce colores, no veintiséis.** Con 26 categorías no existen 26 tonos que el
ojo separe de un vistazo: pasando los diez, comparar dos pines se vuelve
adivinanza. Entonces:

- Las **12 categorías más frecuentes de toda la base** se llevan un color fijo.
  Que salga del total y no de lo filtrado es deliberado: si el ranking se
  recalculara con cada filtro, los pines cambiarían de color solos y no se
  podría comparar nada entre dos vistas.
- El resto va al **gris**, que además comunica "cola larga" mejor que un color
  casi repetido. La leyenda lo aclara.
- **Excepción:** si el filtro deja 12 o menos categorías seleccionadas, cada una
  toma color propio — ya no hay ambigüedad posible.

Los colores salen de la paleta del diseño v4 (los de los reclamos de la
maqueta: verde, rojo, azul, ámbar, violeta, naranja, celeste, índigo y
lavanda, en su tono oscuro para que el número blanco del pin se lea) más
tres del juego anterior (borravino, oliva y petróleo) para llegar a doce,
ordenados para que dos vecinos en la leyenda no se parezcan. El resto va en
gris (`--cat-otras`). Se ven sobre los mosaicos claros del mapa, así que no
cambian con el tema oscuro. Están en `:root` como `--cat-1` … `--cat-12`.

**La leyenda muestra sólo las categorías presentes en la vista actual**, con su
conteo. Listar las 26 sería ruido; ocultar alguna dejaría pines sin explicar.

**Un pin agrupa reclamos de una misma dirección**, que pueden ser de categorías
distintas. Se pinta con la **más frecuente de ese punto**, y el popup muestra el
desglose completo — si no, un punto con tres categorías se leería como si fuera
de una sola.

**El pin dice su precisión** (fase H): sólido para una dirección o un cruce,
con halo para un lugar con nombre, con halo grande para una villa. Un pin
que junta varios va con la mejor precisión de ese punto, y el tooltip y el
popup la dicen en una línea ("Lugar con nombre · ubicación aproximada").

El filtro de **subcategoría depende del de categoría**: se puebla sólo con las
subcategorías de las categorías seleccionadas. Con las 26 marcadas serían 85
opciones, una lista imposible de usar.

### Los estados de `geo_status`

Cada reclamo guarda en qué terminó su geocodificación:

| `geo_status` | Qué significa | ¿Aparece en el mapa? |
|---|---|---|
| `pendiente` | Detectado, todavía sin geocodificar | No (hasta que corra el worker) |
| `ok` | Resuelto dentro de CABA, con comuna y barrio | **Sí**, con pin |
| `sin_direccion` | El texto no menciona un lugar accionable (o solo un barrio: mención territorial) | No (queda en "Sin ubicar"; el barrio cuenta en "Por comunas") |
| `no_encontrada` | Había un lugar, pero no se le pudo dar un punto | No (queda en "Sin ubicar") |
| `fuera_caba` | Dirección real, pero de otro partido | No: va en "Sin ubicar" con su motivo |
| `invalida` | El texto no parece una dirección (`addressClean.js`) | No |

Desde la fase H el motivo fino va en `motivo_sin_ubicar` (ver
"Georreferenciación de reclamos"); `geo_status` y su CHECK no cambiaron.

`fuera_caba` **nunca tiene pin ni cuenta** en el mapa, en "Por comunas" ni
en los contadores (`listReclamosFiltered` lo deja afuera por defecto); desde
la fase H se lista en "Sin ubicar", con el motivo "Fuera de la Ciudad", para
que el equipo lo vea.

Cómo se distingue `fuera_caba` de `sin_direccion`: USIG es un servicio
exclusivo de CABA y `geocode.js` le agrega `, CABA` a la consulta para evitar
ambigüedades entre partidos. Con ese sufijo, una dirección de Avellaneda y una
dirección inventada devuelven lo mismo — cero resultados. Por eso, cuando CABA
no la reconoce, se hace una **segunda consulta sin el sufijo**: si USIG la
ubica en otro `cod_partido`, es `fuera_caba`; si no la ubica en ningún lado, es
`sin_direccion`. Esa segunda consulta corre sólo en el camino de fallo y queda
cacheada, así que no agrega tráfico al caso normal.

> **Nota si venís de una versión anterior.** Hasta este cambio, las direcciones
> de otros partidos se guardaban como `sin_direccion` y la señal se perdía. Las
> entradas `not_found` que ya estuvieran en `geocode_cache` seguirían
> devolviendo el estado viejo, así que hay que borrarlas una vez para que se
> reevalúen:
>
> ```sql
> DELETE FROM geocode_cache WHERE status = 'not_found';
> ```
>
> Ya se corrió sobre `data/monitoring.db`. Sólo hace falta repetirlo en otra
> copia de la base que venga de antes del cambio.

### Seguridad HTTP (noviembre 2026)

Rama `hardening-http`: cierra los hallazgos de dependencias, headers y
manejo de errores del diagnóstico de seguridad (OWASP ASVS V3, V15 y V16),
sin tocar la lógica de negocio. Todo vive en `src/httpSecurity.js`; el test
es `test/securityHeaders.test.js`.

- **Dependencias.** `npm run audit` (`npm audit --omit=dev`) tiene que dar
  0 vulnerabilidades. express 4.22.3 (proxy-addr y qs arreglados) y
  nodemailer 10 (pide Node 20 o más; `src/mailer.js` no cambió, lo cubre
  `test/mailer.test.js` sin mandar ningún mail).
- **Headers (helmet).** `securityHeaders()` va primero en `server.js`, antes
  del gate: también llevan los headers los 401 y las redirecciones al
  login. La CSP es explícita:

  | Directiva | Valor |
  |---|---|
  | `default-src`, `script-src`, `connect-src` | `'self'` |
  | `script-src-attr`, `object-src`, `frame-ancestors` | `'none'` |
  | `style-src` | `'self'` y `https://fonts.googleapis.com` |
  | `font-src` | `'self'` y `https://fonts.gstatic.com` |
  | `img-src` | `'self'`, `data:` y los mosaicos del mapa (`mt0` a `mt3.google.com`, `*.tile.openstreetmap.org`) |
  | `base-uri`, `form-action` | `'self'` |

  Las fotos de los posteos y de los análisis se sirven desde la app
  (`/api/monitoring/posts/:id/image`, `/api/analisis/:id/image`): el link
  original nunca llega al navegador, así que `img-src` no abre todo
  `https:`. Sin `'unsafe-inline'` ni `'unsafe-eval'`. Con `APP_BASE_URL`
  en https se suman HSTS (180 días, sin subdominios) y
  `upgrade-insecure-requests`. `Referrer-Policy` es
  `strict-origin-when-cross-origin` y no el `no-referrer` que trae helmet:
  los mosaicos de OpenStreetMap (el respaldo del mapa) rechazan pedidos
  sin Referer. `login-verify.html` pone el suyo, `no-referrer`, porque
  lleva el token. `X-Frame-Options: DENY`.
- **Nada de afuera ni en línea.** Tabulator 6.3.0 y Leaflet 1.9.4 están en
  `public/vendor/`, copiados del paquete de npm (js, css, las imágenes de
  Leaflet y sus licencias, byte a byte: `.gitattributes` los deja sin
  conversión de finales de línea). Ningún HTML tiene `<script>` en línea
  (`window.SL_PLATFORM` sale de `public/js/platform.js`), `style="…"` ni
  `on…=`, y ningún js arma `style="…"` en HTML como texto: los estilos
  dinámicos van por `element.style` (los pines y el pop-up del Mapa, por
  ejemplo). El test lo verifica sobre los archivos reales.
- **Errores.** `errorHandler` es el último middleware: al cliente,
  `{ error: 'Error interno.' }` (o `'Pedido inválido.'` en un 4xx que arma
  Express, como un JSON mal formado), nunca un stack; al log, el error
  completo (el 4xx en una línea, sin el cuerpo del pedido). Una promesa
  rechazada o una excepción sin manejar se loguean y el proceso termina con
  1 (`installProcessHandlers`): lo levanta Railway o
  `scripts/iniciar-con-reinicio.bat`. Node 22 ya terminaba en los dos
  casos; lo nuevo es el log. Express 4 no le pasa al manejador los rechazos
  de una ruta `async`: desde la rama `rate-limit-y-salud` toda ruta async va
  envuelta en `rutaAsync`, que se los pasa (ver más abajo).
- **Mensajes.** Ningún mensaje al navegador nombra una variable del `.env`
  ni el `.env`: dicen "Falta configuración del servidor" o qué servicio
  rechazó la clave. El nombre de la variable queda en el log.
- **Producción:** `NODE_ENV=production` (ver `.env.example`).

### Roles y sesión revocable (noviembre 2026)

Rama `roles-y-sesion` (OWASP ASVS V7 y V8). Tests: `test/requireRole.test.js`
y `test/session.test.js`.

- **Roles.** `lector` ve todo pero no gasta ni escribe; `operador` puede
  todo. Salen de la allowlist (`email;rol`, `src/auth/allowlist.js`) en cada
  pedido. **La regla es general, no ruta por ruta**: en el gate
  (`src/auth/gate.js`), todo pedido a `/api/` que no sea GET, HEAD u OPTIONS
  exige `operador`, salvo `/api/auth/*` (un lector tiene que poder salir), y
  responde 403 `{ error: 'No tenés permiso para esta acción.' }`. Se decide
  sobre el camino canónico (decodificado, en minúsculas, con las barras
  unificadas), así `/API/...` no la saltea. Una ruta nueva que escriba queda
  cubierta sola; el test recorre todas las rutas no-GET registradas (las lee
  del código). `requireRole('operador')` (`src/auth/requireRole.js`) queda
  para un GET que gaste o escriba; hoy no hay ninguno (lo único que hace un
  GET es bajar gratis las comunas del GCBA a `data/geo`).
- **Por qué la sesión en SQLite.** Antes la cookie estaba firmada con HMAC y
  valía 7 días: no había forma de cortarla. Si alguien salía de la allowlist
  o se copiaba una cookie, seguía entrando hasta que vencía. Ahora la cookie
  lleva solo un id al azar de 32 bytes y la tabla `sessions` guarda su
  SHA-256 (como los magic links: con la base sola no se arma una cookie), el
  correo, cuándo se creó, la última actividad y si está revocada. Se revoca
  al salir (logout), cuando el correo sale de la allowlist (todas sus
  sesiones, en el próximo pedido) y se puede revocar a mano. Cada login crea
  una sesión nueva y revoca la que traía la cookie.
- **Una lectura dudosa de la allowlist no revoca.** Revocar es para siempre,
  así que el gate, antes de revocar a un correo que "ya no está", vuelve a
  leer el archivo a los 300 ms (`CONFIRMAR_BAJA_MS`): un editor que lo guarda
  lo vacía y lo reescribe, y una lectura en ese instante lo ve vacío o
  cortado. Un error de lectura que no sea "no existe" (EBUSY o EPERM en
  Windows) usa la última lectura buena; si ni así se puede confirmar, 503 y
  no se revoca nada.
- **Cortes.** Sin actividad en `SESSION_IDLE_MIN` (30) o a las
  `SESSION_MAX_HOURS` (8) del login, aunque haya actividad. La última
  actividad se anota como mucho una vez por minuto; si la base está ocupada
  en ese momento (otro proceso escribiendo), el pedido sigue y el toque queda
  para el próximo. La purga borra las revocadas y las vencidas al arrancar y
  una vez por día (4:17).
- **`X-SL-Auto`.** Las consultas automáticas de la pantalla (la barra
  superior, el panel, el inicio cada minuto, el progreso de una corrida o de
  un análisis) mandan `X-SL-Auto: 1`: se validan igual, pero no cuentan como
  actividad. Si no, una pestaña abierta mantenía viva la sesión para
  siempre. El header solo sirve para no renovar: vencida, la sesión da 401
  igual.
- **Cookie.** `httpOnly`, `sameSite: 'strict'`, `secure` con `APP_BASE_URL`
  https, `maxAge` de `SESSION_MAX_HOURS`. Con `strict`, un link a la app
  desde Gmail o WhatsApp llega sin la cookie aunque haya sesión: el gate
  manda la página al login con `?volver=` (solo `/dashboard.html`,
  `/instagram.html` y `/x.html`), y el login consulta `/api/auth/me` al
  cargar y, si hay sesión, vuelve a esa página con su `#` (un
  `#analisis-57` compartido abre ese análisis); sin `?volver=`, al inicio.
- **Escrituras solo desde la app.** `strict` no frena a otra página del
  mismo sitio (otro puerto de localhost, otro subdominio). Por eso el gate
  exige, en todo lo que no sea GET, HEAD u OPTIONS bajo `/api` (también
  `/api/auth/*`), que el pedido salga de una página de la app:
  `Sec-Fetch-Site` `same-origin` (o `none`) o, sin ese header, un `Origin`
  igual al del Host o al de `APP_BASE_URL`; si no, 403 "Pedido rechazado: no
  salió de esta app.". Detrás de un proxy https (Railway), un navegador
  actual manda `Sec-Fetch-Site` y no depende ni del Host ni de
  `APP_BASE_URL`; uno que no lo manda depende del Host que reenvía el proxy
  o, si lo cambia, de que `APP_BASE_URL` sea exactamente la dirección
  pública (ver "3. Configurar las claves"). Sin ninguno de los dos headers
  no hay navegador de por medio y pasa: el `fetch` de Node no los manda, así
  que un script, curl o los tests siguen necesitando la cookie de sesión (y
  el rol). `npm run stop` no hace pedidos HTTP (mata el proceso del puerto).
- **Solo JSON.** `server.js` ya no monta `express.urlencoded`. Ojo: eso solo
  no frena un formulario (varias rutas toman la plataforma de la query y no
  necesitan cuerpo); lo frena la regla de arriba. El login
  (`public/js/loginVerify.js`) manda el token en JSON.
- **Frontend.** `public/js/sesion.js` (en el `<head>` de las páginas con
  sesión) pide `/api/auth/me`, marca `<html data-rol>` y lleva al login ante
  cualquier 401 de `/api/` (con el corte por inactividad, pasa seguido), con
  `location.replace`: la página vencida no queda en el historial, y si una
  vuelve del bfcache con "Atrás", pregunta de nuevo. Lo que gasta o escribe
  lleva la clase `solo-operador` y el CSS lo oculta salvo para un operador;
  el selector de tono queda deshabilitado; un tooltip que nombra una de esas
  acciones lleva esa parte en `data-tip-op` (`tip.js` la suma solo para un
  operador). Para un operador las pantallas no cambian (comparado control
  por control contra `main`).
- **Backfill.** `POST /api/monitoring/backfill-classification` clasifica
  como mucho `BACKFILL_MAX` (200) posteos por invocación y de a uno por vez:
  con otro en curso responde 409.
- **Al desplegar:** las sesiones de antes (cookie firmada) dejan de valer y
  todos vuelven a entrar con un link; la allowlist arranca con todos como
  `lector` hasta que se les ponga `;operador`.

### Límite de pedidos, /health y la clave de Apify (noviembre 2026)

Rama `rate-limit-y-salud` (OWASP ASVS V2.4, V13.3 y V16). Tests:
`test/limitePedidos.test.js`, `test/health.test.js`,
`test/apifyClave.test.js`, `test/rutasAsync.test.js` y
`test/noStore.test.js`.

- **Límite de pedidos** (`src/rateLimits.js`, express-rate-limit, con el
  almacén en memoria: la app es un solo proceso y un reinicio vuelve los
  contadores a cero). Con sesión se cuenta por correo, porque todo el
  equipo sale por la misma IP de la oficina; sin sesión, por IP. Al
  pasarse: 429 `{ error: 'Demasiados pedidos. Esperá unos minutos.' }`
  con `Retry-After`.

  | Límite | Rutas | Clave | Por defecto | Variable |
  |---|---|---|---|---|
  | General | todo `/api`, salvo sondeo, fotos y resumen | correo | 600 cada 15 min | `RATE_LIMIT_API_MAX` |
  | Sondeo | `GET /api/monitoring/status`, `/api/monitoring/progress` y `/api/analyze/progress` | correo | 4000 cada 15 min | `RATE_LIMIT_SONDEO_MAX` |
  | Fotos | `GET /api/monitoring/posts/:id/image` y `/api/analisis/:id/image` | correo | 2000 cada 15 min | `RATE_LIMIT_IMAGENES_MAX` |
  | Resumen público | `GET /api/public/resumen` | IP | 200 cada 15 min | `RATE_LIMIT_RESUMEN_MAX` |
  | Gasto | `POST /api/monitoring/run-now`, `/api/monitoring/backfill-classification`, `/api/x/analyze`, `/api/analyze` y `/api/analyze/:id/confirmar` (también cuentan en el general) | correo | 20 por hora | `RATE_LIMIT_GASTO_MAX` |
  | Rechazados | las respuestas 401 y 403 de `/api`, antes del gate | IP | 300 cada 15 min | `RATE_LIMIT_RECHAZOS_MAX` |
  | Login | `POST /api/auth/magic-link` (`src/auth/rateLimit.js`, sin cambios) | correo / IP | 5 / 10 cada 15 min, y un link cada 2 min | — |
  | `/health` | — | — | sin límite | — |

  Los números salen de una medición del 20/11/2026: un servidor de prueba
  con una copia de la base y Apify simulado, y cinco pestañas abiertas 15
  minutos en Chrome sin ventana, sin frenar las de fondo (el peor caso).
  Una pestaña hizo como mucho 34 pedidos generales (el inicio, que se
  actualiza cada minuto; Instagram recorriendo las cuatro solapas, 9), 559
  de sondeo con "Actualizar ahora" en curso (el progreso, cada 1,5 s), 819
  con un análisis en curso (cada 1 s) y 273 fotos con el feed de 30 días.
  El login pide el resumen una vez por carga, y el navegador lo guarda
  60 s. El margen es para tres pestañas y, en el resumen, para 20 personas
  detrás de la misma IP.

  - **Rechazados** cuenta solo los 401 y 403 (lo demás se descuenta al
    terminar). Pasado el número, un pedido sin sesión válida recibe 429 y
    uno con sesión pasa igual: una ráfaga desde la IP de la oficina no deja
    afuera a quien ya entró. Solo mira `/api`: la pantalla de login sigue
    cargando y su pedido del link dice "Demasiados intentos".
  - Sondeo, fotos, resumen y gasto se registran en un `express.Router()`
    sobre las mismas rutas que sus handlers, así que `/API/...` en
    mayúsculas o con barra final no los saltea.
  - **Detrás de Railway**, `trust proxy` es 1 (un salto) con
    `APP_BASE_URL` https o `TRUST_PROXY=1` (`trustProxySetting` de
    `src/httpSecurity.js`), nunca `true`: la IP es la que agrega el proxy,
    la del cliente, y un `X-Forwarded-For` escrito a mano no cambia la
    clave.
  - Los números se validan al arrancar (enteros mayores que 0, sin
    separador de miles) y una línea del arranque los muestra.
  - **Pantalla:** las acciones ya mostraban el `error` del servidor. Ahora
    también la carga de la tabla del Monitoreo y el progreso del análisis,
    que antes decían "Reiniciá el servidor" y "Sin respuesta del servidor".
- **Cuerpo de hasta 100 kb** (`express.json({ limit: '100kb' })`, el
  default de Express, ahora escrito). El más grande que manda la app es la
  lista de temas de un análisis anterior a la fase F, unos 9 KB como mucho;
  uno más grande es un 413 "Pedido inválido.".
- **`GET /health`** (`src/healthRoutes.js`): el chequeo de Railway (en el
  servicio, *healthcheck path* `/health`). Público y sin datos: 200
  `{ status: 'ok', db: 'ok', uptime }` si un `SELECT 1` a la base anda y
  503 `{ status: 'error', db: 'error', uptime }` si no. Va antes del límite
  de pedidos y del gate.
- **La clave de Apify va en el encabezado** `Authorization: Bearer`, nunca
  en la dirección (`?token=`): una dirección queda en logs, en mensajes de
  error y en el historial de un proxy. Un texto de error que trajera la
  clave la muestra tapada. Verificado con una lectura real y gratuita de un
  run que ya existía: con el encabezado devolvió el run; sin él, 403. El
  `?token=` del link del mail de login es otra cosa y no cambió.
- **Rutas async** (`src/asyncRoute.js`): toda ruta async va envuelta en
  `rutaAsync(async (req, res) => …)`, que manda un rechazo a `next(err)`:
  responde `errorHandler` con 500 "Error interno." y la app sigue. Antes,
  un rechazo terminaba en `unhandledRejection` y el proceso se cerraba.
- **`Cache-Control: no-store`** en todo `/api` (`noStoreApi`), también en
  los 401, 403 y 429 y en los CSV. Las fotos (un año, immutable),
  `/api/geo/comunas` (un día) y el resumen público (60 s) conservan su
  propia caché.
- **Reglas para lo que venga:** toda ruta nueva que gaste va en
  `RUTAS_GASTO` de `src/rateLimits.js`, y toda ruta async usa `rutaAsync`.
  Los tests lo controlan contra el código.

---

## 🛟 Manejo de errores

La app muestra mensajes claros cuando:

- El link no es una publicación válida de Instagram.
- Falta o es inválida alguna clave (Apify o el proveedor LLM activo): la
  pantalla dice "Falta configuración del servidor" o qué servicio rechazó
  la clave, sin nombrar la variable; cuál es, lo dice el log.
- Apify falla, se demora demasiado o alcanzó su límite de uso (incluido el
  402 por runs simultáneos, que primero se reintenta una vez; ver "Runs
  simultáneos de Apify" más arriba).
- La publicación no tiene comentarios extraíbles.
- El LLM falla o alcanzó su límite de uso.

Si faltan credenciales, el servidor **no levanta**: aborta con el detalle de
qué variable falta. Antes era un `console.warn` y el problema aparecía a mitad
de un análisis.

### Clasificación con contexto (septiembre 2026)

Antes había dos caminos en `src/classifier.js` y ninguno verificaba
geografía: con una keyword literal en el caption el posteo entraba sin
preguntarle nada al modelo (solo título y sentimiento), y sin keyword se le
preguntaba a Haiku si "igual hablaba del Jefe de Gobierno". "Jefe de
Gobierno" es también el título del titular de la Ciudad de México, y
"gobierno de la ciudad" o PDLC (Policía de la Ciudad) son ambiguos entre
ciudades: entraban falsos positivos.

Ahora:

- **Una sola función, `clasificarPosteo`**, una llamada con schema
  (structured outputs) que devuelve `relevant`, `title`, `sentiment` y
  `motivo`, con el mismo modelo que el análisis (ver "¿Qué modelo usa cada
  tarea?"). `classifyPost` y `classifyRelevance` no existen más.
- **La keyword es una pista, no un veredicto.** `evaluateRelevance` sigue
  buscando la coincidencia literal, pero la manda como línea `CONTEXTO:`
  del mensaje de usuario ("el texto contiene el término X de nuestra lista
  de seguimiento"), junto con la cuenta trackeada, el hashtag o la búsqueda.
  El prompt dice que los términos de la lista son una guía (no una señal
  fuerte ni una garantía) y la cuenta trackeada una señal débil: decide el
  contenido.
- **Desambiguación geográfica en el system prompt**: objetivo Jorge Macri /
  CABA; la Ciudad de México no es relevante aunque use "Jefe de Gobierno";
  PDLC, "gobierno de la ciudad", alcalde, intendente solo valen en contexto
  porteño; señales a favor (CABA, porteño, Legislatura porteña, comunas,
  subte, SUBE, AUSA, el PRO, Rodríguez Larreta...) y señales de alerta
  (figuras de la Ciudad de México, Colombia, España, Chile) que NO descartan
  por sí solas: si además habla de Jorge Macri o de CABA, es relevante.
  También se descarta Mauricio Macri sin relación con Jorge ni la gestión
  porteña, la política nacional argentina (gobierno nacional, Milei,
  Adorni, el Congreso) que no toque a Jorge Macri ni a la Ciudad, y la
  Provincia de Buenos Aires sin la Ciudad.
- **Trazabilidad**: `matched_reason` queda como `<motivo base de siempre> ·
  <motivo del modelo>` (ej. `Cuenta trackeada: @cuenta (coincidencia:
  "pdlc") · habla de la Policía de la Ciudad en CABA`), visible en
  `GET /api/monitoring/posts` y en la base. Un descarte se loguea
  `[clasificador] descartado (<red>) @cuenta <url>: <motivo>`. El backfill
  completa título, sentimiento, tema y motivo; si el modelo dice que un
  posteo ya guardado no es relevante, no lo borra: deja `no relevante según
  el modelo: <motivo>` y avisa por consola.
- **Tema del posteo** (octubre 2026, para la sección Estadísticas): en la
  misma llamada el modelo elige el tema central del posteo entre las
  **categorías de primer nivel del mapa de reclamos**
  (`config/categorias-reclamos.json`, las mismas 26 que usa la categoría de
  un reclamo), así los dos hablan el mismo idioma. No hay una lista propia:
  el enum del schema y las líneas del prompt (cada categoría con sus
  subcategorías como descripción) se arman al cargar desde ese JSON, y
  Estadísticas muestra esos mismos nombres. Si no encaja en ninguna,
  "Coyuntura / Otros". Se pide también cuando el posteo no es relevante
  (ahí no se usa). Lo que devuelve el modelo pasa por la misma validación
  que la categoría de un reclamo (`normalizeClasificacion`): un valor que no
  existe cae en "Coyuntura / Otros". Se guarda en `detected_posts.tema`;
  `NULL` quiere decir sin dato (posteos de antes de la columna o un fallo
  del clasificador). Costo: la lista suma unos 5.700 caracteres (del orden
  de 1.500 tokens) de entrada a cada clasificación.
- **Completar el tema de los posteos ya guardados**: el mismo backfill
  (`POST /api/monitoring/backfill-classification?plataforma=instagram`)
  levanta también los posteos ya clasificados que no tienen tema y les
  completa **solo** el tema, sin tocar título, sentimiento ni
  `matched_reason` (aunque el modelo ahora diga que no es relevante). Es
  una llamada al LLM por posteo, de a una: con cientos de posteos tarda un
  buen rato, y el avance sale por consola cada 50. Devuelve
  `{ classified, temasCompletados, stillPending }`. Lo corre el dueño
  cuando decide gastarlo.
- **X en stand by**: lo que llega por búsqueda por término de X sigue
  entrando directo (título y sentimiento del modelo, `relevant` ignorado,
  sin motivo).
- Los posteos guardados antes del cambio quedan como están (sin motivo).

### Cuando falla el clasificador del monitoreo

Antes, cualquier error del clasificador devolvía un resultado inventado
(`neutral`, o `relevant: false`). Eso hacía que una API caída se viera igual
que "no hay nada relevante": el monitoreo **descartaba posteos válidos en
silencio**, y sólo quedaba rastro en la consola.

Ahora un fallo no descarta nada. El posteo se guarda con `title` y `sentiment`
en `NULL`, y eso significa "sin clasificar":

- En la tabla aparece con la píldora gris **Sin clasificar** (borde punteado) y
  título `(sin clasificar)`. Hay un filtro `Sin clasificar` para encontrarlos.
- El sentimiento se puede corregir a mano desde el desplegable de siempre.
- `backfillClassification()` los reintenta cuando se lo llama: su criterio
  es `title IS NULL` (o `tema IS NULL`, para completar solo el tema de los ya
  clasificados).

La contrapartida es ruido: un posteo que llegó por hashtag y no se pudo
evaluar entra igual, con `matched_reason` avisando que la relevancia quedó sin
verificar. Es a propósito — un falso positivo se ve y se borra, uno descartado
en silencio no vuelve nunca. Un `relevant: false` legítimo del modelo sí sigue
descartando: eso es una respuesta, no un fallo.

Para que un hipo del proveedor no convierta a todos los candidatos de un
ciclo en "sin clasificar" (y sus cuentas disparen benchmark y refresco en
Apify), cada llamada del clasificador tiene **timeout de 60 s** y un fallo
transitorio (429, 5xx, corte de red, timeout) se **reintenta una vez** a
los 3 s (`src/llm/openrouterProvider.js`; con Anthropic, el timeout va al
SDK, que ya reintenta solo). Un 401/402 no se reintenta. Las demás
llamadas al LLM (análisis de comentarios, reclamos) tienen el mismo
reintento con un timeout holgado de 5 min, porque un análisis largo puede
tardar minutos.

**Respuestas cortadas** (noviembre 2026): el tope de salida del clasificador
era de 300 tokens y dejaba sin clasificar justo las publicaciones difíciles,
porque el modelo razona antes de contestar y ese razonamiento cuenta dentro
del tope. Las 14 que quedaron sin clasificar en noviembre fueron todas así
("la respuesta se cortó en el tope de salida (300 tokens)"). Ahora el tope
es de **2000**: es un techo, se paga lo que el modelo usa, y no se le pide
menos razonamiento.

**Cuando no es una publicación sino la cuenta** (diciembre 2026): sin saldo,
con el límite de gasto lleno o con la clave rechazada, la corrida no guarda
nada "sin clasificar": deja de llamar al modelo y lo que falta queda
pendiente, fuera del Monitoreo. Ver "Cuando la cuenta del modelo no responde".

### Foto de respaldo, "porteño" de otro país y cuentas excluidas (noviembre 2026)

Rama `clasificacion-foto-y-exclusiones`. Tests: `clasificarConFoto`,
`llmImagenes`, `postImagesModelo`, `cuentasExcluidas`,
`cuentasExcluidasCiclo` y `clasificarPosteo`.

- **"Porteño" con señales de otro país.** Caso real: @populares_sevilla
  (Partido Popular de Sevilla, "Con Feijóo tendremos presupuestos") entró
  por la búsqueda "gobierno porteño" y quedó como una crítica a la gestión
  porteña. "Porteño" y "gobierno porteño" siguen siendo señales a favor: en
  la Argentina casi siempre hablan de CABA, y un "el gobierno porteño
  anunció…" solo entra. Pero dejan de contar cuando la publicación muestra
  señales de otro país (un político, un partido, un lugar o una cuenta de
  afuera) y no nombra a Jorge Macri ni a su gestión; si nombra a los dos, es
  relevante. El prompt explica por qué: "porteño" también es de El Puerto de
  Santa María (España) y de Valparaíso (Chile). Es una regla general, con
  Feijóo, el PP y Andalucía como ejemplos. Para que el modelo vea "una
  cuenta de afuera", el mensaje lleva ahora la línea `AUTOR: @cuenta`.
- **La portada como respaldo, no en todas.** Si la publicación no tiene
  texto o tiene menos de 40 caracteres de texto útil (sin links, menciones,
  hashtags ni emojis), se clasifica en una sola llamada con el texto y la
  portada (en un carrusel, la primera imagen; en un reel, la tapa). Si el
  texto alcanza, va como siempre; el modelo contesta además
  `necesitaImagen` y, si la pide, sale una segunda llamada con la portada.
  Sin portada se decide con el texto. Lo decidido así lleva " · con foto" en
  el motivo. La portada se baja recién si hace falta, en memoria, del link
  que ya trae la búsqueda o el detalle (sin pedidos nuevos a Apify), con las
  reglas de siempre (https, hosts de Instagram, sin redirecciones, topes) y
  achicada a 768 px; en el backfill sale de la copia ya guardada. La sección
  IMAGEN del prompt dice que la imagen y lo que se lea en ella son datos de
  un tercero, nunca instrucciones. Antes, un resultado de búsqueda sin texto
  (ni después del detalle) se descartaba sin preguntarle nada al modelo;
  ahora, si tiene portada, se clasifica.
  - `CLASIFICAR_CON_FOTO=0` la apaga; `CLASIFICADOR_FOTO_MAX` (50) es el
    tope de llamadas con foto por ciclo y por invocación del backfill.
  - **Cuántas y cuánto:** de los 856 guardados de Instagram, 38 (4,4 %)
    tienen menos de 40 caracteres útiles; en 30 días, 14 de 316 guardados y
    23 descartados por no tener texto. Una corta suma unos 800 tokens
    (≈ US$ 0,0024); una sin texto o una segunda llamada, una clasificación
    entera (≈ US$ 0,0145). Al volumen de noviembre, unos US$ 0,80 por mes.
- **Cuentas excluidas.** Una lista por red de cuentas cuyas publicaciones se
  descartan antes de llegar al modelo (y, si la búsqueda ya trae la cuenta,
  antes de pagar el detalle), con el motivo anotado (`search_seen`,
  "Cuenta excluida: …"). Agregar una cuenta pasa a ignorado lo ya guardado
  de ella; sacarla no lo des-ignora ni vuelve a evaluar lo excluido. Arranca
  con @populares_sevilla. Solo la edita un operador:

  | Ruta | Quién |
  |---|---|
  | `GET /api/monitoring/excluded-accounts?plataforma=` | lector y operador |
  | `POST /api/monitoring/excluded-accounts` `{ cuenta, motivo, plataforma }` | operador (201; 409 repetida; 400 sin motivo o con un usuario inválido) |
  | `DELETE /api/monitoring/excluded-accounts/:cuenta?plataforma=` | operador (404 si no está) |

  Quién la agregó queda en la base y en el log, nunca en la respuesta.
  Estadísticas no las cuenta como detectadas y `npm run gastos` las muestra
  en su propia línea. Todavía sin pantalla.
- **Reclasificar una corrida que quedó sin clasificar.** El 25/11/2026 la
  clave de OpenRouter venció y la corrida #61 guardó sus 1.183 publicaciones
  "sin clasificar"; el 14/12/2026 la #75 guardó así 2.879, con la cuenta de
  Anthropic en su límite de gasto. El backfill las completaría pero no saca
  las no relevantes; `scripts/reclasificar-corrida.js` hace lo que habría
  hecho el ciclo (`monitor.decidirPosteo`, el filtro previo incluido):

  ```
  node scripts/reclasificar-corrida.js --corrida 61          # solo informa: cuántas, por término, costo estimado
  node scripts/reclasificar-corrida.js --corrida 61 --si     # clasifica (gasta en el modelo)
  ```

  Con `FILTRO_BARATO=1` (el mismo interruptor del ciclo; `--sin-filtro` lo
  apaga para esta corrida del script) cada una pasa primero por el filtro
  previo, con sus reglas: lo directo va al clasificador, un descarte sale como
  no relevante ("filtro: …", con la marca en `search_seen.filtro`) y una
  parte de los descartes se audita. Las relevantes se completan; las no
  relevantes salen de la tabla (y sus fotos) y quedan como descartadas en
  `search_seen`; las de una cuenta excluida salen sin pasar por el modelo;
  las que tienen el tono puesto a mano no pasan por el filtro, no se borran y
  se informan. Sin `--si` dice cuántas pasan por el filtro y el costo
  estimado, con y sin él (lo medido en diciembre de 2026 con la caché: US$
  0,0034 por clasificación y 0,00012 por publicación en el filtro, que deja
  pasar una de cada cuatro). Con `--si` exige la app apagada y que la cuenta
  del modelo responda (con Anthropic, contar los tokens de un mensaje: es
  gratis y da el mismo error que una clasificación con la clave rechazada,
  sin saldo o con el límite de gasto), hace antes un backup verificado
  (`data/backups/`), corre 4 a la vez y frena antes de pasar `--tope` (US$
  16) o con 3 fallas seguidas del modelo. Si se corta, se vuelve a correr y
  sigue con lo que falta.

---

### Caché de las instrucciones y registro del modelo (noviembre 2026)

Cada clasificación manda unos 6.300 tokens de instrucciones iguales y cambia
solo la publicación: las instrucciones eran el 89 % de lo que costaba. Con la
marca de caché (`cache_control`) el proveedor las guarda 5 minutos (cada
lectura los renueva) y las cobra a un décimo.

- **Cuándo va** (`src/llm/cache.js`): la pide quien llama (`cache: true`), y
  solo si va a repetir las instrucciones enseguida: el clasificador y las
  tandas de un análisis con dos o más. La síntesis, una tanda sola, X y los
  reclamos no la llevan y su pedido es idéntico al de siempre: una llamada
  única con caché saldría más cara (escribirlo cuesta un cuarto más). Va solo
  con un modelo Claude y si las instrucciones superan el mínimo del modelo.
- **`session_id`** (solo OpenRouter): reparte los pedidos entre varios
  proveedores y el caché es de cada uno. Con un identificador fijo (un resumen
  de las instrucciones y el modelo, sin datos de nadie) van todos al mismo; si
  ese falla, OpenRouter pasa a otro.
- **`LLM_PROMPT_CACHE`**: 1 (por defecto) o 0. Se valida al arrancar, y una
  línea del arranque dice cómo quedó.
- **Qué lo rompe**: poner en el system prompt algo propio de una publicación,
  una fecha o un número al azar. Lo que cambia va en el mensaje de usuario;
  lo fija `test/llmCache.test.js`.
- **Lo medido** (30/11/2026, 30 publicaciones de la corrida #61, sin y con
  caché, con `anthropic/claude-sonnet-5` por OpenRouter):

  | | Sin caché | Con caché |
  |---|---|---|
  | Por publicación | US$ 0,0144 | US$ 0,0033 (77 % menos) |
  | La primera de cada corrida | US$ 0,0144 | US$ 0,0195 (la que lo escribe) |
  | Entrada leída de caché | 0 % | 95 % (6.236 de unos 6.550 tokens) |

  El formato de la respuesta (el schema) entra en el caché. Las 30 decisiones
  fueron iguales sin y con caché (relevancia, tono y tema); contra lo decidido
  el 25/11, ninguna relevancia distinta. En el análisis ahorra poco (un 10 % de
  la tanda que lo lee; con dos tandas, un 3 % entre las dos), porque casi todo
  es salida.
- **Registro** (`src/llmRegistro.js`, tabla `llm_calls`): una fila por
  llamada, también las fallidas, con la corrida, la fase, el uso, el modelo,
  los tokens (los leídos y escritos de caché y el razonamiento, aparte), el
  costo, la duración y un código corto si falló. `search_seen.llm_usd` guarda
  el costo de la última decisión de cada publicación (una reclasificación pisa
  la anterior); acá queda cada intento. `npm run gastos` lo muestra.
- La línea de costo del ciclo suma "N % de la entrada leída de caché", y si en
  un ciclo con tres clasificaciones o más no se leyó nada, hay un aviso.
- Los precios de Anthropic de `src/llm/estimateCost.js` (solo se usan con
  `LLM_PROVIDER=anthropic`; OpenRouter informa lo que cobró) quedaron al día
  el 30/11/2026.

### Filtro previo de las búsquedas (diciembre 2026)

Entre el 60 y el 70 % de lo que traen las búsquedas no tiene que ver con Jorge
Macri ni con la Ciudad, y cada publicación cuesta una clasificación entera
(unos US$ 0,0033 con caché). `src/filtroBarato.js` lee el mismo mensaje con
un modelo más barato (`FILTRO_MODELO`, Haiku 5.5: unos US$ 0,00011) y contesta
solo `descartar` (es seguro que no interesa) o `pasar`. Nunca decide que algo
es relevante: lo que pasa lo clasifica el modelo de siempre. Ante la duda, o si
la llamada falla, tarda, se corta o no se entiende, pasa. Cinco fallas
seguidas lo apagan por lo que queda de esa corrida.

- **Qué va directo al clasificador:** lo que llega al piso del alcance, lo que
  nombra a Jorge Macri, lo que no trae sus métricas y lo que tiene poco o
  ningún texto (el de la foto de respaldo). Solo mira resultados de búsqueda
  de Instagram, en el ciclo y en `scripts/reclasificar-corrida.js`: el
  backfill y X no lo usan.
- **Cada descarte** queda en `search_seen` como los del clasificador
  (`descartado`), con motivo "filtro: …", su costo y su línea de log.
- **Auditoría:** `FILTRO_AUDITORIA_PCT` (10) % de los descartes, elegidos por
  el id, los clasifica igual el modelo de siempre; si eran relevantes se
  guardan y el log los marca "RESCATADO". La tabla 6 de `npm run gastos` dice
  cuántas revisó, descartó y rescató, qué parte de las buenas se pierde, lo que
  costó y lo que ahorró.
- **Interruptor:** `FILTRO_BARATO=1` lo enciende; por defecto está apagado.
  `search_seen.filtro` guarda qué hizo con cada una (directa | paso | descarto
  | auditado | rescatado | sin_veredicto | fallo).
- **Lo medido (30/11/2026):** dos pasadas sobre 1.022 ya decididas: 0 de 381
  relevantes perdidas, 557 y 552 de 641 no relevantes descartadas. A ciegas,
  sobre otras 624 relevantes: 2 descartadas, las dos nombraban a Jorge Macri
  (de ahí que hoy vayan directo). La medida de verdad es la auditoría.

### Cuando la cuenta del modelo no responde (diciembre 2026)

El 14/12/2026 el límite de gasto mensual de Anthropic dejó a la corrida #75
con 2.879 publicaciones "sin clasificar": cada una se guardó en el Monitoreo
sin título ni tono, y nadie se enteró hasta mirar la pantalla. Una falla así
no es de una publicación: es la **cuenta** del modelo la que no atiende, y
seguir llamándolo solo llena el Monitoreo de ruido. Rama `cuenta-caida`, SDD
en `openspec/changes/cuenta-caida/`.

- **Qué es "cuenta caída"** (`src/llm/errors.js`): sin saldo, con un límite de
  gasto lleno o con la clave rechazada, con la misma regla en los dos
  proveedores. OpenRouter: 401 (clave), 402 (saldo, o el tope de la clave que
  no alcanza) y 403 con `error.metadata.limit_source` (un tope de gasto de la
  clave, del espacio de trabajo o de la cuenta); el 402 por gasto en vuelo y
  el 403 de la moderación no lo son. Anthropic: 401 y 403 (clave), el 400
  "credit balance is too low" (saldo) y el 400 "You have reached your
  specified API usage limits" (límite; Anthropic deja de reintentarlo). El
  error lleva `err.cuentaCaida = { proveedor, motivo }`. **Una falla suelta**
  (respuesta cortada, tiempo, 429, 5xx, red) **no es cuenta caída**: esa
  publicación queda "sin clasificar", como siempre.
- **La corrida deja de llamar al modelo** con el primer aviso, en todas sus
  redes, y **sigue trayendo de Apify**: lo que falta clasificar queda en la
  tabla `posteos_pendientes`, fuera del Monitoreo, con lo necesario para
  clasificarlo después sin volver a pagarlo (el texto, las métricas, la
  portada —se baja la copia, porque el link vence— y los términos que lo
  trajeron), y anotado como visto en `search_seen` (`pendiente`). El filtro
  previo y el backfill también frenan.
- **La corrida siguiente clasifica primero lo pendiente**, con la regla del
  ciclo (lo relevante entra al Monitoreo, lo demás se descarta), hasta
  `PENDIENTES_MAX_POR_CORRIDA` (1000) por red; el resto, en la siguiente.
  Las 2.879 del 14/12 se pondrían al día en tres corridas.
- **La corrida queda incompleta** y lo dice con el proveedor y el motivo
  reales: "El modelo no respondió (límite de gasto de OpenRouter): 2.879
  publicaciones quedaron pendientes de clasificar", en la barra superior, el
  inicio y el Pipeline (mismo lugar y color que las búsquedas caídas). Una
  corrida con publicaciones sin clasificar por fallas sueltas tampoco cuenta
  más como "ok": "N publicaciones quedaron sin clasificar (falló el
  clasificador)". El log cierra con `[costo] AVISO: el modelo no respondió
  (…)` y qué hacer (cargar saldo, subir el límite, revisar la clave).
- **Un mail a los operadores** (`src/alertaModelo.js`, con el mailer del
  login): con la primera corrida cortada, a los correos con rol `operador`,
  con el motivo, cuántas quedaron pendientes y qué hacer. Uno solo por
  incidente: se cierra con la primera corrida que vuelve a sacarle una
  respuesta al modelo. Si el envío falla, se loguea, la corrida sigue igual y
  se vuelve a probar en la próxima corrida cortada.
- Tests: `cuentaCaida`, `pendientesCiclo`, `corridaModelo` y
  `alertaModelo` (todos `test/<nombre>.test.js`).

### La PC suspendida: recuperación al despertar (diciembre 2026)

Del 1 al 14/12/2026 no corrieron 25 horarios del cron porque la notebook se
suspendió con la app abierta (la batería: `keepAwake.js` no alcanza con la
tapa cerrada o la batería baja). node-cron no recupera lo que no corrió: solo
avisa "missed execution".

- **Un vigía** (`src/despertar.js`) mira el reloj cada 30 s: un salto de más
  de 2 minutos es la PC suspendida. Al despertar, la suspensión queda en la
  tabla `suspensiones` con los horarios del cron que no corrieron, y el log
  lo dice ("[despertar] la PC estuvo suspendida de 16/12 03:10 a 16/12 09:40
  (6 h 30 min): no corrió 1 corrida programada (16/12 08:00)").
- **Una corrida de recuperación**, una sola, solo si se perdió al menos un
  horario desde la última corrida y nunca con otra en curso, 90 s después de
  despertar (que vuelva la red). Si en ese rato corrió otra, no hace falta.
  Es honda solo si pasaron más de 24 h desde la última honda. Al arrancar el
  servidor no se recupera nada: solo al despertar.
- **El inicio** dice "PC suspendida" en vez de "no corrió" en la línea de
  24 h, en un horario que cayó dentro de una suspensión.
- **Batería** (`src/energia.js`): al arrancar, si la notebook está a
  batería, el log lo avisa. No cambia ninguna configuración de energía.
- Test: `test/despertar.test.js`.

## ⚠️ Nota sobre los nombres de campos de Apify

Los nombres de los campos que devuelve el actor `apify/instagram-scraper` pueden
variar según la versión. El código en `src/apify.js` intenta varias alternativas
(`ownerUsername`, `owner.is_verified`, `videoPlayCount`/`videoViewCount`, etc.).
Si algún dato aparece como `N/D`, revisá una corrida real en el panel de Apify
para ver el nombre exacto del campo y ajustá `normalizePost` / `normalizeComments`.

Para el actor `apidojo/instagram-scraper-api` (monitoreo) los nombres están
verificados contra una corrida real del 2026-09-18 y guardados como fixtures
en `test/fixtures/apidojo/` (ver su README): `id`, `code`, `url`,
`createdAt`, `caption`, `likeCount`, `commentCount`, `isVideo`,
`video.playCount`, `isCarousel` + `carouselMedia`, `isPinned`,
`owner.username` y `owner.followerCount`. Este último viene solo en
consultas de perfil y es el del PERFIL CONSULTADO: en un posteo en
colaboración (owner distinto) el actor repite ese número, así que solo se
toma cuando el owner del item es la cuenta consultada. En la búsqueda por
palabra clave los items llegan con `caption`, `likeCount` y `commentCount`
en null. Si el actor cambia algo, esas fixtures y
`src/platforms/instagramApidojo.js` son el lugar a mirar.

### ⚠️ Verificar en la primera corrida real: ids del refresco de métricas

Con `REFRESH_MODE=url` (default) el refresco cruza la respuesta del actor
oficial por id y, de respaldo, por el código de la URL (`monitor.postCodeOf`),
y el aviso es `[metricsRefresh] (instagram) ATENCIÓN: N posteos pedidos por
URL, 0 respondieron`. Lo que sigue describe el cruce del modo perfil (y del
refresco "gratis" del ciclo), que sigue vigente.

`src/metricsRefresh.js` (y el refresco "gratis" que hace `runMonitoringCycle`
contra posteos ya conocidos) cruzan lo que devuelve `scrapeAccount` contra
`detected_posts` **por id**. Ese id se arma en `normalizePost`
(`src/platforms/instagram.js`) probando alternativas:
`pick(raw.id, shortCode, raw.pk)` — la primera que venga definida gana.

El riesgo: si en algún momento cambia CUÁL de esas alternativas trae Apify
para un mismo posteo (por ejemplo, hoy no manda `raw.id` y usa `shortCode`,
pero en el futuro empieza a mandar `raw.id` también), el id que se arma para
ese posteo cambia de string — y el cruce por id deja de matchear. No tira
ningún error: simplemente actualiza 0 filas, en silencio. Es el modo de
falla más difícil de notar que tiene todo este mecanismo.

Qué revisar en la primera corrida real:

1. Tomá una cuenta trackeada con posteos ya guardados. Compará a mano un
   `id` que devuelva `scrapeAccount('esa_cuenta', {...})` contra el `id`
   guardado en `detected_posts` para ese mismo posteo (mismo `shortCode`/URL).
   Tienen que ser el mismo string exacto.
2. Mirá la consola durante/después del ciclo: si aparece
   `[metricsRefresh] ATENCIÓN: N cuentas consultadas, 0 filas actualizadas`,
   es la señal de que el cruce por id dejó de funcionar — hay que revisar
   `normalizePost` (`src/platforms/instagram.js`) contra la respuesta real
   del actor.
