'use strict';

// Las métricas del análisis (src/analysisMetrics.js) y lo que sale de ellas
// (src/reportBuilder.js: el informe de 8 puntos y el CSV de comentarios).
// Puro: filas armadas a mano, sin base ni modelo. Los números esperados
// están calculados a mano en los comentarios de cada test.

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');

const { buildAnalysisView, columnasDeVista, emojisDe, UMBRAL_HECHO } = require('../src/analysisMetrics');
const { buildInforme, buildComentariosCsv } = require('../src/reportBuilder');

const T0 = Date.parse('2026-10-19T13:00:00.000Z');
const en = (h) => new Date(T0 + h * 3600e3).toISOString();

// 20 comentarios: 8 del churrero (fuera del posteo, temas 1 y 4, el 4 unido
// al 1), 6 del parque, 2 de los árboles, 2 pedidos, 1 ruido y 1 sin clasificar.
function comentariosV2() {
  const c = [];
  const churro = [
    ['leg1', true, 500, 'negativo', 1, 'Mientras inauguran, le sacan el carrito al churrero. @gcba @GCBA 😡😡', 0.1],
    ['vecino2', false, 300, 'negativo', 4, 'Devuélvanle el carrito a Don Ramón #DonRamon', 0.5],
    ['vecino3', false, 200, 'negativo', 1, 'Lo vimos todos 🤦‍♂️ @gcba', 1],
    ['vecino4', false, 100, 'negativo', 4, 'Vergüenza #donramon', 1.5],
    ['vecino5', false, 50, 'negativo', 1, 'Un laburante sin su carrito @leg1.', 2],
    ['vecino6', false, 40, 'negativo', 4, 'Van por los que menos tienen', 3],
    ['vecino7', false, 30, 'negativo', 1, 'Papelón', 4],
    ['vecino8', false, 20, 'neutral', 4, '¿Qué pasó con el churrero?', 5],
  ];
  churro.forEach(([usuario, verificada, likes, tono, tema, texto, h]) =>
    c.push({ usuario, verificada, likes, tono, postura: 'critica', tema, sobrePosteo: false, pedido: false, texto, fecha: en(h) })
  );
  const parque = [
    ['vecina9', false, 80, 'Hermoso el lago 👏🏽', 6],
    ['medio2', true, 70, 'Recorrimos el parque renovado ❤️', 7],
    ['jc6', false, 60, 'Gracias a los vecinos', 8],
    ['vecina12', false, 5, 'Impecable', 9],
    ['vecina13', false, 4, 'Muy lindo', 10],
    ['vecina14', false, 3, 'Golazo 🙂', 11],
  ];
  parque.forEach(([usuario, verificada, likes, texto, h]) =>
    c.push({ usuario, verificada, likes, tono: 'positivo', postura: 'favor', tema: 2, sobrePosteo: true, pedido: false, texto, fecha: en(h) })
  );
  c.push({ usuario: 'vecina15', verificada: false, likes: 15, tono: 'positivo', postura: 'favor', tema: 3, sobrePosteo: true, pedido: false, texto: 'Los árboles 🌳', fecha: en(20) });
  c.push({ usuario: 'vecina16', verificada: false, likes: 0, tono: 'positivo', postura: 'favor', tema: 3, sobrePosteo: true, pedido: false, texto: 'Qué lindo', fecha: en(30) });
  c.push({ usuario: 'vecina17', verificada: false, likes: 9, tono: 'neutral', postura: 'neutra', tema: 2, sobrePosteo: true, pedido: true, texto: '¿Va a haber baños?', fecha: en(40) });
  c.push({ usuario: 'vecina18', verificada: false, likes: 1, tono: 'neutral', postura: 'neutra', tema: 2, sobrePosteo: true, pedido: true, texto: '¿Y baños públicos?', fecha: en(47) });
  c.push({ usuario: 'bot19', verificada: false, likes: 0, tono: 'ruido', postura: 'neutra', tema: null, sobrePosteo: false, pedido: false, texto: 'Seguime y ganá', fecha: en(47.5) });
  c.push({ usuario: 'nadie20', verificada: false, likes: 2, tono: null, postura: null, tema: null, sobrePosteo: null, pedido: null, texto: 'sin clasificar', fecha: en(47.9) });
  return c.map((x, i) => ({ n: i + 1, ...x }));
}

function filaV2(extra = {}) {
  return {
    id: 7,
    url: 'https://www.instagram.com/p/PRUEBA1/',
    cuenta: 'jorgemacri',
    postType: 'reel',
    caption: 'Reabrimos el Parque Centenario renovado.',
    postedAt: en(0),
    finishedAt: en(48),
    likes: 24600,
    comentariosTotal: 1284,
    traidos: 20,
    analizados: 19,
    usdApify: 0.7,
    usdModelo: 0.34,
    resultado: {
      version: 2,
      lectura: 'La obra gusta, pero domina lo del churrero.',
      hecho: { temaId: 4, titulo: 'Le sacaron el carrito a un churrero', descripcion: 'Un video del operativo.' },
      pedidos: [
        { texto: 'Baños en el parque', ids: [17, 18, 99] },
        { texto: 'Qué pasó con el churrero', ids: [2, 3, 4] },
        { texto: 'Uno que no existe', ids: [99] },
      ],
      queMirar: 'Responder sobre el churrero.',
    },
    temas: {
      version: 2,
      lista: [
        { id: 1, nombre: 'Vendedor de churros' },
        { id: 2, nombre: 'Parque y obra' },
        { id: 3, nombre: 'Árboles y lago' },
        { id: 4, nombre: 'Churrero', unidoA: 1 },
        { id: 5, nombre: 'Baños', manual: true, texto: 'Piden baños.' },
      ],
    },
    comentarios: comentariosV2(),
    cuando: { tramos: [{ h: 0, n: 5 }], unidadHoras: 6, pico: { indice: 0, h: 0, n: 5 } },
    ...extra,
  };
}

