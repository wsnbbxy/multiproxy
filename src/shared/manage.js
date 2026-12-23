import { createId, normalizeProxy, validateConfig } from "./config.js";

function checked(input) {
  const result = validateConfig(input);
  if (!result.ok) throw new Error(result.errors.join("；"));
  return result.config;
}

export function prepareImport(current, raw, merge, keep) {
  const incoming = checked(raw);
  let missing = 0;
  let skipped = 0;
  const same = (p, q) => p.host === q.host && p.port === q.port &&
    p.username === q.username && p.scheme === q.scheme;
  const local = new Map(current.proxies.map(normalizeProxy).filter(Boolean).map(p => [p.id, p]));
  incoming.proxies.forEach((p,i) => {
    if (Object.hasOwn(raw.proxies[i], "password")) return;
    const original = keep && local.get(p.id);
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
    if (action === "move") return [{ ...r, proxyId: target }];
    return [{ ...r, enabled: action === "enable" }];
  });
}
