'use strict';

// "Revisar perfiles" del análisis (diciembre 2026): las señales de bot de
// src/perfilesRevision.js (puro), la tabla perfiles_revisados y la ruta
// POST /api/analisis/:id/revisar-perfiles (solo admin, el costo antes de
// gastar, lo revisado no se vuelve a pagar). Base temporal; Apify, stub
// sobre el objeto de la fachada de Instagram: nada sale a la red.

const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-perfiles-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db'); // ANTES de cargar db.js
process.env.APIFY_PLAN = 'starter';

const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const db = require('../src/db');
const pr = require('../src/perfilesRevision');
const instagram = require('../src/platforms/instagram');
const analysisRoutes = require('../src/analysisRoutes');
const { hasRole } = require('../src/auth/requireRole');

describe('las señales de un perfil', () => {
  test('bot: tres señales o más, cuenta bot; dos, posible bot; una sola, normal', () => {
    const bot = pr.evaluarPerfil('user84729103', { existe: true, seguidores: 3, seguidos: 900, posteos: 0, conFoto: true, nombre: '', bio: '' });
    assert.equal(bot.veredicto, 'cuenta_bot');
    assert.ok(bot.senales.includes('0 publicaciones'));
    assert.ok(bot.senales.includes('3 seguidores'));
    assert.ok(bot.senales.includes('sigue a 900 y lo siguen 3'));
    assert.ok(bot.senales.includes('usuario con muchos números'));
    assert.equal(pr.evaluarPerfil('marta.liniers', { existe: true, seguidores: 400, seguidos: 300, posteos: 0, conFoto: true, nombre: 'Marta' }).veredicto, 'normal');
    assert.equal(pr.evaluarPerfil('marta.liniers', { existe: true, seguidores: 4, seguidos: 300, posteos: 0, conFoto: true, nombre: 'Marta' }).veredicto, 'posible_bot');
    assert.deepEqual(pr.evaluarPerfil('juan_caballito', { existe: true, seguidores: 400, seguidos: 300, posteos: 50, conFoto: true, nombre: 'Juan', bio: '' }), { veredicto: 'normal', senales: [] });
  });

  test('bot por lo que escribe: otro alfabeto y comentarios genéricos', () => {
    const r = pr.evaluarPerfil('ivan.p', { existe: true, seguidores: 300, seguidos: 4000, posteos: 12, conFoto: true, nombre: 'Иван', bio: '' }, { comentarios: [{ texto: 'nice 🔥', tono: 'ruido' }] });
    assert.equal(r.veredicto, 'cuenta_bot');
    assert.deepEqual(r.senales, ['nombre o descripción en otro alfabeto', 'comentario genérico o que no tiene que ver con el posteo', 'sigue a 4000 y lo siguen 300']);
  });

  test('troll: negativo en castellano y al menos dos señales del perfil; criticar solo no alcanza', () => {
    const critica = [{ texto: 'Sos un chorro, andate de una vez', tono: 'negativo', sobrePosteo: true, temaId: 1 }];
    const vecino = { existe: true, seguidores: 300, seguidos: 400, posteos: 80, conFoto: true, nombre: 'Juan', bio: 'Caballito' };
    assert.equal(pr.evaluarPerfil('juan', vecino, { comentarios: critica, publicaciones: 1 }).veredicto, 'normal', 'un vecino enojado no es troll');
    const posible = pr.evaluarPerfil('juan', { ...vecino, posteos: 3, seguidores: 30 }, { comentarios: critica, publicaciones: 1 });
    assert.deepEqual(posible, { veredicto: 'posible_troll', senales: ['comentario negativo en castellano', '3 publicaciones', '30 seguidores'] });
    const cuenta = pr.evaluarPerfil('juan', { ...vecino, posteos: 3, seguidores: 30, conFoto: false }, { comentarios: critica, publicaciones: 5 });
    assert.equal(cuenta.veredicto, 'cuenta_troll');
    assert.ok(cuenta.senales.includes('comentó en 5 publicaciones analizadas'));
    // Pocos seguidores para los que sigue y sin foto (decisión del dueño): posible troll.
    const raro = pr.evaluarPerfil('juan', { ...vecino, seguidores: 120, seguidos: 900, conFoto: false }, { comentarios: critica, publicaciones: 1 });
    assert.deepEqual(raro, { veredicto: 'posible_troll', senales: ['comentario negativo en castellano', 'sin foto de perfil', 'sigue a 900 y lo siguen 120'] });
    // Positivo, con el mismo perfil: no es troll.
    assert.equal(pr.evaluarPerfil('juan', { ...vecino, posteos: 3, seguidores: 30, conFoto: false }, { comentarios: [{ texto: 'Muy bien la obra de la plaza', tono: 'positivo', sobrePosteo: true, temaId: 1 }], publicaciones: 5 }).veredicto, 'normal');
  });

  test('una verificada nunca es posible bot; una que no vino, no existe', () => {
    assert.equal(pr.evaluarPerfil('medio12345', { existe: true, seguidores: 2, posteos: 0, verificada: true }).veredicto, 'normal');
    assert.equal(pr.evaluarPerfil('x', null).veredicto, 'no_existe');
    assert.equal(pr.evaluarPerfil('x', { existe: false }).veredicto, 'no_existe');
  });

  test('usuario con muchos números y normalización', () => {
    assert.ok(pr.usuarioConMuchosNumeros('ana12345'));
    assert.ok(pr.usuarioConMuchosNumeros('a1b2c3d4'));
    assert.ok(!pr.usuarioConMuchosNumeros('ana_1990x'));
    assert.equal(pr.normalizarUsuario('@Ana.B'), 'ana.b');
    assert.equal(pr.normalizarUsuario('con espacio'), null);
  });

  test('lotes de 10 y vigencia de 30 días', () => {
    assert.deepEqual(pr.enLotes([1, 2, 3], 2), [[1, 2], [3]]);
    const ahora = Date.parse('2026-12-18T12:00:00Z');
    assert.ok(pr.vigente('2026-12-01T12:00:00Z', ahora));
    assert.ok(!pr.vigente('2026-11-01T12:00:00Z', ahora));
    assert.ok(!pr.vigente('no', ahora));
  });

  test('el rol admin alcanza para todo lo del operador', () => {
    assert.ok(hasRole('admin', 'operador'));
    assert.ok(hasRole('admin', 'admin'));
    assert.ok(!hasRole('operador', 'admin'));
  });
});

