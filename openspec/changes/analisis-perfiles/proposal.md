# Proposal: analisis-perfiles

## Intent

Diciembre 2026, pedido del dueño mirando un pico en "Cuándo comentaron":
poder ver qué comentarios hay en cada franja, abrir el perfil de quien
comentó y, si hace falta, revisar los perfiles de una franja para ver si
el pico vino de bots. Además, que las tarjetas de cada fila de la solapa
tengan el mismo alto (sin huecos) y que lo que no entra se vea con "Ver más".

## Scope

### In Scope

- Un clic (o Enter) en una franja del gráfico abre sus comentarios dentro de
  la misma tarjeta (opción B de las maquetas, elegida por el dueño el
  18/12/2026): los 4 primeros por hora y "Ver los N en la lista de
  comentarios", que filtra la lista de abajo con la pastilla "Franja: …".
- Cada @usuario de los comentarios es un link a su perfil de Instagram.
- "Revisar perfiles" (solo el rol nuevo `admin`): consulta el perfil de
  cada cuenta de la franja con el actor oficial (US$ 0,0023 por perfil),
  muestra antes cuántas cuentas y el costo, y marca cada comentario con
  "posible bot", "dudosa", "perfil normal" o "ya no existe" y los motivos.
  Lo revisado en 30 días no se vuelve a pagar.
- Alto parejo: las tarjetas de cada fila de la solapa se estiran al mismo
  alto; "Pedidos y preguntas" se corta al alto de "Cuándo comentaron" con
  un degradé y "Ver N más".

### Out of Scope

- Señales de bot sin perfil (textos repetidos, ráfagas): se pueden sumar
  después con lo que ya se guarda.
- Revisar perfiles en X.

## Approach

El servidor sigue contando todo: cada tramo de `vista.tiempo.cuando` trae
los números de sus comentarios (`ns`). La revisión es una ruta nueva en
`RUTAS_GASTO` con `requireRole('admin')`, una tabla `perfiles_revisados` y
un módulo puro (`src/perfilesRevision.js`) con las señales.
