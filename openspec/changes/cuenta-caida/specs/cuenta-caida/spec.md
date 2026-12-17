# Spec: cuenta-caida

Lo que pasa cuando la cuenta del modelo no atiende o la PC se suspende con la app abierta.

---

## ADDED Requirements

### Requirement: REQ-CAIDA-01 — Qué es una cuenta caída

Un error del modelo MUST llevar `cuentaCaida = { proveedor, motivo }` (motivo `saldo` | `limite` | `clave`) solo si el proveedor no atiende a la cuenta: en OpenRouter, 401; 402 salvo `limit_source` `openrouter_in_flight_budget`; 403 con `limit_source` o un texto de tope de gasto. En Anthropic, 401; 403; 400 "credit balance is too low"; 400 "usage limits". Cualquier otro error (respuesta cortada, tiempo, 429, 5xx, red, moderación) MUST NOT llevarla. Anthropic MUST NOT reintentar una cuenta caída.

#### Scenario: El límite de gasto de Anthropic

- GIVEN Anthropic responde 400 "You have reached your specified API usage limits"
- WHEN el clasificador pide una clasificación
- THEN hay un solo intento y el error lleva `{ proveedor: 'Anthropic', motivo: 'limite' }`

#### Scenario: Un 503

- GIVEN OpenRouter responde 503
- WHEN se pide una clasificación
- THEN se reintenta una vez, como siempre, y el error no lleva `cuentaCaida`

### Requirement: REQ-CAIDA-02 — El clasificador y el filtro avisan

Con una cuenta caída, `clasificarPosteo` MUST devolver el resultado sin clasificar con `cuentaCaida`, y el filtro previo MUST devolverla en vez de dejar pasar, sin contarla como falla. El backfill MUST frenar.

### Requirement: REQ-CAIDA-03 — Pendientes, no "sin clasificar"

Con el primer aviso de cuenta caída, la corrida MUST dejar de llamar al modelo en todas sus redes y MUST seguir trayendo de Apify. Cada publicación que necesite el modelo MUST quedar en `posteos_pendientes` (fuera del Monitoreo) con el posteo completo y los términos que la trajeron, y un resultado de búsqueda MUST quedar en `search_seen` como `pendiente`. Una pendiente MUST NOT contarse como nueva ni volver a pedir su detalle.

#### Scenario: La cuenta se cae a mitad de la corrida

- GIVEN cuatro resultados nuevos y el modelo contesta solo el primero
- WHEN corre el ciclo
- THEN el primero queda decidido, el segundo avisa y los otros dos no llaman al modelo; los tres quedan pendientes, fuera del Monitoreo

### Requirement: REQ-CAIDA-04 — Primero lo pendiente

Cada corrida MUST clasificar lo pendiente de su red ANTES de lo nuevo, de la más vieja a la más nueva, hasta `PENDIENTES_MAX_POR_CORRIDA` (1000; un valor inválido aborta el arranque), con la regla del ciclo: lo relevante entra al Monitoreo y lo demás se descarta. Una pendiente decidida MUST salir de la tabla.

### Requirement: REQ-CAIDA-05 — La corrida no es "ok"

Una corrida con una cuenta caída MUST quedar `incompleta`, con el texto "El modelo no respondió (<motivo y proveedor reales>): N publicaciones quedaron pendientes de clasificar" primero, y una línea `[costo] AVISO` en el log con qué hacer. Una corrida con publicaciones guardadas "sin clasificar" MUST quedar `incompleta`.

### Requirement: REQ-CAIDA-06 — Un mail por incidente

Con la primera corrida cortada por una cuenta caída MUST mandarse un mail a los operadores con el motivo, el proveedor, cuántas quedaron pendientes y qué hacer, sin variables del `.env` ni claves. MUST NOT mandarse otro hasta que una corrida vuelva a sacarle una respuesta al modelo. Si el envío falla, la corrida MUST seguir igual y el envío MUST reintentarse en la próxima corrida cortada.

### Requirement: REQ-CAIDA-07 — La PC suspendida

Al despertar la PC con la app abierta, la suspensión MUST quedar anotada con los horarios del cron que no corrieron. Si se perdió al menos uno desde la última corrida, MUST correr UNA corrida de recuperación, nunca con otra en curso. Al arrancar el servidor MUST NOT correr ninguna. El inicio MUST decir "PC suspendida" en vez de "no corrió" en un horario que cayó dentro de una suspensión.

#### Scenario: Suspendida de 7:40 a 12:20

- GIVEN la PC se suspendió a las 7:40 y despertó a las 12:20
- WHEN despierta
- THEN se anotan dos horarios perdidos (8 y 12) y corre una sola corrida de recuperación

### Requirement: REQ-CAIDA-08 — Batería

Al arrancar, si la notebook está a batería, el log MUST avisarlo. La app MUST NOT cambiar la configuración de energía.
