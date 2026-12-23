export const DIRECT = "@direct";
export const STORAGE_KEY = "multiProxyRouterConfig";

export const HISTORY_KEY = STORAGE_KEY + "History";
export const LIMIT_KEY = STORAGE_KEY + "Limit";
export const BACKUP_KEY = STORAGE_KEY + "Backup";

export const DEFAULT_CONFIG = Object.freeze({
  enabled: false,
  strictMode: false,
  globalProxyEnabled: false,
  globalProxyId: "",
  proxies: [],
  rules: []
});

export const PROXY_SCHEMES = ["http", "https", "socks4", "socks5"];

export function createId(prefix) {
  const random =
    globalThis.crypto && typeof globalThis.crypto.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${random}`;
}

// A real proxy with the reserved ID predates explicit DIRECT routing.
export function migrateIds(input) {
  if (!Array.isArray(input?.proxies) || !input.proxies.some(p => cleanText(p?.id) === DIRECT)) return input;
  const copy = structuredClone(input);
  const ids = new Set(copy.proxies.map(p => cleanText(p?.id)));
  let id = "proxy-legacy-direct";
  while (ids.has(id)) id += "-1";
  for (const p of copy.proxies) if (cleanText(p?.id) === DIRECT) p.id = id;
  if (Array.isArray(copy.rules)) {
    for (const r of copy.rules) if (cleanText(r?.proxyId) === DIRECT) r.proxyId = id;
  }
  if (cleanText(copy.globalProxyId) === DIRECT) copy.globalProxyId = id;
  return copy;
}

export function normalizeConfig(input, warnings = []) {
  input = migrateIds(input);
  const source = input && typeof input === "object" ? input : {};
  const proxies = Array.isArray(source.proxies)
    ? source.proxies.map(normalizeProxy).filter(Boolean)
    : [];
  if (Array.isArray(source.proxies) && proxies.length !== source.proxies.length) warnings.push("部分代理地址无效，请检查旧配置");
  const knownProxyIds = new Set(proxies.map((proxy) => proxy.id));
  const rules = Array.isArray(source.rules)
    ? source.rules
        .map((rule, i) => {
          if (!rule || typeof rule !== "object") return null;
          const { patterns, invalid } = parseRulePatterns(rule);
          if (invalid.length) warnings.push("规则 " + (i + 1) + " 需检查：" + invalid.join("、"));
          return normalizeRule({ ...rule, patterns });
        })
        .filter((rule) => rule && (rule.proxyId === DIRECT || knownProxyIds.has(rule.proxyId)))
    : [];
  const globalProxyId = cleanText(source.globalProxyId);
  const hasGlobalProxy = knownProxyIds.has(globalProxyId);

  return {
    enabled: Boolean(source.enabled),
    strictMode: source.strictMode === true,
    globalProxyEnabled: Boolean(source.globalProxyEnabled) && hasGlobalProxy,
    globalProxyId: hasGlobalProxy ? globalProxyId : "",
    proxies,
    rules
  };
}

export function normalizeProxy(proxy) {
  if (!proxy || typeof proxy !== "object") {
    return null;
  }

  const id = cleanText(proxy.id) || createId("proxy");
  const name = cleanText(proxy.name) || "未命名代理";
  const scheme = PROXY_SCHEMES.includes(proxy.scheme) ? proxy.scheme : "http";
  const host = cleanHost(proxy.host);
  const port = typeof proxy.port === "number" ? proxy.port :
    /^\d+$/.test(cleanText(proxy.port)) ? Number(proxy.port) : NaN;

  if (!isValidDomain(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }

  return {
    id,
    name,
    group: cleanText(proxy.group),
    scheme,
    host,
    port,
    username: cleanText(proxy.username),
    password: typeof proxy.password === "string" ? proxy.password : ""
  };
}

export function normalizeRule(rule, reportInvalid = () => {}) {
  if (!rule || typeof rule !== "object") {
    return null;
  }

  const id = cleanText(rule.id) || createId("rule");
  const { patterns, invalid } = parseRulePatterns(rule);
  invalid.forEach(reportInvalid);
  const proxyId = cleanText(rule.proxyId);

  if (!patterns.length || invalid.length || !proxyId) {
    return null;
  }

  return {
    id,
    patterns,
    comment: typeof rule.comment === "string" ? rule.comment : "",
    proxyId,
    enabled: rule.enabled !== false
  };
}

// Keep invalid entries until validation so a typo cannot silently remove a domain.
export function splitDomainPatterns(value) {
  return value.split(/[\r\n,，]/).map((part) => part.trim()).filter(Boolean);
}

function parseRulePatterns(rule) {
  const value = Object.prototype.hasOwnProperty.call(rule, "patterns")
    ? rule.patterns
    : [rule.pattern];
  const entries = Array.isArray(value) ? value : [value];
  const patterns = new Set();
  const invalid = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      invalid.push(String(entry));
      continue;
    }
    for (const item of splitDomainPatterns(entry)) {
      const pattern = normalizeDomainPattern(item);
      if (!pattern) invalid.push(item);
      else patterns.add(pattern);
    }
  }
  return { patterns: [...patterns], invalid };
}

export function addDomainRule(config, pattern, proxyId) {
  const existing = config.rules.find((rule) => rule.patterns.includes(pattern));
  if (existing && existing.proxyId === proxyId && existing.enabled) return;
  if (existing && existing.patterns.length === 1) {
    existing.proxyId = proxyId;
    existing.enabled = true;
    return;
  }
  if (existing) existing.patterns = existing.patterns.filter((item) => item !== pattern);
  config.rules.push({
    id: createId("rule"),
    patterns: [pattern],
    comment: existing?.comment || "",
    proxyId,
    enabled: true
  });
}

export function normalizeDomainPattern(value) {
  const pattern = cleanText(value).toLowerCase();
  if (!pattern) {
    return "";
  }

  const raw = pattern.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  const wildcard = raw.startsWith("*.");
  const host = parseHost(wildcard ? raw.slice(2) : raw);
  return host && wildcard ? "*." + host : host;
}

export function parseHost(value) {
  const raw = cleanText(value).replace(/^https?:\/\//i, "");
  const authority = raw.split(/[/?#]/)[0];
  if (!authority || /[\s@*\\%]/.test(authority)) return "";
  const literal = authority.split(":").length > 2 && !authority.startsWith("[");
  const input = literal ? "[" + authority + "]" : authority;
  try {
    const host = new URL("http://" + input).hostname.replace(/\.$/, "");
    const original = input.replace(/:\d+$/, "").replace(/\.$/, "");
    if (/^\d+(\.\d+){3}$/.test(host) && original !== host) return "";
    return isValidDomain(host) ? host : "";
  } catch {
    return "";
  }
}

export function removeProxy(config, id, target) {
  if (target && !config.proxies.some(p => p.id === target && p.id !== id)) throw new Error("无效迁移目标");
  config.proxies = config.proxies.filter(p => p.id !== id);
  if (target) {
    for (const rule of config.rules) if (rule.proxyId === id) rule.proxyId = target;
  } else config.rules = config.rules.filter(rule => rule.proxyId !== id);
  if (config.globalProxyId === id) {
    config.globalProxyId = target;
    if (!target) config.globalProxyEnabled = false;
  }
}

export function validateConfig(config) {
  const errors = [];
  const source = config && typeof config === "object" ? config : {};
  if (!Array.isArray(source.proxies) || !Array.isArray(source.rules)) {
    errors.push("配置必须包含 proxies 和 rules 两个数组");
  }
  const rawProxies = Array.isArray(source.proxies) ? source.proxies : [];
  const rawRules = Array.isArray(source.rules) ? source.rules : [];
  const proxies = rawProxies.map((proxy, index) => {
    const normalized = normalizeProxy(proxy);
    if (!normalized) {
      errors.push(`第 ${index + 1} 个代理缺少有效的 host 或端口`);
    }
    return normalized;
  });
  const knownProxyIds = new Set(proxies.filter(Boolean).map((proxy) => proxy.id));
  const rawGlobalProxyId = cleanText(source.globalProxyId);
  const rules = rawRules.map((rule, index) => {
    const before = errors.length;
    const normalized = normalizeRule(rule, (value) => {
      errors.push('第 ' + (index + 1) + ' 条规则包含无效域名：' + value);
    });
    if (errors.length !== before) return null;
    if (!normalized) {
      errors.push(`第 ${index + 1} 条规则缺少有效的域名或代理`);
      return null;
    }
    if (normalized.proxyId !== DIRECT && !knownProxyIds.has(normalized.proxyId)) {
      errors.push(`规则 ${normalized.patterns.join("、")} 指向不存在的代理`);
    }
    return normalized;
  });
  const normalized = {
    enabled: Boolean(source.enabled),
    strictMode: source.strictMode === true,
    globalProxyEnabled: Boolean(source.globalProxyEnabled) && knownProxyIds.has(rawGlobalProxyId),
    globalProxyId: knownProxyIds.has(rawGlobalProxyId) ? rawGlobalProxyId : "",
    proxies: proxies.filter(Boolean),
    rules: rules.filter(Boolean)
  };
  const endpoints = new Map();
  const proxyIds = new Set();
  const rulePatterns = new Set();

  normalized.proxies.forEach((proxy) => {
    if (proxy.id === DIRECT) errors.push("代理 ID 不能使用保留值 @direct");
    if (proxyIds.has(proxy.id)) {
      errors.push(`代理 ID 重复：${proxy.id}`);
    }
    proxyIds.add(proxy.id);
    const endpoint = proxy.host + ":" + proxy.port;
    const other = endpoints.get(endpoint);
    if (other && (other.username !== proxy.username || other.password !== proxy.password)) {
      errors.push("同一代理地址不能使用不同认证信息：" + endpoint);
    }
    endpoints.set(endpoint, proxy);
  });

  if (source.globalProxyEnabled && !knownProxyIds.has(rawGlobalProxyId)) {
    errors.push("全局代理指向不存在的代理");
  }

  const ruleIds = new Set();
  normalized.rules.forEach((rule) => {
    if (ruleIds.has(rule.id)) errors.push("规则 ID 重复：" + rule.id);
    ruleIds.add(rule.id);
    rule.patterns.forEach((pattern) => {
      if (rulePatterns.has(pattern)) errors.push(`规则重复：${pattern}`);
      rulePatterns.add(pattern);
    });
  });

  return {
    ok: errors.length === 0,
    errors,
    config: normalized
  };
}

export async function loadConfig() {
  const result = await chrome.storage.local.get(STORAGE_KEY);
  const raw = result[STORAGE_KEY];
  const warnings = [];
  const config = normalizeConfig(raw, warnings);
  return { ...config, revision: raw?.revision ?? 0, ...(warnings.length ? { warnings } : {}) };
}

export async function saveConfig(config) {
  const response = await chrome.runtime.sendMessage({ type: "save-config", config });
  if (!response?.ok) throw new Error(response?.error || "后台未确认保存");
  return response.config;
}

export async function commitConfig(config, apply) {
  const previous = await loadConfig();
  if (config.revision !== previous.revision) {
    throw new Error("其他页面已更新配置，请先导出当前编辑，再刷新页面");
  }
  // A legacy configuration may fail new validation. Only allow switching it off unchanged.
  const disabled = { ...previous, enabled: false };
  const disableOnly = previous.enabled && config.enabled === false &&
    JSON.stringify(config) === JSON.stringify(disabled);
  const validation = disableOnly
    ? { ok: true, config: normalizeConfig(disabled) }
    : validateConfig(config);
  if (!validation.ok) {
    throw new Error(validation.errors.join("\n"));
  }
  const next = { ...validation.config, revision: previous.revision + 1 };
  await apply(next);
  try {
    const changes = { [STORAGE_KEY]: next };
    const { revision, warnings, ...snapshot } = previous;
    const raw = (await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY];
    const migrating = warnings || migrateIds(raw) !== raw;
    if (migrating || JSON.stringify(snapshot) !== JSON.stringify(validation.config)) {
      const { entries, limit } = await loadHistory();
      const history = [{ time: Date.now(), config: migrating ? raw : snapshot }, ...entries].slice(0, limit);
      await writeHistory(changes, history, Boolean(migrating));
    } else {
      await chrome.storage.local.set(changes);
    }
  } catch (error) {
    await apply(previous);
    throw error;
  }
  return next;
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() : "";
}

function cleanHost(value) {
  return parseHost(value);
}

function isValidDomain(value) {
  if (value.startsWith("[") && value.endsWith("]")) return true;
  return value.length <= 253 && value.split(".").every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function exportConfig(config, includePasswords = false) {
  const result = normalizeConfig(config);
  if (!includePasswords) {
    for (const proxy of result.proxies) delete proxy.password;
  }
  return JSON.stringify(result, null, 2);
}

export function historyBytes(entries) {
  return new TextEncoder().encode(JSON.stringify(entries)).length;
}

async function writeHistory(changes, entries, protectOriginal = false) {
  const budget = Math.floor((chrome.storage.local.QUOTA_BYTES ?? 10485760) * 0.6);
  while (entries.length > 1 && historyBytes(entries) > budget) entries.pop();
  for (;;) {
    try {
      await chrome.storage.local.set({ ...changes, [BACKUP_KEY]: null, [HISTORY_KEY]: entries });
      return;
    } catch (error) {
      if (!/quota|QUOTA_BYTES/i.test(error.message)) throw error;
      if (entries.length <= 1) {
        if (protectOriginal) throw new Error("空间不足，无法备份迁移前的原始配置。请先清理存储。");
        throw new Error("空间不足，无法保留上一版备份。请清理存储或缩小配置。");
      }
      entries.pop();
    }
  }
}

export async function loadHistory() {
  const data = await chrome.storage.local.get([HISTORY_KEY, LIMIT_KEY, BACKUP_KEY]);
  const entries = data[HISTORY_KEY] ?? (data[BACKUP_KEY] ? [{ time: 0, config: data[BACKUP_KEY] }] : []);
  return { entries, limit: data[LIMIT_KEY] ?? 5 };
}

export async function manageHistory(limit, clear) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error("保留数量应为 1–20");
  const { entries } = await loadHistory();
  const kept = clear ? [] : entries.slice(0, limit);
  await chrome.storage.local.set({
    [HISTORY_KEY]: kept, [LIMIT_KEY]: limit, [BACKUP_KEY]: null
  });
}
