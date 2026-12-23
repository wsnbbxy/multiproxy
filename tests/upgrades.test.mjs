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

import { prepareImport, bulkRules } from '../src/shared/manage.js';
import { commitConfig, loadHistory, manageHistory, BACKUP_KEY } from '../src/shared/config.js';

const original = { proxies: [{id:'p',host:'localhost',port:1234,username:'x',password:'secret'}],
  rules: [{id:'r',patterns:['a.com'],comment:'A',proxyId:'p'}] };

test('merge remaps colliding IDs, skips existing domains and never copies credentials to a new host', () => {
  const raw = structuredClone(original);
  delete raw.proxies[0].password;
  assert.equal(prepareImport(original,raw,false,true).config.proxies[0].password,'secret');
  assert.equal(prepareImport(original,raw,false,false).config.proxies[0].password,'');
  raw.proxies[0].host = 'other.test';
  raw.rules[0].patterns.push('b.com');
  const {config,missing,skipped} = prepareImport(original,raw,true,true);
  assert.equal(missing,1);
  assert.equal(skipped,1);
  assert.equal(config.proxies[1].password,'');
  assert.notEqual(config.rules[0].id,config.rules[1].id);
  assert.equal(findProxyForHost(config,'a.com').proxy.host,'localhost');
  assert.equal(findProxyForHost(config,'b.com').proxy.host,'other.test');
});

test('bulk operations preserve unselected rules, comments and unique IDs', () => {
  const rules = validateConfig(original).config.rules;
  rules.push({...rules[0],id:'s',patterns:['b.com'],comment:'B'});
  const pick = new Set(['r']);
  const moved = bulkRules(rules,pick,'move',DIRECT);
  assert.equal(moved[1].proxyId,'p');
  assert.equal(bulkRules(rules,pick,'disable')[1].enabled,true);
  pick.add('s');
  assert.throws(()=>bulkRules(moved,pick,'merge'));
  const merged = bulkRules(rules,pick,'merge');
  assert.equal(merged[0].comment,'A / B');
  const split = bulkRules(merged,pick,'split');
  assert.notEqual(split[0].id,split[1].id);
  assert.deepEqual(split.flatMap(r=>r.patterns),['a.com','b.com']);
});

test('bounded history migrates the old backup, trims and clears all snapshots', async () => {
  const data = {[BACKUP_KEY]:original};
  globalThis.chrome = {storage:{local:{get:async()=>structuredClone(data),
    set:async patch=>Object.assign(data,structuredClone(patch))}}};
  assert.equal((await loadHistory()).entries[0].config.proxies[0].password,'secret');
  await manageHistory(2,false);
  for (let i=0;i<4;i++) await commitConfig({...original,revision:i,enabled:i%2===0},async()=>{});
  const {entries} = await loadHistory();
  assert.deepEqual(entries.map(e=>e.config.enabled),[true,false]);
  await manageHistory(1,false);
  assert.equal((await loadHistory()).entries.length,1);
  await manageHistory(1,true);
  assert.equal((await loadHistory()).entries.length,0);
  assert.equal(data[BACKUP_KEY],null);
});
