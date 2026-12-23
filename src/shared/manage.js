import { createId, normalizeProxy, validateConfig, migrateIds, DIRECT } from "./config.js";

import { findProxyForHost } from "./pac.js";

function checked(input) {
  const result = validateConfig(input);
  if (!result.ok) throw new Error(result.errors.join("；"));
  return result.config;
}

export function prepareImport(current, raw, merge, keep) {
  raw = migrateIds(raw);
  const incoming = checked(raw);
  let missing = 0;
  let skipped = 0;
  const same = (p, q) => p.host === q.host && p.port === q.port &&
    p.username === q.username && p.scheme === q.scheme;
  const local = new Map(current.proxies.map(normalizeProxy).filter(Boolean).map(p => [p.id, p]));
  incoming.proxies.forEach((p,i) => {
    if (Object.hasOwn(raw.proxies[i], "password")) return;
    const original = keep && local.get(p.id);
    if (merge && !keep && [...local.values()].some(q => same(p, q) && q.password)) {
      throw new Error("导入的代理缺少密码。请勾选沿用相同代理的密码，或补填后重试：" + p.name);
    }
    if (original && same(p, original)) p.password = original.password;
    else if (p.username) missing++;
  });
  if (!merge) return { config: checked(incoming), missing, skipped };
  const config = checked(current);
  const remap = new Map();
  for (const p of incoming.proxies) {
    const existing = config.proxies.find(q => same(p,q) && p.password === q.password);
    const id = p.id;
    if (!existing) {
      if (config.proxies.some(q => q.id === id)) p.id = createId("proxy");
      config.proxies.push(p);
    }
    remap.set(id, existing?.id ?? p.id);
  }
  const patterns = new Set(config.rules.flatMap(r => r.patterns));
  const ids = new Set(config.rules.map(r => r.id));
  for (const rule of incoming.rules) {
    const unique = rule.patterns.filter(p => !patterns.has(p));
    skipped += rule.patterns.length - unique.length;
    if (!unique.length) continue;
    if (ids.has(rule.id)) rule.id = createId("rule");
    ids.add(rule.id);
    config.rules.push({ ...rule, patterns: unique, proxyId: remap.get(rule.proxyId) ?? rule.proxyId });
  }
  return { config: checked(config), missing, skipped };
}

export function bulkRules(rules, ids, action, target) {
  const picked = rules.filter(r => ids.has(r.id));
  if (!picked.length) throw new Error("请先选择规则");
  const first = picked[0];
  if (action === "merge" && (picked.length < 2 || picked.some(r =>
      r.proxyId !== first.proxyId || r.enabled !== first.enabled))) {
    throw new Error("请至少选择两条代理和启用状态相同的规则");
  }
  return rules.flatMap(r => {
    if (!ids.has(r.id)) return [r];
    if (action === "merge") return r !== first ? [] : [{
      ...r, patterns: [...new Set(picked.flatMap(item => item.patterns))],
      comment: [...new Set(picked.map(item => item.comment).filter(Boolean))].join(" / ")
    }];
    if (action === "split") {
      if (!r.patterns.length) throw new Error("请先填写域名");
      return r.patterns.map((pattern,i) => ({
        ...r, id: i ? createId("rule") : r.id, patterns: [pattern]
      }));
    }
    if (action === "move" && !target) throw new Error("请选择目标代理");
    if (action === "move") return [{ ...r, proxyId: target }];
    return [{ ...r, enabled: action === "enable" }];
  });
}

export function importCounts(before, after) {
  const index = new Map(before.map(item => [item.id, item]));
  let added = 0, changed = 0;
  for (const item of after) {
    const old = index.get(item.id);
    if (!old) added++;
    else if (Object.keys(item).some(k => JSON.stringify(old[k]) !== JSON.stringify(item[k]))) changed++;
    index.delete(item.id);
  }
  return { added, changed, removed: index.size };
}

export function routeChanges(before, after) {
  const hosts = new Set([...before.rules, ...after.rules].flatMap(r => r.patterns.map(p => p.replace(/^\*\./, ""))));
  const route = (config, host) => {
    const match = findProxyForHost(config, host);
    if (!match || match.proxy.id === DIRECT) return "DIRECT";
    return match.proxy.name + " (" + match.pacValue + ")";
  };
  const changes = [];
  for (const host of hosts) {
    const from = route(before, host), to = route(after, host);
    if (from !== to) changes.push({ host, from, to });
  }
  return changes.sort((a,b) => Number(b.to === "DIRECT") - Number(a.to === "DIRECT"));
}
