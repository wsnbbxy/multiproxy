import { DIRECT, addDomainRule, normalizeDomainPattern } from "./config.js";

const PAC_SCHEME = {
  http: "PROXY",
  https: "HTTPS",
  socks4: "SOCKS4",
  socks5: "SOCKS5"
};

export function buildPacScript(config) {
  const proxiesById = new Map(config.proxies.map((proxy) => [proxy.id, proxy]));
  proxiesById.set(DIRECT, { id: DIRECT, name: "直连" });
  const exactRules = {};
  const wildcardRules = {};
  const globalProxy =
    config.globalProxyEnabled && proxiesById.has(config.globalProxyId)
      ? formatPacProxy(proxiesById.get(config.globalProxyId))
      : "DIRECT";

  config.rules
    .filter((rule) => rule.enabled && proxiesById.has(rule.proxyId))
    .forEach((rule) => {
      const proxy = formatPacProxy(proxiesById.get(rule.proxyId));
      rule.patterns.forEach((pattern) => {
        if (pattern.startsWith("*.")) wildcardRules[pattern.slice(2)] = proxy;
        else exactRules[pattern] = proxy;
      });
    });

  return `var EXACT_RULES = ${JSON.stringify(exactRules)};\nvar WILDCARD_RULES = ${JSON.stringify(wildcardRules)};\nvar GLOBAL_PROXY = ${JSON.stringify(globalProxy)};\n\nfunction FindProxyForURL(url, host) {\n  var normalizedHost = String(host || "").toLowerCase().replace(/\\.$/, "");\n  var labels = normalizedHost.split(".");\n\n  for (var i = 0; i < labels.length; i += 1) {\n    var exactSuffix = labels.slice(i).join(".");\n    if (Object.prototype.hasOwnProperty.call(EXACT_RULES, exactSuffix)) {\n      return EXACT_RULES[exactSuffix];\n    }\n  }\n\n  for (var j = 0; j < labels.length; j += 1) {\n    var wildcardSuffix = labels.slice(j).join(".");\n    if (Object.prototype.hasOwnProperty.call(WILDCARD_RULES, wildcardSuffix)) {\n      return WILDCARD_RULES[wildcardSuffix];\n    }\n  }\n\n  return GLOBAL_PROXY;\n}\n`;
}

export function formatPacProxy(proxy) {
  if (proxy.id === DIRECT) return "DIRECT";
  const scheme = PAC_SCHEME[proxy.scheme] || "PROXY";
  return `${scheme} ${proxy.host}:${proxy.port}`;
}

export function getRuleScore(pattern) {
  const exactBonus = pattern.startsWith("*.") ? 0 : 10000;
  return exactBonus + pattern.replace(/^\*\./, "").length;
}

export function findProxyForHost(config, host) {
  const normalizedHost = String(host || "").trim().toLowerCase().replace(/\.$/, "");
  const proxiesById = new Map(config.proxies.map((proxy) => [proxy.id, proxy]));
  proxiesById.set(DIRECT, { id: DIRECT, name: "直连" });
  let best = null;
  let score = -1;
  for (const rule of config.rules) {
    if (!rule.enabled || !proxiesById.has(rule.proxyId)) continue;
    for (const pattern of rule.patterns) {
      if (!matchesHost(normalizedHost, pattern, !pattern.startsWith("*."))) continue;
      const candidate = getRuleScore(pattern);
      if (candidate <= score) continue;
      score = candidate;
      const proxy = proxiesById.get(rule.proxyId);
      best = { rule, matchedPattern: pattern, proxy, pacValue: formatPacProxy(proxy) };
    }
  }
  if (best) return best;

  if (config.globalProxyEnabled && proxiesById.has(config.globalProxyId)) {
    const proxy = proxiesById.get(config.globalProxyId);
    return {
      rule: null,
      proxy,
      pacValue: formatPacProxy(proxy),
      global: true
    };
  }

  return null;
}

function matchesHost(host, pattern, exact) {
  if (exact) {
    return host === pattern || host.endsWith(`.${pattern}`);
  }

  const suffix = pattern.slice(2);
  return host === suffix || host.endsWith(`.${suffix}`);
}

export function addCurrentDomain(config, host, wildcard, proxyId) {
  const base = wildcard.slice(2);
  const hasPattern = (value) => config.rules.some((rule) => rule.patterns.includes(value));
  const match = findProxyForHost(config, host)?.matchedPattern;
  let pattern = wildcard;
  if (match === host || match === base || match === "*." + host) {
    pattern = match;
  } else if (match && !match.startsWith("*.")) {
    // A parent exact rule outranks every wildcard.
    pattern = base;
  } else if (!hasPattern(wildcard) && hasPattern(base)) {
    pattern = base;
  }
  addDomainRule(config, pattern, proxyId);
  if (findProxyForHost(config, host)?.proxy.id !== proxyId) {
    throw new Error("当前网站存在冲突规则，请在选项页调整");
  }
  return pattern;
}

export function ruleWarnings(rules) {
  rules = rules.map(r => ({ ...r, patterns: [...new Set(r.patterns.map(normalizeDomainPattern).filter(Boolean))] }));
  const exact = new Map();
  const seen = new Map();
  const warnings = rules.map(() => []);
  rules.forEach((rule, i) => {
    for (const pattern of new Set(rule.patterns)) {
      if (seen.has(pattern)) {
        const other = seen.get(pattern);
        warnings[i].push(pattern + " 与第 " + (other + 1) + " 条重复");
        warnings[other].push(pattern + " 与第 " + (i + 1) + " 条重复");
      }
      seen.set(pattern, i);
      if (rule.enabled && !pattern.startsWith("*.")) exact.set(pattern, i);
    }
  });
  rules.forEach((rule, i) => {
    if (!rule.enabled) return;
    for (const pattern of rule.patterns) {
      if (!pattern.startsWith("*.")) continue;
      const labels = pattern.slice(2).split(".");
      while (labels.length) {
        const parent = labels.join(".");
        if (exact.has(parent)) {
          warnings[i].push(pattern + " 被第 " + (exact.get(parent) + 1) + " 条 " + parent + " 覆盖");
          break;
        }
        labels.shift();
      }
    }
  });
  return warnings;
}
