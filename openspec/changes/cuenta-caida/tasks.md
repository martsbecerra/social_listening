# Tasks: cuenta-caida

## Phase 0: SDD

- [x] 0.1 `proposal.md`, `design.md`, `tasks.md`, spec (REQ-CAIDA-*)

## Phase 1: la cuenta caída

- [x] 1.1 `src/llm/errors.js`: `cuentaCaidaOpenRouter`, `cuentaCaidaAnthropic`, `textoCuentaCaida`, códigos (REQ-CAIDA-01)
- [x] 1.2 Los dos proveedores ponen `err.cuentaCaida`; Anthropic no la reintenta (REQ-CAIDA-01)
- [x] 1.3 Clasificador y filtro la devuelven; el filtro no la cuenta como falla (REQ-CAIDA-02)
- [x] 1.4 `test/cuentaCaida.test.js`

## Phase 2: pendientes

- [x] 2.1 Tabla `posteos_pendientes` y sus funciones; `search_seen` `pendiente` (REQ-CAIDA-03)
- [x] 2.2 El ciclo: corte, `dejarPendiente`, pendientes primero con tope, fotos (REQ-CAIDA-03, REQ-CAIDA-04)
- [x] 2.3 `PENDIENTES_MAX_POR_CORRIDA` validada al arrancar (REQ-CAIDA-04)
- [x] 2.4 Filas `modelo` y `clasificacion`; `runStatus` (REQ-CAIDA-05)
- [x] 2.5 El backfill frena (REQ-CAIDA-02)
- [x] 2.6 `test/pendientesCiclo.test.js`

## Phase 3: avisos

- [x] 3.1 `[costo] AVISO` del scheduler (REQ-CAIDA-05)
- [x] 3.2 `test/corridaModelo.test.js`
- [x] 3.3 El mail a los operadores, uno por incidente (REQ-CAIDA-06), `test/alertaModelo.test.js`

## Phase 4: PC suspendida

- [x] 4.1 `src/despertar.js`, tabla `suspensiones`, `scheduler.alDespertar` (REQ-CAIDA-07)
- [x] 4.2 `trigger 'recuperacion'` en `deepRun` y el ciclo (REQ-CAIDA-07)
- [x] 4.3 `src/energia.js` y la línea del arranque (REQ-CAIDA-08)
- [x] 4.4 `/api/inicio` `suspensionesHoy` y "PC suspendida" en el inicio (REQ-CAIDA-07)
- [x] 4.5 `test/despertar.test.js`; `test/inicio.test.js`

## Phase 5: documentación y verificación

- [x] 5.1 README, CLAUDE.md, `.env.example`
- [x] 5.2 Suite verde (modo liviano) con `IG_ACTOR=apidojo` y `IG_ACTOR=apify`
- [ ] 5.3 Capturas de los dos textos de pantalla (servidor de prueba en otro puerto, copia de la base)
