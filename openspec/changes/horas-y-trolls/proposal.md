# Proposal: horas-y-trolls

## Intent

18/12/2026, pedido del dueño: en "Cuándo comentaron", saber a qué hora se
publicó y a qué hora del reloj fueron los picos (no solo "+6 h"), para ver
si cayeron en un horario de mucho uso de redes. Y en "Revisar perfiles",
separar bots de trolls con un criterio que combina el perfil con lo que
escriben, y que lo revisado quede a la vista al volver.

## Scope

- Tramos en hora redonda de Argentina; segundo pico.
- Pantalla, opción A de las maquetas: eje en hora del reloj, línea y chip
  "Publicada", pico y segundo pico "11 a 12 h (+3 h)".
- Veredicto bot / troll con grado (posible / cuenta), calculado al leer.
- Renglón fijo con lo revisado de la franja; filtros "Bots" y "Trolls".

## Fuera de alcance

- Marcar "horarios de mucho uso": no hay un dato propio para sostenerlo.
- Gastar más en el modelo o en Apify: el tono ya está clasificado.