const FIGURAS = new Map([
  ['leg1', { nombre: 'Ana Leg', rol: 'legislador', alineacion: 'oposicion', origen: 'equipo' }],
  ['jc6', { nombre: 'Junta Comunal 6', rol: 'junta_comunal', alineacion: 'oficialismo', origen: 'sugerida' }],
]);

describe('las métricas de un análisis v2', () => {
  const v = buildAnalysisView(filaV2(), { figuras: FIGURAS });

  test('tono: cantidades sobre los 18 clasificados sin ruido; ponderado likes + 1; ruido y sin clasificar aparte', () => {
    assert.deepEqual([v.tono.positivos, v.tono.neutrales, v.tono.negativos, v.tono.ruido, v.tono.sinClasificar, v.tono.base], [8, 3, 7, 1, 1, 18]);
    assert.ok(Math.abs(v.tono.proporcion.negativo - 7 / 18) < 1e-9);
    // negativos: 501+301+201+101+51+41+31 = 1227 de 1505 (positivos 245, neutrales 33).
    assert.ok(Math.abs(v.tono.ponderado.negativo - 1227 / 1505) < 1e-9);
    assert.ok(Math.abs(v.tono.ponderado.positivo - 245 / 1505) < 1e-9);
    assert.equal(v.tono.neto, 6, 'round((8 - 7) / 18 * 100)');
  });

  test('postura y "hablan del posteo", con los desvíos por tema', () => {
    assert.deepEqual([v.postura.favor, v.postura.neutra, v.postura.critica, v.postura.base], [8, 2, 8, 18]);
    assert.deepEqual([v.sobrePosteo.si, v.sobrePosteo.no, v.sobrePosteo.base], [10, 8, 18]);
    assert.deepEqual(
      v.sobrePosteo.desvios.map((d) => [d.tema, d.n]),
      [['Vendedor de churros', 8]],
      'el tema 4 se unió al 1'
    );
  });

  test('temas: el unido suma, el manual va al final sin conteo, el primero es la estrella', () => {
    assert.deepEqual(
      v.temas.map((t) => [t.nombre, t.n, t.estrella]),
      [
        ['Vendedor de churros', 8, true],
        ['Parque y obra', 8, false],
        ['Árboles y lago', 2, false],
        ['Baños', null, false],
      ]
    );
    assert.deepEqual(v.temas[0].tonos, { positivo: 0, neutral: 1, negativo: 7 });
    assert.deepEqual(v.temas[1].tonos, { positivo: 6, neutral: 2, negativo: 0 });
  });

  test('hecho dominante: 8 de 19 analizados, 1.240 de 1.489 likes, un verificado, los 3 con más likes', () => {
    assert.equal(v.hecho.tema, 'Vendedor de churros');
    assert.equal(v.hecho.titulo, 'Le sacaron el carrito a un churrero');
    assert.ok(Math.abs(v.hecho.proporcion - 8 / 19) < 1e-9);
    assert.ok(Math.abs(v.hecho.proporcionLikes - 1240 / 1489) < 1e-9);
    assert.equal(v.hecho.verificados, 1);
    assert.deepEqual(
      v.hecho.ejemplos.map((c) => c.n),
      [1, 2, 3]
    );
    assert.ok(Math.abs(v.hecho.desdeHoras - 0.1) < 1e-9);
    assert.equal(v.sinHecho, null);
    assert.equal(v.queMirar, 'Responder sobre el churrero.');
  });

  test('sin hecho: debajo del 20 % o sobre otro tema que no es el principal fuera del posteo, la versión calma', () => {
    const chico = buildAnalysisView(filaV2({ analizados: 50 }));
    assert.ok(8 / 50 < UMBRAL_HECHO);
    assert.equal(chico.hecho, null);
    assert.equal(chico.sinHecho.tema, 'Vendedor de churros');
    assert.equal(chico.sinHecho.temas.length, 3);
    // F2: el % positivo del tema principal sale de la vista (la pantalla no cuenta).
    const estrella = chico.temas.find((t) => t.estrella);
    assert.equal(chico.sinHecho.positivo, estrella.tonos.positivo / (estrella.tonos.positivo + estrella.tonos.neutral + estrella.tonos.negativo));
    const otro = buildAnalysisView(filaV2({ resultado: { ...filaV2().resultado, hecho: { temaId: 2, titulo: 'x', descripcion: 'y' } } }));
    assert.equal(otro.hecho, null);
    const ninguno = buildAnalysisView(filaV2({ resultado: { ...filaV2().resultado, hecho: null } }));
    assert.equal(ninguno.hecho, null);
  });

  test('quién habló: los verificados y las figuras de la tabla aunque no tengan tilde, por likes', () => {
    assert.deepEqual(
      v.quienHablo.map((q) => [q.usuario, q.verificada, q.figura && q.figura.rol]),
      [
        ['leg1', true, 'legislador'],
        ['medio2', true, null],
        ['jc6', false, 'junta_comunal'],
      ]
    );
    assert.equal(v.quienHablo[0].comentario.likes, 500);
    // F2: lo que cuenta la tarjeta y su KPI. leg1 es verificada, del equipo y con
    // alineación; jc6 tiene alineación pero es sugerida y no es verificada.
    assert.deepEqual(v.personas, { verificados: 2, conAlineacion: 1, enLista: 1 });
  });

  test('una descartada (F2) no es figura: sin rol si es verificada, y fuera si no lo es', () => {
    const conDescartadas = new Map([
      ['leg1', { ...FIGURAS.get('leg1'), origen: 'descartada' }],
      ['jc6', { ...FIGURAS.get('jc6'), origen: 'descartada' }],
    ]);
    const d = buildAnalysisView(filaV2(), { figuras: conDescartadas });
    assert.deepEqual(
      d.quienHablo.map((q) => [q.usuario, q.figura, q.descartada]),
      [
        ['leg1', null, true],
        ['medio2', null, false],
      ]
    );
    assert.equal(v.quienHablo.find((q) => q.usuario === 'jc6').descartada, false);
  });

  test('pedidos: solo números que existen, el ejemplo con más likes, si es del hecho', () => {
    assert.deepEqual(
      v.pedidos.map((p) => [p.texto, p.n, p.delHecho]),
      [
        ['Qué pasó con el churrero', 3, true],
        ['Baños en el parque', 2, false],
      ]
    );
    assert.equal(v.pedidos[1].ejemplo, '¿Va a haber baños?');
  });

  test('etiquetas: una vez por comentario, sin el punto final; hashtags sin mayúsculas', () => {
    assert.deepEqual(v.etiquetas.cuentas, [
      { cuenta: '@gcba', n: 2, verificadaQueComento: false },
      { cuenta: '@leg1', n: 1, verificadaQueComento: true },
    ]);
    assert.deepEqual(v.etiquetas.hashtags, [{ tag: '#DonRamon', n: 2 }]);
    assert.equal(v.etiquetas.comentarios, 3);
  });

  test('emojis: sin tonos de piel ni selector; una secuencia con ZWJ cuenta por el primero; apoyo y bronca', () => {
    assert.deepEqual(emojisDe('👏🏽 ❤️ 🤦‍♂️'), ['👏', '❤', '🤦']);
    assert.equal(v.emojis.lista[0].emoji, '😡');
    assert.equal(v.emojis.lista[0].n, 2);
    assert.equal(v.emojis.apoyo, 3, '👏 ❤ 🌳');
    assert.equal(v.emojis.bronca, 3, '😡 😡 🤦');
    assert.equal(v.emojis.proporcionApoyo, 0.5);
    assert.equal(buildAnalysisView(filaV2({ comentarios: [] })).emojis.proporcionApoyo, null, 'sin emojis de apoyo ni de bronca, sin proporción');
  });

  test('los que más pegaron: 6 por likes, con los del hecho marcados', () => {
    assert.deepEqual(
      v.top.map((c) => [c.n, c.delHecho]),
      [
        [1, true],
        [2, true],
        [3, true],
        [4, true],
        [9, false],
        [10, false],
      ]
    );
    // F2: el resumen que muestra la nota de la tarjeta, contado acá.
    const likes = v.top.reduce((n, c) => n + (c.likes || 0), 0);
    assert.deepEqual(v.topResumen, { likes, delHecho: 4, positivos: v.top.filter((c) => c.tono === 'positivo').length });
  });

  test('el tiempo: primer comentario a 6 min, el 50 % a las 7 h, 5 en las últimas 24 h', () => {
    assert.equal(v.tiempo.primeroMin, 6);
    assert.ok(Math.abs(v.tiempo.mitadHoras - 7) < 1e-9);
    assert.equal(v.tiempo.ultimas24, 5);
    assert.equal(v.tiempo.sigueVivo, true);
    assert.equal(v.tiempo.picoHoras, 0);
  });

  test('comparación: primero de la cuenta; con anteriores, promedios y la serie de negativos', () => {
    assert.equal(v.comparacion.primero, true);
    const anteriores = [
      {
        id: 50,
        pctNeg: 30,
        comentariosTotal: 700,
        nVerificados: 1,
        comentarios: [true, true, true, false].map((s, i) => ({ n: i + 1, tono: 'positivo', sobrePosteo: s })),
        temas: { version: 2, lista: [] },
      },
      { id: 40, pctNeg: 20, comentariosTotal: 500, nVerificados: 0, comentarios: [{ n: 1, tono: 'positivo' }], temas: [] },
    ];
    const c = buildAnalysisView(filaV2(), { anteriores }).comparacion;
    assert.equal(c.primero, false);
    assert.equal(c.n, 2);
    assert.deepEqual(c.promedio, { neg: 25, comentarios: 600, verificados: 0.5, sobrePosteo: 75 });
    assert.deepEqual(
      c.serie.map((p) => [p.id, p.neg, p.actual]),
      [
        [40, 20, false],
        [50, 30, false],
        [7, 38.9, true],
      ]
    );
    assert.ok(Math.abs(c.actual.sobrePosteo - (10 / 18) * 100) < 1e-9);
  });

  test('el costo y las columnas de la galería', () => {
    assert.deepEqual(v.costo, { apify: 0.7, modelo: 0.34, total: 1.04 });
    assert.deepEqual(columnasDeVista(v), { pctNeg: 38.9, tieneHecho: true, nVerificados: 2, temaEstrella: 'Vendedor de churros' });
  });
});

