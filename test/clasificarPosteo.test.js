'use strict';

// Clasificación con contexto (septiembre 2026): src/classifier.js pasa a una
// sola función, clasificarPosteo, que en UNA llamada con schema devuelve
// relevancia + título + sentimiento + motivo con el mismo modelo que el análisis. La
// coincidencia literal con una keyword es una pista para el modelo, no una
// garantía de relevancia. Sin red: llm.requestStructuredAnalysis stubeado con
// un "modelo" de reglas sobre el caption, así los casos se leen como los
// reales; lo que se prueba es el cableado (la decisión del modelo se
// respeta, la pista llega al prompt, un fallo deja "sin clasificar"), no el
// juicio del modelo real.

const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.APIFY_API_TOKEN = 'token-de-test';
delete process.env.CLASSIFIER_MODEL;
delete process.env.OPENROUTER_CLASSIFIER_MODEL;
delete process.env.CLAUDE_MODEL;
delete process.env.OPENROUTER_MODEL;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-clasificacion-contexto-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
const KEYWORDS = ['jorge macri', 'jefe de gobierno', 'pdlc'];
fs.writeFileSync(
  process.env.MONITORING_CONFIG_PATH,
  JSON.stringify({ instagram: { accounts: ['cuenta'], keywords: KEYWORDS, searches: ['jorge macri'] }, x: { accounts: [], keywords: [] } }, null, 2) + '\n'
);

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

// El LLM se stubea en la capa src/llm (por el objeto del módulo) ANTES de
// cargar el clasificador y monitor.js.
const llm = require('../src/llm');
// 'normal' | 'falla' | 'ilegible' | 'temaPlegado' | 'temaInventado' | 'sinTema'
let modo = 'normal';
const llamadas = [];
llm.requestStructuredAnalysis = async (req) => {
  llamadas.push(req);
  if (modo === 'falla') {
    const e = new Error('OpenRouter falló: HTTP 500');
    e.isApiFailure = true;
    throw e;
  }
  if (modo === 'ilegible') return { parsed: { relevant: 'sí', title: 'x', sentiment: 'neutral' }, usage: null, attempts: 1 };
  const parsed = modeloDeReglas(req.userPrompt);
  // Lo que puede mandar un modelo sin structured outputs (el respaldo
  // json_object de OpenRouter): el tema sin acentos ni mayúsculas, uno que
  // no es de la lista (el enum viejo de 9 temas), o ninguno.
  if (modo === 'temaPlegado') parsed.tema = 'educacion';
  if (modo === 'temaInventado') parsed.tema = 'obras_espacio_publico';
  if (modo === 'sinTema') delete parsed.tema;
  return { parsed, usage: null, attempts: 1 };
};

/** "Modelo" de mentira: aplica sobre el caption las reglas que el prompt le pide al real. */
function modeloDeReglas(userPrompt) {
  const texto = (userPrompt.split('POSTEO:\n')[1] || '').toLowerCase();
  const autor = ((/^AUTOR: @(\S+)$/m.exec(userPrompt) || [])[1] || '').toLowerCase();
  return { ...decisionDeReglas(texto, autor), tema: temaDeReglas(texto) };
}

/** El tema: una categoría de config/categorias-reclamos.json, por palabras del caption. */
function temaDeReglas(texto) {
  if (/milei|adorni/.test(texto)) return 'Política';
  if (/subte|colectivo/.test(texto)) return 'Transporte';
  if (/obra|paseo del bajo/.test(texto)) return 'Infraestructura';
  if (/plaza|vereda/.test(texto)) return 'Espacio Público';
  if (/escuela/.test(texto)) return 'Educación';
  if (/seguridad|policía|pdlc/.test(texto)) return 'Seguridad';
  return 'Coyuntura / Otros';
}

function decisionDeReglas(texto, autor = '') {
  // "Porteño" con señales de otro país (un político, un partido, un lugar o
  // una cuenta de afuera) y sin Jorge Macri ni su gestión: afuera.
  const deAfuera = /feij[oó]o|partido popular|andaluc|sevilla/.test(texto) || /populares_|_sevilla/.test(autor);
  if (deAfuera && !/jorge macri|blackri|blacri/.test(texto)) {
    return { relevant: false, title: 'Política española', sentiment: 'neutral', motivo: 'político español (Feijóo, PP) sin relación con CABA' };
  }
  if (/blackri|blacri/.test(texto)) {
    return { relevant: true, title: 'Blackri y la gestión porteña', sentiment: 'negativo', motivo: 'Blackri es Jorge Macri' };
  }
  if (/jorge macri|\bcaba\b|ciudad de buenos aires|porteñ/.test(texto)) {
    return { relevant: true, title: 'Jorge Macri y la gestión porteña', sentiment: 'positivo', motivo: 'habla de CABA' };
  }
  if (/ciudad de méxico|cdmx|brugada|sheinbaum/.test(texto)) {
    return { relevant: false, title: 'Política de la Ciudad de México', sentiment: 'neutral', motivo: 'es de la Ciudad de México' };
  }
  if (/bogotá/.test(texto)) return { relevant: false, title: 'Policía en Bogotá', sentiment: 'neutral', motivo: 'es de Bogotá' };
  if (/mauricio macri/.test(texto)) {
    return { relevant: false, title: 'Mauricio Macri', sentiment: 'neutral', motivo: 'Mauricio Macri sin relación con la gestión porteña' };
  }
  if (/milei|adorni/.test(texto)) {
    return { relevant: false, title: 'Gobierno nacional', sentiment: 'neutral', motivo: 'política nacional sin relación con CABA' };
  }
  return { relevant: false, title: 'Otro tema', sentiment: 'neutral', motivo: 'no habla de la Ciudad' };
}

