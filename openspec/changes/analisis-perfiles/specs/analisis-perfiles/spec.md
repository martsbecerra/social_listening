# Spec: analisis-perfiles

### REQ-PERF-01: comentarios de una franja
Un clic en una franja de "Cuándo comentaron" muestra, en la misma tarjeta,
los comentarios guardados de esa franja (los números los da el servidor).

### REQ-PERF-02: link al perfil
Cada @usuario de un comentario abre `https://www.instagram.com/<usuario>/`
en otra pestaña.

### REQ-PERF-03: revisar perfiles solo con admin y con el costo antes
La ruta responde 403 a quien no es admin; sin `confirmar` no gasta y dice
cuántas cuentas y cuánto cuesta; lo revisado en 30 días no se paga.

### REQ-PERF-04: alto parejo
Las tarjetas de una fila tienen el mismo alto; lo que no entra en
"Pedidos y preguntas" queda detrás de "Ver N más".
