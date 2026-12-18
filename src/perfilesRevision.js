// ==========================================================================
// perfilesRevision.js
// --------------------------------------------------------------------------
// "Revisar perfiles" del análisis de publicación (diciembre 2026): con los
// datos de perfil de quienes comentaron en una franja de "Cuándo
// comentaron", decide si cada cuenta parece un bot o un troll. Puro, sin base ni red:
// lo usan la ruta (src/analysisRoutes.js) y sus tests.
//
// Son señales, no una prueba: la pantalla dice "posible bot" con el motivo
// y el link al perfil, y la persona mira. Una cuenta verificada nunca es
// "posible bot".
// ==========================================================================

/** Cuántas cuentas como mucho por revisión (y por pedido a la ruta). */
const MAX_CUENTAS_POR_REVISION = 200;
/** Cuántas cuentas por corrida de Apify (como el benchmark). */
const CUENTAS_POR_RUN = 10;
/** Lo revisado en estos días no se vuelve a pagar. */
const VIGENCIA_DIAS = 30;

// Desde el 18/12/2026 (decisión del dueño) se separan bots de trolls:
// - bot: nombre o descripción en otro alfabeto, comentarios genéricos o que
//   no tienen que ver con el posteo, sigue a muchos y lo siguen pocos, y las
//   señales de siempre (0 publicaciones, pocos seguidores, usuario con
//   muchos números, sin nombre ni descripción, sin foto);
// - troll: escribe en castellano y con tono negativo (lo leyó el modelo que
//   ya clasifica los comentarios: no se gasta nada más) y además el perfil
//   da señales: pocas publicaciones, sin foto, pocos seguidores (o pocos
//   para los que sigue) o comenta en varias publicaciones analizadas. Alguien que solo critica fuerte NO es
//   un troll: hacen falta al menos dos de esas señales.
// "posible" y "cuenta" son el grado. El veredicto se calcula AL LEER con los
// datos del perfil guardados y los comentarios de ese análisis: cambiar una
// regla vale para todo lo ya revisado sin volver a pagar.
const VEREDICTOS = Object.freeze(['cuenta_bot', 'posible_bot', 'cuenta_troll', 'posible_troll', 'normal', 'no_existe']);

const SEGUIDORES_POCOS = 10;
const SIGUE_A_MUCHOS = 500;
const TROLL_POSTEOS_POCOS = 10;
const TROLL_SEGUIDORES_POCOS = 50;
const TROLL_PUBLICACIONES = 3;
// Sigue al menos a 100 y lo siguen menos de un tercio de esos.
const TROLL_SIGUE_MIN = 100;
const TROLL_PROPORCION = 3;