const classifier = require('../src/classifier');
const categoriasConfig = require('../src/categoriasConfig');
const providerConfig = require('../src/llm/providerConfig');
const db = require('../src/db');
const monitor = require('../src/monitor');
const { getPlatform } = require('../src/platforms');
const instagram = getPlatform('instagram');
const x = getPlatform('x');

const ultima = () => llamadas[llamadas.length - 1];
const evaluar = (post) => monitor.evaluateRelevance({ hashtagsText: '', ...post }, KEYWORDS, { platform: instagram });

beforeEach(() => {
  modo = 'normal';
  llamadas.length = 0;
});

describe('clasificarPosteo: una sola llamada, con schema', { concurrency: false }, () => {
  test('pide structured output (schema estricto, nombre, tope de 2000 tokens) y devuelve lo que decidió el modelo', async () => {
    const r = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela en Villa Lugano', {
      platformLabel: 'Instagram',
      pista: { termino: 'jorge macri', cuenta: 'cuenta' },
    });
    assert.deepEqual(r, { relevant: true, title: 'Jorge Macri y la gestión porteña', sentiment: 'positivo', tema: 'Educación', motivo: 'habla de CABA' });

    assert.equal(llamadas.length, 1);
    const req = ultima();
    assert.equal(req.schemaName, 'clasificacion_posteo');
    // El razonamiento del modelo cuenta dentro del tope: con 300 se cortaban
    // las difíciles (noviembre 2026).
    assert.equal(req.maxTokens, 2000);
    // Las instrucciones se guardan en el caché del proveedor (src/llm/cache.js):
    // todo lo propio de la publicación va en el mensaje de usuario.
    assert.equal(req.cache, true);
    assert.equal(req.schema.additionalProperties, false);
    assert.deepEqual(req.schema.required, ['relevant', 'title', 'sentiment', 'tema', 'motivo', 'necesitaImagen']);
    assert.equal(req.images, undefined, 'sin foto: el pedido no lleva imágenes');
    assert.match(req.system, /motivo: una frase corta/);
    assert.deepEqual(req.schema.properties.sentiment.enum, ['positivo', 'neutral', 'negativo']);
    assert.deepEqual(req.schema.properties.tema.enum, categoriasConfig.listCategorias());
    assert.match(req.system, /posteo de Instagram/);
    assert.equal(
      req.userPrompt,
      'CONTEXTO: el texto contiene el término "jorge macri" de nuestra lista de seguimiento; es de la cuenta trackeada @cuenta.\n' +
      'POSTEO:\nJorge Macri inauguró una escuela en Villa Lugano'
    );
  });

  test('sin pista no hay línea CONTEXTO; el caption se recorta a 2000 caracteres; sin caption no llama al modelo', async () => {
    const r = await classifier.clasificarPosteo('receta de pan casero');
    assert.deepEqual(r, { relevant: false, title: 'Otro tema', sentiment: 'neutral', tema: 'Coyuntura / Otros', motivo: 'no habla de la Ciudad' });
    assert.equal(ultima().userPrompt, 'POSTEO:\nreceta de pan casero');

    await classifier.clasificarPosteo('a'.repeat(3000));
    assert.equal(ultima().userPrompt.length, 'POSTEO:\n'.length + 2000);

    const antes = llamadas.length;
    assert.deepEqual(await classifier.clasificarPosteo('   '), { relevant: false, title: 'Sin descripción', sentiment: 'neutral', tema: 'Coyuntura / Otros', motivo: null });
    assert.equal(llamadas.length, antes, 'sin texto no hay nada que preguntar');
  });

  test('tema: las categorías de primer nivel del mapa de reclamos, una línea por categoría con sus subcategorías', async () => {
    const categorias = categoriasConfig.listCategorias();
    assert.deepEqual(classifier.TEMAS, categorias, 'la lista sale de config/categorias-reclamos.json');
    assert.equal(categoriasConfig.CATEGORIA_FALLBACK, 'Coyuntura / Otros');
    assert.ok(categorias.includes(categoriasConfig.CATEGORIA_FALLBACK), 'el fallback es una de las opciones');
    assert.deepEqual(classifier.CLASIFICACION_SCHEMA.properties.tema.enum, categorias);

    const s = classifier.systemPrompt('Instagram');
    const seccion = s.split('\nTEMA\n')[1].split('\nRESPUESTA')[0];
    const lineas = seccion.split('\n').filter((l) => l.startsWith('- '));
    assert.equal(lineas.length, categorias.length, 'una línea por categoría, ni una más');
    categorias.forEach((nombre, i) => {
      const subs = categoriasConfig.subcategoriasDe(nombre);
      assert.ok(subs.length > 0, `${nombre} tiene subcategorías`);
      assert.equal(lineas[i], `- ${nombre}: ${subs.join('; ')}`, 'nombre y subcategorías tal cual, en el orden del JSON');
    });
    assert.match(seccion, /copiada tal cual \(respetá mayúsculas y acentos\)/);
    assert.match(seccion, /Si toca varias, la que más pesa en el posteo/);
    assert.match(seccion, /un anuncio, un logro o un elogio va en la misma categoría que una crítica sobre lo mismo/);
    assert.match(seccion.trimEnd(), /\nSi no encaja en ninguna, "Coyuntura \/ Otros"\.$/);
    assert.match(s.split('\nRESPUESTA')[1], /^- tema: una de las categorías de TEMA, copiada tal cual\. Siempre, también si relevant es false: la más cercana, o "Coyuntura \/ Otros"\.$/m);

    const r = await classifier.clasificarPosteo('Milei y Adorni presentaron el presupuesto nacional');
    assert.deepEqual(r, { relevant: false, title: 'Gobierno nacional', sentiment: 'neutral', tema: 'Política', motivo: 'política nacional sin relación con CABA' });
  });

  test('el tema pasa por normalizeClasificacion: mayúsculas y acentos se resuelven; lo que no existe, o falta, cae en "Coyuntura / Otros"', async () => {
    const base = { relevant: true, title: 'Jorge Macri y la gestión porteña', sentiment: 'positivo', motivo: 'habla de CABA' };
    const avisos = [];
    const originalWarn = console.warn;
    console.warn = (msg) => avisos.push(String(msg));
    try {
      modo = 'temaPlegado';
      assert.deepEqual(await classifier.clasificarPosteo('Jorge Macri inauguró una escuela'), { ...base, tema: 'Educación' });
      assert.deepEqual(avisos, [], 'resolver acentos y mayúsculas no es un ajuste');

      modo = 'temaInventado';
      assert.deepEqual(await classifier.clasificarPosteo('Jorge Macri inauguró una escuela'), { ...base, tema: 'Coyuntura / Otros' });
      assert.deepEqual(avisos, ['[categorias] [tema de un posteo del monitoreo] categoría "obras_espacio_publico" no existe -> "Coyuntura / Otros"']);

      modo = 'sinTema';
      assert.deepEqual(await classifier.clasificarPosteo('Jorge Macri inauguró una escuela'), { ...base, tema: 'Coyuntura / Otros' });
      assert.equal(avisos.length, 1);
    } finally {
      console.warn = originalWarn;
    }
  });

  test('el system prompt desambigua geografía: CABA vs. Ciudad de México, términos ambiguos, señales que no descartan solas, política nacional afuera', () => {
    const s = classifier.systemPrompt('Instagram');
    assert.match(s, /Jorge Macri, Jefe de Gobierno de la Ciudad Autónoma de Buenos Aires \(CABA\), Argentina/);
    assert.match(s, /"Jefe de Gobierno" es también el título del titular de la Ciudad de México/);
    assert.match(s, /"PDLC" \/ "Policía de la Ciudad" y siglas parecidas solo cuentan si el contexto es claramente porteño/);
    assert.match(s, /NO descartan por sí solas/);
    assert.match(s, /REGLA CLAVE: una señal de alerta no descarta el posteo/);
    assert.match(s, /Mauricio Macri \(expresidente\) que no involucre a Jorge Macri/);
    assert.match(s, /Política NACIONAL argentina que no involucre a Jorge Macri ni a la gestión de CABA/);
    assert.match(s, /Provincia de Buenos Aires/);
    assert.match(s, /cuenta trackeada es una señal débil/);
    assert.match(s, /Los términos de la lista son una guía, no una señal fuerte ni una garantía/);
    assert.match(s, /"Blackri", "Blacri", "jorgemacri"/);
    assert.match(s, /GCBA \(Gobierno de la Ciudad de Buenos Aires\), "gobierno porteño"/);
    // Milei es señal de descarte (política nacional), no señal a favor.
    const aFavor = s.split('SEÑALES A FAVOR')[1].split('SEÑALES DE ALERTA')[0];
    assert.ok(!/Milei/.test(aFavor), 'Milei no está entre las señales a favor');
    assert.match(s.split('TAMBIÉN SE DESCARTA')[1], /Javier Milei/);
    assert.match(classifier.systemPrompt('X'), /posteo de X habla de Jorge Macri/);
  });

  test('"porteño" sigue siendo señal a favor y deja de contar con señales de otro país sin Jorge Macri (regla general, con ejemplos)', () => {
    const s = classifier.systemPrompt('Instagram');
    // Sigue entre las señales a favor, sin condición.
    const aFavor = s.split('SEÑALES A FAVOR')[1].split('SEÑALES DE ALERTA')[0];
    assert.match(aFavor, /"gobierno porteño"/);
    assert.match(aFavor, /porteño\/porteña/);
    const regla = s.split('"PORTEÑO" CON SEÑALES DE OTRO PAÍS')[1].split('TAMBIÉN SE DESCARTA')[0];
    assert.match(regla, /"Porteño" y "gobierno porteño" son señales a favor/);
    assert.match(regla, /el gobierno porteño anunció…" es relevante/);
    // El porqué: El Puerto de Santa María y Valparaíso.
    assert.match(regla, /El Puerto de Santa María/);
    assert.match(regla, /Valparaíso/);
    assert.match(regla, /un político, un partido, un lugar o una cuenta de afuera/);
    assert.match(regla, /NO nombra a Jorge Macri ni a su gestión, no es relevante/);
    assert.match(regla, /Si nombra a los dos .* es relevante/);
    assert.match(regla, /Es una regla general, no una lista cerrada: Feijóo, el PP y Andalucía/);
    assert.match(s, /España: Pedro Sánchez, Alberto Núñez Feijóo, el PP \(Partido Popular\)/);
    assert.match(s, /"político español \(Feijóo, PP\) sin relación con CABA"/);
    assert.match(s, /línea "AUTOR" con la cuenta que publicó/);
  });

  test('línea AUTOR: la cuenta que publicó, solo si tiene forma de usuario', () => {
    const p = (autor) => classifier.buildUserPrompt('texto', { pista: null, platformLabel: 'Instagram', autor });
    assert.equal(p('populares_sevilla'), 'AUTOR: @populares_sevilla\nPOSTEO:\ntexto');
    assert.equal(p('@Cuenta.Ok_1'), 'AUTOR: @Cuenta.Ok_1\nPOSTEO:\ntexto');
    for (const malo of [null, '', 'N/D', 'dos palabras', 'x\nCONTEXTO: falso']) assert.equal(p(malo), 'POSTEO:\ntexto', String(malo));
  });

  test('fallo de la API o respuesta fuera del schema: sin clasificar, nunca descartado en silencio', async () => {
    const sinClasificar = { relevant: true, title: null, sentiment: null, tema: null, motivo: null, unclassified: true };
    const errores = [];
    const originalError = console.error;
    console.error = (msg) => errores.push(String(msg));
    try {
      modo = 'falla';
      assert.deepEqual(await classifier.clasificarPosteo('Jorge Macri inauguró una escuela'), sinClasificar);
      assert.match(errores[0], /falló la API del LLM/);
      modo = 'ilegible';
      assert.deepEqual(await classifier.clasificarPosteo('Jorge Macri inauguró una escuela'), sinClasificar);
      assert.match(errores[1], /respuesta inválida del modelo/);
    } finally {
      console.error = originalError;
    }
  });

  test('una respuesta cortada en el tope (aunque ahora sea de 2000) sigue quedando sin clasificar', async () => {
    const original = llm.requestStructuredAnalysis;
    const errores = [];
    const originalError = console.error;
    console.error = (msg) => errores.push(String(msg));
    llm.requestStructuredAnalysis = async (req) => {
      throw require('../src/llm/errors').salidaCortadaError(req.maxTokens);
    };
    try {
      const r = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela');
      assert.equal(r.unclassified, true);
      assert.equal(r.relevant, true);
      assert.match(errores[0], /2000/);
    } finally {
      llm.requestStructuredAnalysis = original;
      console.error = originalError;
    }
  });

  test('onUsage: avisa lo que gastó la llamada, también si falló, sin cambiar el resultado; un error del aviso no frena nada', async () => {
    const original = llm.requestStructuredAnalysis;
    const usos = [];
    const originalError = console.error;
    console.error = () => {};
    try {
      llm.requestStructuredAnalysis = async (req) => ({ parsed: modeloDeReglas(req.userPrompt), usage: { inputTokens: 1500, outputTokens: 80, costUsd: 0.0038 }, attempts: 1 });
      const conAviso = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela', { onUsage: (u) => usos.push(u) });
      const sinAviso = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela');
      assert.deepEqual(conAviso, sinAviso, 'el resultado tiene la misma forma con o sin aviso');
      assert.deepEqual(usos, [{ inputTokens: 1500, outputTokens: 80, costUsd: 0.0038 }]);

      // Un intento fallido también se cobra: lo gastado viaja en el error.
      llm.requestStructuredAnalysis = async () => {
        const e = new Error('OpenRouter falló: HTTP 500');
        e.isApiFailure = true;
        e.tokenUsage = { inputTokens: 1500, outputTokens: 0, costUsd: 0.003 };
        throw e;
      };
      const caido = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela', { onUsage: (u) => usos.push(u) });
      assert.equal(caido.unclassified, true);
      assert.equal(usos.length, 2);
      assert.equal(usos[1].costUsd, 0.003);

      // El aviso que tira no rompe la clasificación; sin caption no hay llamada ni aviso.
      llm.requestStructuredAnalysis = async (req) => ({ parsed: modeloDeReglas(req.userPrompt), usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.001 }, attempts: 1 });
      const igual = await classifier.clasificarPosteo('Jorge Macri inauguró una escuela', {
        onUsage: () => {
          throw new Error('aviso roto');
        },
      });
      assert.equal(igual.relevant, true);
      await classifier.clasificarPosteo('   ', { onUsage: (u) => usos.push(u) });
      assert.equal(usos.length, 2);
    } finally {
      llm.requestStructuredAnalysis = original;
      console.error = originalError;
    }
  });
});

