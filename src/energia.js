// ==========================================================================
// energia.js
// --------------------------------------------------------------------------
// ¿La notebook está enchufada? Al arrancar, server.js avisa si está a
// batería: con la tapa cerrada o la batería baja Windows la suspende aunque
// keepAwake.js pida que no, y las corridas de esas horas no corren (del 1 al
// 14/12/2026 se perdieron 25 horarios así; openspec/changes/cuenta-caida).
// No cambia ninguna configuración de energía: solo lee.
//
// En Windows lee Win32_Battery con un PowerShell corto (BatteryStatus 1, 4 y
// 5 son "descargándose"; 2 es enchufada; 3 y 6 a 9, cargando o llena). Fuera
// de Windows, o sin batería (una PC de escritorio), null. NUNCA tira: con
// cualquier problema, null. Los tests inyectan `exec`.
// ==========================================================================

const { execFile } = require('child_process');

const A_BATERIA = new Set([1, 4, 5]);
const COMANDO =
  'Get-CimInstance -ClassName Win32_Battery | Select-Object -First 1 BatteryStatus, EstimatedChargeRemaining | ConvertTo-Json -Compress';

function execPowerShell(comando, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', comando],
      { timeout: timeoutMs, windowsHide: true },
      (err, stdout) => (err ? reject(err) : resolve(String(stdout || '')))
    );
  });
}

/**
 * @param {{ plataforma?: string, exec?: (comando: string, timeoutMs: number) => Promise<string>, timeoutMs?: number }} [deps]
 * @returns {Promise<{ aBateria: boolean, porcentaje: number|null } | null>} null: sin batería o sin saber
 */
async function leerEnergia({ plataforma = process.platform, exec = execPowerShell, timeoutMs = 10000 } = {}) {
  if (plataforma !== 'win32') return null;
  try {
    const salida = String(await exec(COMANDO, timeoutMs)).trim();
    if (!salida) return null;
    const dato = JSON.parse(salida);
    const estado = Number(dato && dato.BatteryStatus);
    if (!Number.isFinite(estado)) return null;
    const porcentaje = Number(dato.EstimatedChargeRemaining);
    return { aBateria: A_BATERIA.has(estado), porcentaje: Number.isFinite(porcentaje) ? porcentaje : null };
  } catch {
    return null;
  }
}

/**
 * La línea del arranque: un aviso si está a batería, una línea corta si está
 * enchufada, '' si no hay batería o no se sabe.
 */
function describeEnergia(energia) {
  if (!energia) return '';
  const pct = energia.porcentaje != null ? ` (${energia.porcentaje} %)` : '';
  if (energia.aBateria) {
    return (
      `⚠️  La notebook está a batería${pct}: si se suspende, las corridas de esas horas no corren ` +
      '(al despertar se corre una de recuperación). Para dejar la app sola, enchufala.'
    );
  }
  return `   Energía: enchufada${pct}`;
}

module.exports = { leerEnergia, describeEnergia, A_BATERIA };
