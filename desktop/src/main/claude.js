'use strict';
// A call to Claude through Anthropic's Messages API with the viewer's own key, as on the phone (core/.../Claude.kt).
// Used only for a Superclean the viewer asks for. The key stays on this computer and is sent only to Anthropic.

const SONNET = 'claude-sonnet-5-5';
const HAIKU = 'claude-haiku-5-5';
const MAX_CONTINUES = 3;

class Failure extends Error {
  constructor(message, status, retryAfterMs) {
    super(message);
    this.status = status || 0;
    this.retryAfterMs = retryAfterMs || 0;
  }
  get worthRetrying() { return [0, 429, 500, 503, 529].includes(this.status); }
}

/**
 * [fetchFn] is how requests go out (Electron's net.fetch in the app, so the computer's own proxy settings apply).
 * Parts are { jpeg: Buffer } or { text: string }.
 */
function client(apiKey, model, fetchFn, base) {
  const send = fetchFn || globalThis.fetch;
  const root = base || 'https://api.anthropic.com';

  async function post(system, messages, maxTokens, timeoutMs, tools) {
    const body = { model, max_tokens: maxTokens, system, messages };
    if (tools) body.tools = tools;
    let res;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      res = await send(root + '/v1/messages', {
        method: 'POST', signal: controller.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      if (res.status !== 200) {
        let said = text.slice(0, 200);
        try { said = JSON.parse(text).error.message || said; } catch (e) { /* not JSON */ }
        const wait = (parseFloat(res.headers.get('retry-after')) || 0) * 1000;
        const message = res.status === 401 ? 'The Claude key was not accepted. Check it in Settings > Superclean.'
          : res.status === 402 || res.status === 403 ? 'Anthropic refused the request: ' + said
            : res.status === 429 ? 'Too many requests to Claude at once; waiting.' : 'Claude answered ' + res.status + ': ' + said;
        throw new Failure(message, res.status, wait);
      }
      try { return JSON.parse(text); } catch (e) { throw new Failure("Claude's answer could not be read", 200); }
    } catch (e) {
      if (e instanceof Failure) throw e;
      throw new Failure('Could not reach Anthropic: ' + (e && e.message || e), 0);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Sends one message and returns Claude's text. A turn with tools that comes back paused is sent back to carry on. */
  async function ask(system, parts, options) {
    const o = options || {};
    const content = parts.map((p) => (p.jpeg
      ? { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(p.jpeg).toString('base64') } }
      : { type: 'text', text: p.text }));
    const messages = [{ role: 'user', content }];
    let said = '';
    for (let i = 0; i <= MAX_CONTINUES; i++) {
      const answer = await post(system, messages, o.maxTokens || 2000, o.timeoutMs || 180000, o.tools || null);
      const blocks = Array.isArray(answer.content) ? answer.content : [];
      for (const b of blocks) if (b && b.type === 'text' && typeof b.text === 'string') said += b.text;
      if (answer.stop_reason !== 'pause_turn') return said;
      messages.push({ role: 'assistant', content: blocks });
    }
    return said;
  }

  /** One tiny question to see that the key works: null when it does, otherwise why not, in words a person can act on. */
  async function test() {
    try {
      await ask('Answer with the single word OK.', [{ text: 'Is this working?' }], { maxTokens: 5, timeoutMs: 30000 });
      return null;
    } catch (e) {
      return testProblem(e.status || 0, e.message || '');
    }
  }

  return { ask, test, model };
}

function testProblem(status, message) {
  const m = message.toLowerCase();
  if (status === 0) return 'Anthropic could not be reached. Check the computer\'s internet and try again.';
  if (status === 401) return 'Anthropic does not recognise this key. It may have been deleted, replaced, or switched off after being ' +
    'shared. Make a new one at console.anthropic.com → API Keys and add it here.';
  if (m.includes('credit balance') || m.includes('billing')) return 'The key works, but the Anthropic account has run out of credit. Add some at console.anthropic.com → Billing.';
  if (status === 403) return 'The key is recognised but not allowed to do this: ' + message;
  if (status === 404 || m.includes('model')) return 'The key works, but the chosen model is not available to it. Try the other model.';
  if (status === 429) return 'The key works, but Anthropic says it is busy or a limit was reached. Try again in a minute.';
  if (status >= 500) return 'The key works, but Anthropic is overloaded right now. Try again in a few minutes.';
  return message;
}

module.exports = { client, Failure, testProblem, SONNET, HAIKU };