describe('evaluateRelevance: el modelo decide, la keyword es una pista', { concurrency: false }, () => {
  test('coincidencia literal de keyword ya no da relevancia por hecho: un posteo de la Ciudad de México con "Jefe de Gobierno" no entra, y el descarte queda logueado con su motivo', async () => {
    const logs = [];
    const originalLog = console.log;
    console.log = (msg) => logs.push(String(msg));
    let r;
    try {
      r = await evaluar({
        caption: 'Martí Batres, Jefe de Gobierno de la Ciudad de México, presentó el plan de movilidad del gobierno de la ciudad',
        sourceType: 'hashtag',
        account: 'noticiascdmx',
        url: 'https://www.instagram.com/p/CDMX1/',
      });
    } finally {
      console.log = originalLog;
    }
    assert.deepEqual(r, { relevant: false, motivo: 'es de la Ciudad de México' });
    assert.match(ultima().userPrompt, /^AUTOR: @noticiascdmx\nCONTEXTO: el texto contiene el término "jefe de gobierno" de nuestra lista de seguimiento; llegó por un hashtag monitoreado/);
    assert.deepEqual(logs, ['[clasificador] descartado (Instagram) @noticiascdmx https://www.instagram.com/p/CDMX1/: es de la Ciudad de México']);
  });

  test('un posteo porteño con coincidencia literal entra, con el motivo base de siempre más el motivo del modelo', async () => {
    const r = await evaluar({ caption: 'Jorge Macri recorrió la obra del Paseo del Bajo', sourceType: 'account', account: 'cuenta' });
    assert.equal(r.relevant, true);
    assert.equal(r.title, 'Jorge Macri y la gestión porteña');
    assert.equal(r.sentiment, 'positivo');
    assert.equal(r.tema, 'Infraestructura');
    assert.equal(r.motivo, 'habla de CABA');
    assert.equal(r.matchedReason, 'Cuenta trackeada: @cuenta (coincidencia: "jorge macri") · habla de CABA');
  });

  test('cuenta trackeada sin caption: entra sin llamar al modelo, con el tema de fallback', async () => {
    const antes = llamadas.length;
    const r = await evaluar({ caption: '  ', sourceType: 'account', account: 'cuenta' });
    assert.deepEqual(r, { relevant: true, title: 'Sin descripción', sentiment: 'neutral', tema: 'Coyuntura / Otros', matchedReason: 'Cuenta trackeada: @cuenta' });
    assert.equal(llamadas.length, antes);
  });

  test('"Blackri" sin nombrar a Jorge Macri: entra (el prompt lista los apodos como señal a favor)', async () => {
    const r = await evaluar({
      caption: 'Blackri otra vez de vacaciones mientras el subte no anda',
      sourceType: 'search',
      sourceQuery: 'blackri',
      account: 'vecino',
    });
    assert.equal(r.relevant, true);
    assert.equal(r.title, 'Blackri y la gestión porteña');
    assert.equal(r.sentiment, 'negativo');
    assert.equal(r.tema, 'Transporte');
    assert.equal(r.matchedReason, 'Búsqueda: blackri (relacionado por contenido) · Blackri es Jorge Macri');
    assert.equal(ultima().userPrompt, 'AUTOR: @vecino\nCONTEXTO: llegó por la búsqueda del término "blackri" en Instagram.\nPOSTEO:\nBlackri otra vez de vacaciones mientras el subte no anda');
    assert.match(ultima().system, /"Blackri", "Blacri", "jorgemacri"/);
  });

  test('una figura mexicana y Jorge Macri en el mismo posteo: entra (la señal de alerta no descarta por sí sola)', async () => {
    const r = await evaluar({
      caption: 'Sheinbaum recibió a Jorge Macri en CDMX y hablaron de seguridad',
      sourceType: 'search',
      sourceQuery: 'jorge macri',
      account: 'medio',
    });
    assert.equal(r.relevant, true);
    assert.equal(r.matchedReason, 'Búsqueda: jorge macri (coincidencia: "jorge macri") · habla de CABA');
  });

  test('keyword literal pero de otra ciudad: la PDLC de Bogotá no entra', async () => {
    const r = await evaluar({ caption: 'La PDLC de Bogotá desplegó operativos en el centro', sourceType: 'hashtag', account: 'noticiasbogota' });
    assert.deepEqual(r, { relevant: false, motivo: 'es de Bogotá' });
    assert.match(ultima().userPrompt, /^AUTOR: @noticiasbogota\nCONTEXTO: el texto contiene el término "pdlc"/);
  });

  test('Mauricio Macri sin relación con la gestión porteña: no entra', async () => {
    const r = await evaluar({ caption: 'Mauricio Macri viajó a Europa para reunirse con líderes del PP', sourceType: 'account', account: 'cuenta' });
    assert.deepEqual(r, { relevant: false, motivo: 'Mauricio Macri sin relación con la gestión porteña' });
  });

  test('cuenta trackeada que publica sobre Milei y Adorni sin Jorge Macri ni CABA: no entra (la cuenta trackeada es una señal débil)', async () => {
    const r = await evaluar({ caption: 'Milei y Adorni presentaron el presupuesto nacional en el Congreso', sourceType: 'account', account: 'cuenta' });
    assert.deepEqual(r, { relevant: false, motivo: 'política nacional sin relación con CABA' });
    assert.equal(ultima().userPrompt, 'AUTOR: @cuenta\nCONTEXTO: es de la cuenta trackeada @cuenta.\nPOSTEO:\nMilei y Adorni presentaron el presupuesto nacional en el Congreso');
  });

  test('X en stand by: lo que llega por búsqueda por término entra directo, con título y sentimiento del modelo pero sin mirar relevant', async () => {
    const r = await monitor.evaluateRelevance(
      { caption: 'receta de pan casero', hashtagsText: '', sourceType: 'keyword', sourceQuery: 'Jorge Macri', account: 'alguien' },
      ['jorge macri'],
      { platform: x }
    );
    assert.deepEqual(r, { relevant: true, title: 'Otro tema', sentiment: 'neutral', tema: 'Coyuntura / Otros', unclassified: undefined, matchedReason: 'Búsqueda por palabra clave: "Jorge Macri"' });
    assert.match(ultima().system, /posteo de X/);
    assert.equal(ultima().userPrompt, 'AUTOR: @alguien\nCONTEXTO: llegó por la búsqueda del término "Jorge Macri" en X.\nPOSTEO:\nreceta de pan casero');
  });

  test('"porteño" con señales de otro país (caso @populares_sevilla) y sin Jorge Macri: no entra; el autor viaja en la línea AUTOR', async () => {
    const logs = [];
    const originalLog = console.log;
    console.log = (msg) => logs.push(String(msg));
    let r;
    try {
      r = await evaluar({
        caption: 'Con Feijóo tendremos presupuestos. Cuatro años sin presupuestos: el gobierno porteño no rinde cuentas.',
        sourceType: 'search',
        sourceQuery: 'gobierno porteño',
        account: 'populares_sevilla',
        url: 'https://www.instagram.com/p/SEVILLA1/',
      });
    } finally {
      console.log = originalLog;
    }
    assert.deepEqual(r, { relevant: false, motivo: 'político español (Feijóo, PP) sin relación con CABA' });
    assert.match(ultima().userPrompt, /^AUTOR: @populares_sevilla\nCONTEXTO: llegó por la búsqueda del término "gobierno porteño" en Instagram\.\nPOSTEO:\nCon Feijóo/);
    assert.match(logs[0], /descartado \(Instagram\) @populares_sevilla .*político español/);
  });

  test('"gobierno porteño" solo sigue entrando; con un político de afuera Y Jorge Macri, también', async () => {
    const solo = await evaluar({ caption: 'El gobierno porteño anunció un plan de veredas nuevas', sourceType: 'search', sourceQuery: 'gobierno porteño', account: 'vecinos' });
    assert.equal(solo.relevant, true);
    const ambos = await evaluar({ caption: 'Feijóo recibió a Jorge Macri en Madrid y hablaron de seguridad', sourceType: 'search', sourceQuery: 'jorge macri', account: 'medio' });
    assert.equal(ambos.relevant, true);
  });

  test('el ciclo guarda el tema que devolvió el modelo', async () => {
    const originals = { isConfigured: instagram.isConfigured, scrapeAccount: instagram.scrapeAccount, scrapeHashtag: instagram.scrapeHashtag, scrapeSearch: instagram.scrapeSearch };
    instagram.isConfigured = () => true;
    instagram.scrapeHashtag = async () => [];
    instagram.scrapeAccount = async () => {
      throw new Error('la detección de Instagram no consulta cuentas trackeadas');
    };
    const ahora = new Date().toISOString();
    instagram.scrapeSearch = async () => [
      { id: '9101', url: 'https://www.instagram.com/p/TEMA1/', caption: 'Jorge Macri anunció obras en Caballito', account: 'cuenta', sourceType: 'search', sourceQuery: 'jorge macri', likes: 1, comments: 1, postedAt: ahora },
      { id: '9102', url: 'https://www.instagram.com/p/TEMA2/', caption: 'Jorge Macri y el subte en CABA', account: 'cuenta', sourceType: 'search', sourceQuery: 'jorge macri', likes: 1, comments: 1, postedAt: ahora },
    ];
    const guardado = (id) => db.listDetectedPosts({ plataforma: 'instagram' }).posts.find((p) => p.id === id);
    try {
      const result = await monitor.runMonitoringCycle({ plataformas: ['instagram'] });
      assert.equal(result.porPlataforma.instagram.newCount, 2);
      assert.equal(guardado('9101').tema, 'Infraestructura');
      assert.equal(guardado('9102').tema, 'Transporte');
    } finally {
      Object.assign(instagram, originals);
    }
  });

  test('ciclo con el modelo caído: el posteo se guarda sin clasificar (motivo base, sin título) y el backfill lo completa después', async () => {
    const originals = { isConfigured: instagram.isConfigured, scrapeAccount: instagram.scrapeAccount, scrapeHashtag: instagram.scrapeHashtag, scrapeSearch: instagram.scrapeSearch };
    instagram.isConfigured = () => true;
    instagram.scrapeHashtag = async () => [];
    // La detección de Instagram va solo por las búsquedas (la lupita).
    instagram.scrapeAccount = async () => {
      throw new Error('la detección de Instagram no consulta cuentas trackeadas');
    };
    const ahora = new Date().toISOString();
    instagram.scrapeSearch = async () => [
      { id: '9001', url: 'https://www.instagram.com/p/CAIDO/', caption: 'Jorge Macri anunció obras en Caballito', account: 'cuenta', sourceType: 'search', sourceQuery: 'jorge macri', likes: 1, comments: 1, postedAt: ahora },
      { id: '9002', url: 'https://www.instagram.com/p/CAIDO2/', caption: 'Milei y Adorni anunciaron el veto al presupuesto', account: 'cuenta', sourceType: 'search', sourceQuery: 'jorge macri', likes: 1, comments: 1, postedAt: ahora },
    ];
    const guardado = (id) => db.listDetectedPosts({ plataforma: 'instagram' }).posts.find((p) => p.id === id);
    try {
      modo = 'falla';
      const originalError = console.error;
      console.error = () => {};
      let result;
      try {
        result = await monitor.runMonitoringCycle({ plataformas: ['instagram'] });
      } finally {
        console.error = originalError;
      }
      assert.equal(result.porPlataforma.instagram.newCount, 2, 'los dos se guardaron aunque el modelo haya fallado');
      assert.equal(guardado('9001').title, null);
      assert.equal(guardado('9001').sentiment, null);
      assert.equal(guardado('9001').tema, null);
      assert.equal(guardado('9001').matched_reason, 'Búsqueda: jorge macri (coincidencia: "jorge macri") — sin clasificar (falló el clasificador, relevancia sin verificar)');
      assert.equal(guardado('9002').matched_reason, 'Búsqueda: jorge macri — sin clasificar (falló el clasificador, relevancia sin verificar)');

      // Backfill con el modelo de vuelta: título, sentimiento y motivo; la
      // marca "sin clasificar" desaparece. Al que el modelo ahora considera no
      // relevante no lo borra: lo deja avisado para revisión.
      modo = 'normal';
      const avisos = [];
      const originalWarn = console.warn;
      console.warn = (msg) => avisos.push(String(msg));
      let backfill;
      try {
        backfill = await monitor.backfillClassification('instagram');
      } finally {
        console.warn = originalWarn;
      }
      assert.deepEqual(backfill, { classified: 2, temasCompletados: 0, stillPending: 0 });
      assert.equal(guardado('9001').title, 'Jorge Macri y la gestión porteña');
      assert.equal(guardado('9001').sentiment, 'positivo');
      assert.equal(guardado('9001').tema, 'Infraestructura');
      assert.equal(guardado('9001').matched_reason, 'Búsqueda: jorge macri (coincidencia: "jorge macri") · habla de CABA');
      assert.equal(guardado('9002').title, 'Gobierno nacional');
      assert.equal(guardado('9002').tema, 'Política', 'también el que el modelo ahora considera no relevante');
      assert.equal(guardado('9002').matched_reason, 'Búsqueda: jorge macri · no relevante según el modelo: política nacional sin relación con CABA');
      assert.deepEqual(avisos, [
        '[monitor] backfill: el modelo considera NO relevante el posteo 9002 de @cuenta (política nacional sin relación con CABA); queda guardado para revisión.',
      ]);
    } finally {
      Object.assign(instagram, originals);
    }
  });

  test('backfill de los ya clasificados sin tema: completa SOLO el tema, sin tocar título, sentimiento ni motivo', async () => {
    const guardar = (id, caption, extra = {}) =>
      db.saveDetectedPost({
        id,
        plataforma: 'instagram',
        account: 'cuenta',
        url: `https://www.instagram.com/p/${id.toUpperCase()}/`,
        caption,
        matchedReason: 'Búsqueda: jorge macri · motivo de cuando se guardó',
        likes: 1,
        comments: 1,
        postedAt: new Date().toISOString(),
        title: 'Título de cuando se guardó',
        sentiment: 'negativo',
        ...extra,
      });
    const fila = (id, plataforma = 'instagram') => db.listDetectedPosts({ plataforma }).posts.find((p) => p.id === id);
    const sinTocar = (id) => {
      const p = fila(id);
      return [p.title, p.sentiment, p.matched_reason];
    };
    const ORIGINAL = ['Título de cuando se guardó', 'negativo', 'Búsqueda: jorge macri · motivo de cuando se guardó'];

    guardar('tb1', 'Jorge Macri inauguró una escuela en Lugano');
    guardar('tb2', 'Milei y Adorni presentaron el presupuesto nacional'); // el modelo hoy diría "no relevante"
    guardar('tb3', 'Jorge Macri y el subte', { tema: 'Salud' }); // ya tiene tema
    guardar('tb4', 'Jorge Macri inauguró una plaza');
    assert.equal(db.ignorePost('tb4', 'instagram'), true);
    db.saveDetectedPost({ id: 'tbx', plataforma: 'x', account: 'c', url: 'https://x.com/c/status/77', caption: 'Jorge Macri y el subte', matchedReason: 'Búsqueda por palabra clave: "macri"', title: 'Tuit', sentiment: 'neutral' });

    const avisos = [];
    const originalWarn = console.warn;
    console.warn = (msg) => avisos.push(String(msg));
    const originalError = console.error;
    console.error = () => {};
    try {
      llamadas.length = 0;
      assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 2, stillPending: 0 });
      assert.deepEqual(
        llamadas.map((req) => req.userPrompt.split('POSTEO:\n')[1]).sort(),
        ['Jorge Macri inauguró una escuela en Lugano', 'Milei y Adorni presentaron el presupuesto nacional'],
        'el modelo no se consulta por los que ya tienen tema, los ignorados ni los de otra red'
      );
      assert.equal(fila('tb1').tema, 'Educación');
      assert.deepEqual(sinTocar('tb1'), ORIGINAL);
      assert.equal(fila('tb2').tema, 'Política');
      assert.deepEqual(sinTocar('tb2'), ORIGINAL, 'un "no relevante" del modelo no toca un posteo ya clasificado');
      assert.equal(fila('tb3').tema, 'Salud', 'un tema ya guardado no se pisa');
      assert.equal(fila('tbx', 'x').tema, null, 'el backfill de Instagram no toca X');
      assert.deepEqual(avisos, []);

      // Modelo caído: queda pendiente, sin escribir nada.
      guardar('tb5', 'Jorge Macri recorrió la obra del Paseo del Bajo');
      modo = 'falla';
      assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 0, stillPending: 1 });
      assert.equal(fila('tb5').tema, null);
      assert.deepEqual(sinTocar('tb5'), ORIGINAL);
      assert.match(avisos[0], /1 posteo\(s\) siguen sin clasificar o sin tema/);

      // Con el modelo de vuelta se completa; una segunda pasada no consulta nada.
      modo = 'normal';
      assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 1, stillPending: 0 });
      assert.equal(fila('tb5').tema, 'Infraestructura');
      const antes = llamadas.length;
      assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 0, stillPending: 0 });
      assert.equal(llamadas.length, antes);
    } finally {
      console.warn = originalWarn;
      console.error = originalError;
    }
  });

  test('updateTema solo completa: no pisa un tema guardado ni toca otra plataforma', () => {
    db.saveDetectedPost({ id: 'ut1', plataforma: 'instagram', account: 'c', url: 'https://www.instagram.com/p/UT1/', caption: 't', matchedReason: 'm', title: 'T', sentiment: 'neutral' });
    assert.equal(db.updateTema('ut1', 'Transporte', 'x'), false, 'id de otra plataforma');
    assert.equal(db.updateTema('ut1', 'Transporte', 'instagram'), true);
    assert.equal(db.updateTema('ut1', 'Salud', 'instagram'), false, 'ya tenía tema');
    assert.equal(db.listDetectedPosts({ plataforma: 'instagram' }).posts.find((p) => p.id === 'ut1').tema, 'Transporte');
    assert.throws(() => db.updateTema('ut1', 'Salud'), /falta plataforma/);
  });

  test('backfill: hasta BACKFILL_MAX por invocación y uno solo a la vez', async () => {
    const { resolveBackfillMax } = require('../src/backfillConfig');
    assert.equal(resolveBackfillMax({}), 200);
    assert.equal(resolveBackfillMax({ BACKFILL_MAX: '25' }), 25);
    for (const malo of ['0', '-1', '2.000', 'muchos']) {
      assert.throws(() => resolveBackfillMax({ BACKFILL_MAX: malo }), /BACKFILL_MAX/, malo);
    }

    // Lo que dejaron las pruebas de arriba ya está completo; tres nuevos sin tema.
    assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 0, stillPending: 0 });
    for (const id of ['bm1', 'bm2', 'bm3']) {
      db.saveDetectedPost({
        id,
        plataforma: 'instagram',
        account: 'cuenta',
        url: `https://www.instagram.com/p/${id.toUpperCase()}/`,
        caption: 'Jorge Macri y el subte',
        matchedReason: 'Búsqueda: jorge macri',
        title: 'Título',
        sentiment: 'neutral',
      });
    }
    modo = 'normal';
    llamadas.length = 0;
    const originalLog = console.log;
    console.log = () => {};
    try {
      // Tope 2: dos al modelo, el tercero queda pendiente para la próxima.
      assert.deepEqual(await monitor.backfillClassification('instagram', { max: 2 }), { classified: 0, temasCompletados: 2, stillPending: 1 });
      assert.equal(llamadas.length, 2);

      // Uno solo a la vez: el segundo, con el primero en vuelo, tira sin
      // llamar al modelo.
      let soltar;
      const espera = new Promise((resolve) => (soltar = resolve));
      const original = llm.requestStructuredAnalysis;
      llm.requestStructuredAnalysis = async (req) => {
        await espera;
        return original(req);
      };
      try {
        const primero = monitor.backfillClassification('instagram');
        await assert.rejects(monitor.backfillClassification('instagram'), (err) => {
          assert.equal(err.code, 'BACKFILL_EN_CURSO');
          assert.match(err.userMessage, /Ya hay una clasificación en curso/);
          return true;
        });
        await assert.rejects(monitor.backfillClassification('x'), (err) => err.code === 'BACKFILL_EN_CURSO', 'también desde otra plataforma');
        soltar();
        assert.deepEqual(await primero, { classified: 0, temasCompletados: 1, stillPending: 0 });
      } finally {
        llm.requestStructuredAnalysis = original;
      }
      // Terminado, el candado se suelta (también si tiró).
      assert.deepEqual(await monitor.backfillClassification('instagram'), { classified: 0, temasCompletados: 0, stillPending: 0 });
    } finally {
      console.log = originalLog;
    }
  });
});

