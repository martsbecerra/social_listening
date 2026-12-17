'use strict';

// La PC suspendida con la app abierta (src/despertar.js y scheduler.alDespertar;
// openspec/changes/cuenta-caida): el vigía nota el salto del reloj, se anota
// la suspensión con los horarios del cron que no corrieron y, si hubo alguno,
// UNA corrida de recuperación (nunca con otra en curso ni si ya hubo una
// después). Y el aviso de batería del arranque (src/energia.js), que solo lee.
// Base temporal; sin timers largos ni PowerShell de verdad.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-despertar-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
process.env.APIFY_API_TOKEN = 'token-de-test';
delete process.env.MONITOR_CRON;
delete process.env.MONITOR_DEEP_HOURS;

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const despertar = require('../src/despertar');
const energia = require('../src/energia');
const deepRun = require('../src/deepRun');
const db = require('../src/db');
const scheduler = require('../src/scheduler');
const raw = new DatabaseSync(process.env.MONITORING_DB_PATH);

/** Hoy (hora local, la del cron) a esa hora. */
const hoyA = (h, m = 0) => {
  const d = new Date();
  d.setHours(h, m, 0, 0);
  return d.getTime();
};
const proximo = (from) => scheduler.getNextRunAt(scheduler.getCronExpression(), from);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const silencio = (fn) => async () => {
  const { log, warn } = console;
  console.log = () => {};
  console.warn = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
    console.warn = warn;
  }
};

describe('los horarios que no corrieron', () => {
  test('los del cron en (desde, hasta]', () => {
    assert.deepEqual(despertar.horariosEntre(hoyA(7, 50), hoyA(12, 30), proximo), [hoyA(8), hoyA(12)]);
    assert.deepEqual(despertar.horariosEntre(hoyA(8), hoyA(11, 59), proximo), [], 'el de las 8 ya había pasado');
    assert.deepEqual(despertar.horariosEntre(hoyA(13), hoyA(15), proximo), []);
    assert.deepEqual(despertar.horariosEntre(hoyA(15), hoyA(13), proximo), [], 'al revés, nada');
  });
  test('una semana suspendida: 28 horarios, sin colgarse', () => {
    const desde = hoyA(0, 30);
    assert.equal(despertar.horariosEntre(desde, desde + 7 * 24 * 3600 * 1000, proximo).length, 28);
  });
});

describe('la decisión', () => {
  const perdidos = [hoyA(8), hoyA(12)];
  test('una sola, si se perdió algo y nada corrió después', () => {
    assert.deepEqual(despertar.decidirRecuperacion({ perdidos, ultimaCorridaInicioMs: hoyA(4) }), { correr: true, motivo: null });
    assert.deepEqual(despertar.decidirRecuperacion({ perdidos, ultimaCorridaInicioMs: null }), { correr: true, motivo: null });
  });
  test('no: sin horarios, con otra en curso o si ya corrió una después del último', () => {
    assert.equal(despertar.decidirRecuperacion({ perdidos: [], ultimaCorridaInicioMs: null }).motivo, 'sin_horarios');
    assert.equal(despertar.decidirRecuperacion({ perdidos, ultimaCorridaInicioMs: null, enCurso: true }).motivo, 'en_curso');
    assert.equal(despertar.decidirRecuperacion({ perdidos, ultimaCorridaInicioMs: hoyA(12, 5) }).motivo, 'ya_corrio');
  });
  test('la de recuperación es honda solo si pasaron más de 24 h desde la última honda, no por la hora', () => {
    const config = { enabled: true, hours: [8, 16], windowMs: 3 * 864e5, windowText: '3 días', skip: [] };
    const alas8 = hoyA(8, 1);
    assert.equal(deepRun.decidirHonda({ trigger: 'recuperacion', now: alas8, lastDeepFinishedAt: new Date(alas8 - 3600e3).toISOString(), config }).honda, false);
    assert.equal(deepRun.decidirHonda({ trigger: 'recuperacion', now: alas8, lastDeepFinishedAt: new Date(alas8 - 30 * 3600e3).toISOString(), config }).motivo, 'atrasada');
    assert.equal(deepRun.decidirHonda({ trigger: 'manual', now: alas8, lastDeepFinishedAt: null, config }).honda, false);
  });
});

