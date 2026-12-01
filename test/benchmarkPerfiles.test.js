'use strict';

// Benchmark por perfiles en lotes (BENCHMARK_MODE=details, el default): el
// interruptor, fetchProfiles contra la respuesta real de 3 perfiles (prueba
// autorizada del 30/11/2026, anonimizada en
// test/fixtures/apify/perfiles-details.json), el ciclo en lotes, las cuentas
// que no vienen, un lote que falla, la cuota y el registro del gasto. Sin
// red: fetch simulado o fetchProfiles stubeado. Base y config temporales. El
// camino anterior (posteos) sigue en accountStats.test.js y
// parallelRefresh.test.js.

const fs = require('fs');
const os = require('os');
const path = require('path');

delete process.env.BENCHMARK_MODE; // vacío = details
delete process.env.MAX_ACCOUNTS_PER_CYCLE;
for (const key of ['APIFY_PLAN', 'APIFY_RATE_FREE', 'APIFY_RATE_STARTER', 'APIFY_RATE_SCALE']) delete process.env[key];
process.env.APIFY_API_TOKEN = 'token-de-test';
process.env.APIFY_RETRY_DELAY_MS = '5';
process.env.APIFY_POLL_RETRY_MS = '1';
// El flujo asincrónico es de fetchProfiles, no de esta variable.
process.env.APIFY_REAL_COST = '0';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-benchmark-perfiles-'));
process.env.MONITORING_DB_PATH = path.join(tmp, 'monitoring.db');
process.env.MONITORING_CONFIG_PATH = path.join(tmp, 'monitoring.json');
process.env.MONITORING_X_CONFIG_PATH = path.join(tmp, 'monitoring-x.json');
fs.writeFileSync(process.env.MONITORING_CONFIG_PATH, JSON.stringify({ instagram: { accounts: [], keywords: [] } }, null, 2) + '\n');

const { describe, test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const db = require('../src/db');
const accountStats = require('../src/accountStats');
const apifyCost = require('../src/apifyCost');
const { runWithContext } = require('../src/usageContext');
const { resolveBenchmarkMode, BENCHMARK_MODES, DEFAULT_BENCHMARK_MODE, describeBenchmarkMode } = require('../src/benchmarkMode');
const { getPlatform } = require('../src/platforms');
const instagram = getPlatform('instagram');
const raw = new DatabaseSync(process.env.MONITORING_DB_PATH);

const DAY_MS = 24 * 60 * 60 * 1000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY_MS).toISOString();

// Las fechas de la fixture, corridas para que la publicación más nueva sea
// de hace un rato: la ventana de 90 días se mide contra el reloj de verdad.
const FIXTURE = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'apify', 'perfiles-details.json'), 'utf8'));
const corrida = Date.now() - 60 * 60 * 1000 - Math.max(...FIXTURE.flatMap((p) => p.latestPosts.map((x) => Date.parse(x.timestamp))));
const PERFILES = FIXTURE.map((p) => ({ ...p, latestPosts: p.latestPosts.map((x) => ({ ...x, timestamp: new Date(Date.parse(x.timestamp) + corrida).toISOString() })) }));

const realFetchProfiles = instagram.fetchProfiles;
const realFetch = global.fetch;
instagram.scrapeAccount = async (account) => {
  throw new Error(`scrapeAccount(@${account}) no debería llamarse con BENCHMARK_MODE=details`);
};
instagram.fetchAccountFollowers = async (account) => {
  throw new Error(`fetchAccountFollowers(@${account}) no debería llamarse: los seguidores vienen en el perfil`);
};

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

/** Simula arrancar un run, seguirlo y bajar su dataset. */
function apify({ items = [], status = 'SUCCEEDED', startStatus = 201, startBody = null } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, body: opts.body ? JSON.parse(opts.body) : null });
    if (/\/acts\/[^/]+\/runs/.test(u)) {
      return startBody ? json(startBody, startStatus) : json({ data: { id: 'run-1', status: 'RUNNING', defaultDatasetId: 'ds-1' } }, startStatus);
    }
    if (/\/actor-runs\/run-1/.test(u)) return json({ data: { id: 'run-1', status, defaultDatasetId: 'ds-1' } });
    if (/\/datasets\/ds-1\/items/.test(u)) return json(items);
    throw new Error(`pedido no simulado: ${u}`);
  };
  return calls;
}