describe('las franjas de "Cuándo comentaron" (diciembre 2026)', () => {
  test('cada tramo trae los números de sus comentarios, con la regla de commentTimeline', () => {
    const cuando = { desde: en(0), unidadHoras: 6, tramos: [{ h: 0, n: 8 }, { h: 6, n: 12 }], pico: { indice: 1, h: 6, n: 12 }, conFecha: 20, total: 20 };
    const v = buildAnalysisView(filaV2({ cuando }));
    const [a, b] = v.tiempo.cuando.tramos;
    // Los 8 del churrero (de 0,1 a 5 h) van al primero; el resto, al segundo (también lo posterior al último tramo).
    assert.deepEqual(a.ns, [1, 2, 3, 4, 5, 6, 7, 8]);
    const conFecha = v.comentarios.filter((c) => c.fecha && !c.deLaCuenta).map((c) => c.n);
    assert.deepEqual([...a.ns, ...b.ns].sort((x, y) => x - y), conFecha.sort((x, y) => x - y));
    assert.equal(a.n, 8, 'el conteo de la curva no cambia');
  });

  test('con "inicio" (hora redonda) los tramos arrancan ahí, no en la publicación', () => {
    // El primer tramo empieza 3 h antes: lo que llegó hasta las 3 h va al segundo.
    const cuando = { desde: en(0), inicio: en(-3), unidadHoras: 6, tramos: [{ h: 0, n: 0 }, { h: 3, n: 0 }, { h: 9, n: 0 }], pico: { indice: 1, h: 3, n: 0 }, conFecha: 20, total: 20 };
    const v = buildAnalysisView(filaV2({ cuando }));
    const todos = v.tiempo.cuando.tramos.flatMap((t) => t.ns);
    for (const n of v.tiempo.cuando.tramos[0].ns) {
      const c = v.comentarios.find((x) => x.n === n);
      assert.ok(Date.parse(c.fecha) < Date.parse(en(3)), 'el primer tramo termina a las 3 h');
    }
    assert.equal(new Set(todos).size, todos.length);
    assert.ok(v.tiempo.cuando.tramos[0].ns.length > 0 && v.tiempo.cuando.tramos[1].ns.length > 0);
  });

  test('el segundo pico sale al leer, también en uno guardado antes', () => {
    const tramos = [3, 9, 22, 41, 35, 18, 12, 9, 14, 26, 31, 20, 11].map((n, i) => ({ h: i, n }));
    const v = buildAnalysisView(filaV2({ cuando: { desde: en(0), unidadHoras: 1, tramos, pico: { indice: 3, h: 3, n: 41 }, conFecha: 251, total: 251 } }));
    assert.deepEqual(v.tiempo.segundoPico, { indice: 10, h: 10, n: 31 });
  });

  test('sin "desde" (una fila vieja) los tramos quedan con la lista vacía, sin tirar', () => {
    const v = buildAnalysisView(filaV2());
    assert.deepEqual(v.tiempo.cuando.tramos[0].ns, []);
  });
});