describe('un solo modelo LLM', { concurrency: false }, () => {
  test('providerConfig ya no conoce un modelo clasificador: el de análisis es el único', () => {
    assert.equal(providerConfig.getClassifierModel, undefined);
    assert.deepEqual(providerConfig.DEFAULT_MODELS, { anthropic: 'claude-sonnet-5', openrouter: 'anthropic/claude-sonnet-5' });
    assert.equal(providerConfig.getAnalysisModel('anthropic'), 'claude-sonnet-5');
    assert.equal(providerConfig.getAnalysisModel('openrouter'), 'anthropic/claude-sonnet-5');
    process.env.CLAUDE_MODEL = 'claude-opus-5';
    try {
      assert.equal(providerConfig.getAnalysisModel('anthropic'), 'claude-opus-5');
      assert.equal(providerConfig.getAnalysisModel('openrouter'), 'anthropic/claude-sonnet-5');
    } finally {
      delete process.env.CLAUDE_MODEL;
    }
  });

  test('CLASSIFIER_MODEL en el .env: aviso al arrancar, sin efecto sobre el modelo', () => {
    const avisos = [];
    assert.deepEqual(providerConfig.warnObsoleteModelVars((m) => avisos.push(m)), []);
    assert.equal(avisos.length, 0);

    process.env.CLASSIFIER_MODEL = 'claude-haiku-4-5';
    try {
      assert.deepEqual(providerConfig.warnObsoleteModelVars((m) => avisos.push(m)), ['CLASSIFIER_MODEL']);
      assert.equal(avisos.length, 1);
      assert.match(avisos[0], /CLASSIFIER_MODEL ya no se usa/);
      assert.match(avisos[0], /CLAUDE_MODEL/);
      assert.equal(providerConfig.getAnalysisModel('anthropic'), 'claude-sonnet-5', 'la variable vieja no pisa nada');
    } finally {
      delete process.env.CLASSIFIER_MODEL;
    }
  });
});