describe('el vigía', () => {
  test('avisa cuando el reloj saltó más que el umbral, con desde y hasta', () => {
    let reloj = 1000;
    const avisos = [];
    const v = despertar.crearVigia({ umbralMs: 120000, ahora: () => reloj, alDespertar: (s) => avisos.push(s) });
    reloj += 30000;
    v.vuelta();
    reloj += 31000;
    v.vuelta();
    assert.equal(avisos.length, 0);
    reloj += 3 * 3600 * 1000;
    v.vuelta();
    assert.deepEqual(avisos, [{ desde: 62000, hasta: 62000 + 3 * 3600 * 1000 }]);
  });
  test('un error al despertar no lo rompe', () => {
    let reloj = 0;
    const { error } = console;
    console.error = () => {};
    try {
      const v = despertar.crearVigia({ umbralMs: 10, ahora: () => reloj, alDespertar: () => {
        throw new Error('x');
      } });
      reloj = 100;
      assert.doesNotThrow(() => v.vuelta());
    } finally {
      console.error = error;
    }
  });
  test('la duración, para una persona', () => {
    assert.equal(despertar.duracionTexto(6.5 * 3600e3), '6 h 30 min');
    assert.equal(despertar.duracionTexto(45 * 60e3), '45 min');
    assert.equal(despertar.duracionTexto(51 * 3600e3), '2 días 3 h');
  });
});

describe('scheduler.alDespertar', { concurrency: false }, () => {
  beforeEach(() => {
    raw.prepare('DELETE FROM suspensiones').run();
    raw.prepare('DELETE FROM monitoring_runs').run();
  });

  test('anota la suspensión y corre UNA de recuperación', silencio(async () => {
    const corridas = [];
    const r = scheduler.alDespertar({ desde: hoyA(7, 40), hasta: hoyA(12, 20) }, { plataformas: ['instagram'], esperaMs: 5, correr: async (o) => corridas.push(o) });
    assert.equal(r.perdidos.length, 2);
    assert.equal(r.programada, true);
    // Otro despertar mientras espera: no programa otra.
    assert.equal(scheduler.alDespertar({ desde: hoyA(12, 21), hasta: hoyA(12, 25) }, { plataformas: ['instagram'], esperaMs: 5, correr: async (o) => corridas.push(o) }).programada, false);
    await esperar(30);
    assert.deepEqual(corridas, [{ ifBusy: 'skip', trigger: 'recuperacion', plataformas: ['instagram'] }]);
    const filas = db.listSuspensionesBetween(new Date(hoyA(0)).toISOString(), new Date(hoyA(23, 59)).toISOString());
    assert.equal(filas.length, 2);
    assert.equal(filas[0].horariosPerdidos, 2);
    assert.equal(filas[1].horariosPerdidos, 0);
  }));

  test('sin horarios perdidos, solo la anota', silencio(async () => {
    const corridas = [];
    const r = scheduler.alDespertar({ desde: hoyA(13), hasta: hoyA(15) }, { plataformas: ['instagram'], esperaMs: 5, correr: async (o) => corridas.push(o) });
    assert.equal(r.programada, false);
    await esperar(20);
    assert.equal(corridas.length, 0);
  }));

  test('si ya hubo una corrida después del último horario perdido, no corre', silencio(async () => {
    const corridas = [];
    scheduler.alDespertar({ desde: hoyA(7, 40), hasta: hoyA(8, 30) }, { plataformas: ['instagram'], esperaMs: 15, correr: async (o) => corridas.push(o) });
    db.startMonitoringRun({ trigger: 'manual', plataforma: 'instagram', startedAt: new Date(hoyA(8, 20)).toISOString() });
    await esperar(40);
    assert.equal(corridas.length, 0);
  }));
});

describe('la energía al arrancar', () => {
  test('a batería: aviso; enchufada: una línea; sin batería, fuera de Windows o con error: nada', async () => {
    const con = (salida) => ({ plataforma: 'win32', exec: async () => salida });
    const bateria = await energia.leerEnergia(con('{"BatteryStatus":1,"EstimatedChargeRemaining":63}'));
    assert.deepEqual(bateria, { aBateria: true, porcentaje: 63 });
    assert.match(energia.describeEnergia(bateria), /^⚠️ {2}La notebook está a batería \(63 %\)/);
    const enchufada = await energia.leerEnergia(con('{"BatteryStatus":2,"EstimatedChargeRemaining":100}'));
    assert.deepEqual(enchufada, { aBateria: false, porcentaje: 100 });
    assert.equal(energia.describeEnergia(enchufada), '   Energía: enchufada (100 %)');
    assert.equal((await energia.leerEnergia(con('{"BatteryStatus":6,"EstimatedChargeRemaining":40}'))).aBateria, false, 'cargando');
    assert.equal(await energia.leerEnergia(con('')), null, 'sin batería (una de escritorio)');
    assert.equal(await energia.leerEnergia({ plataforma: 'win32', exec: async () => {
      throw new Error('powershell no anda');
    } }), null);
    assert.equal(await energia.leerEnergia({ plataforma: 'linux', exec: async () => '{"BatteryStatus":1}' }), null);
    assert.equal(energia.describeEnergia(null), '');
  });
});
