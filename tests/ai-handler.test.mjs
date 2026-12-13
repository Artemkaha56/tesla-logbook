// Tests the ai-read Edge Function logic with a fake network (no real keys, no Supabase).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { makeHandler } from '../supabase/functions/ai-read/handler.js';

assert.equal(readFileSync(new URL('../web/ai-providers.js', import.meta.url), 'utf8'),
  readFileSync(new URL('../supabase/functions/_shared/ai-providers.js', import.meta.url), 'utf8'),
  'web/ai-providers.js and supabase/functions/_shared/ai-providers.js must be identical (run: npm run sync)');

const IMG = { data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', media_type: 'image/png' };
const okText = '{"records":[{"type":"charge","kwh":38.4}]}';

function fakeNet({ authOk = true, quotaLeft = 10, fail = {} } = {}) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push({ url, init });
    const body = init.body ? JSON.parse(init.body) : null;
    const reply = (status, j) => new Response(JSON.stringify(j), { status, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/auth/v1/user')) return authOk ? reply(200, { id: 'u1' }) : reply(401, { msg: 'bad jwt' });
    if (url.endsWith('/rpc/ai_quota_take')) return reply(200, quotaLeft);
    if (url.endsWith('/rpc/ai_quota_refund')) return reply(204, {});
    if (url.startsWith('https://api.anthropic.com/')) {
      if (fail.anthropic) return reply(fail.anthropic, { error: { message: 'overloaded sk-ant-abcdefghijklmnop' } });
      assert.equal(init.headers['anthropic-version'], '2023-06-01');
      assert.equal(body.messages[0].content[0].type, 'image');
      assert.equal(body.messages[0].content[0].source.media_type, 'image/png');
      return reply(200, { content: [{ type: 'text', text: okText }] });
    }
    if (url.startsWith('https://api.openai.com/')) {
      if (fail.openai) return reply(fail.openai, { error: { message: 'quota' } });
      assert.match(init.headers.authorization, /^Bearer /);
      assert.equal(body.messages[0].content[1].type, 'image_url');
      assert.match(body.messages[0].content[1].image_url.url, /^data:image\/png;base64,/);
      return reply(200, { choices: [{ message: { content: okText } }] });
    }
    if (url.startsWith('https://generativelanguage.googleapis.com/')) {
      if (fail.gemini) return reply(fail.gemini, { error: { message: 'bad key', status: 'INVALID_ARGUMENT' } });
      assert.ok(init.headers['x-goog-api-key']);
      assert.ok(url.includes(':generateContent'));
      assert.equal(body.contents[0].parts[0].inline_data.mime_type, 'image/png');
      return reply(200, { candidates: [{ content: { parts: [{ text: okText }] } }] });
    }
    throw new Error('unexpected url ' + url);
  };
  return { calls, fetchFn };
}

const envOf = (o) => (k) => o[k];
const baseEnv = { SUPABASE_URL: 'https://x.supabase.co', SUPABASE_ANON_KEY: 'anon' };
const req = (body, auth = 'Bearer jwt') => new Request('https://x.supabase.co/functions/v1/ai-read', {
  method: 'POST', headers: { authorization: auth, 'content-type': 'application/json' }, body: JSON.stringify(body) });
const run = async (env, net, body, auth) => { const r = await makeHandler({ env: envOf(env), fetchFn: net.fetchFn })(req(body, auth)); return { status: r.status, j: await r.json().catch(() => null) }; };
let n = 0; const ok = (name) => { n++; console.log('ok', n, name); };

{ // CORS preflight
  const r = await makeHandler({ env: envOf(baseEnv), fetchFn: fakeNet().fetchFn })(new Request('https://x/ai', { method: 'OPTIONS' }));
  assert.equal(r.status, 204); assert.equal(r.headers.get('access-control-allow-origin'), '*'); ok('preflight');
}
{ const net = fakeNet(); const r = await run(baseEnv, net, { prompt: 'x' }, ''); assert.equal(r.status, 401); ok('no token → 401'); }
{ const net = fakeNet({ authOk: false }); const r = await run(baseEnv, net, { prompt: 'x' }); assert.equal(r.status, 401); ok('bad token → 401'); }
{ const net = fakeNet(); const r = await run(baseEnv, net, { prompt: 'x' }); assert.equal(r.status, 503); assert.equal(r.j.error, 'no_server_key'); ok('no keys anywhere → 503 no_server_key'); }
{ const net = fakeNet(); const r = await run({ ...baseEnv, OPENAI_API_KEY: 'sk-1234567890' }, net, { prompt: 'x', image: { data: 'abc', media_type: 'image/gif' } }); assert.equal(r.status, 400); ok('bad image type → 400'); }
{ // server: default order anthropic → openai → gemini
  const net = fakeNet(); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-1234567890', OPENAI_API_KEY: 'sk-1234567890', GEMINI_API_KEY: 'AIza1234567890' };
  const r = await run(env, net, { prompt: 'read', image: IMG });
  assert.equal(r.status, 200); assert.equal(r.j.provider, 'anthropic'); assert.equal(r.j.model, 'claude-haiku-5-5'); assert.equal(r.j.text, okText); assert.equal(r.j.left, 10);
  ok('server keys: Claude first by default');
}
{ // server: AI_PROVIDERS order + model override
  const net = fakeNet(); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-1234567890', GEMINI_API_KEY: 'AIza1234567890', AI_PROVIDERS: 'gemini,anthropic', GEMINI_MODEL: 'gemini-x' };
  const r = await run(env, net, { prompt: 'read', image: IMG });
  assert.equal(r.j.provider, 'gemini'); assert.equal(r.j.model, 'gemini-x'); assert.ok(net.calls.some((c) => c.url.includes('/models/gemini-x:generateContent')));
  ok('AI_PROVIDERS order and GEMINI_MODEL');
}
{ // user picks ChatGPT, server has it
  const net = fakeNet(); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-1234567890', OPENAI_API_KEY: 'sk-1234567890' };
  const r = await run(env, net, { prompt: 'read', image: IMG, provider: 'openai' });
  assert.equal(r.j.provider, 'openai'); ok('user choice ChatGPT goes first');
}
{ // fallback when Claude fails; error text must not leak keys
  const net = fakeNet({ fail: { anthropic: 529 } }); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-1234567890', OPENAI_API_KEY: 'sk-1234567890' };
  const r = await run(env, net, { prompt: 'read', image: IMG });
  assert.equal(r.status, 200); assert.equal(r.j.provider, 'openai'); ok('falls back to ChatGPT when Claude fails');
}
{ // all fail → 502 + refund, no key in details
  const net = fakeNet({ fail: { anthropic: 500, openai: 429 } }); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-1234567890', OPENAI_API_KEY: 'sk-1234567890' };
  const r = await run(env, net, { prompt: 'read', image: IMG });
  assert.equal(r.status, 502); assert.equal(r.j.details.length, 2); assert.ok(!JSON.stringify(r.j).includes('abcdefghijklmnop'));
  assert.ok(net.calls.some((c) => c.url.endsWith('/rpc/ai_quota_refund'))); ok('all fail → 502, quota refunded, keys masked');
}
{ // daily limit
  const net = fakeNet({ quotaLeft: -1 }); const env = { ...baseEnv, OPENAI_API_KEY: 'sk-1234567890', DAILY_LIMIT: '5' };
  const r = await run(env, net, { prompt: 'read' });
  assert.equal(r.status, 429); assert.equal(r.j.error, 'daily_limit'); assert.equal(r.j.limit, 5);
  assert.ok(!net.calls.some((c) => c.url.includes('openai'))); ok('daily limit → 429 without calling AI');
  const q = net.calls.find((c) => c.url.endsWith('/rpc/ai_quota_take')); assert.equal(JSON.parse(q.init.body).max_per_day, 5);
}
{ // own key: no quota, no server key used
  const net = fakeNet(); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-SERVER-1234567890' };
  const r = await run(env, net, { prompt: 'read', image: IMG, keys: { gemini: 'AIza-own-1234567890' }, models: { gemini: 'gemini-own' } });
  assert.equal(r.status, 200); assert.equal(r.j.provider, 'gemini'); assert.equal(r.j.own, true); assert.equal(r.j.model, 'gemini-own');
  assert.ok(!net.calls.some((c) => c.url.includes('ai_quota'))); assert.ok(!net.calls.some((c) => c.url.includes('anthropic')));
  ok('own Gemini key: used alone, no daily limit');
}
{ // own key fails → no silent fallback to server keys
  const net = fakeNet({ fail: { openai: 401 } }); const env = { ...baseEnv, ANTHROPIC_API_KEY: 'sk-ant-SERVER-1234567890' };
  const r = await run(env, net, { prompt: 'read', keys: { openai: 'sk-own-1234567890' } });
  assert.equal(r.status, 502); assert.ok(!net.calls.some((c) => c.url.includes('anthropic'))); ok('bad own key → 502, server key not used');
}
{ // text only (no image) for all three formats
  for (const p of ['anthropic', 'openai', 'gemini']) {
    const P = globalThis.TLAIProviders; const b = P.buildRequest(p, { key: 'k', model: 'm', prompt: 'hello' });
    const s = JSON.stringify(JSON.parse(b.init.body)); assert.ok(s.includes('hello')); assert.ok(!s.includes('image'));
  }
  ok('text-only requests have no image part');
}
{ // browser header for Claude only in browser mode
  const P = globalThis.TLAIProviders;
  assert.equal(P.buildRequest('anthropic', { key: 'k', model: 'm', prompt: 'p', browser: true }).init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  assert.equal(P.buildRequest('anthropic', { key: 'k', model: 'm', prompt: 'p' }).init.headers['anthropic-dangerous-direct-browser-access'], undefined);
  ok('direct-browser header only in local mode');
}
console.log(`\nAI handler: ${n} checks passed`);