describe('la ruta', { concurrency: false }, () => {
  const T0 = Date.parse('2026-12-10T12:00:00.000Z');
  const en = (h) => new Date(T0 + h * 3600e3).toISOString();
  let server;
  let base;
  let rol = 'admin';
  let id;
  let pedidas = [];

  before(async () => {
    id = db.startAnalisis({ plataforma: 'instagram', url: 'https://www.instagram.com/p/PERF1/' });
    const comentarios = [
      { usuario: 'vecino1', fecha: en(1) },
      { usuario: 'user84729103', fecha: en(7) },
      { usuario: 'user84729177', fecha: en(8) },
      { usuario: 'user84729103', fecha: en(9) },
      { usuario: 'marta.liniers', fecha: en(10) },
    ].map((c, i) => ({ n: i + 1, verificada: false, likes: 0, texto: 't', tono: 'negativo', ...c }));
    db.finishAnalisis(id, 'instagram', {
      analizados: 5,
      tonos: { positivos: 0, neutrales: 0, negativos: 5, ruido: 0 },
      resultado: { lecturaEstrategica: 'x' },
      temas: [],
      comentarios,
      cuando: { desde: en(0), hasta: en(10), unidadHoras: 6, tramos: [{ h: 0, n: 1 }, { h: 6, n: 4 }], pico: { indice: 1, h: 6, n: 4 }, conFecha: 5, total: 5 },
    });
    instagram.fetchProfileFacts = async (lote) => {
      pedidas.push(...lote);
      const perfiles = new Map();
      for (const u of lote) {
        if (u.startsWith('user')) perfiles.set(u, { existe: true, seguidores: 2, seguidos: 800, posteos: 0, conFoto: true, nombre: '', bio: '' });
        else perfiles.set(u, { existe: true, seguidores: 300, seguidos: 200, posteos: 40, conFoto: true, nombre: 'Marta', bio: 'x' });
      }
      return { perfiles, parcial: false, results: lote.length };
    };
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      req.auth = { email: 'a@test.local', role: rol };
      next();
    });
    analysisRoutes.register(app);
    await new Promise((r) => {
      server = app.listen(0, '127.0.0.1', r);
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server && server.close());

  const revisar = (body) =>
    fetch(`${base}/api/analisis/${id}/revisar-perfiles?plataforma=instagram`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  test('un operador no puede: 403', async () => {
    rol = 'operador';
    const r = await revisar({ franja: 1 });
    assert.equal(r.status, 403);
    rol = 'admin';
  });

  test('sin confirmar: cuántas cuentas y el costo, sin pedir nada', async () => {
    const r = await revisar({ franja: 1 });
    assert.equal(r.status, 200);
    const j = await r.json();
    assert.deepEqual({ cuentas: j.cuentas, yaRevisadas: j.yaRevisadas, aConsultar: j.aConsultar, fuera: j.fuera }, { cuentas: 3, yaRevisadas: 0, aConsultar: 3, fuera: 0 });
    assert.ok(j.usd > 0);
    assert.equal(pedidas.length, 0);
  });

  test('confirmado: consulta, guarda y la vista lo trae; la segunda vez no se paga', async () => {
    const j = await (await revisar({ franja: 1, confirmar: true })).json();
    assert.deepEqual(pedidas.sort(), ['marta.liniers', 'user84729103', 'user84729177']);
    assert.equal(j.perfiles.user84729103.veredicto, 'cuenta_bot');
    assert.equal(j.perfiles['marta.liniers'].veredicto, 'normal');
    assert.equal(j.franjaResumen.cuentas, 3);
    assert.equal(j.franjaResumen.revisadas, 3);
    assert.equal(j.franjaResumen.veredictos.cuenta_bot, 2);
    const otra = await (await revisar({ franja: 1 })).json();
    assert.equal(otra.yaRevisadas, 3);
    assert.equal(otra.aConsultar, 0);
    assert.equal(otra.usd, 0);
    const a = await (await fetch(`${base}/api/analisis/${id}?plataforma=instagram`)).json();
    assert.equal(a.vista.perfiles.user84729177.veredicto, 'cuenta_bot');
    assert.equal(a.vista.perfiles.vecino1, undefined, 'el de otra franja no se revisó');
    assert.deepEqual(a.vista.tiempo.cuando.tramos[1].perfiles, j.franjaResumen, 'la vista trae lo revisado de cada franja');
    assert.equal(a.vista.tiempo.cuando.tramos[0].perfiles.revisadas, 0);
    assert.equal(db.countPublicacionesPorUsuario('instagram', ['USER84729103', 'nadie']).get('user84729103'), 1);
    assert.equal(db.countPublicacionesPorUsuario('instagram', ['nadie']).size, 0);
  });

  test('una franja que no existe: 400', async () => {
    assert.equal((await revisar({ franja: 9 })).status, 400);
  });
});
