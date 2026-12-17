// ==========================================================================
// alertaModelo.js
// --------------------------------------------------------------------------
// La alerta por mail cuando la cuenta del modelo no responde (sin saldo,
// límite de gasto o clave rechazada; openspec/changes/cuenta-caida). La
// pidió el dueño: el 14/12/2026 el límite de gasto de Anthropic dejó 2.879
// publicaciones sin clasificar y nadie se enteró hasta mirar la pantalla.
//
// Un mail a los operadores (config/allowed-emails.txt y ALLOWED_EMAILS, rol
// operador) UNO por incidente: se abre con la primera corrida cortada y se
// cierra con la primera que vuelve a llamar al modelo y le contesta. El
// estado vive en refresh_state (ALERTA_CLAVE), así un reinicio no manda otro.
// Si el envío falla (sin SMTP, la red), se loguea y se vuelve a probar en la
// próxima corrida cortada; la corrida sigue igual. Nunca tira.
//
// El mail no lleva claves, nombres de variables del .env ni publicaciones:
// el motivo, cuántas quedaron pendientes y qué hacer.
// ==========================================================================

const db = require('./db');
const mailer = require('./mailer');
const { listOperadores } = require('./auth/allowlist');
const { cuentaCaidaDeCodigo, textoCuentaCaida } = require('./llm/errors');
const { resolvePendientesMax } = require('./pendientesConfig');

const ALERTA_CLAVE = 'alerta_modelo_caido';

const QUE_HACER = {
  saldo: (p) => `Cargar saldo en la cuenta de ${p}.`,
  limite: (p) => `Subir el límite de gasto de ${p} (o esperar a que se renueve).`,
  clave: (p) => `Revisar la clave de ${p}: la rechazó.`,
};

const FECHA_HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: 'America/Argentina/Buenos_Aires',
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function miles(n) {
  return String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

function leerIncidente() {
  try {
    const raw = db.getRefreshState(ALERTA_CLAVE);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function guardarIncidente(incidente) {
  db.setRefreshState(ALERTA_CLAVE, JSON.stringify(incidente));
}

/**
 * El mail, para una persona.
 * @param {{ runId: number|null, cuando: Date, caida: { proveedor: string, motivo: string }, pendientes: number, redes: string[], pendientesMax: number, baseUrl?: string }} p
 * @returns {{ subject: string, text: string }}
 */
function armarMail({ runId, cuando, caida, pendientes, redes, pendientesMax, baseUrl = '' }) {
  const porque = textoCuentaCaida(caida);
  const proveedor = caida.proveedor || 'el proveedor del modelo';
  const quedaron = pendientes === 1 ? '1 publicación quedó pendiente' : `${miles(pendientes)} publicaciones quedaron pendientes`;
  const base = String(baseUrl || '').replace(/\/$/, '');
  return {
    subject: `Social Listening: el modelo no responde (${porque})`,
    text: [
      `La corrida${runId != null ? ` #${runId}` : ''} del ${FECHA_HORA.format(cuando)} dejó de clasificar: el modelo no respondió (${porque}).`,
      '',
      `${quedaron} de clasificar (${redes.join(', ')}). No se ven en el Monitoreo hasta que se clasifiquen. La escucha sigue trayendo publicaciones: nada se pierde ni se vuelve a pagar.`,
      '',
      `Qué hacer: ${(QUE_HACER[caida.motivo] || QUE_HACER.clave)(proveedor)}`,
      '',
      `Cuando el modelo vuelva a responder, la próxima corrida clasifica primero las pendientes (hasta ${miles(pendientesMax)} por corrida).`,
      ...(base ? ['', `${base}/dashboard.html`] : []),
      '',
      'Este aviso se manda una vez por incidente: no llega otro hasta que el modelo vuelva a responder y se caiga de nuevo.',
    ].join('\n'),
  };
}

/**
 * Después de cada corrida (lo llama el scheduler, sin esperarlo). Abre el
 * incidente y manda el mail con la primera corrida cortada; lo cierra con la
 * primera que le saca una respuesta al modelo. Nunca tira.
 * @param {{ runId: number|null, filas: object[], ahora?: Date, enviar?: Function, destinatarios?: () => string[], llamadasBuenas?: (runId: number) => number }} p
 * @returns {Promise<{ accion: 'nada'|'cerrado'|'enviado'|'ya_avisado'|'sin_destinatarios'|'fallo_envio'|'error' }>}
 */
async function despuesDeLaCorrida({
  runId,
  filas,
  ahora = new Date(),
  enviar = mailer.sendAlerta,
  destinatarios = listOperadores,
  llamadasBuenas = db.countLlmOkByRun,
} = {}) {
  try {
    const caidas = (Array.isArray(filas) ? filas : []).filter((f) => f.tipo === 'modelo' && f.estado === 'fallo');
    const abierto = leerIncidente();
    if (caidas.length === 0) {
      if (abierto && runId != null && llamadasBuenas(runId) > 0) {
        db.deleteRefreshState(ALERTA_CLAVE);
        console.log('[alerta] el modelo volvió a responder: se cierra el incidente (la próxima caída manda otro mail).');
        return { accion: 'cerrado' };
      }
      return { accion: 'nada' };
    }
    if (abierto && abierto.enviado) return { accion: 'ya_avisado' };
    const caida = cuentaCaidaDeCodigo(caidas[0].motivo, caidas[0].fuente) || { proveedor: caidas[0].fuente, motivo: 'clave' };
    const pendientes = caidas.reduce((n, f) => n + (Number(f.items) || 0), 0);
    const incidente = abierto || { desde: ahora.toISOString(), runId, proveedor: caida.proveedor, motivo: caida.motivo, enviado: false, intentos: 0 };
    const para = destinatarios();
    if (para.length === 0) {
      guardarIncidente(incidente);
      console.warn('[alerta] el modelo no responde, pero no hay ningún operador en la lista de correos habilitados: no se manda la alerta.');
      return { accion: 'sin_destinatarios' };
    }
    const mail = armarMail({
      runId,
      cuando: ahora,
      caida,
      pendientes,
      redes: [...new Set(caidas.map((f) => f.plataforma))],
      pendientesMax: resolvePendientesMax(),
      baseUrl: process.env.APP_BASE_URL,
    });
    try {
      await enviar({ to: para, ...mail });
      incidente.enviado = true;
      guardarIncidente(incidente);
      console.log(`[alerta] mail del modelo caído mandado a ${para.length} ${para.length === 1 ? 'operador' : 'operadores'}.`);
      return { accion: 'enviado' };
    } catch (err) {
      incidente.intentos = (Number(incidente.intentos) || 0) + 1;
      guardarIncidente(incidente);
      console.error(`[alerta] no se pudo mandar el mail del modelo caído (se vuelve a probar en la próxima corrida cortada): ${err.message}`);
      return { accion: 'fallo_envio' };
    }
  } catch (err) {
    console.error('[alerta] falló la alerta del modelo caído:', err.message);
    return { accion: 'error' };
  }
}

module.exports = { ALERTA_CLAVE, armarMail, despuesDeLaCorrida };
