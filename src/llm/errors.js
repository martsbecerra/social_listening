// ==========================================================================
// llm/errors.js — Lo que los dos proveedores dicen igual cuando algo falla.
// --------------------------------------------------------------------------
//   - SALIDA_CORTADA: la respuesta llegó al tope de salida (max_tokens) y
//     quedó cortada. Otro intento igual se corta igual (y se cobra igual),
//     así que no se reintenta: quien llama decide (el análisis de
//     publicación parte la tanda en dos, src/analyzeComments.js). Con un
//     modelo que razona antes de contestar, el razonamiento también cuenta
//     para ese tope: pasó en la corrida real de la fase F (24/10/2026), una
//     tanda de 100 comentarios necesitaba unos 21.000 tokens de salida.
//   - conGasto: todo error de una llamada lleva lo ya gastado
//     (err.tokenUsage), porque un intento fallido también se cobra; si no,
//     el costo del análisis quedaba corto.
//   - La cuenta caída (diciembre 2026, openspec/changes/cuenta-caida): el
//     proveedor no atiende a NADIE de esta cuenta hasta que una persona haga
//     algo: no hay saldo, se llegó a un límite de gasto o rechazó la clave.
//     El error lleva err.cuentaCaida = { proveedor, motivo } y el ciclo deja
//     de llamar al modelo (src/monitor.js). Una falla suelta (respuesta
//     cortada, tiempo, 429, 5xx, red) NO es cuenta caída: esa publicación
//     queda "sin clasificar", como siempre. El 14/12/2026 el límite de gasto
//     de Anthropic dejó 2.879 publicaciones sin clasificar en una corrida.
// ==========================================================================

const SALIDA_CORTADA = 'SALIDA_CORTADA';

/** @param {number} [maxTokens] el tope con que se pidió */
function salidaCortadaError(maxTokens) {
  const e = new Error(`la respuesta se cortó en el tope de salida${Number.isFinite(maxTokens) ? ` (${maxTokens} tokens)` : ''}`);
  e.code = SALIDA_CORTADA;
  e.userMessage = 'La respuesta del modelo se cortó por larga y no se pudo leer. Intentá de nuevo en unos minutos.';
  return e;
}

/**
 * Le pone al error lo ya gastado (si no traía) y lo devuelve.
 * @template {unknown} E
 * @param {E} err
 * @param {import('./usage').TokenUsage | null} usage
 * @returns {E}
 */
function conGasto(err, usage) {
  if (usage && err && typeof err === 'object' && !(/** @type {any} */ (err).tokenUsage)) {
    /** @type {any} */ (err).tokenUsage = usage;
  }
  return err;
}

/** Los motivos de una cuenta caída. */
const MOTIVOS_CUENTA_CAIDA = ['saldo', 'limite', 'clave'];

/**
 * ¿Es una cuenta caída de OpenRouter? Según su documentación (diciembre
 * 2026): 401 es la clave (inválida o deshabilitada); 402, el saldo
 * (openrouter_credits) o el tope de la clave que no alcanza para el pedido
 * (openrouter_key_limit); 403 con metadata.limit_source, un tope de gasto (de
 * la clave, del espacio de trabajo o uno que fijó la cuenta). Lo que dice qué
 * se agotó es error.metadata.limit_source, no el texto. Un 402
 * openrouter_in_flight_budget (demasiado gasto en vuelo a la vez) se pasa
 * solo: no es cuenta caída. Un 403 sin limit_source (por ejemplo, un texto
 * marcado por la moderación) tampoco.
 * @param {number} status
 * @param {object} [data] el cuerpo de la respuesta
 * @returns {{ proveedor: 'OpenRouter', motivo: 'saldo'|'limite'|'clave' } | null}
 */
