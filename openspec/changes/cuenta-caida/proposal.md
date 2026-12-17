# Proposal: cuenta-caida

## Intent

Que una cuenta del modelo caída (sin saldo, con el límite de gasto lleno o
con la clave rechazada) o una PC suspendida no se coman horas de escucha en
silencio.

**Por qué.** Diagnóstico del 16/12/2026, sobre una copia de la base:

- El 14/12 el límite de gasto mensual de Anthropic cortó la clasificación de
  la corrida #75: 2.879 publicaciones quedaron guardadas "sin clasificar"
  (más 5 de la #72). Cada una entró al Monitoreo sin título ni tono, la
  corrida figuró "ok" y nadie se enteró hasta mirar la pantalla. El
  clasificador trata igual una falla de UNA publicación que una cuenta que no
  atiende a nadie, y Anthropic además reintentaba cada una.
- Del 1 al 14/12 no corrieron 25 horarios del cron: la notebook se suspendió
  con la app abierta (batería). node-cron no recupera lo que no corrió y el
  inicio decía "no corrió" sin decir por qué.

## Scope

### In Scope

- "Cuenta caída" con la misma regla en OpenRouter y Anthropic, solo para
  saldo, límite de gasto y clave; el aviso nombra el proveedor y el motivo
  reales
- Con el primer aviso la corrida deja de llamar al modelo, sigue trayendo de
  Apify y deja lo que falta pendiente, fuera del Monitoreo, con lo necesario
  para clasificarlo sin volver a pagarlo, y anotado como visto
- La corrida siguiente clasifica primero lo pendiente con la regla del ciclo,
  con un tope por corrida
- La corrida queda incompleta con el texto para una persona; una corrida con
  publicaciones sin clasificar nunca más cuenta como "ok"; la línea
  `[costo] AVISO` en el log
- Un mail a los operadores por incidente (commit aparte)
- Al despertar la PC: la suspensión anotada y UNA corrida de recuperación si
  se perdió algún horario desde la última, nunca con otra en curso
- El inicio dice "PC suspendida" en vez de "no corrió" (solo texto)
- Al arrancar, el aviso si la notebook está a batería

### Out of Scope

- Cambiar la configuración de energía de Windows (decisión del dueño)
- Recuperar horarios perdidos al arrancar el servidor (solo al despertar)
- Una pantalla para ver o clasificar a mano las pendientes
- Reclasificar las 2.879 de la #75 (lo hizo `scripts/reclasificar-corrida.js`,
  rama `reclasificar-con-filtro`)

## Approach

Ver `design.md`.

## Affected Areas

`src/llm/errors.js`, `src/llm/openrouterProvider.js`,
`src/llm/anthropicProvider.js`, `src/classifier.js`, `src/filtroBarato.js`,
`src/monitor.js`, `src/db.js`, `src/runStatus.js`, `src/scheduler.js`,
`src/deepRun.js`, `src/inicioRoutes.js`, `public/js/dashboard.js`,
`src/mailer.js`, `src/auth/allowlist.js`, `server.js`; nuevos:
`src/pendientesConfig.js`, `src/despertar.js`, `src/energia.js`,
`src/alertaModelo.js`.

## Risks

| Riesgo | Mitigación |
|---|---|
| Un error suelto tomado por cuenta caída frena una corrida entera | Solo 401/402/403 con las reglas documentadas de cada proveedor; 429, 5xx, tiempo y cortadas no |
| Las pendientes crecen sin techo si la cuenta sigue caída días | No se pierden ni se pagan dos veces; el tope por corrida reparte el gasto al volver |
| El link de la portada vence mientras espera | La copia se baja en el ciclo, antes de que venza |
| El vigía confunde un proceso trabado con una suspensión | Solo anota y corre una de recuperación, que no corre si hay otra en curso |
| El mail no sale (sin SMTP) | Se loguea, la corrida sigue y se reintenta en la próxima corrida cortada |
