import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAICompatProvider, buildProviders, PROVIDER_PRESETS, ProviderError } from '../src/index.mjs';
import { expandEnv } from '../src/providers/openai-compat.mjs';

const fakeFetch = (handler) => async (url, init) => handler(url, init);
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('expandEnv: substitutes, supports defaults, reports missing', () => {
  assert.equal(expandEnv('a/${X}/b', { X: '1' }), 'a/1/b');
  assert.equal(expandEnv('${X:-https://d.example/v1}', {}), 'https://d.example/v1');
  assert.equal(expandEnv('${X}', {}), null);
});

test('chat: builds an OpenAI-compatible request and parses usage incl. cached tokens', async () => {
  let seen;
  const p = createOpenAICompatProvider(
    { id: 'groq', baseUrl: 'https://example.test/v1/', keyEnv: 'K' },
    { env: { K: 'sk-test' }, fetch: fakeFetch((url, init) => { seen = { url, init }; return json(200, { model: 'm', choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 10, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 4 } } }); }) },
  );
  const r = await p.chat({ model: 'm', messages: [{ role: 'user', content: 'x' }], maxTokens: 50, temperature: 0.2, json: true });
  assert.equal(seen.url, 'https://example.test/v1/chat/completions');
  const body = JSON.parse(seen.init.body);
  assert.equal(body.max_tokens, 50);
  assert.deepEqual(body.response_format, { type: 'json_object' });
  assert.equal(seen.init.headers.authorization, 'Bearer sk-test');
  assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 5, cachedInputTokens: 4 });
  assert.equal(r.text, 'hi');
});

test('available(): false until the key (and required env) exist', () => {
  const cfg = { id: 'workers-ai', ...PROVIDER_PRESETS['workers-ai'] };
  assert.equal(createOpenAICompatProvider(cfg, { env: {} }).available(), false);
  assert.equal(createOpenAICompatProvider(cfg, { env: { AI_ROUTER_CF_API_TOKEN: 't' } }).available(), false);
  assert.equal(createOpenAICompatProvider(cfg, { env: { AI_ROUTER_CF_API_TOKEN: 't', AI_ROUTER_CF_ACCOUNT_ID: 'acc' } }).available(), true);
});

test('HTTP errors: retryable flag by status, and the response body is never echoed', async () => {
  const mk = (status) => createOpenAICompatProvider({ id: 'g', baseUrl: 'https://e.test', keyEnv: 'K' }, { env: { K: 'k' }, fetch: fakeFetch(() => ({ ok: false, status, json: async () => ({ error: 'echo of the prompt' }) })) });
  for (const [status, retryable] of [[429, true], [500, true], [401, false], [400, false]]) {
    await assert.rejects(mk(status).chat({ model: 'm', messages: [], maxTokens: 1, temperature: 0 }), (e) => e instanceof ProviderError && e.status === status && e.retryable === retryable && !/echo/.test(e.message));
  }
});

test('network failure and malformed bodies become ProviderError', async () => {
  const netFail = createOpenAICompatProvider({ id: 'g', baseUrl: 'https://e.test', keyEnv: 'K' }, { env: { K: 'k' }, fetch: fakeFetch(() => { throw new TypeError('fetch failed'); }) });
  await assert.rejects(netFail.chat({ model: 'm', messages: [], maxTokens: 1, temperature: 0 }), ProviderError);
  const noContent = createOpenAICompatProvider({ id: 'g', baseUrl: 'https://e.test', keyEnv: 'K' }, { env: { K: 'k' }, fetch: fakeFetch(() => json(200, { choices: [] })) });
  await assert.rejects(noContent.chat({ model: 'm', messages: [], maxTokens: 1, temperature: 0 }), /no message content/);
});

test('buildProviders: every preset the pilot names is present and keyed by env NAME only', () => {
  for (const id of ['workers-ai', 'openrouter', 'groq', 'gemini', 'bedrock', 'frontier']) {
    assert.ok(PROVIDER_PRESETS[id], id);
    assert.match(PROVIDER_PRESETS[id].keyEnv, /^AI_ROUTER_[A-Z_]+$/);
  }
  const providers = buildProviders({ groq: {}, custom: { baseUrl: 'https://c.test', keyEnv: 'CUSTOM_KEY' } }, { env: { AI_ROUTER_GROQ_API_KEY: 'x' } });
  assert.equal(providers.groq.available(), true);
  assert.equal(providers.custom.available(), false);
});
