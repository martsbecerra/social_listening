// ==========================================================================
// perfilesRevision.js
// --------------------------------------------------------------------------
// "Revisar perfiles" del análisis de publicación (diciembre 2026): con los
// datos de perfil de quienes comentaron en una franja de "Cuándo
// comentaron", decide si cada cuenta parece un bot. Puro, sin base ni red:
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

const VEREDICTOS = Object.freeze(['posible_bot', 'dudosa', 'normal', 'no_existe']);

const SEGUIDORES_POCOS = 10;
const SIGUE_A_MUCHOS = 500;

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

/**
 * Las señales de un perfil, en texto para una persona.
 * @param {string} usuario
 * @param {object|null} p lo que devuelve fetchProfileFacts para esa cuenta
 * @returns {{ veredicto: string, senales: string[] }}
 */
function evaluarPerfil(usuario, p) {
  if (!p || p.existe === false) {
    return { veredicto: 'no_existe', senales: ['la cuenta no existe o no se pudo leer (borrada, suspendida o cambió de nombre)'] };
  }
  const senales = [];
  if (p.posteos === 0) senales.push('0 publicaciones');
  if (p.seguidores !== null && p.seguidores !== undefined && p.seguidores < SEGUIDORES_POCOS) {
    senales.push(`${p.seguidores} ${p.seguidores === 1 ? 'seguidor' : 'seguidores'}`);
  }
  if (
    p.seguidos !== null && p.seguidos !== undefined && p.seguidos >= SIGUE_A_MUCHOS &&
    p.seguidores !== null && p.seguidores !== undefined && p.seguidores * 10 < p.seguidos
  ) {
    senales.push(`sigue a ${p.seguidos} y lo siguen ${p.seguidores}`);
  }
  if (p.conFoto === false) senales.push('sin foto de perfil');
  if (!p.nombre && !p.bio) senales.push('sin nombre ni descripción');
  if (usuarioConMuchosNumeros(usuario)) senales.push('usuario con muchos números');
  if (p.verificada) return { veredicto: 'normal', senales: [] };
  const veredicto = senales.length >= 2 ? 'posible_bot' : senales.length === 1 ? 'dudosa' : 'normal';
  return { veredicto, senales };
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
  usuariosDeFranja,
  vigente,
  enLotes,
};