describe('un análisis v1 (fase E) se sigue abriendo', () => {
  const fila = {
    id: 3,
    url: 'https://www.instagram.com/p/VIEJO/',
    cuenta: 'gcba',
    postedAt: en(0),
    finishedAt: en(30),
    analizados: 4,
    comentariosTotal: 10,
    resultado: { posteoSobre: 'x', lecturaEstrategica: 'La lectura de antes.' },
    temas: [
      { titulo: 'Tránsito', texto: 'Quejas.', comentarios: [1, 2, 2, 9] },
      { titulo: 'Plaza', texto: 'Elogios.', comentarios: [3] },
    ],
    comentarios: [
      { n: 1, usuario: 'a', verificada: true, likes: 10, fecha: en(1), texto: 'Un caos @gcba', tono: 'negativo', tipo: 'vecino' },
      { n: 2, usuario: 'b', verificada: false, likes: 5, fecha: en(2), texto: 'Lo mismo', tono: 'negativo', tipo: 'vecino' },
      { n: 3, usuario: 'c', verificada: false, likes: 1, fecha: en(3), texto: 'Linda 👏', tono: 'positivo', tipo: 'vecino' },
      { n: 4, usuario: 'd', verificada: false, likes: 0, fecha: en(4), texto: 'jaja', tono: 'neutral', tipo: 'vecino' },
    ],
    cuando: null,
  };
  const v = buildAnalysisView(fila);

  test('lo que se puede contar con sus comentarios, y los bloques v2 no disponibles', () => {
    assert.equal(v.version, 1);
    assert.deepEqual(v.disponible, { postura: false, sobrePosteo: false, hecho: false, pedidos: false, respuestas: false });
    assert.equal(v.postura, null);
    assert.equal(v.sobrePosteo, null);
    assert.equal(v.pedidos, null);
    assert.equal(v.hecho, null);
    assert.deepEqual([v.tono.positivos, v.tono.neutrales, v.tono.negativos], [1, 1, 2]);
    assert.deepEqual(
      v.temas.map((t) => [t.nombre, t.n, t.estrella]),
      [
        ['Tránsito', 2, true],
        ['Plaza', 1, false],
      ]
    );
    assert.equal(v.sinHecho.tema, 'Tránsito');
    assert.equal(v.lectura, 'La lectura de antes.');
    assert.equal(v.quienHablo.length, 1);
    assert.equal(v.etiquetas.cuentas[0].cuenta, '@gcba');
    assert.equal(v.comentarios[0].tema, 'Tránsito');
  });

  test('el informe dice "no disponible" en lo que no tiene', () => {
    const t = buildInforme(v);
    assert.match(t, /1\) \*Lo que pasó:\* no disponible en este análisis/);
    assert.match(t, /3\) \*Postura hacia la gestión:\* no disponible/);
    assert.match(t, /5\) \*Temas:\* Tránsito \(2\), Plaza \(1\)/);
    assert.match(t, /8\) \*Lectura:\* La lectura de antes\./);
  });
});