function insertPost(id, account, { detectedDaysAgo = 0, postedDaysAgo = 70, likes = 10, comments = 2 } = {}) {
  assert.equal(
    db.saveDetectedPost({
      id,
      account,
      url: `https://www.instagram.com/p/${id}/`,
      caption: 'obras',
      matchedReason: 'test',
      likes,
      comments,
      postedAt: iso(postedDaysAgo),
      title: 't',
      sentiment: 'neutral',
      postType: null,
      followers: null,
      plataforma: 'instagram',
    }),
    true
  );
  raw.prepare('UPDATE detected_posts SET detected_at = ? WHERE id = ?').run(iso(detectedDaysAgo), id);
}

/** n publicaciones recientes de una cuenta, en la forma del adapter. */
const muestra = (account, n = 6) =>
  Array.from({ length: n }, (_, i) => ({ id: `${account}-m${i}`, account, likes: 100 + i, comments: 10 + i, postedAt: iso(i + 1), postType: 'imagen', followers: null }));
const ok = (account, n) => ({ status: 'ok', followers: 500, posts: muestra(account, n) });
const enCola = () => db.listAccountBenchmarkActivity('instagram', 30).filter((r) => r.eligibleSince).map((r) => r.account);

beforeEach(() => {
  for (const t of ['detected_posts', 'account_stats', 'account_followers', 'apify_calls', 'refresh_state']) raw.prepare(`DELETE FROM ${t}`).run();
  instagram.fetchProfiles = async () => {
    throw new Error('fetchProfiles sin stub');
  };
  global.fetch = async (u) => {
    throw new Error(`sin red: ${u}`);
  };
});

describe('BENCHMARK_MODE', { concurrency: false }, () => {
  test('vacío es details, acepta mayúsculas y espacios, un valor desconocido tira con mensaje claro', () => {
    assert.deepEqual(BENCHMARK_MODES, ['details', 'posteos']);
    assert.equal(DEFAULT_BENCHMARK_MODE, 'details');
    assert.equal(resolveBenchmarkMode(''), 'details');
    assert.equal(resolveBenchmarkMode(null), 'details');
    assert.equal(resolveBenchmarkMode(' POSTEOS '), 'posteos');
    assert.throws(() => resolveBenchmarkMode('perfil'), (err) => {
      assert.match(err.userMessage, /BENCHMARK_MODE="perfil" no es válido/);
      return true;
    });
    assert.equal(accountStats.BENCHMARK_MODE, 'details');
    assert.match(describeBenchmarkMode('details'), /0,0023/);
    assert.match(describeBenchmarkMode('posteos'), /actor del monitoreo/);
    assert.equal(accountStats.usesProfiles(instagram), true);
    assert.equal(accountStats.usesProfiles({}), false, 'un adapter sin fetchProfiles va por scrapeAccount');
  });
});

