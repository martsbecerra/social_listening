# Design: analisis-perfiles

## Franjas

- `analysisMetrics.tiempoDe` devuelve `cuando` con `tramos[i].ns`: los
  números de los comentarios guardados del público cuya fecha cae en el
  tramo, con la regla de `commentTimeline` (lo anterior a la publicación, al
  primero; lo posterior al último tramo, al último). La curva cuenta todos
  los traídos: `ns` puede tener menos que `n` (la tarjeta lo dice). No se
  toca la fila guardada: vale para todos los análisis sin recalcular.
- Pantalla (`analysisBlocks.js`): las franjas del SVG (`.tl-hit`) son
  botones (clic, Enter, Espacio); la elegida queda marcada. `anaFranja`
  guarda el índice; `anaRenderFranja` dibuja el bloque `#anaFranja`.

## Revisar perfiles

- `POST /api/analisis/:id/revisar-perfiles?plataforma=instagram`,
  `{ franja, confirmar }`. `requireRole('admin')` (el gate ya exige
  operador). Sin `confirmar`: `{ cuentas, yaRevisadas, aConsultar, fuera,
  usd }`, sin gastar. Con `confirmar: true`: consulta en lotes de 10
  (`instagram.fetchProfileFacts`, el mismo run de perfiles del benchmark,
  fase `perfiles`, con el `analisisId`), guarda cada cuenta y responde
  además `perfiles` y `fallaron`. Tope de 200 cuentas por revisión; una sola
  revisión a la vez por análisis (409). Si fallan todas, 502.
- Señales (`perfilesRevision.evaluarPerfil`): 0 publicaciones, menos de 10
  seguidores, sigue a 500 o más y lo siguen menos de un décimo, sin foto,
  sin nombre ni descripción, usuario con muchos números. Dos o más: posible
  bot; una: dudosa; ninguna: normal. Verificada: normal. La que no vino en
  un run completo: ya no existe. La que no vino en un run cortado no se
  anota.
- Tabla `perfiles_revisados` (plataforma, username, veredicto, senales,
  datos, analisis_id, revisado_at). `GET /api/analisis/:id` suma
  `vista.perfiles` (usuario → veredicto, señales y fecha) de quienes
  comentaron, revisados desde cualquier análisis.
- Rol `admin` (`email;admin` en la allowlist): rango 3, tiene todo lo del
  operador. En el navegador marca `data-rol="operador"` y `data-admin`, así
  las reglas de `.solo-operador` no cambian y `.solo-admin` se ve.

## Alto parejo

- `.an-2` pasa a `align-items: stretch` y la última tarjeta de una `.an-col`
  crece. En `.an-2b`, la tarjeta del gráfico manda el alto
  (`align-self: start`) y `anaFitAsks` corta la lista de pedidos a ese alto
  (`max-height` por `element.style`, degradé con `mask-image`), oculta lo
  que queda debajo del corte y muestra "Ver N más" / "Ver menos". En una
  columna (celular), los primeros 5.
