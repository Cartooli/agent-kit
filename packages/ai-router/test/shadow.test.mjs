import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shadow, shadowRoute, createRouter } from '../src/index.mjs';
import { mockProvider, okText, testConfig, msgs } from './helpers.mjs';

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise(() => {});

test('returns the primary result object untouched', async () => {
  const result = { text: 'primary', usage: {} };
  const got = await shadow({ input: { q: 1 }, primary: async () => result, candidate: async () => ({ text: 'cand' }) });
  assert.equal(got, result);
});

test('does not wait for a slow candidate', async () => {
  const t0 = Date.now();
  const got = await shadow({ input: {}, primary: async () => 'fast', candidate: never, timeoutMs: 60_000 });
  assert.equal(got, 'fast');
  assert.ok(Date.now() - t0 < 200);
});

test('primary errors propagate exactly; candidate errors never do', async () => {
  const boom = new Error('primary boom');
  await assert.rejects(shadow({ input: {}, primary: async () => { throw boom; }, candidate: async () => 'x' }), (e) => e === boom);
  const got = await shadow({ input: {}, primary: async () => 'ok', candidate: async () => { throw new Error('cand boom'); } });
  assert.equal(got, 'ok');
  const got2 = await shadow({ input: {}, primary: async () => 'ok2', candidate: () => { throw new Error('sync boom'); } });
  assert.equal(got2, 'ok2');
});

test('a synchronously throwing primary becomes a rejection like any other', async () => {
  await assert.rejects(shadow({ input: {}, primary: () => { throw new Error('sync'); }, candidate: async () => 'x' }), /sync/);
});

test('candidate gets a private clone: mutating it does not change what the primary sees', async () => {
  const input = { messages: [{ role: 'user', content: 'hi' }] };
  let seenByPrimary;
  await shadow({
    input,
    primary: async (i) => { await tick(10); seenByPrimary = JSON.stringify(i); return 'p'; },
    candidate: async (i) => { i.messages[0].content = 'MUTATED'; i.messages.push({}); return 'c'; },
  });
  assert.equal(seenByPrimary, JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }));
});

test('logs both outcomes after both settle, metadata and hashes only by default', async () => {
  const events = [];
  await shadow({
    input: {}, log: (e) => events.push(e),
    primary: async () => ({ text: 'private primary text', model: 'm1', costUsd: 0.01 }),
    candidate: async () => ({ text: 'private candidate text', model: 'm2', costUsd: 0 }),
  });
  await tick(20);
  assert.equal(events.length, 1);
  assert.equal(events[0].primary.model, 'm1');
  assert.equal(events[0].candidate.model, 'm2');
  assert.equal(events[0].candidate.costUsd, 0);
  assert.ok(events[0].primary.outputHash);
  assert.ok(!JSON.stringify(events).includes('private'));
});

test('logContent opt-in includes text', async () => {
  const events = [];
  await shadow({ input: {}, log: (e) => events.push(e), logContent: true, primary: async () => ({ text: 'A' }), candidate: async () => ({ text: 'B' }) });
  await tick(20);
  assert.equal(events[0].candidate.text, 'B');
});

test('candidate timeout aborts its signal and is logged as a timeout', async () => {
  const events = [];
  let aborted = false;
  await shadow({
    input: {}, timeoutMs: 20, log: (e) => events.push(e),
    primary: async () => 'p',
    candidate: (_i, { signal }) => { signal.addEventListener('abort', () => { aborted = true; }); return never(); },
  });
  await tick(80);
  assert.equal(aborted, true);
  assert.equal(events[0].candidate.error, 'timeout');
});

test('a throwing logger is ignored', async () => {
  const got = await shadow({ input: {}, log: () => { throw new Error('x'); }, primary: async () => 'ok', candidate: async () => 'c' });
  assert.equal(got, 'ok');
  await tick(10);
});

test('sampleRate 0 never starts the candidate; primary still runs', async () => {
  let started = 0;
  const got = await shadow({ input: {}, sampleRate: 0, primary: async () => 'p', candidate: async () => { started++; return 'c'; }, random: () => 0.5 });
  assert.equal(got, 'p');
  assert.equal(started, 0);
});

test('sampling honours the random draw', async () => {
  let started = 0;
  const run = (r) => shadow({ input: {}, sampleRate: 0.3, random: () => r, primary: async () => 'p', candidate: async () => { started++; } });
  await run(0.1); await run(0.9);
  assert.equal(started, 1);
});

test('shadowRoute: primary uses the route tier, candidate a forced tier with no cache and its own budget id', async () => {
  const a = mockProvider('a', okText('free answer'));
  const big = mockProvider('big', okText('frontier answer'));
  const router = createRouter({ config: testConfig(), providers: { a, b: mockProvider('b', okText('b')), big } });
  const events = [];
  const got = await shadowRoute({ router, request: { messages: msgs(), app: 'demo', user: 'u' }, candidateTier: 'frontier', log: (e) => events.push(e) });
  await tick(30);
  assert.equal(got.text, 'free answer');
  assert.equal(big.calls.length, 1);
  assert.equal(events[0].candidate.model, 'big-model');
  const snap = router.guard.snapshot();
  assert.ok(snap['app:demo:shadow']);
});