describe('fetchProfiles (actor oficial, resultsType details)', { concurrency: false }, () => {
  test('la respuesta real: una corrida con todas las cuentas, seguidores, 12 publicaciones, likes ocultos en null, y la fila del gasto con su run', async () => {
    const calls = apify({ items: PERFILES });
    const { profiles, parcial, results } = await runWithContext({ phase: 'benchmark' }, () => realFetchProfiles(['cuenta_1', 'Cuenta_2', 'cuenta_3']));
    assert.equal(parcial, false);
    assert.equal(results, 3);
    // Siempre el oficial, con cualquier IG_ACTOR; el tope del run viaja en el POST.
    assert.match(calls[0].url, /\/acts\/apify~instagram-scraper\/runs\?timeout=240$/);
    assert.deepEqual(calls[0].body, {
      directUrls: ['https://www.instagram.com/cuenta_1/', 'https://www.instagram.com/Cuenta_2/', 'https://www.instagram.com/cuenta_3/'],
      resultsType: 'details',
      resultsLimit: 1,
    });
    assert.deepEqual([...profiles.keys()].sort(), ['cuenta_1', 'cuenta_2', 'cuenta_3']);
    assert.deepEqual([...profiles.values()].map((p) => [p.status, p.followers, p.posts.length]), [
      ['ok', 15678, 12],
      ['ok', 273855, 12],
      ['ok', 3690, 12],
    ]);
    const tres = profiles.get('cuenta_3').posts;
    assert.deepEqual(tres.slice(0, 4).map((p) => [p.likes, p.comments, p.postType]), [[null, 0, 'imagen'], [null, 3, 'imagen'], [null, 0, 'imagen'], [234, 14, 'reel']]);
    assert.ok(tres.some((p) => p.postType === 'carrusel'));
    assert.ok(tres.some((p) => p.account !== 'cuenta_3'), 'un posteo en colaboración conserva su dueño');
    assert.ok(profiles.get('cuenta_1').posts.every((p) => /^\d+$/.test(p.id) && Number.isFinite(Date.parse(p.postedAt))));

    const filas = raw.prepare('SELECT phase, actor, query_type, results_type, items, ok, usd, apify_run_id, estado FROM apify_calls').all();
    assert.equal(filas.length, 1);
    assert.deepEqual({ ...filas[0], usd: Number(filas[0].usd.toFixed(4)) }, {
      phase: 'benchmark', actor: 'apify~instagram-scraper', query_type: 'details', results_type: 'details', items: 3, ok: 1, usd: 0.0069, apify_run_id: 'run-1', estado: 'ok',
    });
  });

  test('sin cuentas no llama a nada; las repetidas se piden una vez', async () => {
    assert.deepEqual(await realFetchProfiles([]), { profiles: new Map(), parcial: false, results: 0 });
    const calls = apify({ items: [] });
    await realFetchProfiles(['a', 'A', ' a ', '']);
    assert.deepEqual(calls[0].body.directUrls, ['https://www.instagram.com/a/']);
  });

  test('cada cuenta con su estado: inexistente, privada y sin publicaciones, vacia; incompleta si no se sabe; un item de otra cuenta no cuenta', async () => {
    apify({
      items: [
        { inputUrl: 'https://www.instagram.com/no_existe/', url: 'https://www.instagram.com/no_existe/', error: 'not_found', errorDescription: 'x' },
        { username: 'privada', url: 'https://www.instagram.com/privada', private: true, followersCount: 77, postsCount: 40, latestPosts: [] },
        { username: 'nueva', private: false, followersCount: 3, postsCount: 0, latestPosts: [] },
        { username: 'cortada', private: false, followersCount: 900, postsCount: 50 },
        { inputUrl: 'https://www.instagram.com/bloqueada/', error: 'page_failed' },
        { username: 'ajena', private: false, followersCount: 1, postsCount: 1, latestPosts: [{ id: '1', likesCount: 1 }] },
        { inputUrl: 'https://www.instagram.com/renombrada/', username: 'otro_nombre', followersCount: 5, postsCount: 1, latestPosts: [{ id: '2', shortCode: 'b', likesCount: 4, commentsCount: 1, timestamp: iso(1), type: 'Video' }] },
        { username: 'repetida', error: 'page_failed' },
        { username: 'Repetida', followersCount: 8, postsCount: 1, latestPosts: [{ id: '3', shortCode: 'c', likesCount: 1, commentsCount: 1, timestamp: iso(1), type: 'Image' }] },
        null,
      ],
    });
    const { profiles } = await realFetchProfiles(['no_existe', 'privada', 'nueva', 'cortada', 'bloqueada', 'ausente', 'renombrada', 'repetida']);
    assert.deepEqual(Object.fromEntries([...profiles].map(([k, p]) => [k, [p.status, p.followers]])), {
      no_existe: ['vacia', null],
      privada: ['vacia', 77],
      nueva: ['vacia', 3],
      cortada: ['incompleta', 900],
      bloqueada: ['incompleta', null],
      renombrada: ['ok', 5],
      repetida: ['ok', 8],
    });
  });

  test('una corrida que Apify cortó entrega lo que dejó; sin nada, tira; la cuota, con su código', async () => {
    apify({ items: [PERFILES[0]], status: 'TIMED-OUT' });
    const cortada = await realFetchProfiles(['cuenta_1', 'cuenta_2']);
    assert.equal(cortada.parcial, true);
    assert.deepEqual([...cortada.profiles.keys()], ['cuenta_1']);
    const fila = raw.prepare('SELECT items, ok, usd, apify_run_id FROM apify_calls').get();
    assert.equal(fila.items, 1);
    assert.equal(fila.apify_run_id, 'run-1');
    assert.ok(fila.usd > 0, 'lo que dejó se cobró');

    apify({ items: [], status: 'FAILED' });
    await assert.rejects(realFetchProfiles(['cuenta_1']), /terminó en FAILED/);
    apify({ startStatus: 403, startBody: { error: { type: 'platform-feature-disabled', message: 'Monthly usage hard limit exceeded' } } });
    await assert.rejects(realFetchProfiles(['cuenta_1']), (err) => err.code === 'QUOTA_EXCEEDED');
  });
});

