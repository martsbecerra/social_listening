// ==========================================================================
// despertar.js
// --------------------------------------------------------------------------
// Cuando la PC se suspende con la app abierta, el proceso se congela y las
// corridas programadas de esas horas no corren: node-cron no las recupera
// (solo avisa "missed execution"). Del 1 al 14/12/2026 se perdieron así 25
// horarios (openspec/changes/cuenta-caida).
//
// Un vigía mira el reloj cada INTERVALO_MS: si entre dos vueltas pasó más de
// UMBRAL_MS, el proceso estuvo congelado (la PC suspendida). Al despertar,
// el scheduler anota la suspensión (tabla suspensiones: la línea de 24 h del
// inicio dice "PC suspendida") y, si se perdió al menos un horario del cron
// desde la última corrida, corre UNA de recuperación (decidirRecuperacion):
// nunca con otra en curso, y una sola aunque se hayan perdido varias. Espera
// ESPERA_RECUPERACION_MS antes, para que vuelva la red. Al arrancar el
// servidor no se recupera nada: solo al despertar.
//
// Puro salvo iniciarVigia (que usa setInterval): sin base ni scheduler. Los
// horarios los da quien llama (scheduler.getNextRunAt).
// ==========================================================================

const INTERVALO_MS = 30 * 1000;
const UMBRAL_MS = 2 * 60 * 1000;
const ESPERA_RECUPERACION_MS = 90 * 1000;
// Una suspensión de semanas no puede armar una lista infinita.
const MAX_HORARIOS = 500;

/**
 * Los horarios del cron en (desdeMs, hastaMs]: los que tocaban mientras el
 * proceso estuvo congelado.
 * @param {number} desdeMs la última vuelta del vigía antes de congelarse
 * @param {number} hastaMs la primera después
 * @param {(from: Date) => Date} nextRunAt el próximo horario estrictamente después de `from`
 * @returns {number[]} ms, en orden
 */
function horariosEntre(desdeMs, hastaMs, nextRunAt) {
  const out = [];
  if (!(hastaMs > desdeMs)) return out;
  let t = nextRunAt(new Date(desdeMs));
  while (t && t.getTime() <= hastaMs && out.length < MAX_HORARIOS) {
    out.push(t.getTime());
    t = nextRunAt(new Date(t.getTime()));
  }
  return out;
}

/**
 * ¿Se corre la de recuperación? Solo si se perdió al menos un horario, no hay
 * otra corrida en curso y ninguna arrancó después del último horario perdido
 * (si el cron o una persona ya corrió, no hace falta).
 * @param {{ perdidos: number[], ultimaCorridaInicioMs: number|null, enCurso: boolean }} p
 * @returns {{ correr: boolean, motivo: 'sin_horarios'|'en_curso'|'ya_corrio'|null }}
 */
function decidirRecuperacion({ perdidos, ultimaCorridaInicioMs = null, enCurso = false }) {
  if (!Array.isArray(perdidos) || perdidos.length === 0) return { correr: false, motivo: 'sin_horarios' };
  if (enCurso) return { correr: false, motivo: 'en_curso' };
  const ultimo = perdidos[perdidos.length - 1];
  if (Number.isFinite(ultimaCorridaInicioMs) && ultimaCorridaInicioMs >= ultimo) return { correr: false, motivo: 'ya_corrio' };
  return { correr: true, motivo: null };
}

/** Para el log: por qué no se corre la de recuperación. */
function motivoTexto(motivo) {
  if (motivo === 'en_curso') return 'hay una corrida en curso';
  if (motivo === 'ya_corrio') return 'ya hubo una corrida después del último horario perdido';
  if (motivo === 'sin_horarios') return 'no se perdió ningún horario';
  return '';
}

/** "6 h 30 min", "45 min", "2 días 3 h". */
function duracionTexto(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  const dias = Math.floor(min / 1440);
  const horas = Math.floor((min % 1440) / 60);
  const minutos = min % 60;
  const partes = [];
  if (dias > 0) partes.push(`${dias} ${dias === 1 ? 'día' : 'días'}`);
  if (horas > 0) partes.push(`${horas} h`);
  if (minutos > 0 && dias === 0) partes.push(`${minutos} min`);
  return partes.join(' ') || 'menos de 1 min';
}

/**
 * El vigía, sin timers (los pone iniciarVigia): cada vuelta compara el reloj
 * con la anterior.
 * @param {{ umbralMs?: number, ahora?: () => number, alDespertar: (s: { desde: number, hasta: number }) => void }} p
 */
function crearVigia({ umbralMs = UMBRAL_MS, ahora = Date.now, alDespertar }) {
  let ultimo = ahora();
  return {
    vuelta() {
      const t = ahora();
      const desde = ultimo;
      ultimo = t;
      if (t - desde > umbralMs) {
        try {
          alDespertar({ desde, hasta: t });
        } catch (err) {
          console.error('[despertar] falló lo que se hace al despertar:', err.message);
        }
      }
    },
  };
}

/** Arranca el vigía. El timer no mantiene vivo al proceso. @returns {{ detener: () => void }} */
function iniciarVigia({ intervaloMs = INTERVALO_MS, umbralMs = UMBRAL_MS, alDespertar }) {
  const vigia = crearVigia({ umbralMs, alDespertar });
  const id = setInterval(() => vigia.vuelta(), intervaloMs);
  if (typeof id.unref === 'function') id.unref();
  return { detener: () => clearInterval(id) };
}

module.exports = {
  INTERVALO_MS,
  UMBRAL_MS,
  ESPERA_RECUPERACION_MS,
  horariosEntre,
  decidirRecuperacion,
  motivoTexto,
  duracionTexto,
  crearVigia,
  iniciarVigia,
};
