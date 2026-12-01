'use strict';

// La tabla del filtro previo en npm run gastos (scripts/gastos.js, leerFiltro):
// cuántas revisó, descartó y auditó, qué parte de las buenas se pierde según
// la auditoría, el costo y el ahorro; sin filas, sin la columna y sin
// auditadas. Base temporal, sin red.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-filtro-gastos-'));
const DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_DB_PATH = DB_PATH;
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');

const db = require('../src/db');
const gastos = require('../scripts/gastos');

const NOW = Date.parse('2026-12-02T22:00:00.000Z');
const DESDE = '2026-12-01T22:00:00.000Z';
const EN = '2026-12-02T12:00:00.000Z';
const ANTES = '2026-11-30T12:00:00.000Z';
const raw = new DatabaseSync(DB_PATH);
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);

let n = 0;
function vistos(cantidad, filtro, outcome, { at = EN, motivo = 'x' } = {}) {
  for (let i = 0; i < cantidad; i += 1) {
    n += 1;
    db.markSearchSeen({ postId: `p${n}`, plataforma: 'instagram', url: `https://www.instagram.com/p/p${n}/`, term: 'GCBA', outcome, firstSeenAt: at, motivo, filtro });
  }
}
function llamadas(cantidad, fase, usd, { at = EN, ok = 1 } = {}) {
  for (let i = 0; i < cantidad; i += 1) {
    db.insertLlmCall({
      at, runId: null, analisisId: null, fase, uso: fase === 'filtro' ? 'filtro_posteo' : 'clasificacion_posteo', provider: 'openrouter', model: 'm',
      inputTokens: 1000, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0, usd: ok ? usd : null, costSource: 'openrouter',
      conCache: 1, conImagen: 0, intentos: 1, duracionMs: 10, ok, error: ok ? null : 'HTTP_503',
    });
  }
}
const reporte = () => gastos.buildReport({ dbPath: DB_PATH, desdeIso: DESDE, now: NOW });
const tabla6 = (r) => {
  const lineas = gastos.render(r);
  const desde = lineas.indexOf('== 6. Filtro previo de las búsquedas');
  assert.ok(desde > 0);
  return lineas.slice(desde, lineas.indexOf('', desde));
};

beforeEach(() => {
  for (const t of ['search_seen', 'llm_calls']) raw.prepare(`DELETE FROM ${t}`).run();
});