function cuentaCaidaOpenRouter(status, data) {
  const error = data && typeof data === 'object' && data.error && typeof data.error === 'object' ? data.error : {};
  const fuente = String((error.metadata && error.metadata.limit_source) || '');
  const texto = `${error.message || ''} ${data && typeof data.message === 'string' ? data.message : ''}`;
  const caida = (motivo) => ({ proveedor: 'OpenRouter', motivo });
  if (status === 401) return caida('clave');
  if (status === 402) {
    if (fuente === 'openrouter_in_flight_budget') return null;
    if (/key_limit|budget|guardrail/i.test(fuente)) return caida('limite');
    return caida('saldo');
  }
  if (status === 403) {
    if (fuente === 'openrouter_credits') return caida('saldo');
    if (fuente) return caida('limite');
    if (/key limit|spend limit|budget|guardrail/i.test(texto)) return caida('limite');
    if (/(key|clave).*(disabled|revoked|deshabilitad)/i.test(texto)) return caida('clave');
  }
  return null;
}

/**
 * ¿Es una cuenta caída de Anthropic? 401 (clave rechazada) y 403
 * (permission_error: la clave no tiene permiso) son la clave; un 400 con
 * "credit balance is too low", el saldo; un 400 con "usage limits" (el
 * límite de gasto que se fija en la consola, el del 14/12/2026), el límite.
 * @param {number} status
 * @param {string} [mensaje] err.error.error.message del SDK
 * @param {string} [tipo] err.error.error.type
 * @returns {{ proveedor: 'Anthropic', motivo: 'saldo'|'limite'|'clave' } | null}
 */
function cuentaCaidaAnthropic(status, mensaje = '', tipo = '') {
  const caida = (motivo) => ({ proveedor: 'Anthropic', motivo });
  const texto = String(mensaje || '');
  if (status === 401) return caida('clave');
  if (status === 403 && (tipo === 'permission_error' || !tipo)) return caida('clave');
  if (status === 400 || status === 402) {
    if (/credit balance is too low/i.test(texto)) return caida('saldo');
    if (/usage limits?/i.test(texto) && /reached|regain access/i.test(texto)) return caida('limite');
    if (/organization has been disabled/i.test(texto)) return caida('clave');
  }
  return null;
}

/**
 * La cuenta caída, dicha para una persona y con el proveedor real: "límite de
 * gasto de OpenRouter", "sin saldo en Anthropic", "OpenRouter rechazó la
 * clave". Va entre paréntesis en "El modelo no respondió (…)".
 * @param {{ proveedor?: string, motivo?: string } | null | undefined} caida
 */
function textoCuentaCaida(caida) {
  const proveedor = (caida && caida.proveedor) || 'el proveedor del modelo';
  const motivo = caida && caida.motivo;
  if (motivo === 'saldo') return `sin saldo en ${proveedor}`;
  if (motivo === 'limite') return `límite de gasto de ${proveedor}`;
  if (motivo === 'clave') return `${proveedor} rechazó la clave`;
  return `${proveedor} no respondió`;
}

/** El código corto para el registro de la corrida: CUENTA_CAIDA_SALDO | CUENTA_CAIDA_LIMITE | CUENTA_CAIDA_CLAVE. */
function codigoCuentaCaida(caida) {
  const motivo = caida && MOTIVOS_CUENTA_CAIDA.includes(caida.motivo) ? caida.motivo : 'clave';
  return `CUENTA_CAIDA_${motivo.toUpperCase()}`;
}

/** Lo inverso de codigoCuentaCaida, con el proveedor: null si el código no es de cuenta caída. */
function cuentaCaidaDeCodigo(codigo, proveedor) {
  const m = /^CUENTA_CAIDA_(SALDO|LIMITE|CLAVE)$/.exec(String(codigo || ''));
  return m ? { proveedor: proveedor || null, motivo: m[1].toLowerCase() } : null;
}

module.exports = {
  SALIDA_CORTADA,
  salidaCortadaError,
  conGasto,
  MOTIVOS_CUENTA_CAIDA,
  cuentaCaidaOpenRouter,
  cuentaCaidaAnthropic,
  textoCuentaCaida,
  codigoCuentaCaida,
  cuentaCaidaDeCodigo,
};