describe('el informe de 8 puntos y el CSV de comentarios', () => {
  const v = buildAnalysisView(filaV2(), { figuras: FIGURAS });
  const t = buildInforme(v);

  test('los 8 puntos con los números de la pantalla', () => {
    assert.match(t, /^\*Análisis de publicación · @jorgemacri · 19\/10\*/);
    assert.match(t, /♥ 24\.600 · 💬 1\.284 comentarios \(19 analizados\)/);
    assert.match(t, /1\) \*Lo que pasó:\* el 42 % de los comentarios habla de un mismo hecho ajeno al posteo: Le sacaron el carrito a un churrero\./);
    assert.match(t, /2\) \*Tono:\* 44 % positivo · 17 % neutro · 39 % negativo \(tono neto \+6\)/);
    assert.match(t, /3\) \*Postura hacia la gestión:\* 44 % a favor · 11 % neutra · 44 % crítica/);
    assert.match(t, /4\) \*Hablan del posteo:\* 56 % · se desvían a: Vendedor de churros/);
    assert.match(t, /5\) \*Temas:\* Vendedor de churros \(8\), Parque y obra \(8\), Árboles y lago \(2\), Baños: Piden baños\./);
    // El rol solo si es del equipo: la sugerida va como @usuario.
    assert.match(t, /6\) \*Quién habló:\* 2 verificados — Ana Leg \(Legislador\/a · oposición\), @medio2 · figuras públicas sin tilde: @jc6/);
    assert.match(t, /7\) \*Pedidos:\* Qué pasó con el churrero \(3\) · Baños en el parque \(2\)/);
    assert.match(t, /8\) \*Lectura:\* La obra gusta, pero domina lo del churrero\./);
    assert.match(t, /• @leg1: “Mientras inauguran/);
    assert.match(t, /_Social Listening · DGAYD · 21\/10\/2026_$/);
  });

  test('sin hecho: "responde al posteo" solo si la mayoría habla del posteo; si no, cuánto se desvía y adónde', () => {
    const sinHecho = (comentarios) => buildInforme(buildAnalysisView(filaV2({ resultado: { ...filaV2().resultado, hecho: null }, comentarios }), {}));
    // Como viene: 10 de 18 hablan del posteo (56 %).
    assert.match(sinHecho(comentariosV2()), /1\) \*Lo que pasó:\* sin un hecho dominante; la conversación responde al posteo\./);
    // Dos más fuera del posteo: 8 de 18 (44 %) hablan del posteo; se desvía el 56 %, lo que falta para 100.
    const desviados = comentariosV2().map((c) => (c.n === 9 || c.n === 10 ? { ...c, sobrePosteo: false, tema: 1 } : c));
    const t = sinHecho(desviados);
    assert.match(t, /1\) \*Lo que pasó:\* sin un hecho dominante, pero el 56 % se desvía del posteo, sobre todo a Vendedor de churros\./);
    assert.match(t, /4\) \*Hablan del posteo:\* 44 %/);
  });

  test('un tema del modelo sin comentarios no sale (en un v1, sí: ahí es uno del equipo)', () => {
    const conVacio = filaV2({ temas: { version: 2, lista: [...filaV2().temas.lista, { id: 6, nombre: 'Comentarios de spam o ruido' }] } });
    const vv = buildAnalysisView(conVacio, {});
    assert.equal(vv.temas.some((x) => x.nombre === 'Comentarios de spam o ruido'), false);
    assert.doesNotMatch(buildInforme(vv), /spam o ruido/);
    const v1 = buildAnalysisView({ ...filaV2(), resultado: { lecturaEstrategica: 'x' }, temas: [{ titulo: 'Del equipo', texto: 'Uno a mano.', comentarios: [] }] }, {});
    assert.deepEqual(v1.temas.map((x) => x.nombre), ['Del equipo']);
  });

  test('el CSV: un renglón por comentario, con la clasificación y la fecha de Argentina', () => {
    const csv = buildComentariosCsv(v).trim().split('\n');
    assert.equal(csv.length, 21);
    assert.match(csv[0], /^"Número","Usuario","Verificada","Likes","Fecha \(hora de Argentina\)"/);
    // Las columnas de las respuestas, vacías: es anterior a la fase G.
    assert.equal(csv[1], '"1","leg1","sí","500","19/10/2026, 10:06","0.1","negativo","crítica","Vendedor de churros","no","no","","","","","Mientras inauguran, le sacan el carrito al churrero. @gcba @GCBA 😡😡"');
    assert.match(csv[20], /"sin clasificar"/);
  });
});

