// ==========================================================================
// recalc-account-stats.js
// --------------------------------------------------------------------------
// Fuerza el recálculo del benchmark de una cuenta puntual, de TODO el
// universo de cuentas (trackeadas + las que aparecen en detected_posts por
// hashtag), o de las que quedaron pendientes de una corrida anterior que se
// cortó por cuota de Apify — sin importar cuán reciente sea su computed_at
// ni si la cuenta apareció con posteos nuevos (el ciclo automático solo
// recalcula cuentas que aparecen en el monitoreo, y escalonado — ver
// src/accountStats.js).
//
// Cada cuenta hace UNA sola pasada de Apify que sirve para tres cosas a la
// vez: benchmark (medianas, con fallback a mediana global si falta el tipo),
// seguidores, y actualizar likes/comments/post_type de los posteos ya
// guardados que volvieron a aparecer en el scraping. Con BENCHMARK_MODE=details
// (default) las cuentas van de a 10 por corrida del actor oficial, 0,0023 usd
// cada una; con "posteos", una consulta por cuenta con el actor del monitoreo.
// Una cuenta que no viene en la respuesta no cambia nada la primera vez.
//
//   node scripts/recalc-account-stats.js <cuenta>        # una cuenta puntual
//   node scripts/recalc-account-stats.js --todas          # todo el universo, pide confirmación
//   node scripts/recalc-account-stats.js --todas --si     # sin pedir confirmación
//   node scripts/recalc-account-stats.js --pendientes     # solo las de scripts/pendientes-benchmark.txt
//   node scripts/recalc-account-stats.js --pendientes --si
//
// Si Apify devuelve "Monthly usage hard limit exceeded" (cuota mensual
// agotada), la corrida corta ahí mismo — seguir intentando con el resto solo
// generaría el mismo 403 uno por uno — y reescribe
// scripts/pendientes-benchmark.txt con las cuentas que quedaron sin
// procesar, para que el próximo intento arranque justo ahí.
// ==========================================================================

require('dotenv').config();

const fs = require('fs');
const path = require('path');
const readline = require('node:readline/promises');
const { stdin, stdout } = require('node:process');

const accountStats = require('../src/accountStats');
const db = require('../src/db');
const { getPlatform } = require('../src/platforms');
const { usdForItems } = require('../src/apifyCost');
const { isQuotaExceeded } = require('../src/platforms/errors');
const { runWithContext } = require('../src/usageContext');

// Este script es solo de Instagram (la única plataforma con benchmark). La
// plataforma se pasa explícita en cada llamada: ninguna función tiene
// default a Instagram.
const PLATAFORMA = 'instagram';

const PENDIENTES_PATH = path.join(__dirname, 'pendientes-benchmark.txt');

function parseArgs(argv) {
  const args = argv.slice(2);
  return {
    todas: args.includes('--todas'),
    pendientes: args.includes('--pendientes'),
    si: args.includes('--si'),
    account: args.find((a) => !a.startsWith('--')) || null,
  };
}