// Letras de otros alfabetos: cirílico, griego, hebreo, árabe, devanagari,
// tailandés, japonés, chino y coreano.
const OTRO_ALFABETO = /[\u0370-\u03FF\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/;
// Lo que suele escribir un bot en cualquier publicación.
const GENERICO = /^(nice|wow|cool|great|amazing|awesome|beautiful|lovely|love it|so cute|top|perfect|super|good|wonderful|fantastic|follow me|check my|dm me|great post|nice post)\b/i;

/** Usuario en minúsculas, sin @; null si no tiene forma de usuario de Instagram. */
function normalizarUsuario(u) {
  const s = String(u || '').trim().replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(s) ? s : null;
}

/** ¿El nombre de usuario tiene muchos números? (5 o más seguidos, o la mitad o más de dígitos con 4 o más). */
function usuarioConMuchosNumeros(usuario) {
  const u = String(usuario || '');
  if (/\d{5,}/.test(u)) return true;
  const digitos = (u.match(/\d/g) || []).length;
  return digitos >= 4 && digitos / u.length >= 0.5;
}

function numero(x) {
  return x !== null && x !== undefined && Number.isFinite(Number(x)) ? Number(x) : null;
}

/** El texto sin emojis, menciones, links ni signos: lo que queda de palabras. */
function palabras(texto) {
  return String(texto || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/@[\w.]+/g, ' ')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** ¿Un comentario es genérico o no tiene que ver con el posteo? */
function comentarioGenerico(c) {
  if (c.tono === 'ruido') return true;
  const p = palabras(c.texto);
  if (p.length < 4 || GENERICO.test(p)) return true;
  return c.sobrePosteo === false && (c.temaId === null || c.temaId === undefined);
}

/** ¿Escrito en castellano? Letras latinas y alguna palabra común del castellano. */
function enCastellano(texto) {
  const p = palabras(texto).toLowerCase();
  if (!p || OTRO_ALFABETO.test(p)) return false;
  return /\b(que|de|la|el|los|las|no|y|en|un|una|es|se|por|con|para|lo|te|sos|vos|qué|más|nada|todo|esto|eso|ya|pero|como)\b/.test(p);
}

/**
 * El veredicto de una cuenta, con sus motivos en texto para una persona.
 * @param {string} usuario
 * @param {object|null} p lo que devuelve fetchProfileFacts para esa cuenta (guardado en `datos`)
 * @param {{ comentarios?: Array<{ texto, tono, sobrePosteo, temaId }>, publicaciones?: number }} [ctx]
 *   comentarios: los suyos en este análisis; publicaciones: en cuántas publicaciones analizadas comentó.
 * @returns {{ veredicto: string, senales: string[] }}
 */
function evaluarPerfil(usuario, p, ctx = {}) {
  if (!p || p.existe === false) {
    return { veredicto: 'no_existe', senales: ['la cuenta no existe o no se pudo leer (borrada, suspendida o cambió de nombre)'] };
  }
  if (p.verificada) return { veredicto: 'normal', senales: [] };
  const comentarios = Array.isArray(ctx.comentarios) ? ctx.comentarios : [];
  const seguidores = numero(p.seguidores);
  const seguidos = numero(p.seguidos);
  const posteos = numero(p.posteos);
  const sinFoto = p.conFoto === false;

  // Bot
  const bot = [];
  const textos = comentarios.map((c) => c.texto || '');
  if (OTRO_ALFABETO.test(`${p.nombre || ''} ${p.bio || ''}`)) bot.push('nombre o descripción en otro alfabeto');
  else if (textos.some((t) => OTRO_ALFABETO.test(t))) bot.push('comenta en otro alfabeto');
  if (comentarios.length && comentarios.every(comentarioGenerico)) {
    bot.push(comentarios.length === 1 ? 'comentario genérico o que no tiene que ver con el posteo' : 'comentarios genéricos o que no tienen que ver con el posteo');
  }
  if (seguidos !== null && seguidos >= SIGUE_A_MUCHOS && seguidores !== null && seguidores * 10 < seguidos) bot.push(`sigue a ${seguidos} y lo siguen ${seguidores}`);
  if (posteos === 0) bot.push('0 publicaciones');
  if (seguidores !== null && seguidores < SEGUIDORES_POCOS) bot.push(`${seguidores} ${seguidores === 1 ? 'seguidor' : 'seguidores'}`);
  if (usuarioConMuchosNumeros(usuario)) bot.push('usuario con muchos números');
  if (!p.nombre && !p.bio) bot.push('sin nombre ni descripción');
  if (sinFoto) bot.push('sin foto de perfil');

  // Troll: primero cómo escribe; después, el perfil.
  const troll = [];
  const propios = comentarios.filter((c) => !comentarioGenerico(c));
  const negativos = propios.filter((c) => c.tono === 'negativo');
  const agresivo = propios.length > 0 && propios.every((c) => enCastellano(c.texto) || c.tono === 'negativo') && negativos.length > 0 && negativos.length * 2 >= propios.length && negativos.some((c) => enCastellano(c.texto));
  if (agresivo) {
    if (posteos !== null && posteos < TROLL_POSTEOS_POCOS) troll.push(posteos === 0 ? '0 publicaciones' : `${posteos} ${posteos === 1 ? 'publicación' : 'publicaciones'}`);
    if (sinFoto) troll.push('sin foto de perfil');
    if (seguidores !== null && seguidores < TROLL_SEGUIDORES_POCOS) troll.push(`${seguidores} ${seguidores === 1 ? 'seguidor' : 'seguidores'}`);
    // Pocos seguidores para los que sigue (aunque no sean "pocos" en sí).
    else if (seguidos !== null && seguidores !== null && seguidos >= TROLL_SIGUE_MIN && seguidores * TROLL_PROPORCION < seguidos) {
      troll.push(`sigue a ${seguidos} y lo siguen ${seguidores}`);
    }
    const pubs = numero(ctx.publicaciones);
    if (pubs !== null && pubs >= TROLL_PUBLICACIONES) troll.push(`comentó en ${pubs} publicaciones analizadas`);
  }
  const tonoTroll = negativos.length === 1 ? 'comentario negativo en castellano' : 'comentarios negativos en castellano';

  const nivelBot = bot.length >= 3 ? 2 : bot.length === 2 ? 1 : 0;
  const nivelTroll = troll.length >= 3 ? 2 : troll.length === 2 ? 1 : 0;
  if (nivelTroll && nivelTroll >= nivelBot) {
    return { veredicto: nivelTroll === 2 ? 'cuenta_troll' : 'posible_troll', senales: [tonoTroll, ...troll] };
  }
  if (nivelBot) return { veredicto: nivelBot === 2 ? 'cuenta_bot' : 'posible_bot', senales: bot };
  return { veredicto: 'normal', senales: [...new Set([...bot, ...troll])] };
}

/**
 * Las cuentas distintas de una franja: los comentarios del público (no los
 * de la cuenta que publicó) cuyos números trae el tramo.
 * @param {object} vista buildAnalysisView
 * @param {number} indice el tramo de vista.tiempo.cuando.tramos
 * @returns {null | { tramo: object, usuarios: string[] }} null si el tramo no existe.
 */
function usuariosDeFranja(vista, indice) {
  const cuando = vista && vista.tiempo && vista.tiempo.cuando;
  const tramos = cuando && Array.isArray(cuando.tramos) ? cuando.tramos : null;
  if (!tramos || !Number.isInteger(indice) || indice < 0 || indice >= tramos.length) return null;
  const tramo = tramos[indice];
  const ns = new Set(Array.isArray(tramo.ns) ? tramo.ns : []);
  const usuarios = [];
  const vistos = new Set();
  for (const c of vista.comentarios || []) {
    if (!ns.has(c.n) || c.deLaCuenta) continue;
    const u = normalizarUsuario(c.usuario);
    if (!u || vistos.has(u)) continue;
    vistos.add(u);
    usuarios.push(u);
  }
  return { tramo, usuarios };
}

/**
 * Lo revisado de una franja, para el renglón fijo de la pantalla: cuántas
 * cuentas distintas comentaron, cuántas se revisaron y cuántas de cada
 * veredicto.
 * @param {object} vista con vista.perfiles (usuario → { veredicto })
 * @returns {null | { cuentas: number, revisadas: number, veredictos: Record<string, number> }}
 */
function resumenFranja(vista, indice, perfiles = vista && vista.perfiles) {
  const deFranja = usuariosDeFranja(vista, indice);
  if (!deFranja) return null;
  const veredictos = Object.fromEntries(VEREDICTOS.map((v) => [v, 0]));
  let revisadas = 0;
  for (const u of deFranja.usuarios) {
    const p = perfiles && perfiles[u];
    if (!p) continue;
    revisadas += 1;
    if (p.veredicto in veredictos) veredictos[p.veredicto] += 1;
  }
  return { cuentas: deFranja.usuarios.length, revisadas, veredictos };
}

/** ¿Una revisión guardada sigue valiendo? */
function vigente(revisadoAt, ahora = Date.now()) {
  const t = Date.parse(revisadoAt);
  return Number.isFinite(t) && ahora - t < VIGENCIA_DIAS * 24 * 3600 * 1000;
}

/** Parte una lista en lotes. */
function enLotes(lista, tam = CUENTAS_POR_RUN) {
  const lotes = [];
  for (let i = 0; i < lista.length; i += tam) lotes.push(lista.slice(i, i + tam));
  return lotes;
}

module.exports = {
  MAX_CUENTAS_POR_REVISION,
  CUENTAS_POR_RUN,
  VIGENCIA_DIAS,
  VEREDICTOS,
  normalizarUsuario,
  usuarioConMuchosNumeros,
  evaluarPerfil,
  enCastellano,
  comentarioGenerico,
  usuariosDeFranja,
  resumenFranja,
  vigente,
  enLotes,
};
