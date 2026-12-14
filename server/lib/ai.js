// Claude (Anthropic API) access for AI suggestions: request triage and dispatch guidance.
// Optional: without the SDK installed or without ANTHROPIC_API_KEY the app works the same,
// and the AI buttons explain why they are off. Suggestions are never applied without a person.
import { config } from '../config.js';
import { getSetting } from './settings.js';

let clientPromise = null;

async function loadClient() {
  if (!clientPromise) {
    clientPromise = (async () => {
      if (!config.ai.apiKey) return { error: 'ai_not_configured' };
      try {
        const { default: Anthropic } = await import('@anthropic-ai/sdk');
        return { client: new Anthropic({ apiKey: config.ai.apiKey, timeout: 120000, maxRetries: 2 }) };
      } catch {
        return { error: 'ai_sdk_missing' };
      }
    })();
  }
  return clientPromise;
}

/** For tests: replace the client (or reset to the real one with null). */
export function setAiClientForTests(client) {
  clientPromise = client ? Promise.resolve({ client }) : null;
}

export async function aiStatus(db) {
  if (!getSetting(db, 'ai.enabled')) return { available: false, reason: 'ai_disabled' };
  const c = await loadClient();
  return c.client ? { available: true, model: config.ai.model } : { available: false, reason: c.error };
}

export class AiError extends Error {
  constructor(code) { super(code); this.code = code; }
}

/**
 * One structured call: returns the parsed JSON object that matches `schema`.
 * Uses server-side refusal fallbacks and a JSON schema output format.
 */
export async function askJson(db, { system, content, schema, effort = 'medium' }) {
  if (!getSetting(db, 'ai.enabled')) throw new AiError('ai_disabled');
  const c = await loadClient();
  if (!c.client) throw new AiError(c.error);
  let res;
  try {
    res = await c.client.beta.messages.create({
      model: config.ai.model,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort, format: { type: 'json_schema', schema } },
      system,
      messages: [{ role: 'user', content }],
    });
  } catch (e) {
    console.error('[ai] request failed:', e?.status ?? '', e?.message ?? e);
    throw new AiError(e?.status === 401 || e?.status === 403 ? 'ai_auth_failed' : e?.status === 429 ? 'ai_rate_limited' : 'ai_unavailable');
  }
  if (res.stop_reason === 'refusal') throw new AiError('ai_refused');
  if (res.stop_reason === 'max_tokens') throw new AiError('ai_incomplete');
  const text = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  try {
    return JSON.parse(text);
  } catch {
    throw new AiError('ai_bad_output');
  }
}

/** JSON schema helpers (structured outputs require closed objects with every property listed as required). */
export const obj = (properties) => ({ type: 'object', additionalProperties: false, properties, required: Object.keys(properties) });
export const strT = { type: 'string' };
export const intT = { type: 'integer' };
export const enumT = (values) => ({ type: 'string', enum: values });
export const arr = (items) => ({ type: 'array', items });
export const ml = obj({ ar: strT, en: strT, ur: strT });
