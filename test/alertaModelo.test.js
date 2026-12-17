'use strict';

// La alerta por mail del modelo caído (src/alertaModelo.js; openspec/changes/
// cuenta-caida): a los operadores, una por incidente (se abre con la primera
// corrida cortada y se cierra con la primera que vuelve a sacarle una
// respuesta al modelo); si el envío falla se reintenta en la próxima corrida
// cortada y nada tira. El mail dice el proveedor, el motivo y cuántas quedaron,
// sin nombres de variables ni claves. Base temporal; el envío, de mentira.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-alerta-modelo-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.APIFY_API_TOKEN = 'token-de-test';
delete process.env.PENDIENTES_MAX_POR_CORRIDA;
delete process.env.ALLOWED_EMAILS;
process.env.APP_BASE_URL = 'https://escucha.example.test';

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const db = require('../src/db');
const alerta = require('../src/alertaModelo');
const { listOperadores } = require('../src/auth/allowlist');

const modelo = (fuente, motivo, items, plataforma = 'instagram') => ({ tipo: 'modelo', plataforma, fuente, estado: 'fallo', motivo, items });
const busqueda = { tipo: 'busqueda', fuente: 'macri', estado: 'ok', intento: 1 };
const CUANDO = new Date('2026-12-14T23:00:00.000Z');

let enviados;
let fallaEnvio;
const enviar = async (mail) => {
  if (fallaEnvio) throw new Error('SMTP caído');
  enviados.push(mail);
};
const deps = (extra = {}) => ({ enviar, destinatarios: () => ['a@x.test', 'b@x.test'], llamadasBuenas: () => 0, ahora: CUANDO, ...extra });
const silencio = (fn) => async () => {
  const { log, warn, error } = console;
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.log = log;
    console.warn = warn;
    console.error = error;
  }
};

beforeEach(() => {
  enviados = [];
  fallaEnvio = false;
  db.deleteRefreshState(alerta.ALERTA_CLAVE);
});

describe('una alerta por incidente', { concurrency: false }, () => {
  test('la primera corrida cortada manda; las siguientes no; la que vuelve a clasificar cierra; la próxima caída manda otra', silencio(async () => {
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 75, filas: [busqueda, modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 2879)], ...deps() })).accion, 'enviado');
    assert.equal(enviados.length, 1);
    assert.deepEqual(enviados[0].to, ['a@x.test', 'b@x.test']);
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 76, filas: [modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 3000)], ...deps() })).accion, 'ya_avisado');
    // Una corrida sin la fila y sin llamadas buenas (no hubo nada que clasificar): sigue abierto.
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 77, filas: [busqueda], ...deps() })).accion, 'nada');
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 78, filas: [busqueda], ...deps({ llamadasBuenas: () => 12 }) })).accion, 'cerrado');
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 79, filas: [modelo('Anthropic', 'CUENTA_CAIDA_SALDO', 5)], ...deps() })).accion, 'enviado');
    assert.equal(enviados.length, 2);
    assert.match(enviados[1].subject, /sin saldo en Anthropic/);
  }));

  test('sin incidente abierto y sin caída: nada, aunque haya llamadas buenas', silencio(async () => {
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 80, filas: [busqueda], ...deps({ llamadasBuenas: () => 3 }) })).accion, 'nada');
    assert.equal(enviados.length, 0);
  }));

  test('si el envío falla, la corrida sigue y se vuelve a probar en la próxima cortada', silencio(async () => {
    fallaEnvio = true;
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 81, filas: [modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 10)], ...deps() })).accion, 'fallo_envio');
    fallaEnvio = false;
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 82, filas: [modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 12)], ...deps() })).accion, 'enviado');
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 83, filas: [modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 12)], ...deps() })).accion, 'ya_avisado');
    assert.equal(enviados.length, 1);
  }));

  test('sin operadores en la lista: avisa en el log y no manda', silencio(async () => {
    assert.equal((await alerta.despuesDeLaCorrida({ runId: 84, filas: [modelo('OpenRouter', 'CUENTA_CAIDA_CLAVE', 1)], ...deps({ destinatarios: () => [] }) })).accion, 'sin_destinatarios');
    assert.equal(enviados.length, 0);
  }));

  test('nunca tira, aunque falle todo', silencio(async () => {
    const r = await alerta.despuesDeLaCorrida({
      runId: 85,
      filas: [modelo('OpenRouter', 'CUENTA_CAIDA_CLAVE', 1)],
      ...deps({ destinatarios: () => {
        throw new Error('no se pudo leer la lista');
      } }),
    });
    assert.equal(r.accion, 'error');
  }));
});

describe('el mail', () => {
  test('el proveedor, el motivo, cuántas quedaron y qué hacer; sin variables del .env', () => {
    const m = alerta.armarMail({
      runId: 75,
      cuando: CUANDO,
      caida: { proveedor: 'OpenRouter', motivo: 'limite' },
      pendientes: 2879,
      redes: ['instagram'],
      pendientesMax: 1000,
      baseUrl: 'https://escucha.example.test/',
    });
    assert.equal(m.subject, 'Social Listening: el modelo no responde (límite de gasto de OpenRouter)');
    assert.match(m.text, /La corrida #75 del 14\/12,? 20:00 dejó de clasificar: el modelo no respondió \(límite de gasto de OpenRouter\)\./);
    assert.match(m.text, /2\.879 publicaciones quedaron pendientes de clasificar \(instagram\)/);
    assert.match(m.text, /Qué hacer: Subir el límite de gasto de OpenRouter/);
    assert.match(m.text, /hasta 1\.000 por corrida/);
    assert.match(m.text, /https:\/\/escucha\.example\.test\/dashboard\.html/);
    assert.doesNotMatch(m.text, /[A-Z]{3,}_[A-Z]{3,}|\.env|sk-/, 'ni variables del .env ni claves');
  });
});

describe('los operadores', () => {
  test('del archivo y del env, sin repetidos y con el rol más alto', () => {
    const archivo = path.join(tmp, 'allowed-emails.txt');
    fs.writeFileSync(archivo, ['ana@x.test;operador', 'beto@x.test', 'carla@x.test;lector', 'carla@x.test;operador', '# comentario'].join('\n'));
    process.env.ALLOWED_EMAILS = 'dani@x.test;operador, beto@x.test;lector';
    try {
      assert.deepEqual(listOperadores(archivo).sort(), ['ana@x.test', 'carla@x.test', 'dani@x.test']);
    } finally {
      delete process.env.ALLOWED_EMAILS;
    }
  });
});
