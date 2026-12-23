import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {
  STORAGE_KEY, HISTORY_KEY, DIRECT, normalizeConfig, loadConfig,
  exportConfig, commitConfig, validateConfig
} from '../src/shared/config.js';
import { buildPacScript, findProxyForHost, ruleWarnings } from '../src/shared/pac.js';
import { prepareImport, importCounts, routeChanges, bulkRules } from '../src/shared/manage.js';

const base = normalizeConfig({
  enabled: true,
  proxies: [{id:'p', host:'localhost', port:8080, username:'u', password:'secret'}],
  rules: [{id:'r', patterns:['work.example'], proxyId:'p'}]
});

function storage(raw, entries = [], max = Infinity) {
  const data = { [STORAGE_KEY]: raw, [HISTORY_KEY]: entries };
  globalThis.chrome = {storage:{local:{
    get: async () => structuredClone(data),
    set: async patch => {
      if (patch[HISTORY_KEY]?.length > max) throw new Error('QUOTA_BYTES exceeded');
      Object.assign(data, structuredClone(patch));
    }
  }}};
  return data;
}

test('legacy invalid sibling preserves routing and untouched migration backup', async () => {
  const old = structuredClone(base);
  old.rules[0].patterns.push('123');
  const data = storage(old);
  const cfg = await loadConfig();
  assert.match(cfg.warnings[0], /123/);
  assert.equal(findProxyForHost(cfg,'work.example').proxy.id,'p');
  await commitConfig(cfg, async () => {});
  assert.deepEqual(data[HISTORY_KEY][0].config,old);
  assert.equal(validateConfig(old).ok,false);
});

test('legacy @direct migrates proxy, global and rule without collisions', () => {
  const raw = structuredClone(base);
  raw.proxies[0].id = raw.rules[0].proxyId = raw.globalProxyId = DIRECT;
  raw.globalProxyEnabled = true;
  raw.proxies.push({id:'proxy-legacy-direct',host:'localhost',port:9876});
  const cfg = normalizeConfig(raw);
  assert.equal(validateConfig(cfg).ok,true);
  assert.equal(cfg.rules[0].proxyId,cfg.globalProxyId);
  const pac = vm.runInNewContext(buildPacScript(cfg) + '\nFindProxyForURL');
  for (const host of ['work.example','else.example']) assert.equal(pac('',host),'PROXY localhost:8080');
  assert.deepEqual(prepareImport(base,raw,false,false).config,cfg);
});

test('redacted merge requires explicit reuse and identical import has zero edits', () => {
  const raw = JSON.parse(exportConfig(base));
  assert.throws(()=>prepareImport(base,raw,true,false),/勾选沿用/);
  const {config} = prepareImport(base,raw,true,true);
  assert.deepEqual(config,base);
  const reversed = Object.fromEntries(Object.entries(base.rules[0]).reverse());
  assert.deepEqual(importCounts([reversed],config.rules),{added:0,changed:0,removed:0});
});

test('route preview identifies direct exceptions under existing parent rules', () => {
  const {config} = prepareImport(base,{proxies:[],rules:[{pattern:'x.work.example',proxyId:DIRECT}]},true,false);
  const changes = routeChanges(base,config);
  assert.equal(changes.length,1);
  assert.equal(changes[0].host,'x.work.example');
  assert.equal(changes[0].to,'DIRECT');
  assert.throws(()=>bulkRules(base.rules,new Set(['r']),'move',''), /目标/);
});

test('quota retry drops oldest entries and rolls back if even one cannot fit', async () => {
  const entries = [3,2,1].map(time=>({time,config:base}));
  const data = storage(base,entries,2);
  const next = {...base,strictMode:true,revision:0};
  await commitConfig(next,async()=>{});
  assert.equal(data[HISTORY_KEY].length,2);
  assert.equal(data[HISTORY_KEY][1].time,3);
  const blocked = storage(base,entries,0);
  const applied = [];
  await assert.rejects(commitConfig(next,async c=>applied.push(c.strictMode)),/空间不足/);
  assert.deepEqual(applied,[true,false]);
  assert.deepEqual(blocked[STORAGE_KEY],base);
});

test('1000 rules detect normalized duplicate URLs and wildcard shadowing', () => {
  const rules = Array.from({length:1000},(_,i)=>({enabled:true,patterns:['site'+i+'.org']}));
  rules[998].patterns = ['https://SITE0.ORG./path'];
  rules[999].patterns = ['*.Sub.SITE0.org.'];
  const warnings = ruleWarnings(rules);
  assert.match(warnings[998][0], /重复/);
  assert.match(warnings[999][0], /覆盖/);
  assert.equal(warnings.filter(w=>w.length).length,3);
});