// Lo que encontró el revisor independiente de la F1.
describe('correcciones de la revisión', () => {
  test('el hecho dominante cuenta solo los comentarios del tema que NO hablan del posteo', () => {
    const extra = { n: 21, usuario: 'vecino21', verificada: false, likes: 900, tono: 'negativo', postura: 'critica', tema: 1, sobrePosteo: true, pedido: false, texto: 'Del churrero, pero del posteo', fecha: en(1) };
    const v = buildAnalysisView(filaV2({ comentarios: [...comentariosV2(), extra], analizados: 20 }), {});
    assert.equal(v.hecho.n, 8, 'el del posteo no suma');
    assert.ok(Math.abs(v.hecho.proporcion - 8 / 20) < 1e-9);
    assert.ok(!v.hecho.ejemplos.some((c) => c.n === 21), 'ni queda de ejemplo, aunque tenga más likes');
    assert.equal(v.top.find((c) => c.n === 21).delHecho, false, 'entre los que más pegaron, no es "del hecho"');
    assert.equal(v.top.find((c) => c.n === 1).delHecho, true);
    // Un pedido hecho solo con ese comentario tampoco es del hecho.
    const conPedido = buildAnalysisView(
      filaV2({ comentarios: [...comentariosV2(), { ...extra, pedido: true }], analizados: 20, resultado: { ...filaV2().resultado, pedidos: [{ texto: 'Del posteo', ids: [21] }] } }),
      {}
    );
    assert.equal(conPedido.pedidos[0].delHecho, false);
  });

  test('cada tema lleva sus propios fuera del posteo, y la síntesis los recibe aunque haya más de 4 que se desvían', () => {
    const { buildSynthesisPrompt } = require('../src/userPrompt');
    const v = buildAnalysisView(filaV2(), {});
    assert.deepEqual(
      v.temas.filter((t) => !t.manual).map((t) => [t.nombre, t.fuera]),
      [
        ['Vendedor de churros', 8],
        ['Parque y obra', 0],
        ['Árboles y lago', 0],
      ]
    );
    // Seis temas, uno fuera del posteo en cada uno: los desvíos de la pantalla son 4, el prompt los dice todos.
    const comentarios = Array.from({ length: 6 }, (_, i) => ({ n: i + 1, usuario: `v${i}`, likes: 1, tono: 'negativo', postura: 'critica', tema: i + 1, sobrePosteo: false, pedido: false, texto: 't', fecha: en(1) }));
    const fila = { ...filaV2(), comentarios, analizados: 6, temas: { version: 2, lista: comentarios.map((c) => ({ id: c.tema, nombre: `Tema ${c.tema}` })) } };
    const vista = buildAnalysisView(fila, {});
    assert.equal(vista.sobrePosteo.desvios.length, 4);
    const prompt = buildSynthesisPrompt({ url: fila.url, post: { ownerUsername: 'x', commentsCount: 6 }, vista, muestra: [], verificadosSinFicha: [] });
    for (let t = 1; t <= 6; t++) assert.match(prompt, new RegExp(`^${t}\\. Tema ${t}: 1 comentarios .* · 1 fuera del posteo$`, 'm'));
  });

  test('un v1: cada tema cuenta su propia lista (como en la E, también el ruido) y uno sin comentarios es del equipo', () => {
    const fila = {
      ...filaV2(),
      resultado: { lecturaEstrategica: 'De antes.' },
      temas: [
        // El 19 es ruido: suma a A pero no a su tono.
        { titulo: 'A', texto: 'x', comentarios: [1, 2, 19] },
        { titulo: 'B', texto: 'y', comentarios: [1, 2, 3, 4] },
        { titulo: 'Del equipo', texto: 'Uno a mano.', comentarios: [] },
        { titulo: 'Sin texto', texto: '', comentarios: [] },
      ],
    };
    const v = buildAnalysisView(fila, {});
    assert.deepEqual(
      v.temas.map((t) => [t.nombre, t.n, t.manual, t.estrella]),
      [
        ['B', 4, false, true],
        ['A', 3, false, false],
        ['Del equipo', null, true, false],
        ['Sin texto', null, true, false],
      ]
    );
    assert.deepEqual(v.temas[1].tonos, { positivo: 0, neutral: 0, negativo: 2 });
    assert.equal(columnasDeVista(v).temaEstrella, 'B');
    assert.match(buildInforme(v), /5\) \*Temas:\* B \(4\), A \(3\), Del equipo: Uno a mano\., Sin texto\n/);
    // El CSV nombra todos los temas de cada comentario, como los cuenta la vista.
    const csv = buildComentariosCsv(v).split('\n');
    assert.match(csv[1], /"A · B"/);
    assert.match(csv[3], /,"B",/);
  });

  test('un v1: un tema de puro ruido no es la estrella aunque tenga la lista más larga', () => {
    const comentarios = [
      { n: 1, usuario: 'bot1', likes: 0, tono: 'ruido', texto: 'Sorteo', fecha: en(1) },
      { n: 2, usuario: 'bot2', likes: 0, tono: 'ruido', texto: 'Sorteo', fecha: en(1) },
      { n: 3, usuario: 'v3', likes: 0, tono: 'positivo', texto: 'Bien', fecha: en(1) },
    ];
    const v = buildAnalysisView({ ...filaV2(), comentarios, analizados: 3, resultado: { lecturaEstrategica: 'x' }, temas: [{ titulo: 'Spam', texto: 'x', comentarios: [1, 2] }, { titulo: 'Real', texto: 'y', comentarios: [3] }] }, {});
    assert.deepEqual(
      v.temas.map((t) => [t.nombre, t.n, t.estrella]),
      [
        ['Spam', 2, false],
        ['Real', 1, true],
      ]
    );
  });

  test('todo ruido: los puntos 1 a 4 dicen que no hay qué medir, no 0 %', () => {
    const ruido = [{ n: 1, usuario: 'bot', likes: 0, tono: 'ruido', postura: 'neutra', tema: null, sobrePosteo: false, pedido: false, texto: 'Sorteo', fecha: en(1) }];
    const t = buildInforme(buildAnalysisView(filaV2({ comentarios: ruido, analizados: 1, resultado: { ...filaV2().resultado, hecho: null } }), {}));
    for (const punto of ['1) *Lo que pasó:*', '2) *Tono:*', '3) *Postura hacia la gestión:*', '4) *Hablan del posteo:*']) {
      assert.ok(t.includes(`${punto} sin comentarios con opinión para medir (1 de ruido aparte).`), punto);
    }
    assert.doesNotMatch(t, /responde al posteo/);
  });

  test('los CSV no dejan pasar una fórmula de Excel: apóstrofo adelante, los números quedan', () => {
    const { buildReclamosCsv } = require('../src/reportBuilder');
    const comentarios = [{ n: 1, usuario: 'v1', likes: 3, tono: 'negativo', postura: 'critica', tema: 1, sobrePosteo: false, pedido: false, texto: '=HYPERLINK("http://x","clic")', fecha: en(1) }];
    const csv = buildComentariosCsv(buildAnalysisView(filaV2({ comentarios, analizados: 1 }), {}));
    assert.match(csv, /"'=HYPERLINK\(""http:\/\/x"",""clic""\)"/);
    assert.match(csv, /"1","v1","no","3"/);
    const rec = buildReclamosCsv([{ username: 'v2' }], [{ reclamosGeo: [{ direccionDetectada: '+54 Salta 250', direccionNormalizada: '@SALTA 250', tematica: '-bache' }] }]);
    assert.match(rec, /"v2","'\+54 Salta 250","'@SALTA 250","'-bache"/);
    // Un número que empieza con "-" queda; texto que empieza con "-", tabulación o retorno, no.
    // El último campo del renglón (el texto), entre comillas.
    const campo = (texto) => /,("(?:[^"]|"")*")$/.exec(buildComentariosCsv(buildAnalysisView(filaV2({ comentarios: [{ ...comentarios[0], texto }], analizados: 1 }), {})).split('\n')[1])[1];
    assert.equal(campo('-3'), '"-3"');
    assert.equal(campo('-3,5'), '"-3,5"');
    assert.equal(campo('-3 cuadras'), `"'-3 cuadras"`);
    assert.equal(campo('\t=1'), `"'\t=1"`);
    assert.equal(campo('\r=1'), `"'\r=1"`);
  });
});