describe('npm run gastos: el filtro previo', { concurrency: false }, () => {
  test('con rescatadas: la tasa sale de lo auditado, se aplica a lo que no se auditó, y el ahorro descuenta el filtro y la auditoría', () => {
    vistos(180, 'descarto', 'descartado');
    vistos(19, 'auditado', 'descartado');
    vistos(1, 'rescatado', 'guardado', { motivo: 'era de la Ciudad' });
    vistos(2, 'sin_veredicto', 'guardado');
    vistos(60, 'paso', 'guardado');
    vistos(40, 'paso', 'descartado');
    vistos(30, 'directa', 'guardado');
    vistos(3, 'fallo', 'descartado');
    vistos(50, null, 'descartado');
    vistos(500, 'descarto', 'descartado', { at: ANTES });
    llamadas(302, 'filtro', 0.0001);
    llamadas(20, 'auditoria', 0.0033);
    llamadas(100, 'clasificacion', 0.0033);
    llamadas(1, 'clasificacion', 0, { ok: 0 });
    llamadas(10, 'clasificacion', 9, { at: ANTES });

    const { filtro: f } = reporte();
    assert.equal(f.hay, true);
    assert.deepEqual([f.directas, f.revisadas, f.pasan, f.descartadas, f.auditadas, f.rescatadas, f.sinVeredicto, f.fallas], [30, 302, 100, 202, 20, 1, 2, 3]);
    near(f.tasa, 1 / 20);
    assert.equal(f.techo, null, 'con una rescatada no hace falta el techo');
    near(f.perdidas, 180 / 20);
    assert.equal(f.buenas, 93);
    near(f.pctPerdidas, 9 / (9 + 93));
    near(f.usdFiltro, 0.0302);
    near(f.usdAuditoria, 0.066);
    near(f.usdClasificacion, 0.0033);
    near(f.ahorro, 180 * 0.0033 - 0.0302 - 0.066);
    assert.equal(f.rescatados.length, 1);

    const lineas = tabla6(reporte());
    assert.ok(lineas.every((l) => l.length <= gastos.ANCHO_MAX), lineas.join('\n'));
    const texto = lineas.join('\n');
    assert.match(texto, /revisadas +302 +100 siguieron al clasificador/);
    assert.match(texto, /directas al clasificador +30/);
    assert.match(texto, /descartadas +202 +66,9 % de las revisadas/);
    assert.match(texto, /auditadas +20 +y 2 sin veredicto/);
    assert.match(texto, /rescatadas +1/);
    assert.match(texto, /fallas del filtro +3/);
    assert.match(texto, /unas 9 de los 180 descartes sin auditar/);
    assert.match(texto, /\(5,0 % de lo auditado\); 8,8 % de las relevantes del período/);
    assert.match(texto, /filtro US\$ 0\.030 · auditoría US\$ 0\.066 · ahorro neto US\$ 0\.498/);
    assert.match(texto, /rescatada: https:\/\/www\.instagram\.com\/p\/p\d+\//);
    assert.match(texto, /era de la Ciudad/);
  });

  test('sin rescatadas: dice hasta dónde vale el cero (3 / auditadas)', () => {
    vistos(90, 'descarto', 'descartado');
    vistos(10, 'auditado', 'descartado');
    const { filtro: f } = reporte();
    near(f.techo, 0.3);
    assert.equal(f.perdidas, 0);
    assert.equal(f.ahorro, null, 'sin clasificaciones en el período no hay contra qué comparar');
    const texto = tabla6(reporte()).join('\n');
    assert.match(texto, /ninguna entre 10 auditadas; con 95 % de confianza, menos del\n {2}30,0 % de los descartes/);
    assert.doesNotMatch(texto, /ahorro/);
    raw.prepare('DELETE FROM search_seen').run();
    vistos(2, 'auditado', 'descartado');
    assert.equal(reporte().filtro.techo, 1, 'nunca pasa de 100 %');
  });

  test('sin auditadas no estima nada; sin filas lo dice', () => {
    vistos(5, 'descarto', 'descartado');
    assert.equal(reporte().filtro.tasa, null);
    assert.equal(reporte().filtro.pctPerdidas, null);
    assert.match(tabla6(reporte()).join('\n'), /Sin descartes auditados no se puede estimar/);
    raw.prepare('DELETE FROM search_seen').run();
    vistos(5, null, 'guardado');
    assert.deepEqual(reporte().filtro, { hay: false });
    assert.match(tabla6(reporte()).join('\n'), /sin publicaciones por el filtro en el período/);
  });

  test('el filtro y la auditoría tienen su renglón en la tabla del modelo', () => {
    llamadas(3, 'filtro', 0.0001);
    llamadas(1, 'auditoria', 0.0033);
    llamadas(2, 'clasificacion', 0.0033);
    const usos = reporte().modelo.porUso.map((u) => [u.uso, u.calls]);
    assert.deepEqual(usos, [['clasificación', 2], ['auditoría del filtro (clasificación)', 1], ['filtro previo', 3]]);
  });

  test('con una base anterior (sin la columna) no tira y dice que no hay', () => {
    const vieja = path.join(tmp, 'vieja.db');
    const v = new DatabaseSync(vieja);
    v.exec('CREATE TABLE search_seen (post_id TEXT, plataforma TEXT, term TEXT, outcome TEXT, first_seen_at TEXT)');
    v.exec('CREATE TABLE apify_calls (id INTEGER PRIMARY KEY, at TEXT, run_id INTEGER, phase TEXT, query_type TEXT, actor TEXT, target TEXT, items INTEGER, ok INTEGER, error TEXT, usd REAL, usd_real REAL, apify_run_id TEXT)');
    v.exec('CREATE TABLE monitoring_runs (id INTEGER PRIMARY KEY, started_at TEXT, finished_at TEXT, "trigger" TEXT, plataforma TEXT, new_posts INTEGER, quota_exceeded INTEGER)');
    v.close();
    const r = gastos.buildReport({ dbPath: vieja, desdeIso: DESDE, now: NOW });
    assert.deepEqual(r.filtro, { hay: false });
    assert.ok(gastos.render(r).length > 0);
  });

  test('la migración: la columna nueva existe y una fila anterior queda en NULL; volver a anotar sin marca no la borra', () => {
    const columnas = raw.prepare('PRAGMA table_info(search_seen)').all().map((c) => c.name);
    assert.ok(columnas.includes('filtro'));
    db.markSearchSeen({ postId: 'm1', plataforma: 'instagram', outcome: 'descartado', filtro: 'descarto' });
    db.markSearchSeen({ postId: 'm1', plataforma: 'instagram', outcome: 'guardado' });
    assert.equal(db.getSearchSeen('m1', 'instagram').filtro, 'descarto');
    db.markSearchSeen({ postId: 'm2', plataforma: 'instagram', outcome: 'descartado' });
    assert.equal(db.getSearchSeen('m2', 'instagram').filtro, null);
    assert.equal(db.sumFiltroByRun(null), null);
    assert.equal(db.sumFiltroByRun(999), null);
  });
});
