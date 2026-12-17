'use strict';

// Cómo se dice una corrida en la que el modelo no clasificó todo
// (src/runStatus.js y el aviso del log de src/scheduler.js; openspec/changes/
// cuenta-caida): con la cuenta caída o con publicaciones sin clasificar la
// corrida nunca es "ok", el texto nombra el proveedor y el motivo reales y va
// primero, y lo de las búsquedas sigue en el tooltip, el Pipeline y las
// líneas. Sin base de verdad: el scheduler se carga con una temporal.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-corrida-modelo-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
process.env.APIFY_API_TOKEN = 'token-de-test';
delete process.env.PENDIENTES_MAX_POR_CORRIDA;

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const rs = require('../src/runStatus');
const { avisosCuentaCaida } = require('../src/scheduler');

const TERMINADA = { id: 9, finishedAt: '2026-12-14T23:30:00.000Z', quotaExceeded: false, errorCode: null };
const busqueda = (fuente, estado, extra = {}) => ({ tipo: 'busqueda', fuente, estado, intento: 1, motivo: null, topeLleno: false, huecoDesde: null, ...extra });
const modelo = (fuente, motivo, items, extra = {}) => ({ tipo: 'modelo', plataforma: 'instagram', fuente, clave: 'modelo', estado: 'fallo', motivo, items, nuevos: items, ...extra });
const sinClasificar = (items) => ({ tipo: 'clasificacion', plataforma: 'instagram', fuente: 'clasificador', estado: 'fallo', motivo: 'SIN_CLASIFICAR', items });

describe('el estado de la corrida', () => {
  test('con la cuenta del modelo caída o con algo sin clasificar, nunca es "ok"', () => {
    assert.equal(rs.estadoCorrida(TERMINADA, [busqueda('macri', 'ok'), modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 10)]), 'incompleta');
    assert.equal(rs.estadoCorrida(TERMINADA, [busqueda('macri', 'ok'), sinClasificar(2)]), 'incompleta');
    assert.equal(rs.estadoCorrida({ ...TERMINADA, quotaExceeded: true }, [modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 10)]), 'cortada');
    assert.equal(rs.estadoCorrida(TERMINADA, [busqueda('macri', 'ok')]), 'ok');
  });
});

