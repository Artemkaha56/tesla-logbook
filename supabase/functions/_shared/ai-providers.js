/* AI providers for photo/text reading: Claude (Anthropic), ChatGPT (OpenAI), Gemini (Google).
   One file for both the browser (local mode, own key) and the Supabase Edge Function.
   Plain script: it puts TLAIProviders on globalThis, so it works with <script src> and with import. */
(function (g) {
  'use strict';
  const PROVIDERS = ['anthropic', 'openai', 'gemini'];
  const LABELS = { anthropic: 'Claude', openai: 'ChatGPT', gemini: 'Gemini' };
  // Defaults only. The server reads ANTHROPIC_MODEL / OPENAI_MODEL / GEMINI_MODEL, the app lets the user type a model.
  const DEFAULT_MODELS = { anthropic: 'claude-haiku-5-5', openai: 'gpt-5.4-mini', gemini: 'gemini-3.5-flash' };
  const KEY_ENV = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY' };
  const MODEL_ENV = { anthropic: 'ANTHROPIC_MODEL', openai: 'OPENAI_MODEL', gemini: 'GEMINI_MODEL' };

  class AIError extends Error {
    constructor(provider, status, message) {
      super(message);
      this.provider = provider;
      this.status = status;
    }
  }

  const clip = (s, n) => String(s == null ? '' : s).replace(/(sk-|AIza|sk-ant-)[A-Za-z0-9_\-]{8,}/g, '***').slice(0, n);

  async function readError(provider, res) {
    let msg = res.statusText || 'error';
    try {
      const j = await res.json();
      msg = (j && (j.error && (j.error.message || j.error.type || j.error.status))) || j.message || JSON.stringify(j);
    } catch (e) { /* not JSON */ }
    return new AIError(provider, res.status, clip(msg, 300));
  }

  function buildRequest(provider, o) {
    const { key, model, prompt, image, maxTokens = 2000, browser = false } = o;
    if (provider === 'anthropic') {
      const content = [];
      if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.media_type, data: image.data } });
      content.push({ type: 'text', text: prompt });
      const headers = { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' };
      if (browser) headers['anthropic-dangerous-direct-browser-access'] = 'true';
      return {
        url: 'https://api.anthropic.com/v1/messages',
        init: { method: 'POST', headers, body: JSON.stringify({ model, max_tokens: maxTokens, messages: [{ role: 'user', content }] }) },
      };
    }
    if (provider === 'openai') {
      const content = [{ type: 'text', text: prompt }];
      if (image) content.push({ type: 'image_url', image_url: { url: 'data:' + image.media_type + ';base64,' + image.data } });
      return {
        url: 'https://api.openai.com/v1/chat/completions',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify({ model, messages: [{ role: 'user', content }] }),
        },
      };
    }
    if (provider === 'gemini') {
      const parts = [];
      if (image) parts.push({ inline_data: { mime_type: image.media_type, data: image.data } });
      parts.push({ text: prompt });
      return {
        url: 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent',
        init: {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ contents: [{ role: 'user', parts }] }),
        },
      };
    }
    throw new AIError(provider, 400, 'unknown provider');
  }

  function readText(provider, j) {
    if (provider === 'anthropic') return (j.content || []).filter((b) => b && b.type === 'text').map((b) => b.text).join('');
    if (provider === 'openai') {
      const m = j.choices && j.choices[0] && j.choices[0].message;
      if (!m) return '';
      return typeof m.content === 'string' ? m.content : (m.content || []).map((p) => p.text || '').join('');
    }
    if (provider === 'gemini') {
      const c = j.candidates && j.candidates[0];
      return ((c && c.content && c.content.parts) || []).map((p) => p.text || '').join('');
    }
    return '';
  }

  // Calls one provider and returns the reply text. Throws AIError on failure.
  async function callProvider(provider, o) {
    const fetchFn = o.fetchFn || g.fetch.bind(g);
    if (!o.key) throw new AIError(provider, 401, 'no key');
    const { url, init } = buildRequest(provider, Object.assign({}, o, { model: o.model || DEFAULT_MODELS[provider] }));
    const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), o.timeoutMs || 60000) : null;
    let res;
    try {
      res = await fetchFn(url, Object.assign({}, init, ctl ? { signal: ctl.signal } : {}));
    } catch (e) {
      throw new AIError(provider, 0, clip(e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || 'network error', 200));
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!res.ok) throw await readError(provider, res);
    const j = await res.json();
    const text = readText(provider, j);
    if (!text) throw new AIError(provider, 502, 'empty reply');
    return text;
  }

  // Tries providers in order until one answers. keys/models are maps by provider name.
  async function callFirst(order, { keys, models, prompt, image, browser, fetchFn, timeoutMs }) {
    const errors = [];
    for (const p of order) {
      if (!keys[p]) continue;
      const model = (models && models[p]) || DEFAULT_MODELS[p];
      try {
        const text = await callProvider(p, { key: keys[p], model, prompt, image, browser, fetchFn, timeoutMs });
        return { text, provider: p, model, errors };
      } catch (e) {
        errors.push({ provider: p, status: e.status || 0, message: clip(e.message, 300) });
      }
    }
    const err = new AIError(order[0] || '', 502, 'all providers failed');
    err.errors = errors;
    throw err;
  }

  g.TLAIProviders = { PROVIDERS, LABELS, DEFAULT_MODELS, KEY_ENV, MODEL_ENV, AIError, buildRequest, readText, callProvider, callFirst };
})(typeof globalThis !== 'undefined' ? globalThis : self);
