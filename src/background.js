import { loadConfig, normalizeProxy, commitConfig, manageHistory } from "./shared/config.js";
import { buildPacScript, formatPacProxy } from "./shared/pac.js";

const AUTH_RETRY_LIMIT = 2;
const PROXY_TEST_HOST = "api64.ipify.org";
const PROXY_TEST_URL = "https://api64.ipify.org?format=json";
const PROXY_TEST_TIMEOUT_MS = 8000;
const authAttempts = new Map();
let activeConfig = null;
let appliedProxyFingerprint = "";
let testCredentials = null;
let activeTestUrl = null;
let lastProxyError = null;

let pending = Promise.resolve();
function enqueue(task) {
  const result = pending.then(task);
  pending = result.catch(() => {});
  return result;
}

chrome.proxy.onProxyError.addListener((details) => {
  lastProxyError = details;
  console.warn("Proxy error", details);
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "history") {
    enqueue(() => manageHistory(message.limit, message.clear === true)).then(
      () => sendResponse({ ok: true }),
      error => sendResponse({ ok: false, error: error.message })
    );
    return true;
  }
  if (message?.type === "save-config") {
    enqueue(() => commitConfig(message.config, applyConfig)).then(
      (config) => sendResponse({ ok: true, config }),
      (error) => sendResponse({ ok: false, error: error.message })
    );
    return true;
  }
  if (message?.type !== "test-proxy") {
    return false;
  }

  enqueue(() => testProxy(message.proxy))
    .then((result) => {
      sendResponse({ ok: true, ...result });
    })
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error.message || "测试失败",
        proxyValue: error.proxyValue,
        proxyError: error.proxyError,
        targetHost: PROXY_TEST_HOST
      });
    });

  return true;
});

chrome.webRequest.onAuthRequired.addListener(
  (details, callback) => {
    if (!details.isProxy) return callback({});
    ready.then(() => handleAuthRequired(details, callback));
  },
  { urls: ["<all_urls>"] },
  ["asyncBlocking"]
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    clearAuthAttempts(details.requestId);
  },
  { urls: ["<all_urls>"] }
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    clearAuthAttempts(details.requestId);
  },
  { urls: ["<all_urls>"] }
);

function initialize() {
  return enqueue(applyStoredConfig).catch((error) => {
    updateBadge(false, "!");
    console.error("Failed to initialize proxy", error);
  });
}

chrome.runtime.onStartup.addListener(initialize);
chrome.runtime.onInstalled.addListener(initialize);
const ready = initialize();

async function applyStoredConfig() {
  await applyConfig(await loadConfig());
}

async function applyConfig(config) {
  const value = buildProxyConfig(config);
  const fingerprint = getProxyConfigFingerprint(value);
  try {
    if (fingerprint !== appliedProxyFingerprint) {
      await setProxyConfig(value);
      appliedProxyFingerprint = fingerprint;
    }
    activeConfig = config;
    updateBadge(config.enabled);
  } catch (error) {
    appliedProxyFingerprint = "";
    updateBadge(false, "!");
    throw error;
  }
}

function setProxyConfig(value) {
  return new Promise((resolve, reject) => {
    const done = () => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      resolve();
    };
    if (value) chrome.proxy.settings.set({ value, scope: "regular" }, done);
    else chrome.proxy.settings.clear({ scope: "regular" }, done);
  });
}

function buildProxyConfig(config) {
  if (!config.enabled) {
    return null;
  }

  return {
    mode: "pac_script",
    pacScript: {
      data: buildPacScript(config),
      mandatory: config.strictMode
    }
  };
}

function getProxyConfigFingerprint(value) {
  return JSON.stringify(value);
}

function updateBadge(enabled, text) {
  chrome.action.setBadgeText({ text: text ?? (enabled ? "ON" : "") });
  chrome.action.setBadgeBackgroundColor({ color: enabled ? "#1f8f5f" : "#b42318" });
}