// Fase G: las respuestas. La fila de siempre (los 20 de comentariosV2) más
// cinco respuestas del público, dos de la cuenta (@jorgemacri, la dueña:
// verificada y con likes, para ver que no entra en nada) y un comentario
// suelto de la cuenta.
function filaG() {
  const resp = (n, usuario, respondeA, respondeAUsuario, tono, texto, extra = {}) => ({
    n,
    usuario,
    verificada: false,
    likes: 1,
    tono,
    postura: tono === 'negativo' ? 'critica' : tono === 'positivo' ? 'favor' : 'neutra',
    tema: 2,
    sobrePosteo: true,
    pedido: false,
    texto,
    fecha: en(12),
    esRespuesta: true,
    respondeA,
    respondeAUsuario,
    deLaCuenta: false,
    respuestasDeclaradas: null,
    ...extra,
  });
  const deLaCuenta = (n, extra) => ({
    n,
    usuario: 'jorgemacri',
    verificada: true,
    likes: 500,
    tono: null,
    postura: null,
    tema: null,
    sobrePosteo: null,
    pedido: null,
    fecha: en(13),
    esRespuesta: true,
    respondeAUsuario: null,
    deLaCuenta: true,
    respuestasDeclaradas: null,
    ...extra,
  });
  const comentarios = [
    // vecina9 (n 9) declara 6 respuestas; leg1 (n 1), 2.
    ...comentariosV2().map((c) => ({ ...c, esRespuesta: false, respondeA: null, respondeAUsuario: null, deLaCuenta: false, respuestasDeclaradas: c.n === 9 ? 6 : c.n === 1 ? 2 : 0 })),
    resp(21, 'vecino21', 9, 'vecina9', 'positivo', '@vecina9 tal cual 👏'),
    resp(22, 'vecino22', 9, 'vecina9', 'negativo', '@vecina9 @gcba no estoy de acuerdo'),
    resp(23, 'vecino23', 9, 'vecina9', 'positivo', '@vecina9 hermoso'),
    deLaCuenta(24, { respondeA: 9, respondeAUsuario: 'vecina9', texto: '@vecina9 ¡Gracias!' }),
    resp(25, 'vecino25', 1, 'leg1', 'negativo', '@leg1 Exacto'),
    resp(26, 'vecino26', 1, 'leg1', 'negativo', '@leg1 Una vergüenza'),
    // A un comentario que no entró en la muestra.
    deLaCuenta(27, { respondeA: null, respondeAUsuario: 'vecino99', texto: '@vecino99 Ya lo vemos' }),
    // Suelto, no una respuesta.
    deLaCuenta(28, { esRespuesta: false, respondeA: null, texto: 'Gracias a todos por venir 🙌' }),
    // vecina12 (n 12) solo tiene la respuesta de la cuenta: no es un debate.
    deLaCuenta(29, { respondeA: 12, respondeAUsuario: 'vecina12', texto: '@vecina12 ¡Gracias!' }),
  ];
  return filaV2({ comentarios, traidos: 29, analizados: 24, resultado: { ...filaV2().resultado, respuestas: true } });
}

