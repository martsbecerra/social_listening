// ==========================================================================
// anthropicProvider.js — API de Anthropic (SDK oficial).
// --------------------------------------------------------------------------
// Dos modos de uso, en espejo con openrouterProvider.js, con el mismo modelo:
//   - requestStructuredAnalysis: Structured Outputs (análisis de post y
//                                clasificador del monitoreo); una respuesta
//                                cortada por el tope de salida no se
//                                reintenta y todo error lleva lo ya gastado
//                                (ver ./errors.js)
//   - requestText:               texto plano (reclamos, importador)
// ==========================================================================

const Anthropic = require('@anthropic-ai/sdk');
const { jsonSchemaOutputFormat } = require('@anthropic-ai/sdk/helpers/json-schema');
const { ANALYSIS_JSON_SCHEMA } = require('../analysisSchema');
const { addTokenUsage, fromAnthropicUsage } = require('./usage');
const { getAnalysisModel } = require('./providerConfig');
const { SALIDA_CORTADA, salidaCortadaError, conGasto, cuentaCaidaAnthropic } = require('./errors');
const { contenidoAnthropic } = require('./imagenes');

const client = new Anthropic();
const STRUCTURED_OUTPUT_MAX_ATTEMPTS = 2;

/**
 * Opciones de request del SDK: `timeoutMs` (el clasificador pasa 60 s; sin
 * él, el default del SDK, 10 min). Los reintentos ante 429/5xx/red ya los
 * hace el SDK (maxRetries 2), en espejo con openrouterProvider.js.
 */
function requestOptions(timeoutMs) {
  return Number.isFinite(timeoutMs) && timeoutMs > 0 ? { timeout: timeoutMs } : undefined;
}

/** El JSON del primer bloque de texto de la respuesta, o null (vacío o inválido). */
function parseTextContent(message) {
  const bloque = (Array.isArray(message && message.content) ? message.content : []).find((b) => b && b.type === 'text');
  if (!bloque || typeof bloque.text !== 'string' || !bloque.text.trim()) return null;
  try {
    return JSON.parse(bloque.text);
  } catch {
    return null;
  }
}

async function requestStructuredAnalysis({ system, userPrompt, schema, model: modelOverride, maxTokens = 8000, timeoutMs, images = null, cache = null }) {
  // Como en OpenRouter: quien llama puede elegir el modelo (src/filtroBarato.js).
  const model = (modelOverride || '').trim() || getAnalysisModel('anthropic');

  const requestParams = {
    model,
    max_tokens: maxTokens,
    // Con caché ({ marca, sesion }, ./cache.js), un bloque marcado; el
    // session_id es solo de OpenRouter (acá hay un solo proveedor).
    system: cache ? [{ type: 'text', text: system, cache_control: { ...cache.marca } }] : system,
    // Con imágenes (./imagenes.js), bloques: las imágenes y después el texto.
    messages: [{ role: 'user', content: contenidoAnthropic(userPrompt, images) }],
    output_config: {
      format: jsonSchemaOutputFormat(schema || ANALYSIS_JSON_SCHEMA),
    },
  };

  let lastError;
  let usage = null;
  for (let attempt = 1; attempt <= STRUCTURED_OUTPUT_MAX_ATTEMPTS; attempt++) {
    try {
      // create y el JSON a mano, no messages.parse: parse tira con un JSON a
      // medias antes de devolver el mensaje, y se perdían el uso y el
      // stop_reason (una respuesta cortada se reintentaba igual).
      const message = await client.messages.create(requestParams, requestOptions(timeoutMs));
      const callUsage = fromAnthropicUsage(message.usage);
      if (callUsage) usage = usage ? addTokenUsage(usage, callUsage) : callUsage;
      const parsed = parseTextContent(message);
      if (parsed != null) {
        return { parsed, usage, attempts: attempt };
      }
      // Cortada por el tope de salida: otro intento igual se corta igual.
      if (message.stop_reason === 'max_tokens') throw salidaCortadaError(maxTokens);
      lastError = new Error('contenido vacío o JSON inválido');
    } catch (err) {
      lastError = err;
      if (err && err.code === SALIDA_CORTADA) throw conGasto(err, usage);
      // Cuenta caída (sin saldo, límite de gasto, clave): otro intento da lo mismo.
      if (err && cuentaCaidaAnthropic(err.status, err.error?.error?.message, err.error?.error?.type)) throw conGasto(mapAnthropicError(err), usage);
      console.warn(
        `Anthropic structured output intento ${attempt}/${STRUCTURED_OUTPUT_MAX_ATTEMPTS} falló:`,
        err.message
      );
      if (attempt === STRUCTURED_OUTPUT_MAX_ATTEMPTS) {
        throw conGasto(mapAnthropicError(err), usage);
      }
    }
  }

  const e = new Error(`Structured output falló: ${lastError?.message || 'desconocido'}`);
  e.userMessage =
    'El servicio de análisis no devolvió un resultado válido. Intentá de nuevo en unos minutos.';
  throw conGasto(e, usage);
}

/**
 * Texto plano, sin schema — subcategoría de reclamos e importador. No
 * reintenta ni traga errores: quien llama decide qué hacer.
 * @returns {Promise<{ text: string, usage: import('./usage').TokenUsage | null }>}
 */
async function requestText({ system, userPrompt, maxTokens = 200, timeoutMs }) {
  const model = getAnalysisModel('anthropic');

  let message;
  try {
    message = await client.messages.create(
      {
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: 'user', content: userPrompt }],
      },
      requestOptions(timeoutMs)
    );
  } catch (err) {
    throw mapAnthropicError(err);
  }

  const text = message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('\n')
    .trim();

  return { text, usage: fromAnthropicUsage(message.usage) };
}

function mapAnthropicError(err) {
  console.error('Error llamando a Claude:', err);
  const e = new Error(`Claude falló: ${err.message}`);
  e.isApiFailure = true;
  e.status = err.status;
  const mensajeApi = err.error?.error?.message || '';
  // Sin saldo, con el límite de gasto lleno o la clave rechazada: el
  // monitoreo deja de llamar al modelo por lo que queda de la corrida.
  const caida = cuentaCaidaAnthropic(err.status, mensajeApi, err.error?.error?.type);
  if (caida) e.cuentaCaida = caida;
  if (err.status === 401) {
    // El nombre de la variable, solo en el log: el userMessage va al navegador.
    console.error('[llm] Anthropic rechazó la clave: revisá ANTHROPIC_API_KEY en el .env.');
    e.userMessage = 'La clave de Anthropic del servidor es inválida. Falta configuración del servidor.';
  } else if (err.status === 400 && /credit balance is too low/i.test(mensajeApi)) {
    e.userMessage =
      'Tu cuenta de Anthropic no tiene crédito suficiente. Cargá saldo en https://console.anthropic.com/settings/billing e intentá de nuevo.';
  } else if (caida && caida.motivo === 'limite') {
    e.userMessage = 'La cuenta de Anthropic llegó a su límite de gasto. Hay que subirlo en la consola de Anthropic o esperar a que se renueve.';
  } else if (err.status === 429) {
    e.userMessage = 'Se alcanzó el límite de uso de Claude por el momento. Esperá unos minutos e intentá de nuevo.';
  } else if (err.userMessage) {
    e.userMessage = err.userMessage;
  } else {
    e.userMessage = 'El servicio de análisis (Claude) falló. Intentá de nuevo en unos minutos.';
  }
  return e;
}

module.exports = { requestStructuredAnalysis, requestText };