async function testProxy(proxyInput) {
  const proxy = normalizeProxy(proxyInput);
  if (!proxy) {
    throw new Error("代理配置无效，请检查 Host 和端口。");
  }

  const storedConfig = await loadConfig();
  if (!storedConfig.enabled) {
    throw new Error("请先启用代理并保存，再测试，以免覆盖浏览器的代理设置。");
  }

  const proxyValue = formatPacProxy(proxy);
  const testUrl = `${PROXY_TEST_URL}&mpr_cache=${encodeURIComponent(createTestToken())}`;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PROXY_TEST_TIMEOUT_MS);
  const startedAt = performance.now();

  try {
    lastProxyError = null;
    activeTestUrl = testUrl;
    await applyProxyTestConfig(proxy, storedConfig);

    const response = await fetch(testUrl, {
      cache: "no-store",
      signal: controller.signal
    });
    const durationMs = Math.round(performance.now() - startedAt);

    if (!response.ok) {
      throw new Error(`请求失败：HTTP ${response.status}`);
    }

    const data = await response.json();
    if (!data || typeof data.ip !== "string" || !data.ip) {
      throw new Error("响应中没有 IP 地址");
    }

    return {
      ip: data.ip,
      durationMs
    };
  } catch (error) {
    const testError = error.name === "AbortError" ? new Error("请求超时") : error;
    testError.proxyValue = proxyValue;
    testError.proxyError = lastProxyError ? formatProxyError(lastProxyError) : "";
    throw testError;
  } finally {
    clearTimeout(timeoutId);
    testCredentials = null;
    activeTestUrl = null;
    try {
      await applyStoredConfig();
    } catch (error) {
      try {
        await applyStoredConfig();
      } catch (retryError) {
        throw new Error("测试结束后恢复代理失败，请重新保存配置：" + retryError.message);
      }
    }
  }
}

async function applyProxyTestConfig(proxy, storedConfig) {
  const storedPacScript = buildPacScript(storedConfig);
  testCredentials = proxy;
  appliedProxyFingerprint = "";
  await setProxyConfig({
    mode: "pac_script",
    pacScript: {
      data: buildProxyTestPacScript(proxy, storedPacScript),
      mandatory: storedConfig.strictMode
    }
  });
  appliedProxyFingerprint = "";
  updateBadge(true, "T");
}

function buildProxyTestPacScript(proxy, storedPacScript) {
  const proxyValue = formatPacProxy(proxy);
  const testHost = escapePacString(PROXY_TEST_HOST);
  const fallbackScript = renameStoredFindProxyForURL(storedPacScript);

  return `${fallbackScript}\n\nfunction FindProxyForURL(url, host) {\n  if (String(host || "").toLowerCase() === "${testHost}") {\n    return "${escapePacString(proxyValue)}";\n  }\n\n  return StoredFindProxyForURL(url, host);\n}\n`;
}

function createTestToken() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function renameStoredFindProxyForURL(script) {
  return script.replace("function FindProxyForURL", "function StoredFindProxyForURL");
}

function formatProxyError(details) {
  return [details.error, details.details].filter(Boolean).join("：");
}

function escapePacString(value) {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function handleAuthRequired(details, callback) {
  const challenger = details.challenger || {};
  const host = String(challenger.host || "").toLowerCase();
  const matches = (proxy) => proxy.host === host && proxy.port === Number(challenger.port);
  const isTest = testCredentials && details.url === activeTestUrl;
  let proxy;
  if (isTest && matches(testCredentials)) {
    proxy = testCredentials;
  } else if (activeConfig?.enabled) {
    const candidates = activeConfig.proxies.filter(matches);
    proxy = candidates[0];
    if (candidates.some((item) => item.username !== proxy.username || item.password !== proxy.password)) {
      return callback({});
    }
  }

  if (!proxy || !proxy.username) {
    callback({});
    return;
  }

  const attemptKey = `${details.requestId}:${proxy.id}`;
  const attempts = authAttempts.get(attemptKey) || 0;

  if (attempts >= AUTH_RETRY_LIMIT) {
    authAttempts.delete(attemptKey);
    callback({ cancel: true });
    return;
  }

  authAttempts.set(attemptKey, attempts + 1);
  callback({
    authCredentials: {
      username: proxy.username,
      password: proxy.password || ""
    }
  });
}

function clearAuthAttempts(requestId) {
  const prefix = `${requestId}:`;
  for (const key of authAttempts.keys()) {
    if (key.startsWith(prefix)) {
      authAttempts.delete(key);
    }
  }
}
