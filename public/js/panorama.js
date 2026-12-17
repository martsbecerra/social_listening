/* ==========================================================================
   Panorama (solapa 5 de instagram.html). Por ahora con DATOS DE EJEMPLO
   generados acá mismo (misma semilla, mismos números): no pide nada al
   servidor. Sale de la maqueta jorgito_v7 (diciembre 2026). Todo dato
   entra por textContent; los estilos dinámicos, por element.style (CSP).
   El marco (solapas, tooltip, tema) es el de main.js, tip.js y theme.js:
   main.js llama a window.openPanorama al abrir la solapa.
   ========================================================================== */
(() => {
  'use strict';

  // ---------- utilidades ----------
  const $ = (id) => document.getElementById(id);
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const INT = new Intl.NumberFormat('es-AR', { maximumFractionDigits: 0 });
  const ONE = new Intl.NumberFormat('es-AR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  // "356,1 mil" y "1,2 M", como el KPI de Conversación de Estadísticas.
  const COMPACT = { format: (n) => (n >= 1e6 ? `${ONE.format(n / 1e6)} M` : n >= 1e3 ? `${ONE.format(n / 1e3)} mil` : INT.format(Math.round(n))) };
  const DDMM = new Intl.DateTimeFormat('es-AR', { day: '2-digit', month: '2-digit' });
  const WEEKDAY = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  const WD = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  const DAY_MS = 86400000;
  const TODAY = new Date();
  TODAY.setHours(12, 0, 0, 0);
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function sv(tag, attrs = {}) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  }
  const plural = (n, one, many) => `${INT.format(n)} ${n === 1 ? one : many}`;
  const pct = (part, total) => (total ? Math.round((part / total) * 100) : 0);
  const clamp = (x) => Math.max(0.02, Math.min(0.9, x));

  // Azar con semilla: los mismos filtros dan siempre los mismos números.
  function hashStr(s) {
    let h = 2166136261;
    for (const ch of s) {
      h ^= ch.codePointAt(0);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const seeded = (...parts) => rng(hashStr(parts.join('|')));

  // Reparte un total entero según pesos (resto mayor): la suma da exacto.
  function split(total, weights) {
    const sum = weights.reduce((a, b) => a + b, 0) || 1;
    const raw = weights.map((w) => (total * w) / sum);
    const out = raw.map(Math.floor);
    let left = total - out.reduce((a, b) => a + b, 0);
    const order = raw.map((v, i) => [v - Math.floor(v), i]).sort((a, b) => b[0] - a[0]);
    for (let k = 0; left > 0; k++, left--) out[order[k % order.length][1]]++;
    return out;
  }
  function sumObjs(list) {
    const out = {};
    for (const o of list) for (const [k, v] of Object.entries(o)) if (typeof v === 'number') out[k] = (out[k] || 0) + v;
    return out;
  }

  const ACCOUNT_PALETTE = ['#199e70', '#d04a4a', '#2a78d6', '#c98500', '#6250d6', '#0b7fc4', '#d95926', '#5466b8'];
  function accountColor(account) {
    let hash = 7;
    for (const ch of String(account || '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
    return ACCOUNT_PALETTE[hash % ACCOUNT_PALETTE.length];
  }
  // Color de un tema: el de su lugar en config/categorias-reclamos.json, con
  // los doce colores de categoría de la app (temaColor, en postView.js).
  const TEMA_ORDER = ['Espacio Público', 'Higiene', 'Gestión comunal', 'Infraestructura', 'Seguridad', 'Vivienda', 'Medioambiente', 'Energía', 'Transporte', 'Tránsito', 'Movilización', 'Salud', 'Educación', 'Desarrollo Humano', 'Género', 'Cultura', 'Deportes', 'Eventos', 'Internacional', 'Economía', 'Gastos', 'Tecnología', 'Trabajo', 'Justicia', 'Política'];
  function temaColor(tema) {
    const i = TEMA_ORDER.indexOf(tema);
    return i < 0 ? 'var(--cat-otras)' : `var(--cat-${(i % 12) + 1})`;
  }
  const TONE_CLASS = { positivo: 'bg-pos', neutral: 'bg-neu', negativo: 'bg-neg' };
  const TONE_LABEL = { positivo: 'Positivo', neutral: 'Neutral', negativo: 'Negativo' };

  // ==========================================================================
  // Datos de ejemplo. Temas y subtemas: los de config/categorias-reclamos.json
  // (subtemas con el nombre acortado). w = publicaciones en 30 días;
  // tono = positivo / neutral / negativo; cpp = comentarios por publicación.
  // ==========================================================================
  const TEMAS = [
    { id: 'Seguridad', w: 412, tono: [0.14, 0.34, 0.52], cpp: 17, subs: [['Hechos de inseguridad', 30], ['Presencia policial', 22], ['Venta de drogas', 14], ['Operativos policiales', 11], ['Casas tomadas', 8], ['Trapitos', 7], ['Manteros', 5], ['Medidas de seguridad', 3]] },
    { id: 'Tránsito', w: 148, tono: [0.1, 0.38, 0.52], cpp: 12, subs: [['Control del tránsito', 44], ['Autos mal estacionados', 33], ['Falta de semáforos', 23]] },
    { id: 'Higiene', w: 126, tono: [0.12, 0.3, 0.58], cpp: 13, subs: [['Recolección de residuos', 31], ['Contenedores desbordados', 24], ['Limpieza de la vía pública', 19], ['Roedores', 15], ['Barrido', 11]] },
    { id: 'Espacio Público', w: 104, tono: [0.26, 0.36, 0.38], cpp: 10, subs: [['Veredas en mal estado', 38], ['Mantenimiento de espacios verdes', 27], ['Veredas ocupadas por locales', 21], ['Estacionamientos en plazas', 14]] },
    { id: 'Transporte', w: 96, tono: [0.15, 0.37, 0.48], cpp: 14, subs: [['Estado del subte', 29], ['Precio del boleto', 23], ['Extensión de la red de subte', 17], ['Paradas de colectivo', 13], ['Tren Sarmiento', 10], ['Trambus', 8]] },
    { id: 'Política', w: 88, tono: [0.18, 0.48, 0.34], cpp: 22, subs: [['Disputas partidarias', 41], ['Definiciones electorales', 33], ['Declaraciones de dirigentes', 26]] },
    { id: 'Salud', w: 64, tono: [0.2, 0.32, 0.48], cpp: 11, subs: [['Turnos en hospitales', 36], ['Estado de los hospitales', 27], ['Demoras del SAME', 21], ['Prioridad para porteños', 16]] },
    { id: 'Infraestructura', w: 58, tono: [0.34, 0.38, 0.28], cpp: 9, subs: [['Obras viales', 45], ['Mantenimiento de obras', 33], ['Estacionamientos subterráneos', 22]] },
    { id: 'Educación', w: 52, tono: [0.16, 0.36, 0.48], cpp: 12, subs: [['Estado de las escuelas', 34], ['Sueldo docente', 24], ['Estatuto docente', 18], ['Boleto educativo', 13], ['Jardines de infantes', 11]] },
    { id: 'Movilización', w: 44, tono: [0.06, 0.4, 0.54], cpp: 16, subs: [['Cortes de calle y piquetes', 62], ['Marchas que afectan la circulación', 38]] },
    { id: 'Economía', w: 36, tono: [0.05, 0.33, 0.62], cpp: 19, subs: [['ABL', 40], ['Patentes', 25], ['Ingresos Brutos', 20], ['VTV', 15]] },
    { id: 'Cultura', w: 30, tono: [0.62, 0.3, 0.08], cpp: 8, subs: [['Eventos culturales', 58], ['Teatros y museos', 42]] },
    { id: 'Coyuntura / Otros', w: 26, tono: [0.2, 0.5, 0.3], cpp: 10, subs: [['Sin subtema', 100]] },
  ];
  const TOTAL_W = TEMAS.reduce((a, t) => a + t.w, 0);
  const COM_BASE = TEMAS.reduce((a, t) => a + t.w * t.cpp, 0);
  const FACTOR = { 7: 0.25, 30: 1, 90: 2.85 };

  // Comunas y barrios reales; el peso es cuántas publicaciones lo nombran.
  const COMUNAS = {
    1: [['Retiro', 29], ['Constitución', 25], ['San Nicolás', 8], ['Montserrat', 6], ['San Telmo', 5], ['Puerto Madero', 3]],
    2: [['Recoleta', 11]],
    3: [['Balvanera', 7], ['San Cristóbal', 3]],
    4: [['Barracas', 4], ['La Boca', 3], ['Nueva Pompeya', 2], ['Parque Patricios', 2]],
    5: [['Almagro', 5], ['Boedo', 3]],
    6: [['Caballito', 16]],
    7: [['Flores', 13], ['Parque Chacabuco', 2]],
    8: [['Villa Lugano', 11], ['Villa Soldati', 3], ['Villa Riachuelo', 1]],
    9: [['Liniers', 4], ['Mataderos', 3], ['Parque Avellaneda', 1]],
    10: [['Floresta', 3], ['Villa Luro', 2], ['Monte Castro', 1], ['Versalles', 1], ['Vélez Sarsfield', 1], ['Villa Real', 1]],
    11: [['Villa del Parque', 35], ['Villa Devoto', 7], ['Villa Santa Rita', 2], ['Villa General Mitre', 1]],
    12: [['Villa Urquiza', 5], ['Saavedra', 3], ['Coghlan', 1], ['Villa Pueyrredón', 1]],
    13: [['Belgrano', 19], ['Núñez', 4], ['Colegiales', 3]],
    14: [['Palermo', 12]],
    15: [['Villa Crespo', 4], ['Chacarita', 3], ['La Paternal', 1], ['Villa Ortúzar', 1], ['Agronomía', 1], ['Parque Chas', 1]],
  };
  // Dónde va cada comuna en el esquema: [columna, fila] de una grilla de 5 × 5.
  const TILE_POS = { 12: [2, 1], 13: [3, 1], 11: [1, 2], 15: [2, 2], 14: [3, 2], 2: [4, 2], 10: [1, 3], 6: [2, 3], 5: [3, 3], 3: [4, 3], 1: [5, 3], 9: [1, 4], 7: [2, 4], 4: [3, 4], 8: [2, 5] };
  const BARRIOS_FLAT = Object.entries(COMUNAS).flatMap(([num, list]) => list.map(([name, w]) => ({ name, w, comuna: Number(num) })));

  // [palabra, publicaciones en 30 días, tono predominante, tema ('*' = general)]
  const PALABRAS_PUB = [
    ['policía', 186, 'neg', 'Seguridad'], ['seguridad', 160, 'neg', 'Seguridad'], ['inseguridad', 142, 'neg', 'Seguridad'], ['robo', 96, 'neg', 'Seguridad'],
    ['motochorros', 88, 'neg', 'Seguridad'], ['operativo', 72, 'pos', 'Seguridad'], ['narcos', 64, 'neg', 'Seguridad'], ['delincuencia', 58, 'neg', 'Seguridad'],
    ['cámaras', 54, 'pos', 'Seguridad'], ['comisaría', 44, 'neg', 'Seguridad'], ['detenidos', 41, 'pos', 'Seguridad'], ['patrulleros', 38, 'pos', 'Seguridad'],
    ['trapitos', 36, 'neg', 'Seguridad'], ['manteros', 28, 'neg', 'Seguridad'], ['usurpación', 26, 'neg', 'Seguridad'], ['entradera', 22, 'neg', 'Seguridad'],
    ['tránsito', 74, 'neg', 'Tránsito'], ['motos', 52, 'neg', 'Tránsito'], ['multas', 44, 'neg', 'Tránsito'], ['estacionamiento', 39, 'neg', 'Tránsito'],
    ['semáforos', 31, 'neg', 'Tránsito'], ['fotomultas', 27, 'neg', 'Tránsito'], ['bicisendas', 24, 'pos', 'Tránsito'], ['embotellamiento', 22, 'neg', 'Tránsito'],
    ['basura', 68, 'neg', 'Higiene'], ['contenedores', 47, 'neg', 'Higiene'], ['limpieza', 42, 'pos', 'Higiene'], ['mugre', 33, 'neg', 'Higiene'],
    ['ratas', 29, 'neg', 'Higiene'], ['barrido', 18, 'pos', 'Higiene'], ['reciclado', 16, 'pos', 'Higiene'],
    ['veredas', 49, 'neg', 'Espacio Público'], ['plazas', 44, 'pos', 'Espacio Público'], ['obras', 36, 'pos', 'Espacio Público'], ['baches', 31, 'neg', 'Espacio Público'],
    ['luminarias', 28, 'neg', 'Espacio Público'], ['arbolado', 19, 'pos', 'Espacio Público'],
    ['subte', 62, 'neg', 'Transporte'], ['boleto', 41, 'neg', 'Transporte'], ['colectivos', 34, 'neg', 'Transporte'], ['estaciones', 23, 'neg', 'Transporte'],
    ['línea F', 21, 'pos', 'Transporte'], ['trambus', 14, 'neu', 'Transporte'],
    ['Jorge Macri', 128, 'neu', 'Política'], ['gestión', 58, 'pos', 'Política'], ['presupuesto', 52, 'neg', 'Política'], ['elecciones', 46, 'neg', 'Política'],
    ['Legislatura', 27, 'neu', 'Política'], ['oposición', 21, 'neg', 'Política'],
    ['hospitales', 38, 'neg', 'Salud'], ['turnos', 31, 'neg', 'Salud'], ['SAME', 26, 'pos', 'Salud'], ['guardia', 17, 'neg', 'Salud'],
    ['puente', 19, 'pos', 'Infraestructura'], ['autopista', 17, 'neg', 'Infraestructura'], ['paso bajo nivel', 15, 'pos', 'Infraestructura'], ['obra frenada', 12, 'neg', 'Infraestructura'],
    ['escuelas', 33, 'neg', 'Educación'], ['docentes', 28, 'neg', 'Educación'], ['vacantes', 19, 'neg', 'Educación'], ['clases', 16, 'pos', 'Educación'],
    ['corte', 37, 'neg', 'Movilización'], ['piquete', 31, 'neg', 'Movilización'], ['marcha', 29, 'neg', 'Movilización'],
    ['aumento', 34, 'neg', 'Economía'], ['ABL', 30, 'neg', 'Economía'], ['patentes', 18, 'neg', 'Economía'], ['VTV', 12, 'neu', 'Economía'],
    ['recital', 17, 'pos', 'Cultura'], ['teatro', 14, 'pos', 'Cultura'], ['feria', 13, 'pos', 'Cultura'], ['museos', 9, 'pos', 'Cultura'],
    ['tormenta', 14, 'neg', 'Coyuntura / Otros'], ['corte de luz', 12, 'neg', 'Coyuntura / Otros'], ['feriado', 9, 'neu', 'Coyuntura / Otros'],
    ['Ciudad', 140, 'pos', '*'], ['vecinos', 118, 'neg', '*'], ['gobierno porteño', 84, 'neg', '*'], ['barrio', 77, 'pos', '*'], ['reclamo', 66, 'neg', '*'],
  ];
  // [palabra, comentarios en 30 días, tono, tema]
  const PALABRAS_COM = [
    ['gracias', 2100, 'pos', '*'], ['vergüenza', 1640, 'neg', '*'], ['impuestos', 1420, 'neg', '*'], ['basta', 1200, 'neg', '*'], ['por fin', 960, 'pos', '*'],
    ['excelente', 880, 'pos', '*'], ['cuándo', 850, 'neu', '*'], ['mentira', 740, 'neg', '*'], ['hacía falta', 690, 'pos', '*'], ['abandono', 660, 'neg', '*'],
    ['promesas', 620, 'neg', '*'], ['felicitaciones', 580, 'pos', '*'], ['genial', 540, 'pos', '*'], ['nadie controla', 520, 'neg', '*'], ['bien ahí', 470, 'pos', '*'],
    ['zona sur', 440, 'neg', '*'], ['reclamo', 410, 'neg', '*'], ['mi cuadra', 380, 'neg', '*'],
    ['inseguridad', 1760, 'neg', 'Seguridad'], ['policía', 1310, 'neg', 'Seguridad'], ['me robaron', 720, 'neg', 'Seguridad'], ['patrullaje', 610, 'pos', 'Seguridad'],
    ['de noche', 480, 'neg', 'Seguridad'], ['más cámaras', 430, 'pos', 'Seguridad'], ['miedo', 400, 'neg', 'Seguridad'],
    ['multas', 520, 'neg', 'Tránsito'], ['doble fila', 310, 'neg', 'Tránsito'], ['semáforo', 290, 'neg', 'Tránsito'], ['caos', 270, 'neg', 'Tránsito'],
    ['basura', 640, 'neg', 'Higiene'], ['contenedor', 460, 'neg', 'Higiene'], ['olor', 280, 'neg', 'Higiene'], ['limpio', 250, 'pos', 'Higiene'],
    ['veredas rotas', 420, 'neg', 'Espacio Público'], ['hermosa la plaza', 300, 'pos', 'Espacio Público'], ['sin luz', 260, 'neg', 'Espacio Público'],
    ['el subte', 560, 'neg', 'Transporte'], ['demoras', 390, 'neg', 'Transporte'], ['carísimo', 330, 'neg', 'Transporte'],
    ['campaña', 470, 'neg', 'Política'], ['gestión', 360, 'neu', 'Política'], ['votos', 300, 'neg', 'Política'],
    ['turnos', 340, 'neg', 'Salud'], ['guardia', 260, 'neg', 'Salud'], ['médicos', 220, 'pos', 'Salud'],
    ['la obra', 240, 'pos', 'Infraestructura'], ['por fin el puente', 150, 'pos', 'Infraestructura'], ['meses frenada', 130, 'neg', 'Infraestructura'],
    ['docentes', 300, 'pos', 'Educación'], ['sin gas', 180, 'neg', 'Educación'], ['vacantes', 210, 'neg', 'Educación'],
    ['piquete', 380, 'neg', 'Movilización'], ['dejen circular', 250, 'neg', 'Movilización'], ['derecho a protestar', 140, 'neu', 'Movilización'],
    ['ABL', 900, 'neg', 'Economía'], ['aumento', 520, 'neg', 'Economía'], ['no se puede', 300, 'neg', 'Economía'],
    ['hermoso', 170, 'pos', 'Cultura'], ['gratis', 150, 'pos', 'Cultura'], ['más en los barrios', 120, 'pos', 'Cultura'],
    ['apagón', 160, 'neg', 'Coyuntura / Otros'], ['anegado', 120, 'neg', 'Coyuntura / Otros'],
  ];

  // Cuentas inventadas: [usuario, tipo, seguidores, publicaciones en 30 días]
  const CUENTAS = [
    ['noticias.rioplatenses', 'Medio', 1221405, 52],
    ['diario.elbaqueano', 'Medio', 842300, 47],
    ['radio.lacortada', 'Medio', 533900, 38],
    ['vecinos.atentos.ba', 'Vecinal', 372600, 44],
    ['lu.cronista', 'Periodista', 268700, 21],
    ['transito.aldia.ba', 'Servicio', 215500, 33],
    ['elsubte.informa', 'Servicio', 174300, 26],
    ['palermo.entrecalles', 'Vecinal', 128900, 19],
    ['devoto.vecinal', 'Vecinal', 96400, 24],
    ['constitucion.despierta', 'Vecinal', 61200, 28],
    ['caballito.barrio', 'Vecinal', 58800, 16],
    ['observador.urbano.ba', 'Opinión', 44100, 14],
  ];

  // Títulos de publicaciones por tema: [título, tono, tipo]. {b} = un barrio.
  const PLANTILLAS = {
    Seguridad: [
      ['Vecinos de {b} reclaman más patrullaje de noche', 'negativo', 'Reel'],
      ['Video de un operativo contra motochorros en {b}', 'neutral', 'Reel'],
      ['Nuevas cámaras y tótems de seguridad en {b}', 'positivo', 'Carrusel'],
      ['Detuvieron a una banda que robaba celulares en {b}', 'positivo', 'Foto'],
      ['Denuncian venta de drogas en una plaza de {b}', 'negativo', 'Reel'],
      ['Desalojo de una casa tomada en {b}', 'neutral', 'Carrusel'],
    ],
    Tránsito: [
      ['Quejas por fotomultas en una avenida de {b}', 'negativo', 'Reel'],
      ['Piden un semáforo en una esquina de {b}', 'negativo', 'Foto'],
      ['Autos en doble fila frente a una escuela de {b}', 'negativo', 'Reel'],
      ['Nueva bicisenda en {b}: opiniones divididas', 'neutral', 'Carrusel'],
    ],
    Higiene: [
      ['Contenedores desbordados en {b} después del feriado', 'negativo', 'Carrusel'],
      ['Vecinos de {b} muestran una esquina llena de basura', 'negativo', 'Reel'],
      ['Operativo de desratización en {b}', 'positivo', 'Foto'],
      ['Refuerzo de barrido y lavado de veredas en {b}', 'positivo', 'Reel'],
    ],
    'Espacio Público': [
      ['Reabrió la plaza renovada de {b}', 'positivo', 'Carrusel'],
      ['Veredas rotas en {b}: el reclamo que no se resuelve', 'negativo', 'Reel'],
      ['Arreglo de veredas en {b}: vecinos divididos', 'neutral', 'Carrusel'],
      ['Bares que ocupan toda la vereda en {b}', 'negativo', 'Foto'],
    ],
    Transporte: [
      ['Demoras en el subte por una falla técnica', 'negativo', 'Foto'],
      ['Reclamo por el estado de una estación de subte en {b}', 'negativo', 'Carrusel'],
      ['Nueva parada de colectivos en {b}', 'neutral', 'Foto'],
      ['Debate por el precio del boleto de subte', 'negativo', 'Reel'],
    ],
    Política: [
      ['Sesión de la Legislatura por el presupuesto 2027', 'neutral', 'Carrusel'],
      ['Cruce entre bloques por la gestión de la Ciudad', 'neutral', 'Reel'],
      ['Encuesta sobre la imagen de la gestión porteña', 'neutral', 'Carrusel'],
      ['Recorrida de legisladores por {b}', 'neutral', 'Foto'],
    ],
    Salud: [
      ['Turnos demorados en un hospital de {b}', 'negativo', 'Reel'],
      ['El SAME llegó en minutos a un choque en {b}', 'positivo', 'Reel'],
      ['Reclamo por la guardia de un hospital de {b}', 'negativo', 'Foto'],
      ['Nueva guardia pediátrica en un hospital de {b}', 'positivo', 'Carrusel'],
    ],
    Infraestructura: [
      ['Nuevo puente peatonal en {b}', 'positivo', 'Carrusel'],
      ['Obra frenada hace meses en {b}', 'negativo', 'Reel'],
      ['Avanza la obra del paso bajo nivel de {b}', 'positivo', 'Reel'],
      ['Reclamo por una obra que anega la calle en {b}', 'negativo', 'Foto'],
    ],
    Educación: [
      ['Una escuela de {b} con problemas edilicios', 'negativo', 'Carrusel'],
      ['Familias de {b} reclaman vacantes para 2027', 'negativo', 'Reel'],
      ['Docentes porteños piden mejora salarial', 'negativo', 'Foto'],
      ['Inauguraron un jardín de infantes en {b}', 'positivo', 'Carrusel'],
    ],
    Movilización: [
      ['Corte en una avenida de {b} por una movilización', 'negativo', 'Reel'],
      ['Caos de tránsito por un piquete en {b}', 'negativo', 'Reel'],
      ['Marcha al centro: cortes en {b} desde el mediodía', 'neutral', 'Foto'],
      ['Vecinos de {b} piden que no se corte la avenida', 'negativo', 'Reel'],
    ],
    Economía: [
      ['Debate por el aumento del ABL para 2027', 'negativo', 'Carrusel'],
      ['Quejas por el costo de las patentes', 'negativo', 'Foto'],
      ['Comerciantes de {b} reclaman por Ingresos Brutos', 'negativo', 'Reel'],
      ['Cuánto sale la VTV porteña en 2027', 'neutral', 'Carrusel'],
    ],
    Cultura: [
      ['Festival gratuito en un parque de {b}', 'positivo', 'Reel'],
      ['Noche de los Museos: filas largas y buen clima', 'positivo', 'Carrusel'],
      ['Reabrió un teatro histórico de {b}', 'positivo', 'Carrusel'],
      ['Feria del libro barrial en {b}', 'positivo', 'Foto'],
    ],
    'Coyuntura / Otros': [
      ['Tormenta en la Ciudad: calles anegadas en {b}', 'negativo', 'Reel'],
      ['Corte de luz en {b} en plena ola de calor', 'negativo', 'Foto'],
      ['Cómo funcionan los servicios durante el feriado', 'neutral', 'Carrusel'],
    ],
  };

  // Comentarios inventados: [texto, tono, tema, palabra del título de la
  // publicación de la que cuelga (opcional), tono de esa publicación (opcional)]
  const COMENTARIOS = [
    ['Todos los días lo mismo y nadie hace nada.', 'negativo', '*'],
    ['Hace meses que reclamamos por la app y no viene nadie.', 'negativo', '*'],
    ['Mucho anuncio, pero al sur no llega nada.', 'negativo', '*'],
    ['Pagamos el ABL más caro de la historia y la cuadra sigue igual.', 'negativo', '*'],
    ['Por fin. Hacía falta hace rato.', 'positivo', '*'],
    ['Excelente, que sigan así en todos los barrios.', 'positivo', '*'],
    ['Gracias a los que trabajan en la calle todos los días.', 'positivo', '*'],
    ['Vinieron a las dos horas de hacer el reclamo, me sorprendió.', 'positivo', '*'],
    ['¿Esto también va a llegar a la zona sur?', 'neutral', '*', '', 'positivo'],
    ['¿Dónde se hace el reclamo? Pregunto en serio.', 'neutral', '*', '', 'negativo'],
    ['Pasé hoy a la mañana y todavía estaba igual.', 'neutral', '*', '', 'negativo'],
    ['Vengan de noche a ver cómo estamos, de día es otra cosa.', 'negativo', 'Seguridad', 'patrullaje'],
    ['Me robaron dos veces en la misma esquina este año.', 'negativo', 'Seguridad'],
    ['Se nota que hay más policías en la zona, bien ahí.', 'positivo', 'Seguridad'],
    ['¿Las cámaras nuevas las mira alguien o están de adorno?', 'neutral', 'Seguridad', 'cámaras'],
    ['Las fotomultas llegan siempre; el semáforo, nunca.', 'negativo', 'Tránsito', 'fotomultas'],
    ['¿Y los semáforos de la avenida para cuándo?', 'neutral', 'Tránsito', 'semáforo'],
    ['El contenedor de mi cuadra está roto desde el invierno.', 'negativo', 'Higiene', 'Contenedores'],
    ['Ahora pasan a barrer todas las mañanas, se nota.', 'positivo', 'Higiene', 'barrido'],
    ['Pasé ayer y quedó hermosa la plaza.', 'positivo', 'Espacio Público', 'plaza renovada'],
    ['La vereda de la esquina lleva un año rota.', 'negativo', 'Espacio Público', 'Veredas rotas'],
    ['Cuarenta minutos esperando el subte. Así no se puede.', 'negativo', 'Transporte', 'Demoras en el subte'],
    ['¿La estación nueva va a tener ascensor?', 'neutral', 'Transporte', 'estación'],
    ['Menos campaña y más gestión, por favor.', 'negativo', 'Política'],
    ['Que rindan cuentas de en qué se gasta.', 'neutral', 'Política', 'presupuesto'],
    ['Tres meses para un turno con el especialista.', 'negativo', 'Salud', 'Turnos'],
    ['La ambulancia llegó rapidísimo, gracias al SAME.', 'positivo', 'Salud', 'SAME'],
    ['La obra lleva meses parada y nadie avisa nada.', 'negativo', 'Infraestructura', 'Obra frenada'],
    ['Con el puente nuevo cruzo en dos minutos.', 'positivo', 'Infraestructura', 'puente'],
    ['La escuela de mis hijos sigue sin calefacción.', 'negativo', 'Educación', 'Una escuela'],
    ['Otra vez sin vacante cerca de casa.', 'negativo', 'Educación', 'vacantes'],
    ['Dos horas para cruzar el centro por el corte.', 'negativo', 'Movilización'],
    ['Con este aumento del ABL no llegamos.', 'negativo', 'Economía', 'ABL'],
    ['Hermoso el festival, que haya más en los barrios.', 'positivo', 'Cultura', 'Festival'],
  ];

  // Pedidos que aparecen en los comentarios: [pedido, comentarios en 30 días, tema]
  const PEDIDOS = [
    ['Más presencia policial', 412, 'Seguridad'], ['Más cámaras', 118, 'Seguridad'], ['Controles a motos', 96, 'Seguridad'], ['Recuperar casas tomadas', 44, 'Seguridad'],
    ['Recolección más seguida', 188, 'Higiene'], ['Más contenedores', 72, 'Higiene'], ['Desratización', 51, 'Higiene'],
    ['Arreglo de veredas', 141, 'Espacio Público'], ['Más luminarias', 66, 'Espacio Público'], ['Mantenimiento de plazas', 48, 'Espacio Público'],
    ['Que no suba el ABL', 126, 'Economía'], ['Rebaja de patentes', 38, 'Economía'],
    ['Más frecuencia de subte', 97, 'Transporte'], ['Extender la red de subte', 41, 'Transporte'], ['Estaciones accesibles', 33, 'Transporte'],
    ['Semáforos y control', 64, 'Tránsito'], ['Menos fotomultas', 57, 'Tránsito'], ['Más agentes de tránsito', 29, 'Tránsito'],
    ['Más turnos en hospitales', 58, 'Salud'], ['Guardias más rápidas', 36, 'Salud'],
    ['Arreglos en escuelas', 49, 'Educación'], ['Más vacantes', 31, 'Educación'],
    ['Que no corten las calles', 52, 'Movilización'], ['Avisar los cortes antes', 18, 'Movilización'],
    ['Terminar las obras', 27, 'Infraestructura'], ['Más pasos bajo nivel', 15, 'Infraestructura'],
    ['Rendición de gastos', 33, 'Política'], ['Más recorridas por los barrios', 14, 'Política'],
    ['Más eventos en los barrios', 22, 'Cultura'], ['Entradas gratis', 11, 'Cultura'],
    ['Avisos por cortes de luz', 16, 'Coyuntura / Otros'],
  ];

  // ---------- armado de los datos del período y el tema ----------
  const dayDate = (days, d) => new Date(TODAY.getTime() - (days - 1 - d) * DAY_MS);

  function temaData(days, t) {
    const r = seeded(days, 'tema', t.id);
    const n = Math.max(4, Math.round(t.w * FACTOR[days] * (0.9 + r() * 0.2)));
    const prev = Math.max(1, Math.round(n / (1 + (-0.22 + r() * 0.6))));
    const p1 = Math.floor(r() * days);
    const p2 = Math.floor(r() * days);
    const weights = [];
    for (let d = 0; d < days; d++) {
      const wd = dayDate(days, d).getDay();
      let w = (wd === 0 || wd === 6 ? 0.6 : 1) * (0.65 + r() * 0.7);
      if (d === p1) w *= 2.8;
      if (d === p2) w *= 1.8;
      weights.push(w);
    }
    const serie = split(n, weights).map((c, d) => {
      const neg = Math.min(c, Math.round(c * clamp(t.tono[2] + (d === p1 ? 0.12 : 0) + (r() - 0.5) * 0.24)));
      const pos = Math.min(c - neg, Math.round(c * clamp(t.tono[0] + (r() - 0.5) * 0.14)));
      const com = Math.round(c * t.cpp * (0.7 + r() * 0.6) * (d === p1 ? 1.5 : 1));
      const cneg = Math.round(com * clamp(t.tono[2] + 0.09 + (r() - 0.5) * 0.12));
      const cpos = Math.min(com - cneg, Math.round(com * clamp(t.tono[0] * 0.95 + (r() - 0.5) * 0.08)));
      return { pos, neu: c - pos - neg, neg, com, cpos, cneu: com - cpos - cneg, cneg, likes: Math.round(c * (180 + r() * 190)) };
    });
    const tot = sumObjs(serie);
    const subs = split(n, t.subs.map(([, w]) => w)).map((count, i) => {
      const neg = Math.min(count, Math.round(count * clamp(t.tono[2] + (r() - 0.5) * 0.3)));
      const pos = Math.min(count - neg, Math.round(count * clamp(t.tono[0] + (r() - 0.5) * 0.2)));
      return { name: t.subs[i][0], n: count, pos, neu: count - pos - neg, neg };
    });
    return { id: t.id, n, prev, serie, subs, ...tot };
  }

  function buildBuckets(days, serie) {
    if (days <= 30) {
      return serie.map((s, d) => {
        const date = dayDate(days, d);
        return { ...s, label: DDMM.format(date), title: `${WD[date.getDay()]} ${DDMM.format(date)}` };
      });
    }
    const out = [];
    for (let end = days; end > 0; end -= 7) {
      const start = Math.max(0, end - 7);
      const from = dayDate(days, start);
      const to = dayDate(days, end - 1);
      out.unshift({ ...sumObjs(serie.slice(start, end)), label: DDMM.format(from), title: `Semana del ${DDMM.format(from)} al ${DDMM.format(to)}` });
    }
    return out;
  }

  // Palabras: las de un tema van con su tema; las generales ('*'), como parte
  // del total elegido (base / baseTotal) y más o menos según el tono de lo
  // elegido contra el de todos los temas (mult).
  function wordsData(days, temaId, list, kind, total, baseTotal, mult) {
    return list
      .filter(([, , , tema]) => !temaId || tema === temaId || tema === '*')
      .map(([palabra, base, tono, tema]) => {
        const r = seeded(days, kind, palabra);
        const jitter = 0.85 + r() * 0.3;
        const raw = tema === '*' ? total * (base / baseTotal) * (mult[tono] || 1) * jitter : base * FACTOR[days] * jitter;
        const n = Math.min(total, Math.round(raw));
        // Cuánto se inclina cada palabra cambia de una a otra. Neutral es un
        // empate (tantas positivas como negativas): por eso son pocas.
        const fuerte = 0.45 + r() * 0.26;
        const debil = 0.05 + r() * 0.2;
        const empate = 0.2 + r() * 0.15;
        return {
          palabra,
          n,
          positivas: Math.round(n * (tono === 'pos' ? fuerte : tono === 'neg' ? debil : empate)),
          negativas: Math.round(n * (tono === 'neg' ? fuerte : tono === 'pos' ? debil : empate)),
        };
      })
      .filter((w) => w.n >= 2);
  }

  function geoData(days, temaId, total) {
    const totalGeo = Math.round(total * 0.24);
    const weights = BARRIOS_FLAT.map((b) => {
      const r = seeded(days, 'geo', temaId || 'todos', b.name);
      return b.w * (temaId ? 0.35 + r() * 1.7 : 0.85 + r() * 0.3);
    });
    const counts = split(totalGeo, weights);
    const barrios = BARRIOS_FLAT.map((b, i) => ({ name: b.name, comuna: b.comuna, n: counts[i] }));
    const comunas = Object.keys(COMUNAS).map((num) => {
      const list = barrios.filter((b) => b.comuna === Number(num)).sort((a, b) => b.n - a.n);
      return { num: Number(num), barrios: list, n: list.reduce((a, b) => a + b.n, 0) };
    });
    return { total: totalGeo, barrios, comunas };
  }

  function postsData(days) {
    const posts = [];
    const barrioWeights = BARRIOS_FLAT.map((b) => b.w);
    const weightSum = barrioWeights.reduce((a, b) => a + b, 0);
    for (const t of TEMAS) {
      for (const [tpl, tono, tipo] of PLANTILLAS[t.id] || []) {
        const r = seeded(days, 'post', tpl);
        let pick = r() * weightSum;
        let barrio = BARRIOS_FLAT[0];
        for (const b of BARRIOS_FLAT) {
          pick -= b.w;
          if (pick <= 0) {
            barrio = b;
            break;
          }
        }
        const cuenta = CUENTAS[Math.floor(Math.pow(r(), 1.4) * CUENTAS.length)];
        const likes = Math.round(cuenta[2] * (0.003 + Math.pow(r(), 2.2) * 0.04) * (0.6 + t.w / 500));
        const comentarios = Math.round(likes * (0.06 + r() * 0.2));
        const horas = 1 + Math.floor(Math.pow(r(), 1.6) * days * 24 * 0.95);
        const hasPlace = tpl.includes('{b}');
        const neg = clamp((tono === 'negativo' ? 0.56 : tono === 'positivo' ? 0.16 : 0.34) + (r() - 0.5) * 0.14);
        const pos = clamp((tono === 'positivo' ? 0.58 : tono === 'negativo' ? 0.1 : 0.24) + (r() - 0.5) * 0.12);
        posts.push({
          id: posts.length,
          titulo: tpl.replace('{b}', barrio.name),
          barrio: hasPlace ? barrio.name : null,
          tema: t.id,
          tono,
          tipo,
          cuenta: cuenta[0],
          cuentaTipo: cuenta[1],
          seguidores: cuenta[2],
          likes,
          comentarios,
          horas,
          razon: 1.05 + Math.pow(r(), 1.8) * 5,
          fecha: new Date(Date.now() - horas * 3600000),
          tonoCom: { pos: Math.round(pos * 100), neg: Math.round(neg * 100) },
          codigo: `EJEMPLO${String(posts.length + 1).padStart(2, '0')}`,
        });
      }
    }
    return posts;
  }

  // La publicación de la que cuelga un comentario: de su tema, con su palabra
  // en el título si la pide y de un tono que no lo contradiga. Si no hay
  // ninguna así, el comentario no se muestra.
  function postFor([, tono, tema, clave, tonoPost], posts, r) {
    const sameTema = (p) => tema === '*' || p.tema === tema;
    const hasWord = (p) => !clave || p.titulo.toLowerCase().includes(clave.toLowerCase());
    const toneOk = (p) => (tonoPost ? p.tono === tonoPost : tono === 'neutral' || p.tono === tono);
    for (const test of [(p) => sameTema(p) && hasWord(p) && toneOk(p), (p) => sameTema(p) && hasWord(p), (p) => sameTema(p) && toneOk(p)]) {
      const pool = posts.filter(test);
      if (pool.length) return pool[Math.floor(r() * pool.length)];
    }
    return null;
  }

  function build(days, temaId) {
    const all = TEMAS.map((t) => temaData(days, t));
    const sel = temaId ? all.filter((t) => t.id === temaId) : all;
    const serie = Array.from({ length: days }, (_, d) => sumObjs(sel.map((t) => t.serie[d])));
    const tot = sumObjs(serie);
    tot.n = tot.pos + tot.neu + tot.neg;
    const r = seeded(days, 'resumen', temaId || 'todos');
    const prevN = sel.reduce((a, t) => a + t.prev, 0);
    const prev = {
      n: prevN,
      com: Math.max(1, Math.round(tot.com / (1 + (-0.15 + r() * 0.5)))),
      inter: Math.max(1, Math.round((tot.likes + tot.com) / (1 + (-0.18 + r() * 0.5)))),
      negPct: Math.max(1, pct(tot.neg, tot.n) + Math.round((r() - 0.55) * 10)),
      posPct: Math.max(1, pct(tot.pos, tot.n) + Math.round((r() - 0.45) * 8)),
    };
    const totAll = sumObjs(all);
    const shareSel = tot.n / totAll.n;
    const ratio = (part, whole, partAll, wholeAll) => Math.max(0.25, Math.min(3, part / (whole || 1) / (partAll / (wholeAll || 1) || 1)));
    const multPub = { pos: ratio(tot.pos, tot.n, totAll.pos, totAll.n), neg: ratio(tot.neg, tot.n, totAll.neg, totAll.n) };
    const multCom = { pos: ratio(tot.cpos, tot.com, totAll.cpos, totAll.com), neg: ratio(tot.cneg, tot.com, totAll.cneg, totAll.com) };
    const posts = postsData(days).filter((p) => !temaId || p.tema === temaId);

    // Cuentas: cuánto publicó cada una y con qué tono.
    const cuentas = CUENTAS.map(([cuenta, tipo, seguidores, act]) => {
      const ra = seeded(days, 'acc', temaId || 'todos', cuenta);
      const publicaciones = Math.max(1, Math.round(act * FACTOR[days] * (temaId ? Math.max(shareSel * 1.6, 0.1) : 1) * (0.6 + ra() * 0.8)));
      const neg = Math.round(publicaciones * clamp(pct(tot.neg, tot.n) / 100 + (ra() - 0.5) * 0.4));
      const pos = Math.min(publicaciones - neg, Math.round(publicaciones * clamp(pct(tot.pos, tot.n) / 100 + (ra() - 0.5) * 0.3)));
      return { cuenta, tipo, seguidores, publicaciones, pos, neg, neu: publicaciones - pos - neg };
    });

    // Comentarios destacados: cada uno cuelga de una publicación de su tema.
    const quotes = COMENTARIOS.filter(([, , tema]) => !temaId || tema === temaId || tema === '*')
      .map((comentario, i) => {
        const [texto, tono] = comentario;
        const rq = seeded(days, 'quote', temaId || 'todos', texto);
        const post = postFor(comentario, posts, rq);
        return {
          texto,
          tono,
          post,
          likes: Math.round((120 + Math.pow(rq(), 2) * 4200) * (0.4 + FACTOR[days] * 0.6)),
          autor: `@${rq() < 0.5 ? 'vecina' : 'vecino'}_${1000 + Math.floor(rq() * 9000)}`,
          id: i,
        };
      })
      .map((q) => {
        // Respuestas: una pregunta o una queja abren más discusión que un elogio.
        const rr = seeded(days, 'resp', temaId || 'todos', q.texto);
        const k = q.tono === 'positivo' ? 0.5 : q.tono === 'neutral' ? 1.7 : 1.3;
        return { ...q, respuestas: Math.round(q.likes * (0.02 + Math.pow(rr(), 1.5) * 0.22) * k) };
      })
      .filter((q) => q.post)
      .sort((a, b) => b.likes - a.likes);

    const pedidos = PEDIDOS.filter(([, , tema]) => !temaId || tema === temaId)
      .map(([pedido, base, tema]) => ({ pedido, tema, n: Math.max(1, Math.round(base * FACTOR[days] * (0.85 + seeded(days, 'ped', pedido)() * 0.3))) }))
      .sort((a, b) => b.n - a.n)
      .slice(0, 6);

    // El día con más publicaciones (siempre por día, aunque el gráfico vaya por semana).
    let peak = { n: -1, d: 0 };
    serie.forEach((s, d) => {
      const n = s.pos + s.neu + s.neg;
      if (n > peak.n) peak = { n, d };
    });

    return {
      days,
      temaId,
      tot,
      prev,
      temas: [...all].sort((a, b) => b.n - a.n),
      tema: temaId ? sel[0] : null,
      buckets: buildBuckets(days, serie),
      peak: { n: peak.n, date: dayDate(days, peak.d) },
      palabrasPub: wordsData(days, temaId, PALABRAS_PUB, 'pub', tot.n, TOTAL_W, multPub),
      palabrasCom: wordsData(days, temaId, PALABRAS_COM, 'com', tot.com, COM_BASE, multCom),
      geo: geoData(days, temaId, tot.n),
      posts,
      cuentas,
      quotes,
      pedidos,
    };
  }

  // ==========================================================================
  // Estado y dibujo
  // ==========================================================================
  const state = { days: 30, tema: '', comuna: null, metric: 'pub', postMode: 'top', accSort: 'seguidores', quoteSort: 'likes', quoteTone: '' };
  let data = build(state.days, state.tema);

  function growBars(container) {
    const bars = [...container.querySelectorAll('[data-w]')];
    const apply = () => bars.forEach((bar) => (bar.style.width = `${bar.dataset.w}%`));
    if (reduced.matches) apply();
    else setTimeout(apply, 80);
  }
  function toneStack(pos, neu, neg, cls = 'stack') {
    const total = pos + neu + neg || 1;
    const stack = el('span', cls);
    stack.setAttribute('aria-hidden', 'true');
    for (const [c, n] of [['bg-pos', pos], ['bg-neu', neu], ['bg-neg', neg]]) {
      const part = el('i', c);
      part.style.width = `${(n / total) * 100}%`;
      stack.appendChild(part);
    }
    return stack;
  }
  const toneTip = (pos, neu, neg) => `${INT.format(pos)} positivas · ${INT.format(neu)} neutrales · ${INT.format(neg)} negativas`;
  function dot(tono) {
    const d = el('i', `dot ${TONE_CLASS[tono]}`);
    d.setAttribute('aria-hidden', 'true');
    return d;
  }
  function emptyLine(text) {
    return el('p', 'stats-empty', text);
  }

  // ---------- KPI (public/js/kpi.js) ----------
  function countUp(node, target, format) {
    if (reduced.matches) {
      node.textContent = format(target);
      return;
    }
    const started = performance.now();
    const tick = (now) => {
      const k = Math.max(0, Math.min(1, (now - started) / 1000));
      node.textContent = format(target * (1 - Math.pow(1 - k, 3)));
      if (k < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  function sparkline(values, id) {
    const w = 92;
    const h = 34;
    const known = values.map((v, i) => [i, v]).filter(([, v]) => v !== null && Number.isFinite(v));
    if (known.length < 2) return null;
    const max = Math.max(...known.map(([, v]) => v));
    const min = Math.min(...known.map(([, v]) => v));
    const points = known.map(([i, v]) => [(i / (values.length - 1)) * w, h - 4 - ((v - min) / (max - min || 1)) * (h - 8)]);
    const d = `M${points.map((p) => p.map((n) => n.toFixed(1)).join(',')).join('L')}`;
    const svg = sv('svg', { class: 'sp', viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const gradient = sv('linearGradient', { id, x1: 0, x2: 0, y1: 0, y2: 1 });
    gradient.append(sv('stop', { offset: 0, 'stop-color': 'var(--accent)', 'stop-opacity': 0.45 }), sv('stop', { offset: 1, 'stop-color': 'var(--accent)', 'stop-opacity': 0 }));
    const defs = sv('defs');
    defs.appendChild(gradient);
    const first = points[0];
    const last = points[points.length - 1];
    const area = sv('path', { d: `${d}L${last[0].toFixed(1)},${h}L${first[0].toFixed(1)},${h}Z`, fill: `url(#${id})` });
    const line = sv('path', { d, fill: 'none', 'stroke-width': 2, 'stroke-linejoin': 'round', pathLength: 1 });
    line.style.stroke = 'var(--accent)';
    line.style.strokeDasharray = '1';
    line.style.strokeDashoffset = '1';
    line.style.animation = 'draw 1.4s ease forwards';
    const end = sv('circle', { cx: last[0], cy: last[1], r: 3 });
    end.style.fill = 'var(--accent)';
    svg.append(defs, area, line, end);
    return svg;
  }
  function delta(current, previous) {
    const b = el('b');
    const change = Math.round(((current - previous) / previous) * 100);
    if (change === 0) {
      b.className = 'flat';
      b.textContent = 'igual';
      return [b, ' que el período anterior'];
    }
    if (change < 0) b.className = 'neg';
    b.textContent = `${change > 0 ? '+' : ''}${change} %`;
    return [b, ' vs. período anterior'];
  }
  function kpiCard({ id, label, value, format = (n) => INT.format(Math.round(n)), detail, spark }) {
    const sparkSvg = spark ? sparkline(spark, `kpiSpark-${id}`) : null;
    const card = el('div', `card kpi${sparkSvg ? ' has-sp' : ''}`);
    const v = el('div', 'v num', format(0));
    const d = el('div', 'd');
    d.append(...detail);
    card.append(el('div', 'eyebrow', label), v, d);
    if (sparkSvg) card.appendChild(sparkSvg);
    countUp(v, value, format);
    return card;
  }
  function renderKpis() {
    const t = data.tot;
    const b = data.buckets;
    const pctFormat = (n) => `${Math.round(n)} %`;
    const toneDetail = (previousPct, count, worse) => ['antes ', el('b', worse ? 'neg' : '', `${previousPct} %`), ` · ${plural(count, 'publicación', 'publicaciones')}`];
    const negPct = pct(t.neg, t.n);
    const posPct = pct(t.pos, t.n);
    const share = (key) => b.map((x) => (x.pos + x.neu + x.neg ? (x[key] / (x.pos + x.neu + x.neg)) * 100 : null));
    $('panKpis').replaceChildren(
      kpiCard({ id: 'pan-pub', label: 'Publicaciones', value: t.n, detail: delta(t.n, data.prev.n), spark: b.map((x) => x.pos + x.neu + x.neg) }),
      kpiCard({ id: 'pan-com', label: 'Comentarios', value: t.com, detail: delta(t.com, data.prev.com), spark: b.map((x) => x.com) }),
      kpiCard({ id: 'pan-neg', label: 'Negativo', value: negPct, format: pctFormat, detail: toneDetail(data.prev.negPct, t.neg, negPct > data.prev.negPct), spark: share('neg') }),
      kpiCard({ id: 'pan-pos', label: 'Positivo', value: posPct, format: pctFormat, detail: toneDetail(data.prev.posPct, t.pos, posPct < data.prev.posPct), spark: share('pos') }),
      kpiCard({
        id: 'pan-int',
        label: 'Interacciones',
        value: t.likes + t.com,
        format: (n) => COMPACT.format(Math.round(n)),
        detail: [...delta(t.likes + t.com, data.prev.inter), el('br'), 'likes + comentarios'],
        spark: b.map((x) => x.likes + x.com),
      })
    );
  }

  // ---------- cuánto se habla ----------
  function niceScale(max) {
    const raw = Math.max(1, max) / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = Math.max(1, (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag);
    return { step, top: Math.max(step, Math.ceil(max / step) * step) };
  }
  // Un segmento de la columna; el de arriba lleva las puntas redondeadas.
  function segment(x, y, w, h, cls, rounded) {
    if (!rounded) return sv('rect', { x: x.toFixed(1), y: y.toFixed(1), width: w.toFixed(1), height: h.toFixed(1), class: cls });
    const r = Math.min(4, w / 2, h);
    return sv('path', { d: `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`, class: cls });
  }
  let volWidth = 0;
  function renderVol() {
    const svg = $('panVol');
    const W = svg.clientWidth;
    volWidth = W;
    if (!W) return;
    const H = 250;
    const m = { l: 40, r: 6, t: 24, b: 22 };
    const axisFmt = (n) => (n >= 1000 ? `${(n / 1000).toLocaleString('es-AR', { maximumFractionDigits: 1 })} mil` : INT.format(n));
    const com = state.metric === 'com';
    const what = com ? ['comentario', 'comentarios'] : ['publicación', 'publicaciones'];
    const rows = data.buckets.map((b) => (com ? { neg: b.cneg, neu: b.cneu, pos: b.cpos } : { neg: b.neg, neu: b.neu, pos: b.pos }));
    const totals = rows.map((v) => v.neg + v.neu + v.pos);
    const { step, top } = niceScale(Math.max(...totals));
    m.l = Math.max(34, axisFmt(top).length * 6.2 + 14);
    const plotH = H - m.t - m.b;
    const y = (v) => m.t + plotH - (v / top) * plotH;
    const slot = (W - m.l - m.r) / rows.length;
    const bw = Math.min(24, Math.max(3, slot * 0.62));
    const fmt = top >= 10000 ? (n) => COMPACT.format(n) : (n) => INT.format(n);
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const nodes = [];
    for (let v = 0; v <= top + step / 2; v += step) {
      nodes.push(sv('line', { class: 'gl', x1: m.l, x2: W - m.r, y1: y(v).toFixed(1), y2: y(v).toFixed(1) }));
      const label = sv('text', { x: m.l - 8, y: (y(v) + 3).toFixed(1), 'text-anchor': 'end' });
      label.textContent = axisFmt(v);
      nodes.push(label);
    }
    const cols = sv('g', { class: 'cols' });
    const every = Math.max(1, Math.ceil(46 / slot));
    const peakIndex = totals.indexOf(Math.max(...totals));
    rows.forEach((v, i) => {
      const col = sv('g', { class: 'col' });
      const grow = sv('g', { class: 'grow' });
      if (!reduced.matches) grow.style.animationDelay = `${i * (rows.length > 20 ? 12 : 28)}ms`;
      const x = m.l + slot * i + (slot - bw) / 2;
      const order = [['neg', 's-neg'], ['neu', 's-neu'], ['pos', 's-pos']].filter(([k]) => v[k] > 0);
      let base = 0;
      order.forEach(([k, cls], j) => {
        const isTop = j === order.length - 1;
        const y1 = y(base + v[k]);
        const height = y(base) - y1;
        // 2 px de fondo entre un tramo y el de arriba.
        const gap = isTop || height < 4 ? 0 : 2;
        grow.appendChild(segment(x, y1 + gap, bw, Math.max(0.5, height - gap), cls, isTop));
        base += v[k];
      });
      const hit = sv('rect', { class: 'hit', x: (m.l + slot * i).toFixed(1), y: m.t, width: slot.toFixed(1), height: plotH });
      hit.dataset.tipTitle = data.buckets[i].title;
      hit.dataset.tip = `${plural(totals[i], what[0], what[1])}\n${toneTip(v.pos, v.neu, v.neg)}`;
      col.append(grow, hit);
      cols.appendChild(col);
      if ((rows.length - 1 - i) % every === 0) {
        const label = sv('text', { x: (m.l + slot * i + slot / 2).toFixed(1), y: H - 6, 'text-anchor': 'middle' });
        label.textContent = data.buckets[i].label;
        nodes.push(label);
      }
    });
    nodes.push(cols);
    if (totals[peakIndex] > 0) {
      const px = Math.min(W - m.r - 34, Math.max(m.l + 34, m.l + slot * peakIndex + slot / 2));
      const label = sv('text', { class: 'pk', x: px.toFixed(1), y: (y(totals[peakIndex]) - 7).toFixed(1), 'text-anchor': 'middle' });
      label.textContent = `pico · ${fmt(totals[peakIndex])}`;
      nodes.push(label);
    }
    svg.replaceChildren(...nodes);
    const byWeek = data.days > 30;
    $('panVolHint').textContent = `${byWeek ? 'por semana' : 'por día'} · apiladas por tono`;
    svg.setAttribute(
      'aria-label',
      `${com ? 'Comentarios' : 'Publicaciones'} ${byWeek ? 'por semana' : 'por día'}, por tono. El mayor valor: ${data.buckets[peakIndex].title}, con ${plural(totals[peakIndex], what[0], what[1])}.`
    );
  }

  // ---------- lectura del período ----------
  function rich(...parts) {
    const li = el('li');
    const span = el('span');
    for (const p of parts) span.append(Array.isArray(p) ? el('b', '', p[0]) : p);
    li.appendChild(span);
    return li;
  }
  function renderLect() {
    const t = data.tot;
    const change = Math.round(((t.n - data.prev.n) / data.prev.n) * 100);
    const versus = change > 0 ? `${change} % más que en` : change < 0 ? `${-change} % menos que en` : 'lo mismo que en';
    const items = [
      rich(
        [plural(t.n, 'publicación', 'publicaciones')],
        ` en ${data.days} días, ${versus} el período anterior. El pico fue el ${WEEKDAY[data.peak.date.getDay()]} ${DDMM.format(data.peak.date)}, con `,
        [INT.format(data.peak.n)],
        '.'
      ),
    ];
    if (data.tema) {
      const top = [...data.tema.subs].sort((a, b) => b.n - a.n)[0];
      items.push(rich(`Dentro de ${data.tema.id}, lo más hablado es `, [top.name], ` (${pct(top.n, t.n)} %). `, [`${pct(t.neg, t.n)} %`], ' de las publicaciones del tema son negativas.'));
    } else {
      const top = data.temas[0];
      items.push(rich([top.id], ' es el tema más hablado: ', [`${pct(top.n, t.n)} %`], ' de las publicaciones. De lo que se publica sobre ese tema, ', [`${pct(top.neg, top.n)} %`], ' es negativo.'));
    }
    const comunas = [...data.geo.comunas].sort((a, b) => b.n - a.n);
    if (data.geo.total && comunas[0].n) {
      const barrio = [...data.geo.barrios].sort((a, b) => b.n - a.n)[0];
      items.push(rich('La ', [`Comuna ${comunas[0].num}`], ` junta ${pct(comunas[0].n, data.geo.total)} % de las publicaciones que nombran un lugar; el barrio más nombrado es `, [barrio.name], '.'));
    }
    if (data.pedidos.length) {
      items.push(rich('En los comentarios, ', [`${pct(t.cneg, t.com)} %`], ' es negativo y lo que más se pide es ', [`«${data.pedidos[0].pedido}»`], '.'));
    }
    $('panLect').replaceChildren(...items);
  }

  // ---------- nubes (public/js/stats.js: espiral desde el centro) ----------
  const measure = document.createElement('canvas').getContext('2d');
  const cloudWidths = {};
  function buildCloud(host, words, unit, action) {
    const width = host.clientWidth;
    const height = host.clientHeight;
    cloudWidths[host.id] = width;
    if (!width || !height) return;
    const list = [...words].sort((a, b) => b.n - a.n);
    if (!list.length) {
      host.replaceChildren(el('div', 'ph', 'No hay palabras repetidas en el período.'));
      return;
    }
    const family = getComputedStyle(document.documentElement).getPropertyValue('--display').trim() || 'sans-serif';
    const max = list[0].n;
    const min = list[list.length - 1].n;
    const cx = width / 2;
    const cy = height / 2;
    const placed = [];
    const buttons = [];
    for (const word of list) {
      const size = Math.round(13 + (width < 560 ? 28 : 40) * Math.sqrt((word.n - min) / (max - min || 1)));
      measure.font = `600 ${size}px ${family}`;
      const w = measure.measureText(word.palabra).width + 10;
      const h = size * 1.05;
      let angle = 0;
      let radius = 0;
      let x = cx;
      let y = cy;
      let fits = false;
      for (let k = 0; k < 600 && !fits; k++) {
        angle += 0.35;
        radius += 1.3;
        x = cx + radius * Math.cos(angle) * 1.25;
        y = cy + radius * Math.sin(angle) * 0.8;
        fits = x - w / 2 > 4 && x + w / 2 < width - 4 && y - h / 2 > 4 && y + h / 2 < height - 4 && !placed.some((p) => Math.abs(p.x - x) * 2 < p.w + w && Math.abs(p.y - y) * 2 < p.h + h);
      }
      if (!fits) continue;
      placed.push({ x, y, w, h });
      const tone = word.positivas > word.negativas ? 'pos' : word.negativas > word.positivas ? 'neg' : 'neu';
      const button = el('button', '', word.palabra);
      button.type = 'button';
      button.style.left = `${x}px`;
      button.style.top = `${y}px`;
      button.style.fontSize = `${size}px`;
      button.style.color = `var(--${tone}-text)`;
      if (!reduced.matches) button.style.transitionDelay = `${buttons.length * 30}ms`;
      const counts = `${plural(word.n, unit[0], unit[1])} · ${plural(word.positivas, 'positiva', 'positivas')} · ${plural(word.negativas, 'negativa', 'negativas')}`;
      button.dataset.tipTitle = word.palabra;
      button.dataset.tip = counts;
      button.setAttribute('aria-label', `${word.palabra}: ${counts}`);
      button.addEventListener('click', () => toast(action(word)));
      buttons.push(button);
    }
    host.replaceChildren(...buttons);
    const show = () => buttons.forEach((b) => b.classList.add('in'));
    if (reduced.matches) show();
    else requestAnimationFrame(() => requestAnimationFrame(show));
  }
  function renderClouds() {
    const draw = () => {
      buildCloud($('panCloudPub'), data.palabrasPub, ['publicación', 'publicaciones'], (w) => `En la app, este clic abre el Monitoreo con las ${plural(w.n, 'publicación', 'publicaciones')} que usan «${w.palabra}».`);
      buildCloud($('panCloudCom'), data.palabrasCom, ['comentario', 'comentarios'], (w) => `En la app, este clic lista los ${plural(w.n, 'comentario', 'comentarios')} que usan «${w.palabra}».`);
    };
    if (document.fonts && document.fonts.status !== 'loaded') {
      for (const id of ['panCloudPub', 'panCloudCom']) if (!$(id).children.length) $(id).replaceChildren(el('div', 'ph', 'Armando la nube…'));
      document.fonts.ready.then(draw);
      return;
    }
    draw();
  }

  // ---------- temas ----------
  function barRow({ tag = 'div', cls = 'hb', name, small, value, max, extra, tone }) {
    const row = el(tag, cls);
    if (tag === 'button') row.type = 'button';
    const nm = el('span', 'nm', name);
    if (small) nm.appendChild(el('small', '', small));
    const bar = el('span', 'bar');
    bar.setAttribute('aria-hidden', 'true');
    const fill = el('i');
    fill.dataset.w = ((value / (max || 1)) * 100).toFixed(1);
    bar.appendChild(fill);
    row.append(nm, bar, el('span', 'num', INT.format(value)));
    if (extra !== undefined) row.appendChild(el('span', 'chg', extra));
    if (tone) {
      const stack = toneStack(tone.pos, tone.neu, tone.neg);
      stack.dataset.tip = toneTip(tone.pos, tone.neu, tone.neg);
      row.appendChild(stack);
    }
    return row;
  }
  function headRow(cls, labels) {
    const row = el('div', `${cls} hdr`);
    row.append(...labels.map((l) => el('span', '', l)));
    return row;
  }
  function renderTemas() {
    const host = $('panTemas');
    if (data.tema) {
      $('panTemasTitle').textContent = `Dentro de ${data.tema.id}`;
      const back = el('button', 'crumb', '← Todos los temas');
      back.type = 'button';
      back.addEventListener('click', () => setFilter({ tema: '' }));
      $('panTemasTools').replaceChildren(back);
      const subs = [...data.tema.subs].sort((a, b) => b.n - a.n);
      host.replaceChildren(
        headRow('hb tone', ['Subtema', '', 'Publ.', 'Del tema', 'Tono']),
        ...subs.map((s) => barRow({ cls: 'hb tone', name: s.name, value: s.n, max: subs[0].n, extra: `${pct(s.n, data.tema.n)} %`, tone: s }))
      );
    } else {
      $('panTemasTitle').textContent = 'Temas, de mayor a menor';
      $('panTemasTools').replaceChildren(el('span', 'hint', 'los 10 con más publicaciones · variación contra el período anterior'));
      const list = data.temas.slice(0, 10);
      host.replaceChildren(
        headRow('hb tone', ['Tema', '', 'Publ.', 'Variación', 'Tono']),
        ...list.map((t) => {
          const change = Math.round(((t.n - t.prev) / t.prev) * 100);
          const row = barRow({ tag: 'button', cls: 'hb tone', name: t.id, value: t.n, max: list[0].n, extra: `${change > 0 ? '+' : ''}${change} %`, tone: t });
          row.setAttribute('aria-label', `${t.id}: ${plural(t.n, 'publicación', 'publicaciones')}. Ver solo este tema`);
          row.querySelector('.nm').dataset.tip = 'Clic: ver solo este tema';
          row.addEventListener('click', () => setFilter({ tema: t.id }));
          return row;
        })
      );
    }
    growBars(host);
  }

  // ---------- dónde se habla ----------
  function renderGeo() {
    const geo = data.geo;
    $('panGeoHint').textContent = `${plural(geo.total, 'publicación nombra', 'publicaciones nombran')} un lugar · ${pct(geo.total, data.tot.n)} % del total`;
    const comunas = [...geo.comunas].sort((a, b) => b.n - a.n);
    const max = comunas[0].n || 1;
    const pick = (num) => {
      state.comuna = state.comuna === num ? null : num;
      renderGeo();
    };
    $('panTiles').replaceChildren(
      ...geo.comunas.map((c) => {
        const mix = c.n ? 12 + 88 * Math.pow(c.n / max, 0.7) : 0;
        const tile = el('button', `tile${mix > 55 ? ' ink' : ''}${state.comuna === c.num ? ' on' : ''}`, String(c.num));
        tile.type = 'button';
        tile.style.gridColumn = String(TILE_POS[c.num][0]);
        tile.style.gridRow = String(TILE_POS[c.num][1]);
        if (mix) tile.style.background = `color-mix(in oklab, var(--c1) ${mix.toFixed(0)}%, var(--surface2))`;
        tile.setAttribute('aria-pressed', String(state.comuna === c.num));
        tile.setAttribute('aria-label', `Comuna ${c.num}: ${plural(c.n, 'publicación', 'publicaciones')}`);
        tile.dataset.tipTitle = `Comuna ${c.num}`;
        tile.dataset.tip = `${c.barrios.map((b) => b.name).join(', ')}\n${plural(c.n, 'publicación', 'publicaciones')}`;
        tile.addEventListener('click', () => pick(c.num));
        return tile;
      })
    );
    if (!geo.total) {
      $('panComunas').replaceChildren(emptyLine('Ninguna publicación del período nombra un lugar.'));
      $('panBarrios').replaceChildren();
      $('panBarriosTitle').replaceChildren('Barrios');
      return;
    }
    $('panComunas').replaceChildren(
      ...comunas.filter((c) => c.n).slice(0, 8).map((c) => {
        const row = barRow({ tag: 'button', cls: `hb${state.comuna === c.num ? ' on' : ''}`, name: `Comuna ${c.num}`, small: c.barrios.map((b) => b.name).join(', '), value: c.n, max });
        row.setAttribute('aria-pressed', String(state.comuna === c.num));
        row.addEventListener('click', () => pick(c.num));
        return row;
      })
    );
    const title = $('panBarriosTitle');
    let barrios;
    if (state.comuna) {
      barrios = geo.comunas.find((c) => c.num === state.comuna).barrios.filter((b) => b.n);
      const clear = el('button', 'crumb', 'ver todos ✕');
      clear.type = 'button';
      clear.addEventListener('click', () => pick(state.comuna));
      title.replaceChildren(`Barrios de la Comuna ${state.comuna}`, clear);
    } else {
      barrios = [...geo.barrios].filter((b) => b.n).sort((a, b) => b.n - a.n).slice(0, 8);
      title.replaceChildren('Barrios', el('small', '', 'los 8 más nombrados'));
    }
    const maxBarrio = Math.max(1, ...barrios.map((b) => b.n));
    $('panBarrios').replaceChildren(
      ...(barrios.length ? barrios.map((b) => barRow({ name: b.name, small: `Comuna ${b.comuna}`, value: b.n, max: maxBarrio })) : [emptyLine('Ninguna publicación del período nombra un barrio de esta comuna.')])
    );
    growBars($('panComunas'));
    growBars($('panBarrios'));
  }

  // ---------- listas de publicaciones y cuentas ----------
  const ago = (horas) => (horas < 24 ? `hace ${horas} h` : `hace ${Math.round(horas / 24)} d`);
  function postButton(post, index, mode) {
    const button = el('button', mode === 'ult' ? 'rk ult' : 'rk');
    button.type = 'button';
    const text = el('span');
    const small = el('small');
    if (mode === 'ult') {
      const av = el('span', 'av', post.cuenta[0].toUpperCase());
      av.setAttribute('aria-hidden', 'true');
      av.style.background = accountColor(post.cuenta);
      small.append(dot(post.tono), `@${post.cuenta} · ${COMPACT.format(post.seguidores)} seguidores`);
      text.append(el('b', '', post.titulo), small);
      button.append(av, text, el('span', 'when', ago(post.horas)));
    } else {
      const thumb = el('span', 'th');
      thumb.style.background = `linear-gradient(135deg, ${temaColor(post.tema)}, var(--glow))`;
      small.append(dot(post.tono), `@${post.cuenta} · ${DDMM.format(post.fecha)} · ${post.tema}`);
      text.append(el('b', '', post.titulo), small);
      const value = el('span', 'rz', COMPACT.format(post.likes + post.comentarios));
      value.appendChild(el('small', '', 'interacciones'));
      button.append(el('span', 'pos', String(index + 1)), thumb, text, value);
    }
    button.dataset.tipTitle = post.titulo;
    button.dataset.tip = `${INT.format(post.likes)} likes · ${INT.format(post.comentarios)} comentarios · tono ${post.tono}\nClic: ver el detalle`;
    button.addEventListener('click', () => openPost(post));
    return button;
  }
  function renderPosts() {
    const recent = state.postMode === 'ult';
    let list;
    if (recent) {
      const big = CUENTAS.slice(0, 6).map((c) => c[0]);
      list = data.posts.filter((p) => big.includes(p.cuenta));
      if (list.length < 4) list = data.posts;
      list = [...list].sort((a, b) => a.horas - b.horas);
    } else {
      list = [...data.posts].sort((a, b) => b.likes + b.comentarios - (a.likes + a.comentarios));
    }
    list = list.slice(0, 10);
    $('panPostHint').textContent = recent ? 'de las cuentas con más seguidores' : 'likes + comentarios';
    $('panPosts').replaceChildren(...(list.length ? list.map((p, i) => postButton(p, i, recent ? 'ult' : 'top')) : [emptyLine('No hay publicaciones en el período.')]));
  }
  function renderAccounts() {
    const bySeg = state.accSort === 'seguidores';
    const value = (a) => (bySeg ? a.seguidores : a.publicaciones);
    const list = [...data.cuentas].sort((a, b) => value(b) - value(a)).slice(0, 8);
    const max = Math.max(1, ...list.map(value));
    const head = el('div', 'acc-row acc4 hdr');
    const right = (text) => {
      const s = el('span', 'num', text);
      s.style.textAlign = 'right';
      return s;
    };
    head.append(el('span'), el('span', '', 'Cuenta'), el('span', '', bySeg ? 'Seguidores' : 'Publicaciones'), right(bySeg ? 'Publ.' : 'Seguidores'));
    const rows = list.map((a) => {
      const row = el('div', 'acc-row acc4');
      row.dataset.tipTitle = `@${a.cuenta}`;
      row.dataset.tip = `${a.tipo} · ${INT.format(a.seguidores)} seguidores\n${plural(a.publicaciones, 'publicación', 'publicaciones')} · ${toneTip(a.pos, a.neu, a.neg)}`;
      const av = el('span', 'av', a.cuenta[0].toUpperCase());
      av.setAttribute('aria-hidden', 'true');
      av.style.background = accountColor(a.cuenta);
      const name = el('span');
      name.append(el('b', '', `@${a.cuenta}`), el('small', '', a.tipo));
      const cell = el('span');
      const bar = el('div', 'bar');
      bar.setAttribute('aria-hidden', 'true');
      const fill = el('i');
      fill.dataset.w = ((value(a) / max) * 100).toFixed(1);
      bar.appendChild(fill);
      cell.append(bar, el('small', 'num', bySeg ? COMPACT.format(a.seguidores) : INT.format(a.publicaciones)));
      row.append(av, name, cell, right(bySeg ? INT.format(a.publicaciones) : COMPACT.format(a.seguidores)));
      return row;
    });
    $('panAcc').replaceChildren(head, ...rows);
    growBars($('panAcc'));
  }

  // ---------- comentarios ----------
  function renderTone() {
    const t = data.tot;
    $('panToneHint').textContent = plural(t.com, 'comentario', 'comentarios');
    const stack = $('panToneStack');
    stack.replaceChildren(...toneStack(t.cpos, t.cneu, t.cneg).children);
    stack.dataset.tip = toneTip(t.cpos, t.cneu, t.cneg);
    $('panTone3').replaceChildren(
      ...[['positivo', t.cpos], ['neutral', t.cneu], ['negativo', t.cneg]].map(([tono, n]) => {
        const cell = el('div');
        const label = el('span');
        label.append(dot(tono), TONE_LABEL[tono]);
        cell.append(el('b', 'num', `${pct(n, t.com)} %`), label);
        return cell;
      })
    );
    const diff = pct(t.cneg, t.com) - pct(t.neg, t.n);
    $('panToneNote').textContent =
      diff > 0
        ? `Los comentarios son ${diff} ${diff === 1 ? 'punto' : 'puntos'} más negativos que las publicaciones.`
        : diff < 0
          ? `Los comentarios son ${-diff} ${diff === -1 ? 'punto' : 'puntos'} menos negativos que las publicaciones.`
          : 'Los comentarios son tan negativos como las publicaciones.';
  }
  function renderPedidos() {
    const host = $('panPedidos');
    if (!data.pedidos.length) {
      host.replaceChildren(emptyLine('No aparecen pedidos en los comentarios del período.'));
      return;
    }
    const max = data.pedidos[0].n;
    host.replaceChildren(
      ...data.pedidos.map((p) => {
        const row = barRow({ name: p.pedido, value: p.n, max });
        row.dataset.tipTitle = p.pedido;
        row.dataset.tip = `${plural(p.n, 'comentario lo pide', 'comentarios lo piden')} · tema ${p.tema}`;
        return row;
      })
    );
    growBars(host);
  }
  function quoteCard(q, withSource) {
    const card = el('figure', 'quote');
    card.dataset.s = q.tono;
    const foot = el('footer');
    const likes = el('span');
    likes.append(dot(q.tono), `${INT.format(q.likes)} likes`);
    foot.append(el('b', '', q.autor), likes);
    if (q.respuestas !== undefined) foot.appendChild(el('span', '', plural(q.respuestas, 'respuesta', 'respuestas')));
    if (withSource && q.post) {
      const source = el('button', 'src', `en «${q.post.titulo}»`);
      source.type = 'button';
      source.addEventListener('click', () => openPost(q.post));
      foot.appendChild(source);
    }
    card.append(el('p', '', `“${q.texto}”`), foot);
    return card;
  }
  function renderQuotes() {
    const byReplies = state.quoteSort === 'respuestas';
    $('panQuoteTitle').textContent = byReplies ? 'Los comentarios con más respuestas' : 'Los comentarios con más likes';
    const list = data.quotes
      .filter((q) => !state.quoteTone || q.tono === state.quoteTone)
      .sort((a, b) => (byReplies ? b.respuestas - a.respuestas : b.likes - a.likes))
      .slice(0, 6);
    $('panQuotes').replaceChildren(...(list.length ? list.map((q) => quoteCard(q, true)) : [emptyLine('No hay comentarios destacados con ese tono en el período.')]));
  }

  // ---------- la publicación ----------
  const dlg = $('postDlg');
  function openPost(post) {
    $('pdAv').textContent = post.cuenta[0].toUpperCase();
    $('pdAv').style.background = accountColor(post.cuenta);
    $('pdWho').textContent = `@${post.cuenta}`;
    $('pdFollowers').textContent = `${post.cuentaTipo} · ${COMPACT.format(post.seguidores)} seguidores`;
    $('pdTitle').textContent = post.titulo;
    const tone = el('span', 'pd-tag');
    tone.append(dot(post.tono), TONE_LABEL[post.tono]);
    $('pdTags').replaceChildren(tone, ...[post.tema, post.barrio, post.tipo, `${DDMM.format(post.fecha)} · ${ago(post.horas)}`].filter(Boolean).map((t) => el('span', 'pd-tag', t)));
    const metric = (value, label) => {
      const box = el('div');
      box.append(el('b', 'num', value), el('span', '', label));
      return box;
    };
    $('pdMetrics').replaceChildren(
      metric(INT.format(post.likes), 'likes'),
      metric(INT.format(post.comentarios), 'comentarios'),
      metric(`${post.razon.toFixed(1).replace('.', ',')}×`, 'contra la mediana de la cuenta')
    );
    const { pos, neg } = post.tonoCom;
    const neu = Math.max(0, 100 - pos - neg);
    $('pdStack').replaceChildren(...toneStack(pos, neu, neg).children);
    const label = el('span', '', 'Tono de los comentarios');
    $('pdStackLbl').replaceChildren(label, el('b', '', `${pos} % positivo · ${neu} % neutral · ${neg} % negativo`));
    // Tres comentarios: primero los que nombran lo del título; el resto, del
    // tema o generales, empezando por el tono que más pesa en la publicación.
    const r = seeded('dlg', post.titulo);
    const title = post.titulo.toLowerCase();
    const picks = COMENTARIOS.filter(([, , tema, clave]) => clave && tema === post.tema && title.includes(clave.toLowerCase()));
    const rest = COMENTARIOS.filter(([, , tema, clave, tonoPost]) => !clave && (tema === post.tema || tema === '*') && (!tonoPost || tonoPost === post.tono))
      .map((c) => [r(), c])
      .sort((x, y) => x[0] - y[0])
      .map(([, c]) => c);
    const tones = [['negativo', neg], ['positivo', pos], ['neutral', neu]].sort((x, y) => y[1] - x[1]).map(([t]) => t);
    for (let i = 0; picks.length < 3 && i < 9; i++) {
      const next = rest.find((c) => c[1] === tones[i % 3] && !picks.includes(c));
      if (next) picks.push(next);
    }
    $('pdQuotes').replaceChildren(
      ...picks.map(([texto, tono], i) =>
        quoteCard({ texto, tono, likes: Math.round(post.comentarios * (0.22 - i * 0.06) * (0.6 + r() * 0.6)) + 12, autor: `@${r() < 0.5 ? 'vecina' : 'vecino'}_${1000 + Math.floor(r() * 9000)}`, respuestas: Math.round(post.comentarios * (0.012 - i * 0.003) * (0.5 + r())) + 2 }, false)
      )
    );
    $('pdOpen').onclick = () => toast(`Link de ejemplo: instagram.com/p/${post.codigo}/ · en la app abre la publicación en Instagram.`);
    if (!dlg.open) dlg.showModal();
  }
  $('pdClose').addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) dlg.close();
  });

  // ---------- aviso corto ----------
  const toastEl = el('div', 'toast');
  toastEl.setAttribute('role', 'status');
  let toastTimer = 0;
  function toast(text) {
    // Con el diálogo abierto va adentro: si no, queda tapado.
    (document.querySelector('dialog[open]') || document.body).appendChild(toastEl);
    toastEl.textContent = text;
    requestAnimationFrame(() => toastEl.classList.add('on'));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('on'), 3600);
  }
  dlg.addEventListener('close', () => {
    toastEl.classList.remove('on');
    document.body.appendChild(toastEl);
  });

  // ---------- todo ----------
  function renderAll() {
    renderKpis();
    renderVol();
    renderLect();
    renderTemas();
    renderGeo();
    renderPosts();
    renderAccounts();
    renderTone();
    renderPedidos();
    renderQuotes();
    // Las nubes, al final: ocupan el alto que les dejan las tarjetas de al lado.
    renderClouds();
  }

  // Al cambiar un filtro lo anterior queda tenue un instante y se redibuja
  // todo con el mismo período y el mismo tema.
  const bodyEl = $('panBody');
  function setFilter(patch) {
    if ('tema' in patch && patch.tema !== state.tema) state.comuna = null;
    Object.assign(state, patch);
    $('panTema').value = state.tema;
    setSeg($('panPeriod'), 'days', String(state.days));
    bodyEl.classList.add('loading');
    setTimeout(
      () => {
        data = build(state.days, state.tema);
        renderAll();
        bodyEl.classList.remove('loading');
      },
      reduced.matches ? 0 : 160
    );
  }

  function setSeg(seg, key, value) {
    seg.querySelectorAll('button').forEach((b) => {
      const on = b.dataset[key] === value;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  function bindSeg(id, key, onPick) {
    const seg = $(id);
    seg.addEventListener('click', (e) => {
      const button = e.target.closest('button');
      if (!button || button.classList.contains('on')) return;
      setSeg(seg, key, button.dataset[key]);
      onPick(button.dataset[key]);
    });
  }
  bindSeg('panPeriod', 'days', (v) => setFilter({ days: Number(v) }));
  bindSeg('panVolSeg', 'metric', (v) => {
    state.metric = v;
    renderVol();
  });
  bindSeg('panPostSeg', 'mode', (v) => {
    state.postMode = v;
    renderPosts();
  });
  bindSeg('panAccSeg', 'sort', (v) => {
    state.accSort = v;
    renderAccounts();
  });
  bindSeg('panQuoteSort', 'sort', (v) => {
    state.quoteSort = v;
    renderQuotes();
  });
  bindSeg('panQuoteSeg', 'tone', (v) => {
    state.quoteTone = v;
    renderQuotes();
  });

  const temaSelect = $('panTema');
  temaSelect.append(new Option('Todos los temas', ''), ...TEMAS.map((t) => new Option(t.id, t.id)));
  temaSelect.addEventListener('change', () => setFilter({ tema: temaSelect.value }));

  // Botones de ejemplo (data-demo) de la solapa y del diálogo: dicen qué
  // haría la app con ese clic.
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('#tab-panorama [data-demo], #postDlg [data-demo]') : null;
    if (!target) return;
    e.preventDefault();
    toast(target.dataset.demo);
  });

  // Lo que depende del ancho (columnas y nubes) se mide con la solapa a la
  // vista: oculta mide 0. Por eso se dibuja recién al abrirla.
  const panelEl = $('tab-panorama');
  let drawn = false;
  window.openPanorama = () => {
    if (!drawn) {
      drawn = true;
      renderAll();
      return;
    }
    renderVol();
    renderClouds();
  };

  let resizeTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (!drawn || panelEl.classList.contains('hidden')) return;
      if ($('panVol').clientWidth !== volWidth) renderVol();
      if ($('panCloudPub').clientWidth !== cloudWidths.panCloudPub || $('panCloudCom').clientWidth !== cloudWidths.panCloudCom) renderClouds();
    }, 150);
  });
})();
