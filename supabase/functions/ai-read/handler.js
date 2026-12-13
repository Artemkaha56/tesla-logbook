// ai-read: reads a photo or a text with Claude, ChatGPT or Gemini for a signed-in user.
//
// Server keys (Supabase → Edge Functions → Secrets):
//   ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY   — any one is enough
//   AI_PROVIDERS   order to try, e.g. "anthropic,openai,gemini" (default)
//   ANTHROPIC_MODEL / OPENAI_MODEL / GEMINI_MODEL       — optional model names
//   DAILY_LIMIT    AI requests per user per day on the server keys (default 50)
// A user may also send their own key (stored only in their browser); then server keys
// and the daily limit are not used.
import '../_shared/ai-providers.js';

const P = globalThis.TLAIProviders;
const MEDIA = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_B64 = 7_000_000; // about 5 MB of image
const MAX_PROMPT = 30_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: Object.assign({ 'content-type': 'application/json' }, CORS) });
}

function publishableKey(env, req) {
  const legacy = env('SUPABASE_ANON_KEY');
  if (legacy) return legacy;
  try {
    const o = JSON.parse(env('SUPABASE_PUBLISHABLE_KEYS') || '{}');
    const k = o.default || Object.values(o)[0];
    if (k) return k;
  } catch (e) { /* ignore */ }
  return env('SUPABASE_PUBLISHABLE_KEY') || req.headers.get('apikey') || '';
}

export function makeHandler({ env, fetchFn = fetch }) {
  return async function handle(req) {
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method !== 'POST') return json(405, { error: 'method' });

    const auth = req.headers.get('authorization') || '';
    if (!/^Bearer\s+\S+/i.test(auth)) return json(401, { error: 'auth' });
    const base = (env('SUPABASE_URL') || '').replace(/\/$/, '');
    const apikey = publishableKey(env, req);
    const sbHeaders = { authorization: auth, apikey, 'content-type': 'application/json' };

    // Who is calling? (works with both the legacy and the new JWT signing keys)
    let user;
    try {
      const r = await fetchFn(base + '/auth/v1/user', { headers: sbHeaders });
      if (!r.ok) return json(401, { error: 'auth' });
      user = await r.json();
    } catch (e) {
      return json(503, { error: 'auth_unavailable' });
    }
    if (!user || !user.id) return json(401, { error: 'auth' });

    let body;
    try { body = await req.json(); } catch (e) { return json(400, { error: 'bad_json' }); }
    const prompt = typeof body.prompt === 'string' ? body.prompt : '';
    if (!prompt || prompt.length > MAX_PROMPT) return json(400, { error: 'bad_prompt' });
    let image = null;
    if (body.image) {
      const d = body.image.data, m = body.image.media_type;
      if (typeof d !== 'string' || !MEDIA.includes(m) || d.length > MAX_IMAGE_B64 || !/^[A-Za-z0-9+/=]+$/.test(d.slice(0, 200))) {
        return json(400, { error: 'bad_image' });
      }
      image = { data: d, media_type: m };
    }
    const wanted = P.PROVIDERS.includes(body.provider) ? body.provider : 'auto';

    // 1) The user's own keys
    const own = {};
    for (const p of P.PROVIDERS) {
      const k = body.keys && body.keys[p];
      if (typeof k === 'string' && k.trim().length >= 10 && k.length < 400) own[p] = k.trim();
    }
    const ownModels = {};
    for (const p of P.PROVIDERS) {
      const m = body.models && body.models[p];
      if (typeof m === 'string' && /^[A-Za-z0-9._:\-\/]{2,80}$/.test(m)) ownModels[p] = m;
    }
    const order = (list, first) => (first !== 'auto' && list.includes(first) ? [first, ...list.filter((p) => p !== first)] : list);

    if (Object.keys(own).length) {
      const models = {};
      for (const p of P.PROVIDERS) models[p] = ownModels[p] || env(P.MODEL_ENV[p]) || P.DEFAULT_MODELS[p];
      const list = order(P.PROVIDERS.filter((p) => own[p]), wanted);
      try {
        const r = await P.callFirst(list, { keys: own, models, prompt, image, fetchFn });
        return json(200, { text: r.text, provider: r.provider, model: r.model, own: true });
      } catch (e) {
        return json(502, { error: 'ai_failed', details: e.errors || [] });
      }
    }

    // 2) Server keys with a daily limit
    const keys = {};
    for (const p of P.PROVIDERS) { const k = env(P.KEY_ENV[p]); if (k) keys[p] = k; }
    const configured = (env('AI_PROVIDERS') || P.PROVIDERS.join(','))
      .split(',').map((s) => s.trim().toLowerCase()).filter((p) => P.PROVIDERS.includes(p) && keys[p]);
    if (!configured.length) return json(503, { error: 'no_server_key' });
    const models = {};
    for (const p of P.PROVIDERS) models[p] = env(P.MODEL_ENV[p]) || P.DEFAULT_MODELS[p];

    const limit = Math.max(1, parseInt(env('DAILY_LIMIT') || '50', 10) || 50);
    let left;
    try {
      const q = await fetchFn(base + '/rest/v1/rpc/ai_quota_take', { method: 'POST', headers: sbHeaders, body: JSON.stringify({ max_per_day: limit }) });
      if (!q.ok) return json(503, { error: 'quota_unavailable' });
      left = await q.json();
    } catch (e) {
      return json(503, { error: 'quota_unavailable' });
    }
    if (typeof left === 'number' && left < 0) return json(429, { error: 'daily_limit', limit });

    try {
      const r = await P.callFirst(order(configured, wanted), { keys, models, prompt, image, fetchFn });
      return json(200, { text: r.text, provider: r.provider, model: r.model, left });
    } catch (e) {
      try { await fetchFn(base + '/rest/v1/rpc/ai_quota_refund', { method: 'POST', headers: sbHeaders, body: '{}' }); } catch (x) { /* ignore */ }
      return json(502, { error: 'ai_failed', details: e.errors || [] });
    }
  };
}