describe('respuestas (fase G)', () => {
  const v = buildAnalysisView(filaG(), { figuras: FIGURAS });

  test('lo de la cuenta queda fuera de todo: tono, sin clasificar, verificados, los que más pegaron, emojis', () => {
    // 18 sin ruido + las 5 respuestas del público: 8 + 2 positivos, 3 + 0 neutrales, 7 + 3 negativos.
    assert.deepEqual([v.tono.positivos, v.tono.neutrales, v.tono.negativos, v.tono.base], [10, 3, 10, 23]);
    assert.equal(v.tono.sinClasificar, 1, 'solo nadie20: los de la cuenta no son "sin clasificar"');
    assert.ok(!v.quienHablo.some((q) => q.usuario === 'jorgemacri'), 'la cuenta no "habló" en su publicación');
    assert.ok(!v.top.some((c) => c.deLaCuenta), 'con 500 likes, no entra en los que más pegaron');
    assert.ok(!v.emojis.lista.some((e) => e.emoji === '🙌'), 'su 🙌 no cuenta');
    assert.ok(v.comentarios.some((c) => c.n === 28 && c.deLaCuenta), 'pero sigue en la lista');
  });

  test('etiquetas: la @mención con la que abre una respuesta no cuenta; las demás, sí', () => {
    const de = (cuenta) => (v.etiquetas.cuentas.find((x) => x.cuenta === cuenta) || {}).n || 0;
    assert.equal(de('@vecina9'), 0);
    assert.equal(de('@gcba'), 3, 'la de la respuesta 22, después de la mención, suma');
    assert.equal(de('@leg1'), 1, 'solo la del comentario 5');
  });

  test('cada comentario sabe cuántas respuestas le llegaron (también las de la cuenta)', () => {
    const n = (k) => v.comentarios.find((c) => c.n === k);
    assert.deepEqual([n(9).respuestas, n(9).respuestasDeclaradas], [4, 6]);
    assert.equal(n(1).respuestas, 2);
    assert.equal(n(12).respuestas, 1);
    assert.equal(n(2).respuestas, 0);
    assert.equal(n(21).respuestas, null, 'una respuesta no tiene respuestas');
  });

  test('debates: los del público con más respuestas del público, con su tono', () => {
    assert.deepEqual(
      v.debates.map((d) => [d.n, d.respuestasPublico, d.tonosRespuestas, d.respondioLaCuenta]),
      [
        [9, 3, { positivo: 2, neutral: 0, negativo: 1 }, true],
        [1, 2, { positivo: 0, neutral: 0, negativo: 2 }, false],
      ]
    );
    assert.equal(v.debates[1].delHecho, true, 'leg1 es del hecho');
    assert.deepEqual(v.respuestas, { traidas: 5, deLaCuenta: 3, comentariosConRespuesta: 2, declaradas: 8 });
  });

  test('¿La cuenta respondió?: a quién, qué, y lo que comentó suelto', () => {
    const lc = v.laCuentaRespondio;
    assert.deepEqual([lc.comentarios, lc.respuestas, lc.negativos, lc.sueltos], [3, 3, 0, 1]);
    assert.deepEqual(
      lc.lista.map((g) => [g.comentario.n, g.comentario.usuario, g.comentario.tono, g.respuestas.map((r) => r.texto)]),
      [
        [9, 'vecina9', 'positivo', ['@vecina9 ¡Gracias!']],
        [12, 'vecina12', 'positivo', ['@vecina12 ¡Gracias!']],
        [null, 'vecino99', null, ['@vecino99 Ya lo vemos']],
      ]
    );
  });

  test('un análisis anterior a la G: las respuestas no disponibles', () => {
    const vieja = buildAnalysisView(filaV2(), {});
    assert.equal(vieja.disponible.respuestas, false);
    assert.deepEqual([vieja.debates, vieja.respuestas, vieja.laCuentaRespondio], [null, null, null]);
    assert.equal(vieja.comentarios[0].respuestas, null);
    assert.match(buildInforme(vieja), /6\) \*Quién habló:\* [^\n]* · respuestas: no disponible en este análisis \(es anterior a la fase G\)\n/);
  });

  test('el informe lo dice en "Quién habló"', () => {
    const t = buildInforme(v);
    assert.match(
      t,
      /6\) \*Quién habló:\* 2 verificados — [^\n]* · 5 respuestas \(2 comentarios con respuesta; el que más tuvo, @vecina9, 3\) · la cuenta respondió a 3 comentarios\n/
    );
    const sinNada = buildInforme(buildAnalysisView(filaV2({ resultado: { ...filaV2().resultado, respuestas: true } }), {}));
    assert.match(sinNada, / · sin respuestas entre los comentarios · la cuenta no respondió\n/);
  });

  test('el CSV: a qué número y a quién responde, si es de la cuenta y cuántas respuestas trajo', () => {
    const csv = buildComentariosCsv(v).trim().split('\n');
    assert.match(csv[0], /"Pedido o pregunta","Responde al número","Responde a","De la cuenta","Respuestas traídas","Texto"$/);
    const fila = (n) => csv.find((r) => r.startsWith(`"${n}",`));
    assert.match(fila(9), /,"sí","no","","","no","4","Hermoso el lago/);
    // El usuario va sin @, como en la columna Usuario; el texto que empieza
    // con @ lleva el apóstrofo contra las fórmulas de Excel.
    assert.match(fila(21), /,"positivo","a favor","Parque y obra","sí","no","9","vecina9","no","","'@vecina9 tal cual/);
    assert.match(fila(24), /^"24","jorgemacri","sí","500","[^"]*","[^"]*","de la cuenta","","","","","9","vecina9","sí","",/);
  });

  test('la síntesis recibe las respuestas en sus números', () => {
    const { buildSynthesisPrompt } = require('../src/userPrompt');
    const prompt = buildSynthesisPrompt({ url: 'u', post: { ownerUsername: 'jorgemacri', commentsCount: 1284 }, vista: v, muestra: [], verificadosSinFicha: [] });
    assert.match(prompt, /^Respuestas del público: 5 \(2 comentarios con respuesta; el que más respuestas tuvo: @vecina9 \(3\)\)\. La cuenta que publicó respondió a 3 comentarios \(0 negativos\); sus respuestas no se clasifican$/m);
    const vieja = buildSynthesisPrompt({ url: 'u', post: { ownerUsername: 'x', commentsCount: 1 }, vista: buildAnalysisView(filaV2(), {}), muestra: [], verificadosSinFicha: [] });
    assert.doesNotMatch(vieja, /Respuestas del público/);
  });
});
