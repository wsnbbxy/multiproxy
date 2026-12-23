import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHost, normalizeProxy, removeProxy } from '../src/shared/config.js';

test('host parsing, strict port validation and exact passwords', () => {
  for (const input of ['example.com.', 'https://Example.com/a', 'example.com:443'])
    assert.equal(parseHost(input), 'example.com');
  assert.equal(parseHost('例子.测试'), 'xn--fsqu00a.xn--0zwm56d');
  assert.equal(parseHost('::1'), '[::1]');
  for (const host of ['256.1.1.1', 'a..b', '-bad.com']) assert.equal(parseHost(host), '');
  const p = { host: 'localhost', port: '8080', password: ' x ' };
  assert.equal(normalizeProxy(p).password, ' x ');
  for (const port of ['8080abc', 1.5, true]) assert.equal(normalizeProxy({...p, port}), null);
});

test('migration keeps global routing and grouped rules; deletion clears both', () => {
  const cfg = { proxies: [{id:'a'}, {id:'b'}], rules: [{proxyId:'a', patterns:['a.com','b.com']}],
    globalProxyId:'a', globalProxyEnabled:true };
  removeProxy(cfg,'a','b');
  assert.equal(cfg.rules[0].proxyId,'b');
  assert.equal(cfg.globalProxyId,'b');
  removeProxy(cfg,'b','');
  assert.equal(cfg.rules.length,0);
  assert.equal(cfg.globalProxyEnabled,false);
});

import { DIRECT, validateConfig } from '../src/shared/config.js';
import { findProxyForHost, buildPacScript, ruleWarnings, addCurrentDomain } from '../src/shared/pac.js';
import vm from 'node:vm';

test('explicit direct overrides global fallback and survives quick changes', () => {
  const cfg = validateConfig({proxies:[{id:'a',host:'localhost',port:8080}],globalProxyEnabled:true,
    globalProxyId:'a', rules:[{patterns:['example.org','other.org'],proxyId:DIRECT}]}).config;
  addCurrentDomain(cfg,'other.org','*.other.org','a');
  const pac = vm.runInNewContext(buildPacScript(cfg) + '\nFindProxyForURL');
  for (const host of ['example.org','x.example.org.','other.org','elsewhere.org']) {
    const expected = host.includes('example') ? 'DIRECT' : 'PROXY localhost:8080';
    assert.equal(pac('',host),expected);
    assert.equal(findProxyForHost(cfg,host).pacValue,expected);
  }
  assert.equal(validateConfig({proxies:[],rules:cfg.rules.filter(r=>r.proxyId===DIRECT)}).ok,true);
});
test('detect wildcard shadow and duplicates without flagging disabled parents', () => {
  const rules = ['a.com','*.b.a.com','a.com'].map((p,i)=>({enabled:i!==2,patterns:[p]}));
  assert.deepEqual(ruleWarnings(rules).map(w=>w.length),[1,1,1]);
  rules[0].enabled=false;
  assert.deepEqual(ruleWarnings(rules)[1],[]);
});
