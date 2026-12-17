# Design: cuenta-caida

## Technical Approach

La cuenta caída se reconoce donde nace el error (cada proveedor), viaja como
un dato (`err.cuentaCaida`) y la decide una sola vez el ciclo. Lo que no se
clasificó vive en una tabla propia, fuera de `detected_posts`, y el estado
de la corrida sale de las mismas filas de `monitoring_run_sources` que ya
dicen qué falló de la detección.

## Architecture Decisions

- **Detector puro en `src/llm/errors.js`.** `cuentaCaidaOpenRouter(status,
  body)` decide por `error.metadata.limit_source` (documentación de
  OpenRouter, diciembre 2026): 402 `openrouter_credits` saldo,
  `openrouter_key_limit` límite, `openrouter_in_flight_budget` no (se pasa
  solo); 403 con `limit_source` (topes de la clave, del espacio de trabajo o
  de la cuenta) límite, sin él (moderación) no; 401 clave.
  `cuentaCaidaAnthropic(status, mensaje, tipo)`: 401 y 403 clave; 400 "credit
  balance is too low" saldo; 400 "usage limits … reached / regain access"
  límite. `src/llm` no carga la base (regla de CLAUDE.md): el detector no
  tiene dependencias y `runStatus.js` lo puede usar.
- **Anthropic no reintenta la cuenta caída.** Su lazo de dos intentos
  reintentaba cualquier error salvo la salida cortada; el 14/12 eso duplicó
  cada llamada rechazada.
- **Clasificador y filtro avisan, no deciden.** Devuelven `cuentaCaida` y
  `decidirPosteo` la propaga; el ciclo decide. El filtro no la cuenta como
  falla (no se apaga: el clasificador tampoco va a contestar).
- **La corrida entera deja de llamar.** La cuenta es la misma para todas las
  redes del ciclo. Lo que no necesita el modelo (sin texto ni foto) sigue su
  camino de siempre.
- **`posteos_pendientes`, no `detected_posts`.** Guardarlas en el Monitoreo
  marcadas habría tocado todas las lecturas (tabla, feed, estadísticas,
  inicio, CSV). `datos` es el posteo tal como lo dejó el ciclo (JSON):
  clasificarlo después es llamar a `decidirPosteo` + `guardarEvaluado` con
  ese objeto, la misma tubería. En `search_seen` quedan como `pendiente`:
  vistas (el detalle no se vuelve a pagar, y una búsqueda que las vuelve a
  traer solo les suma el término).
- **Primero las pendientes, con tope.** `PENDIENTES_MAX_POR_CORRIDA` (1000,
  validada al arrancar): con el filtro previo, unos US$ 2,30 y unos 40
  minutos clasificando de a una; las 2.879 del 14/12 se ponen al día en tres
  corridas, menos de un día.
- **Fotos de las pendientes.** El link firmado de Instagram vence en días: el
  ciclo baja la copia (`savePostImages`, hasta 3000 por ciclo y 10 minutos,
  las de poco texto primero); al guardarla en el Monitoreo, la copia ya está
  y se anota.
- **El estado, con filas.** Una fila `tipo 'modelo'` (proveedor, motivo,
  cuántas quedan) y una `tipo 'clasificacion'` (las "sin clasificar" por
  fallas sueltas) en `monitoring_run_sources`, que no son fuentes:
  `estadoCorrida` da `incompleta` con cualquiera, y `resumenFallidas` arma el
  texto primero. El frontend no cambia: muestra los textos que recibe.
  Desvío del plan contado al dueño: el plan decía "el estado de la corrida";
  se guardó así para no sumar columnas a `monitoring_runs`.
- **El mail, uno por incidente.** Marca en `refresh_state`, que sobrevive a
  un reinicio. Se cierra con una corrida con alguna llamada buena al modelo
  (`llm_calls.ok`), no con una que no tuvo nada que clasificar.
- **El vigía del reloj, no el evento de node-cron.** node-cron 4 avisa
  "missed execution" pero no dice cuánto duró la suspensión; el salto del
  reloj da desde y hasta, que el inicio necesita. Los horarios perdidos salen
  de `getNextRunAt` sobre (desde, hasta].
- **Recuperación: una, a los 90 s, revisada al disparar.** La espera deja
  volver la red; al disparar, no corre si hay otra en curso o si ya arrancó
  una después del último horario perdido. `trigger 'recuperacion'`: honda
  solo si pasaron más de 24 h desde la última honda (no por la hora: a las
  9:30 no es "la de las 8").

## Data Flow

```
proveedor ── 401/402/403 ──> err.cuentaCaida
   │
clasificador / filtro ──> { unclassified, cuentaCaida }
   │
decidirPosteo ──> ciclo: cuentaCaida (de la corrida)
   ├─ pendientes de antes ──> decidirPosteo ──> guardarEvaluado ──> borrarPendiente
   └─ nuevas ──> dejarPendiente ──> posteos_pendientes + search_seen 'pendiente'
   │
monitoring_run_sources: 'modelo' / 'clasificacion'
   ├─ runStatus ──> barra superior, inicio, Pipeline
   ├─ scheduler ──> [costo] AVISO
   └─ alertaModelo ──> mail (uno por incidente)

vigía (30 s) ── salto > 2 min ──> alDespertar ──> suspensiones
                                       └─ horarios perdidos ──> (90 s) ──> corrida 'recuperacion'
```

## Testing Strategy

Tests de unidad del detector con las respuestas documentadas; los dos
proveedores con fetch y el SDK stubeados; el ciclo entero con el modelo
stubeado (corte, pendientes, tope, filtro, sin texto, falla suelta, costo);
los textos de la corrida; el mail con el envío de mentira; el vigía, los
horarios y la recuperación con timers cortos; el inicio con las
suspensiones. Nada llama a un modelo, a Apify ni a SMTP de verdad.
