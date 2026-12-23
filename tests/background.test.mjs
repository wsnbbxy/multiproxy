import test from 'node:test';
import assert from 'node:assert/strict';
import { STORAGE_KEY, HISTORY_KEY, exportConfig } from '../src/shared/config.js';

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
  runtime: { onMessage: event(), onStartup: event(), onInstalled: event() },
  storage: { local: {
    get: async () => structuredClone(stored),
    set: async (data) => { Object.assign(stored, structuredClone(data)); }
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

test('reject ambiguous credentials and report persistent restoration failures', async () => {
  const conflicting = { ...proxy, id: 'b', username: 'other' };
  const result = await save({ ...stored[STORAGE_KEY], proxies: [proxy, conflicting] });
  assert.match(result.error, /认证信息/);
  const auth = url => new Promise(resolve => chrome.webRequest.onAuthRequired.fire({
    isProxy: true, challenger: proxy, requestId: url, url
  }, resolve));
  const count = calls.length;
  const blocked = await send({ type: 'test-proxy', proxy: conflicting });
  assert.match(blocked.error, /请先启用代理/);
  assert.equal(calls.length, count);
  assert.equal((await save({ ...stored[STORAGE_KEY], enabled: true })).ok, true);
  globalThis.fetch = async url => {
    assert.equal((await auth(url)).authCredentials.username, 'other');
    assert.equal((await auth('https://unrelated.example')).authCredentials.username, 'user');
    fail = 'set';
    return { ok: true, json: async () => ({ ip: '192.0.2.1' }) };
  };
  const response = await send({ type: 'test-proxy', proxy: conflicting });
  assert.equal(response.ok, false);
  assert.match(response.error, /恢复代理失败/);
  fail = '';
  assert.equal((await save(stored[STORAGE_KEY])).ok, true);
  assert.equal((await auth('https://unrelated.example')).authCredentials.username, 'user');
});

test('auth waits for cold startup and limits repeated challenges', async () => {
  stored[STORAGE_KEY].enabled = true;
  await import('../src/background.js?cold');
  const auth = () => new Promise(resolve => chrome.webRequest.onAuthRequired.fire({
    isProxy: true, challenger: proxy, requestId: 'cold'
  }, resolve));
  assert.equal((await auth()).authCredentials.username, 'user');
  assert.equal((await auth()).authCredentials.password, 'pass');
  assert.deepEqual(await auth(), { cancel: true });
});

test('strict PAC, password opt-in and one-step restore preserve prior settings', async () => {
  const before = stored[STORAGE_KEY];
  const strict = await save({ ...before, strictMode: true });
  assert.equal(strict.ok, true);
  assert.equal(calls.at(-1)[1].value.pacScript.mandatory, true);
  const backup = stored[HISTORY_KEY][0].config;
  assert.equal(backup.strictMode, false);
  assert.equal(backup.proxies[0].password, 'pass');
  const safe = JSON.parse(exportConfig(strict.config));
  assert.equal(safe.strictMode, true);
  assert.ok(!('password' in safe.proxies[0]));
  assert.ok(!('revision' in safe));
  assert.equal(JSON.parse(exportConfig(strict.config, true)).proxies[0].password, 'pass');
  const unchanged = await save(strict.config);
  assert.deepEqual(stored[HISTORY_KEY][0].config, backup);
  const restored = await save({ ...backup, revision: unchanged.config.revision });
  assert.equal(restored.ok, true);
  assert.equal(calls.at(-1)[1].value.pacScript.mandatory, false);
  assert.equal(stored[HISTORY_KEY][0].config.strictMode, true);
});

test('legacy credential conflicts allow only unchanged shutdown', async () => {
  const { loadConfig } = await import('../src/shared/config.js');
  stored[STORAGE_KEY] = { ...config, proxies: [proxy, { ...proxy, id: 'b', username: 'other' }] };
  const disabled = { ...await loadConfig(), enabled: false };
  assert.equal((await save({ ...disabled, strictMode: true })).ok, false);
  const result = await save(disabled);
  assert.equal(result.ok, true);
  assert.equal(calls.at(-1)[0], 'clear');
  assert.deepEqual(result.config.proxies, disabled.proxies);
  assert.match((await save({ ...result.config, enabled: true })).error, /认证信息/);
});