describe('los textos', () => {
  test('el proveedor y el motivo reales, con los miles a la argentina', () => {
    const casos = [
      ['OpenRouter', 'CUENTA_CAIDA_LIMITE', 2879, 'El modelo no respondió (límite de gasto de OpenRouter): 2.879 publicaciones quedaron pendientes de clasificar'],
      ['Anthropic', 'CUENTA_CAIDA_LIMITE', 2879, 'El modelo no respondió (límite de gasto de Anthropic): 2.879 publicaciones quedaron pendientes de clasificar'],
      ['OpenRouter', 'CUENTA_CAIDA_SALDO', 1, 'El modelo no respondió (sin saldo en OpenRouter): 1 publicación quedó pendiente de clasificar'],
      ['Anthropic', 'CUENTA_CAIDA_CLAVE', 12, 'El modelo no respondió (Anthropic rechazó la clave): 12 publicaciones quedaron pendientes de clasificar'],
    ];
    for (const [proveedor, motivo, n, titulo] of casos) {
      const r = rs.resumenFallidas([busqueda('macri', 'ok'), modelo(proveedor, motivo, n)]);
      assert.equal(r.titulo, titulo);
      assert.equal(r.pendientes, n);
      assert.match(r.tooltip, /No se ven en el Monitoreo: se clasifican primero en la próxima corrida\./);
      // El título ya lo dice: la línea no se repite al lado.
      assert.deepEqual(r.lineas, []);
    }
  });

  test('va primero; lo que falló de las búsquedas sigue en el tooltip, el Pipeline y las líneas', () => {
    const r = rs.resumenFallidas([busqueda('macri', 'ok'), busqueda('gcba', 'fallo', { motivo: 'HTTP_502' }), modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 40)]);
    assert.match(r.titulo, /^El modelo no respondió/);
    assert.match(r.tooltip, /Falló 1 de 2 búsquedas: «gcba»/);
    assert.match(r.pipeline, /^El modelo no respondió .*\. Falló 1 de 2 búsquedas/);
    assert.deepEqual(r.lineas, ['«gcba» · Apify respondió con un error (502)']);
    assert.equal(r.tituloLineas, 'Búsquedas que fallaron');
    assert.equal(r.fallidas, 1);
  });

  test('una falla suelta: "sin clasificar", con su número', () => {
    const r = rs.resumenFallidas([busqueda('macri', 'ok'), sinClasificar(1530)]);
    assert.equal(r.titulo, '1.530 publicaciones quedaron sin clasificar (falló el clasificador)');
    assert.equal(r.chip, '1.530 quedaron sin clasificar');
    assert.match(r.pipeline, /se ven en el Monitoreo sin título ni tono/);
  });

  test('las dos: el modelo manda y el tooltip dice las que quedaron sin clasificar antes', () => {
    const r = rs.resumenFallidas([busqueda('macri', 'ok'), sinClasificar(3), modelo('OpenRouter', 'CUENTA_CAIDA_SALDO', 50)]);
    assert.match(r.titulo, /sin saldo en OpenRouter/);
    assert.match(r.tooltip, /Antes de eso, 3 quedaron sin clasificar\./);
  });

  test('cortada por la cuota: lo dice igual, con lo del modelo en el tooltip', () => {
    const r = rs.resumenFallidas([modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 5)], { estado: 'cortada' });
    assert.equal(r.titulo, 'Se cortó por la cuota de Apify');
    assert.match(r.tooltip, /límite de gasto de OpenRouter/);
    // Acá el modelo no es el título: va en la lista.
    assert.equal(r.lineas[0], 'Clasificación · el modelo no respondió (límite de gasto de OpenRouter): 5 publicaciones quedaron pendientes de clasificar');
  });

  test('el log lleva el código', () => {
    const t = rs.resumenParaLog([busqueda('macri', 'ok'), modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 7), sinClasificar(2)]);
    assert.equal(t, 'el modelo no respondió (límite de gasto de OpenRouter, CUENTA_CAIDA_LIMITE): 7 pendientes de clasificar; 2 sin clasificar (falló el clasificador)');
  });

  test('motivoTexto los conoce', () => {
    assert.equal(rs.motivoTexto('SIN_CLASIFICAR'), 'falló el clasificador');
    assert.match(rs.motivoTexto('CUENTA_CAIDA_SALDO'), /^el modelo no respondió \(sin saldo/);
  });
});

describe('el aviso del log', () => {
  test('una línea [costo] AVISO por red, con qué hacer', () => {
    const lineas = avisosCuentaCaida([busqueda('macri', 'ok'), modelo('OpenRouter', 'CUENTA_CAIDA_LIMITE', 2879)], { pendientesMax: 1000 });
    assert.deepEqual(lineas, [
      '[costo] AVISO: el modelo no respondió (límite de gasto de OpenRouter): 2879 publicaciones de instagram quedaron pendientes de clasificar, fuera del Monitoreo. ' +
        'Para que vuelva a clasificar, hay que subir el límite de gasto de OpenRouter (o esperar a que se renueve); la próxima corrida las clasifica primero (hasta 1000 por corrida).',
    ]);
    assert.match(avisosCuentaCaida([modelo('Anthropic', 'CUENTA_CAIDA_SALDO', 1)])[0], /1 publicación de instagram quedó pendiente.*hay que cargar saldo en Anthropic/);
    assert.match(avisosCuentaCaida([modelo('OpenRouter', 'CUENTA_CAIDA_CLAVE', 4)])[0], /hay que revisar la clave de OpenRouter/);
  });

  test('sin fila del modelo, nada', () => {
    assert.deepEqual(avisosCuentaCaida([busqueda('macri', 'ok'), sinClasificar(3)]), []);
    assert.deepEqual(avisosCuentaCaida(null), []);
  });
});
