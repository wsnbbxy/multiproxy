import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY } from '../src/shared/config.js';

const event = () => ({ addListener(fn) { this.fire = fn; } });
const calls = [];
let stored = {};
let fail = '';
const change = (method) => (params, done) => {
  calls.push([method, params]);
  if (fail === method) chrome.runtime.lastError = { message: 'settings failed' };
  done();
  delete chrome.runtime.lastError;
};
globalThis.chrome = {
  runtime: { onMessage: event() },
  storage: { local: {
    get: async () => structuredClone(stored),
    set: async (data) => { stored = structuredClone(data); }
  } },
  proxy: { settings: { set: change('set'), clear: change('clear') }, onProxyError: event() },
  action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
  webRequest: { onAuthRequired: event(), onCompleted: event(), onErrorOccurred: event() }
};
const proxy = { id: 'a', host: 'localhost', port: 8080, username: 'user', password: 'pass' };
const config = { proxies: [proxy], rules: [], enabled: true, revision: 0 };
const send = message => new Promise(resolve => chrome.runtime.onMessage.fire(message, {}, resolve));
const save = config => send({ type: 'save-config', config });
await import('../src/background.js');

test('serialize competing saves, surface settings failures and release control', async () => {
  const [first, second] = await Promise.all([save(config), save(config)]);
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.match(second.error, /其他页面/);
  assert.deepEqual(calls.map(([method]) => method), ['clear', 'set']);
  const disabled = { ...first.config, enabled: false };
  fail = 'clear';
  assert.equal((await save(disabled)).ok, false);
  assert.equal(stored[STORAGE_KEY].enabled, true);
  fail = '';
  assert.equal((await save(disabled)).ok, true);
  assert.equal(calls.at(-1)[0], 'clear');
});