describe('benchmark por perfiles en el ciclo', { concurrency: false }, () => {
  test('con la respuesta real: medianas por tipo y general, seguidores y las métricas de lo ya guardado', async () => {
    instagram.fetchProfiles = realFetchProfiles;
    apify({ items: PERFILES });
    const guardado = PERFILES[1].latestPosts[0];
    insertPost(guardado.id, 'cuenta_2', { likes: 1, comments: 1 });
    insertPost('viejo-1', 'cuenta_1');
    insertPost('viejo-3', 'cuenta_3');
    const result = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.equal(result.recalculated, 3);
    assert.equal(result.resultsConsumed, 3, 'lo que cobra el actor: un resultado por perfil');
    assert.equal(result.followersChecked, 0);
    assert.equal(result.postsUpdated, 1);
    assert.deepEqual([...result.recalculatedAccounts.instagram].sort(), ['cuenta_1', 'cuenta_2', 'cuenta_3']);

    const post = raw.prepare('SELECT likes, comments, followers, post_type FROM detected_posts WHERE id = ?').get(guardado.id);
    assert.deepEqual({ ...post }, { likes: guardado.likesCount, comments: guardado.commentsCount, followers: 273855, post_type: 'reel' });
    for (const p of PERFILES) {
      const general = db.getAccountStats(p.username, 'instagram', null);
      const likes = p.latestPosts.map((x) => x.likesCount).filter((x) => x >= 0);
      assert.equal(general.nPosts, 12, p.username);
      assert.equal(general.medianLikes, accountStats.median(likes), `${p.username}: los likes ocultos no cuentan como 0`);
      assert.equal(general.medianComments, accountStats.median(p.latestPosts.map((x) => x.commentsCount)));
      const tipos = { reel: 'Video', imagen: 'Image', carrusel: 'Sidecar' };
      for (const [tipo, type] of Object.entries(tipos)) {
        const grupo = p.latestPosts.filter((x) => x.type === type);
        assert.equal((db.getAccountStats(p.username, 'instagram', tipo) || { nPosts: 0 }).nPosts, grupo.length >= 5 ? grupo.length : 0, `${p.username} ${tipo}`);
      }
      assert.equal(db.getAccountFollowers(p.username, 'instagram'), p.followersCount);
    }
    assert.deepEqual(enCola(), []);
  });

  test('en lotes de 10, en orden de llegada y con el tope por ciclo', async () => {
    for (let i = 0; i < 27; i += 1) insertPost(`p${i}`, `c${String(i).padStart(2, '0')}`, { detectedDaysAgo: 27 - i });
    const lotes = [];
    instagram.fetchProfiles = async (accounts) => {
      lotes.push(accounts);
      return { profiles: new Map(accounts.map((a) => [a, ok(a)])), parcial: false, results: accounts.length };
    };
    const result = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'], maxPerCycle: 23 });
    assert.equal(accountStats.BENCHMARK_PROFILES_PER_RUN, 10);
    assert.deepEqual(lotes.map((l) => l.length).sort((a, b) => b - a), [10, 10, 3]);
    assert.equal(lotes.flat().sort()[0], 'c00');
    assert.ok(!lotes.flat().includes('c23'), 'las más nuevas quedan para el ciclo siguiente');
    assert.equal(result.recalculated, 23);
    assert.equal(result.deferred, 4);
    assert.equal(result.resultsConsumed, 23);
    assert.deepEqual(enCola(), ['c23', 'c24', 'c25', 'c26']);
  });

  test('las medianas son las mismas que calcula el modo posteos con las mismas publicaciones', async () => {
    insertPost('x1', 'igual');
    instagram.fetchProfiles = async () => ({ profiles: new Map([['igual', { status: 'ok', followers: 9, posts: [...muestra('igual', 7), { id: 'vieja', likes: 9999, comments: 9999, postedAt: iso(120), postType: 'reel' }, { id: 'sin-tipo', likes: 5, comments: null, postedAt: iso(2), postType: null }] }]]), parcial: false, results: 1 });
    await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    const imagen = db.getAccountStats('igual', 'instagram', 'imagen');
    const general = db.getAccountStats('igual', 'instagram', null);
    assert.deepEqual([imagen.nPosts, imagen.medianLikes, imagen.medianComments], [7, 103, 13]);
    assert.deepEqual([general.nPosts, general.medianLikes, general.medianComments], [8, 102.5, 13], 'la de más de 90 días no entra; la sin tipo, solo en la general');
    assert.equal(db.getAccountStats('igual', 'instagram', 'reel'), null);
  });

  test('privada o inexistente: queda la marca del intento y conserva su referencia anterior', async () => {
    insertPost('p1', 'privada');
    insertPost('p2', 'conocida');
    db.upsertAccountStats({ account: 'conocida', plataforma: 'instagram', postType: null, nPosts: 12, medianLikes: 70, medianComments: 7, computedAt: iso(60) });
    instagram.fetchProfiles = async () => ({ profiles: new Map([['privada', { status: 'vacia', followers: 77, posts: [] }], ['conocida', { status: 'vacia', followers: null, posts: [] }]]), parcial: false, results: 2 });
    const result = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.equal(result.attemptsOnly, 2);
    assert.deepEqual(enCola(), []);
    assert.equal(db.getAccountStats('privada', 'instagram', null).nPosts, 0);
    assert.equal(db.getAccountFollowers('privada', 'instagram'), 77);
    assert.equal(db.getAccountStats('conocida', 'instagram', null).medianLikes, 70);
  });

  test('una cuenta que no viene (o viene sin sus publicaciones) sigue en la cola; a la segunda vez seguida queda la marca', async () => {
    insertPost('p1', 'ausente');
    insertPost('p2', 'cortada');
    insertPost('p3', 'sana');
    let vuelta = { sana: ok('sana'), cortada: { status: 'incompleta', followers: 900, posts: [] } };
    instagram.fetchProfiles = async () => ({ profiles: new Map(Object.entries(vuelta)), parcial: false, results: 2 });

    const uno = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.equal(uno.recalculated, 1);
    assert.deepEqual(enCola().sort(), ['ausente', 'cortada']);
    assert.equal(db.getAccountFollowers('cortada', 'instagram'), 900, 'los seguidores que sí vinieron se guardan');
    assert.equal(db.getAccountStats('ausente', 'instagram', null), null);

    // Vuelve bien en el medio: la cuenta de fallos arranca de cero.
    vuelta = { cortada: ok('cortada') };
    const dos = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.deepEqual(dos.recalculatedAccounts.instagram, ['cortada'], 'la marcada por no venir no se saltea en el refresco');
    assert.equal(dos.recalculated, 2);
    assert.equal(dos.attemptsOnly, 1);
    assert.deepEqual(enCola(), [], 'la que no vino dos veces quedó con su marca');
    assert.equal(db.getAccountStats('ausente', 'instagram', null).nPosts, 0);
    assert.deepEqual(db.listRefreshStateByPrefix('benchmark_sin_respuesta:'), []);
  });

  test('una corrida que Apify cortó no cuenta como una vez sin venir', async () => {
    insertPost('p1', 'ausente');
    instagram.fetchProfiles = async () => ({ profiles: new Map(), parcial: true, results: 1 });
    for (let i = 0; i < 3; i += 1) await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.deepEqual(enCola(), ['ausente']);
    assert.deepEqual(db.listRefreshStateByPrefix('benchmark_sin_respuesta:'), []);
  });

  test('un lote que falla deja a sus cuentas para el ciclo siguiente; los demás se guardan', async () => {
    for (let i = 0; i < 20; i += 1) insertPost(`p${i}`, `c${String(i).padStart(2, '0')}`, { detectedDaysAgo: 20 - i });
    instagram.fetchProfiles = async (accounts) => {
      if (accounts.includes('c00')) throw new Error('Apify respondió 502');
      return { profiles: new Map(accounts.map((a) => [a, ok(a)])), parcial: false, results: accounts.length };
    };
    const result = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] });
    assert.equal(result.recalculated, 10);
    assert.equal(result.quotaExceeded, false);
    assert.equal(enCola().length, 10);
    assert.ok(enCola().includes('c09'));
    assert.deepEqual(db.listRefreshStateByPrefix('benchmark_sin_respuesta:'), []);
  });

  test('cuota agotada: no se lanzan los lotes que faltan', async () => {
    for (let i = 0; i < 130; i += 1) insertPost(`p${i}`, `c${String(i).padStart(3, '0')}`, { detectedDaysAgo: 130 - i });
    let lanzados = 0;
    instagram.fetchProfiles = async () => {
      lanzados += 1;
      const err = new Error('cuota');
      err.code = 'QUOTA_EXCEEDED';
      throw err;
    };
    const result = await accountStats.refreshStaleAccountStats({ plataformas: ['instagram'], maxPerCycle: 130 });
    assert.equal(result.quotaExceeded, true);
    assert.equal(result.recalculated, 0);
    assert.equal(lanzados, accountStats.benchmarkLimiter.limit, 'solo los que ya estaban en vuelo');
    assert.equal(enCola().length, 130);
  });

  test('computeAccountStats y computeAccountStatsBatch exigen la plataforma; de a una también va por el perfil', async () => {
    await assert.rejects(accountStats.computeAccountStatsBatch(['a']), /falta plataforma/);
    instagram.fetchProfiles = async (accounts) => ({ profiles: new Map(accounts[0] === 'ausente' ? [] : [[accounts[0].toLowerCase(), ok(accounts[0])]]), parcial: false, results: 1 });
    const uno = await accountStats.computeAccountStats('Suelta', 'instagram');
    assert.equal(uno.groupsSaved, 2);
    assert.equal(uno.followersFound, true);
    const ausente = await accountStats.computeAccountStats('ausente', 'instagram');
    assert.equal(ausente.pending, true);
    assert.equal(ausente.groupsSaved, 0);
  });

  test('el gasto: la línea del ciclo y el total por fase lo cuentan como benchmark', async () => {
    instagram.fetchProfiles = realFetchProfiles;
    apify({ items: PERFILES });
    for (const p of PERFILES) insertPost(`g-${p.username}`, p.username);
    const runId = db.startMonitoringRun({ trigger: 'manual', plataforma: 'instagram' });
    await runWithContext({ runId, phase: 'benchmark' }, () => accountStats.refreshStaleAccountStats({ plataformas: ['instagram'] }));
    const closed = db.finishMonitoringRun(runId, {});
    assert.match(apifyCost.formatCycleCostLine(closed), /1 llamadas, 3 resultados ≈ US\$ 0\.01 \(monitoreo 0 · busqueda 0 · benchmark 3 · refresco 0\)/);
    // El costo real se concilia como el de cualquier corrida con id.
    raw.prepare('UPDATE apify_calls SET at = ?').run(new Date(Date.now() - 60 * 60 * 1000).toISOString());
    const conciliado = await apifyCost.reconcileRealCosts({ fetchRunCost: async (id) => ({ id, status: 'SUCCEEDED', usdReal: 0.0069, chargedEventCounts: { 'result-item': 3 }, finishedAt: new Date(Date.now() - 30 * 60 * 1000).toISOString() }) });
    assert.equal(conciliado.updated, 1);
    assert.equal(raw.prepare('SELECT usd_real FROM apify_calls').get().usd_real, 0.0069);
  });
});

test.after(() => {
  global.fetch = realFetch;
});
