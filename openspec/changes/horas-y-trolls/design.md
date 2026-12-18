# Design: horas-y-trolls

- `commentTimeline.buildCommentTimeline` arranca los tramos en
  `inicioRedondo(desde, unidad)` (UTC-3 fija) y lo guarda en `inicio`; `h`
  queda como horas desde la publicación, redondeadas. Los análisis ya
  guardados no tienen `inicio`: `conFranjas` y la pantalla usan `desde`.
  No se pueden rehacer: la curva cuenta todos los comentarios traídos y la
  fila guarda solo la muestra.
- `segundoPico(tramos, picoIndice)` se calcula al leer (`tiempoDe`), así
  vale también para los anteriores.
- La hora del reloj la arma el navegador con `inicio`/`desde` y
  `unidadHoras` (formatea, no cuenta).
- `perfiles_revisados.datos` ya guardaba el perfil: el veredicto pasa a
  calcularse en `perfilesDeVista` con los comentarios de la cuenta en ese
  análisis y `db.countPublicacionesPorUsuario` (análisis terminados,
  publicaciones distintas, sin los de la propia cuenta). Lo guardado en
  `veredicto` queda como referencia.
- `resumenFranja` (servidor) arma el renglón fijo; la respuesta de la ruta
  lo trae como `franjaResumen` y la vista, en `tramos[i].perfiles`.