async function confirm(promptText) {
  const rl = readline.createInterface({ input: stdin, output: stdout });
  try {
    const answer = await rl.question(`${promptText} `);
    return /^s(i|í)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function readPendientesFile() {
  if (!fs.existsSync(PENDIENTES_PATH)) return [];
  return fs
    .readFileSync(PENDIENTES_PATH, 'utf8')
    .split('\n')
    .map((line) => line.trim().replace(/^@/, ''))
    .filter(Boolean);
}

function writePendientesFile(accounts) {
  fs.writeFileSync(PENDIENTES_PATH, accounts.map((a) => `${a}\n`).join(''), 'utf8');
}

async function recalcOne(account, { index, total } = {}) {
  const prefix = index && total ? `[${index}/${total}] ` : '';
  console.log(`${prefix}@${account}...`);

  const result = await accountStats.computeAccountStats(account, PLATAFORMA);
  printResult(result);
  return result;
}

/** La línea de una cuenta ya calculada (o que no vino en la respuesta). */
function printResult(result) {
  if (result.pending) {
    console.log('  no vino en la respuesta: no se guardó nada (a la segunda vez seguida queda la marca del intento).');
    return;
  }
  let refLine = 'sin datos suficientes (menos de 5 posteos recientes)';
  if (result.groupsSaved > 0) {
    refLine = `${result.groupsSaved} grupo(s) con referencia guardada`;
  } else if (result.referenceKept) {
    refLine += ', referencia anterior conservada';
  }

  console.log(
    `  ${result.fetched} posteos traídos, ${result.recent} de los últimos 3 meses, ${refLine}, ` +
      `seguidores: ${result.followersFound ? 'sí' : 'no'}, ${result.postsUpdated} posteo(s) con métricas actualizadas.`
  );
}

/**
 * Después de procesar una lista: confirma si el objetivo se cumplió,
 * recorriendo detected_posts con la MISMA clasificación que usa
 * /api/monitoring/posts (server.js) — así el número coincide exactamente
 * con lo que va a mostrar la tabla.
 */
function printGoalCheck() {
  const { posts, total } = db.listDetectedPosts({ page: 1, pageSize: 1_000_000, plataforma: PLATAFORMA });
  const statsMap = accountStats.buildAccountStatsMap();

  let withBenchmark = 0;
  let withFollowers = 0;
  let highlightCandidates = 0;
  let basisTipo = 0;
  let basisGlobal = 0;

  for (const post of posts) {
    const benchmark = accountStats.classifyPostAgainstBenchmark({
      account: post.account,
      plataforma: PLATAFORMA,
      postType: post.post_type,
      likes: post.likes,
      comments: post.comments,
      statsMap,
    });

    const likesReal = benchmark.likes.level !== 'sin-referencia';
    const commentsReal = benchmark.comments.level !== 'sin-referencia';
    if (likesReal || commentsReal) {
      withBenchmark += 1;
      // El basis es el mismo para likes y comments (viene de la misma fila
      // de account_stats) — con que una de las dos sea real alcanza para leerlo.
      const basis = (likesReal && benchmark.likes.basis) || (commentsReal && benchmark.comments.basis);
      if (basis === 'tipo') basisTipo += 1;
      else if (basis === 'global') basisGlobal += 1;
    }
    if (post.followers != null) withFollowers += 1;

    // Mismo criterio que las tarjetas "Se despegaron" del frontend: alcance
    // alto según la regla con colchón y piso (src/reachRule.js), por likes o
    // por comentarios; con una sola métrica con referencia alcanza.
    if (benchmark.top && benchmark.top.level === 'alto') highlightCandidates += 1;
  }

  console.log('\n--- Chequeo del objetivo ---');
  console.log(`Posteos con benchmark disponible (likes o comentarios): ${withBenchmark} de ${total}`);
  console.log(`  de esos, por tipo exacto: ${basisTipo} · por mediana global (fallback): ${basisGlobal}`);
  console.log(`Posteos con seguidores (no nulo): ${withFollowers} de ${total}`);
  console.log(`Posteos con alcance alto (candidatos a "Se despegaron"): ${highlightCandidates} de ${total}`);
}

/**
 * Procesa una lista de cuentas (todo el universo, o solo las pendientes).
 * @returns {Promise<{ quotaExceeded: boolean }>}
 */
async function runAccountList(accounts, { si, sourceLabel } = {}) {
  if (accounts.length === 0) {
    console.log('No hay cuentas para procesar.');
    return { quotaExceeded: false };
  }

  // Con BENCHMARK_MODE=details cada cuenta es UN resultado del actor oficial,
  // en lotes. Con "posteos": con apidojo, UNA consulta de perfil que ya trae
  // los seguidores; con el oficial, resultados más una consulta de perfil
  // aparte por cuenta.
  const ig = getPlatform('instagram');
  const porLotes = accountStats.usesProfiles(ig);
  const porCorrida = porLotes ? accountStats.BENCHMARK_PROFILES_PER_RUN : 1;
  const estimate = porLotes
    ? `${accounts.length} perfiles con apify~instagram-scraper, en lotes de ${porCorrida} ≈ US$ ${usdForItems(accounts.length).toFixed(4)} (los seguidores vienen en el perfil).`
    : ig.provider === 'apidojo'
      ? `${accounts.length} consultas de perfil de ${accountStats.BENCHMARK_POST_LIMIT} posteos (actor ${ig.actorId}; los seguidores vienen en la misma consulta).`
      : `hasta ${accounts.length} x ${accountStats.BENCHMARK_POST_LIMIT} resultados de Apify, más ${accounts.length} consultas de perfil (actor ${ig.actorId}).`;
  console.log(`Se van a procesar ${accounts.length} cuentas${sourceLabel ? ` (${sourceLabel})` : ''}. Estimado: ${estimate}`);
  if (!si) {
    const ok = await confirm('¿Continuar? (S/N)');
    if (!ok) {
      console.log('Cancelado.');
      return { quotaExceeded: false };
    }
  }

  let computed = 0;
  let insufficientData = 0;
  let failed = 0;
  let withoutFollowers = 0;
  let postsUpdated = 0;
  let apifyResultsConsumed = 0;
  let profileChecks = 0;
  let profileResults = 0;
  let sinRespuesta = 0;
  let quotaExceeded = false;

  const sumar = (result) => {
    if (result.pending) {
      sinRespuesta += 1;
      return;
    }
    if (result.groupsSaved > 0) computed += 1;
    else insufficientData += 1;
    if (!result.followersFound) withoutFollowers += 1;
    postsUpdated += result.postsUpdated;
    apifyResultsConsumed += result.fetched;
    profileChecks += result.followersChecked;
  };

  /** Un lote de perfiles (BENCHMARK_MODE=details): una corrida, una línea por cuenta. */
  const recalcLote = async (lote, desde) => {
    const { outcomes, results } = await accountStats.computeAccountStatsBatch(lote, PLATAFORMA);
    profileResults += results;
    outcomes.forEach((o, k) => {
      console.log(`[${desde + k + 1}/${accounts.length}] @${o.account}...`);
      if (o.failed) {
        failed += 1;
        console.error(`  @${o.account}: no se pudo guardar.`);
        return;
      }
      const result = o.result || { pending: true };
      printResult(result);
      sumar(result);
    });
  };

  for (let i = 0; i < accounts.length; i += porCorrida) {
    const lote = accounts.slice(i, i + porCorrida);
    const account = lote.length === 1 ? lote[0] : `${lote[0]} y ${lote.length - 1} más`;
    try {
      if (porLotes) await recalcLote(lote, i);
      else sumar(await recalcOne(lote[0], { index: i + 1, total: accounts.length }));
    } catch (err) {
      if (isQuotaExceeded(err)) {
        // Se agotó la cuota mensual de Apify: seguir con las que faltan
        // solo generaría el mismo 403 una por una. Corta acá — la cuenta
        // que acaba de fallar tampoco se procesó, así que también queda
        // pendiente.
        const remaining = accounts.slice(i);
        writePendientesFile(remaining);
        quotaExceeded = true;
        console.log(
          `\nCuota de Apify agotada. Quedan ${remaining.length} cuentas pendientes en ` +
            `scripts/pendientes-benchmark.txt`
        );
        break;
      }
      // Una cuenta (o un lote) que falla por otro motivo (privada, borrada,
      // error puntual de Apify) nunca aborta la corrida — se loguea y se sigue.
      failed += lote.length;
      console.error(`  @${account}: falló — ${err.message}`);
    }
  }

  console.log('\n--- Resumen ---');
  console.log(`Calculadas: ${computed}`);
  console.log(`Sin stats (menos de 5 posteos recientes): ${insufficientData}`);
  console.log(`Fallaron: ${failed}`);
  if (sinRespuesta > 0) console.log(`No vinieron en la respuesta: ${sinRespuesta}`);
  console.log(`Sin seguidores (fetch fallido o cuenta privada): ${withoutFollowers}`);
  console.log(`Posteos actualizados: ${postsUpdated}`);
  console.log(
    porLotes
      ? `Resultados de Apify consumidos: ${profileResults} perfiles`
      : `Resultados de Apify consumidos: ${apifyResultsConsumed} posteos + ${profileChecks} consultas de perfil`
  );

  printGoalCheck();

  return { quotaExceeded };
}

async function main() {
  const { todas, pendientes, si, account } = parseArgs(process.argv);

  if (account) {
    await recalcOne(account.replace(/^@/, ''));
    return;
  }

  if (pendientes) {
    const accounts = readPendientesFile();
    if (accounts.length === 0) {
      console.log('scripts/pendientes-benchmark.txt no existe o está vacío — no hay nada pendiente.');
      return;
    }
    const { quotaExceeded } = await runAccountList(accounts, { si, sourceLabel: 'pendientes' });
    // Si terminó la lista sin volver a chocar con la cuota, ya no queda
    // nada pendiente — se limpia el archivo para que el próximo
    // --pendientes no vuelva a intentar cuentas ya resueltas.
    if (!quotaExceeded) writePendientesFile([]);
    return;
  }

  if (todas) {
    await runAccountList(accountStats.buildAccountUniverse(PLATAFORMA), { si });
    return;
  }

  console.log(
    [
      'Uso:',
      '  node scripts/recalc-account-stats.js <cuenta>        # una cuenta puntual',
      '  node scripts/recalc-account-stats.js --todas          # todo el universo (trackeadas + detected_posts), pide confirmación',
      '  node scripts/recalc-account-stats.js --todas --si     # sin pedir confirmación',
      '  node scripts/recalc-account-stats.js --pendientes     # solo las de scripts/pendientes-benchmark.txt',
      '  node scripts/recalc-account-stats.js --pendientes --si',
    ].join('\n')
  );
}

// Fase 'recalc-script' para el registro de gasto en Apify (src/apifyCost.js).
runWithContext({ phase: 'recalc-script' }, () => main()).catch((err) => {
  console.error(err.userMessage || err.message);
  process.exit(1);
});
