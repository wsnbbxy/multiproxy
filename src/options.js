import {
  DIRECT, STORAGE_KEY, parseHost, removeProxy,
  createId,
  DEFAULT_CONFIG,
  loadConfig,
  BACKUP_KEY,
  exportConfig,
  splitDomainPatterns,
  normalizeProxy,
  saveConfig,
  validateConfig
} from "./shared/config.js";
import { findProxyForHost, ruleWarnings } from "./shared/pac.js";

const state = {
  config: structuredClone(DEFAULT_CONFIG)
};

const elements = {
  strictMode: document.querySelector("#strict-mode"),
  passwords: document.querySelector("#include-passwords"),
  enabled: document.querySelector("#enabled"),
  globalProxyEnabled: document.querySelector("#global-proxy-enabled"),
  globalProxyId: document.querySelector("#global-proxy-id"),
  summary: document.querySelector("#summary"),
  proxyList: document.querySelector("#proxy-list"),
  ruleList: document.querySelector("#rule-list"),
  status: document.querySelector("#status"),
  configJson: document.querySelector("#config-json"),
  testHost: document.querySelector("#test-host"),
  testResult: document.querySelector("#test-result"),
  proxyTemplate: document.querySelector("#proxy-row-template"),
  ruleTemplate: document.querySelector("#rule-row-template")
};

const $ = selector => document.querySelector(selector);
let dirty = false;
function markDirty(value = true) {
  dirty = value;
  $("#discard").disabled = !value;
  $("#save").textContent = value ? "保存并应用 •" : "保存并应用";
  if (value) showStatus("有未保存的修改");
}
document.addEventListener("input", event => {
  if (event.target.matches("[data-field], #enabled, #strict-mode, #global-proxy-enabled, #global-proxy-id")) markDirty();
});
window.addEventListener("beforeunload", event => {
  if (dirty) { event.preventDefault(); event.returnValue = ""; }
});
$("#discard").onclick = () => {
  if (confirm("放弃未保存的修改并重新加载？")) init();
};

document.querySelector("#add-proxy").addEventListener("click", () => {
  syncFromDom();
  markDirty();
  state.config.proxies.push({
    id: createId("proxy"),
    name: "",
    scheme: "http",
    host: "",
    port: 7890,
    username: "",
    password: ""
  });
  render();
  elements.proxyList.lastElementChild.querySelector('[data-action="edit"]').click();
});

document.querySelector("#add-rule").addEventListener("click", () => {
  syncFromDom();
  markDirty();
  state.config.rules.push({
    id: createId("rule"),
    patterns: [],
    comment: "",
    proxyId: state.config.proxies[0]?.id || DIRECT,
    enabled: true
  });
  clearFilters();
  render();
  elements.ruleList.lastElementChild.querySelector('[data-action="edit"]').click();
});

document.querySelector("#save").addEventListener("click", async () => {
  syncFromDom();
  const validation = validateConfig(state.config);

  if (!validation.ok) {
    showStatus(validation.errors.join("；"), "error");
    return;
  }

  try {
    document.querySelector("main").inert = true;
    state.config = await saveConfig({ ...validation.config, revision: state.config.revision });
    markDirty(false);
    render();
    showStatus("已保存并应用。", "success");
  } catch (error) {
    showStatus(`保存失败：${error.message}`, "error");
  } finally {
    document.querySelector("main").inert = false;
  }
});

document.querySelector("#export-config").addEventListener("click", () => {
  syncFromDom();
  const validation = validateConfig(state.config);
  if (!validation.ok) {
    showStatus(validation.errors.join("；"), "error");
    return;
  }
  elements.configJson.value = exportConfig(validation.config, elements.passwords.checked);
  elements.passwords.checked = false;
  showStatus("配置已导出到文本框。", "success");
});

document.querySelector("#import-config").addEventListener("click", () => {
  try {
    const parsed = JSON.parse(elements.configJson.value);
    previewImport(parsed);
  } catch (error) {
    showStatus(`JSON 无法解析：${error.message}`, "error");
  }
});

document.querySelector("#restore-config").addEventListener("click", async () => {
  try {
    const result = await chrome.storage.local.get(BACKUP_KEY);
    if (!result[BACKUP_KEY]) return showStatus("暂无上一版配置。", "error");
    previewImport(result[BACKUP_KEY]);
  } catch (error) {
    showStatus("读取备份失败：" + error.message, "error");
  }
});

function previewImport(parsed) {
  const validation = validateConfig(parsed);
  if (!validation.ok) return showStatus(validation.errors.join("；"), "error");
  syncFromDom();
  const counts = (c) => c.proxies.length + " 个代理、" + c.rules.length + " 条规则";
  const missing = parsed.proxies.some((proxy) => !Object.hasOwn(proxy, "password"));
  const warning = missing ? "\n缺少密码的代理将使用空密码，请在保存前补填。" : "";
  if (!confirm("替换当前表单？" + counts(state.config) + " → " + counts(validation.config) + warning)) return;
  markDirty();
  clearFilters();
  state.config = { ...validation.config, revision: state.config.revision };
  render();
  showStatus("已载入，点击保存后生效。" + warning, "success");
}

document.querySelector("#test-rule").addEventListener("click", () => {
  syncFromDom();
  const host = parseHost(elements.testHost.value);
  const validation = validateConfig(state.config);

  if (!host) {
    elements.testResult.textContent = "请输入有效域名或网址。";
    return;
  }

  if (!validation.ok) {
    elements.testResult.textContent = `当前配置还不能测试：${validation.errors.join("；")}`;
    return;
  }

  const match = findProxyForHost(validation.config, host);
  if (!match) {
    elements.testResult.textContent = `${host} 未命中规则，将直连 DIRECT。`;
    return;
  }

  if (match.global) {
    elements.testResult.textContent = `${host} 未命中规则，使用全局代理 ${match.proxy.name} (${match.pacValue})。`;
    return;
  }

  elements.testResult.textContent = `${host} 命中 ${match.matchedPattern}${match.rule.comment ? `（${match.rule.comment}）` : ""}，使用 ${match.proxy.name} (${match.pacValue})。`;
});

elements.enabled.addEventListener("change", () => {
  state.config.enabled = elements.enabled.checked;
  updateSummary();
});

elements.globalProxyEnabled.addEventListener("change", () => {
  state.config.globalProxyEnabled = elements.globalProxyEnabled.checked;
  state.config.globalProxyId = elements.globalProxyId.value;
  updateSummary();
});

elements.globalProxyId.addEventListener("change", () => {
  state.config.globalProxyId = elements.globalProxyId.value;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes[STORAGE_KEY]?.newValue?.revision !== state.config.revision &&
      changes[STORAGE_KEY] && !document.querySelector("main").inert) {
    showStatus("配置已在其他页面更新，请先导出未保存的编辑，再刷新页面。", "error");
  }
});

const pages = ["proxies", "rules", "routing", "test", "backup"];
function selectPage(key) {
  document.querySelectorAll("[data-page]").forEach(panel => panel.hidden = panel.dataset.page !== key);
  document.querySelectorAll("nav button").forEach((button,i) =>
    button.setAttribute("aria-pressed", String(pages[i] === key)));
}
document.querySelectorAll("nav button").forEach((button,i) => {
  button.onclick = () => {
    syncFromDom();
    render();
    selectPage(pages[i]);
  };
});
selectPage("proxies");

function compact(row) {
  const headers = row.closest("table").tHead.rows[0].cells;
  [...row.cells].forEach((cell,i) => cell.dataset.label = headers[i].textContent.split("（")[0]);
  const button = row.querySelector('[data-action="edit"]');
  const fields = [...row.querySelectorAll('input:not([type=checkbox]), textarea, select')];
  function collapse() {
    row.classList.add("compact");
    button.textContent = "编辑";
    for (const field of fields) {
      const preview = document.createElement("span");
      preview.className = "preview";
      let value = field.value;
      if (field.type === "password") value = value && "••••••";
      if (field.tagName === "SELECT") value = field.selectedOptions[0]?.textContent;
      if (field.dataset.field === "patterns") {
        const domains = splitDomainPatterns(value);
        value = domains.slice(0, 2).join(" · ") + (domains.length > 2 ? " +" + (domains.length - 2) : "");
      }
      preview.textContent = value || "—";
      field.after(preview);
    }
  }
  button.onclick = () => {
    if (row.classList.contains("compact")) {
      row.classList.remove("compact");
      row.querySelectorAll(".preview").forEach(node => node.remove());
      button.textContent = "完成";
      fields[0].focus();
    } else {
      syncFromDom();
      collapse();
      filterRows();
    }
  };
  collapse();
}

function refreshFilter() {
  const select = $("#filter-proxy");
  const previous = select.value;
  select.replaceChildren(new Option("全部代理", ""), new Option("直连", DIRECT),
    ...state.config.proxies.map(p => new Option(p.name || p.host, p.id)));
  select.value = previous;
  if (select.selectedIndex < 0) select.selectedIndex = 0;
}

function clearFilters() {
  for (const id of ["#search", "#filter-proxy", "#filter-state"]) $(id).value = "";
}

function filterRows() {
  const query = $("#search").value.trim().toLowerCase();
  const target = $("#filter-proxy").value;
  const mode = $("#filter-state").value;
  let count = 0;
  for (const row of elements.ruleList.rows) {
    const select = row.querySelector("select");
    const text = [getValue(row,"patterns"), getValue(row,"comment"), select.selectedOptions[0]?.textContent].join(" ").toLowerCase();
    const enabled = getChecked(row, "enabled");
    row.hidden = !text.includes(query) || (!!target && select.value !== target) ||
      (mode === "on" && !enabled) || (mode === "off" && enabled) ||
      (mode === "warn" && !row.querySelector(".warning").textContent);
    if (!row.hidden) count++;
  }
  $("#matches").textContent = count + " / " + elements.ruleList.rows.length + " 条";
}

$(".filters").oninput = filterRows;
init();

async function init() {
  try {
    state.config = await loadConfig();
    markDirty(false);
    showStatus("");
    render();
  } catch (error) {
    showStatus(`加载配置失败：${error.message}`, "error");
  }
}

function render() {
  elements.strictMode.checked = state.config.strictMode;
  elements.enabled.checked = state.config.enabled;
  renderProxies();
  renderRules();
  renderGlobalProxy();
  refreshFilter();
  updateWarnings();
  filterRows();
  updateSummary();
}

function renderProxies() {
  elements.proxyList.textContent = "";

  state.config.proxies.forEach((proxy) => {
    const row = elements.proxyTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = proxy.id;
    setValue(row, "name", proxy.name);
    setValue(row, "scheme", proxy.scheme);
    setValue(row, "host", proxy.host);
    setValue(row, "port", proxy.port);
    setValue(row, "username", proxy.username);
    setValue(row, "password", proxy.password);
    row.querySelector('[data-action="test-proxy"]').addEventListener("click", () => {
      testProxyRow(proxy.id);
    });
    row.querySelector('[data-action="delete-proxy"]').addEventListener("click", () => {
      syncFromDom();
      const cfg = state.config;
      const rules = cfg.rules.filter(r => r.proxyId === proxy.id);
      const current = cfg.proxies.find(p => p.id === proxy.id);
      $("#impact").textContent = current.name + " · " + rules.length + " 条规则 · " +
        rules.flatMap(r => r.patterns).length + " 个域名" +
        (cfg.globalProxyId === proxy.id && cfg.globalProxyEnabled ? " · 当前全局代理" : "");
      const targets = cfg.proxies.filter(p => p.id !== proxy.id);
      $("#move").replaceChildren(...targets.map(p => new Option("迁移至 " + (p.name || p.host), p.id)),
        new Option("同时删除关联规则并取消相关全局设置", ""));
      const dialog = $("#remove");
      dialog.returnValue = "";
      dialog.onclose = () => {
        if (dialog.returnValue !== "ok") return;
        removeProxy(cfg, proxy.id, $("#move").value);
        markDirty();
        render();
      };
      dialog.showModal();
    });
    elements.proxyList.append(row);
    compact(row);
  });
}

function updateWarnings() {
  const warnings = ruleWarnings(state.config.rules);
  [...elements.ruleList.rows].forEach((row, i) => {
    row.querySelector(".warning").textContent = warnings[i].join("；");
  });
}
elements.ruleList.addEventListener("input", () => {
  syncFromDom();
  updateWarnings();
  updateSummary();
});

function renderRules() {
  elements.ruleList.textContent = "";

  state.config.rules.forEach((rule) => {
    const row = elements.ruleTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = rule.id;
    setChecked(row, "enabled", rule.enabled);
    setValue(row, "patterns", rule.patterns.join("\n"));
    setValue(row, "comment", rule.comment);

    const proxySelect = row.querySelector('[data-field="proxyId"]');
    state.config.proxies.forEach((proxy) => {
      const option = document.createElement("option");
      option.value = proxy.id;
      option.textContent = proxy.name || `${proxy.scheme}://${proxy.host}:${proxy.port}`;
      proxySelect.append(option);
    });
    proxySelect.add(new Option("直连 DIRECT", DIRECT));
    proxySelect.value = rule.proxyId;

    row.querySelector('[data-action="delete-rule"]').addEventListener("click", () => {
      syncFromDom();
      if (!confirm("删除这条规则及其中全部域名？")) return;
      markDirty();
      state.config.rules = state.config.rules.filter((item) => item.id !== rule.id);
      render();
    });
    elements.ruleList.append(row);
    compact(row);
  });
}

function renderGlobalProxy() {
  const selectedProxyExists = state.config.proxies.some((proxy) => {
    return proxy.id === state.config.globalProxyId;
  });
  elements.globalProxyId.textContent = "";

  state.config.proxies.forEach((proxy) => {
    const option = document.createElement("option");
    option.value = proxy.id;
    option.textContent = proxy.name || `${proxy.scheme}://${proxy.host}:${proxy.port}`;
    elements.globalProxyId.append(option);
  });

  elements.globalProxyId.value = selectedProxyExists
    ? state.config.globalProxyId
    : state.config.proxies[0]?.id || "";
  elements.globalProxyEnabled.checked =
    state.config.globalProxyEnabled && Boolean(elements.globalProxyId.value);
  elements.globalProxyEnabled.disabled = state.config.proxies.length === 0;
  elements.globalProxyId.disabled = state.config.proxies.length === 0;
}

function syncFromDom() {
  state.config.strictMode = elements.strictMode.checked;
  state.config.enabled = elements.enabled.checked;
  state.config.globalProxyEnabled =
    elements.globalProxyEnabled.checked && Boolean(elements.globalProxyId.value);
  state.config.globalProxyId = elements.globalProxyId.value;
  state.config.proxies = Array.from(elements.proxyList.querySelectorAll("tr")).map((row) => ({
    id: row.dataset.id,
    name: getValue(row, "name"),
    scheme: getValue(row, "scheme"),
    host: getValue(row, "host"),
    port: Number(getValue(row, "port")),
    username: getValue(row, "username"),
    password: row.querySelector('[data-field="password"]').value
  }));
  state.config.rules = Array.from(elements.ruleList.querySelectorAll("tr")).map((row) => ({
    id: row.dataset.id,
    enabled: getChecked(row, "enabled"),
    patterns: splitDomainPatterns(getValue(row, "patterns")),
    comment: row.querySelector('[data-field="comment"]').value,
    proxyId: getValue(row, "proxyId")
  }));
}

function updateSummary() {
  const enabledText = state.config.enabled ? "已启用" : "未启用";
  const globalText = state.config.globalProxyEnabled ? "全局代理已启用" : "全局代理未启用";
  elements.summary.textContent = `${enabledText}，${state.config.proxies.length} 个代理，${state.config.rules.length} 条规则 · ${state.config.rules.flatMap(r => r.patterns).length} 个域名，${globalText}。`;
}

function showStatus(message, type) {
  elements.status.textContent = message;
  elements.status.className = type || "";
}

function setValue(root, field, value) {
  root.querySelector(`[data-field="${field}"]`).value = value ?? "";
}

function setChecked(root, field, value) {
  root.querySelector(`[data-field="${field}"]`).checked = Boolean(value);
}

function getValue(root, field) {
  return root.querySelector(`[data-field="${field}"]`).value.trim();
}

function getChecked(root, field) {
  return root.querySelector(`[data-field="${field}"]`).checked;
}

async function testProxyRow(proxyId) {
  syncFromDom();
  const proxy = state.config.proxies.find((item) => item.id === proxyId);
  const row = elements.proxyList.querySelector(`tr[data-id="${CSS.escape(proxyId)}"]`);
  const result = row?.querySelector('[data-field="testResult"]');
  const button = row?.querySelector('[data-action="test-proxy"]');

  if (!proxy || !result || !button) {
    return;
  }

  if (!normalizeProxy(proxy)) {
    setProxyTestResult(result, "当前代理配置无效，请检查 Host 和端口。", "error");
    return;
  }

  button.disabled = true;
  setProxyTestButtonsDisabled(true);
  setProxyTestResult(result, "正在通过此代理获取外部 IP...", "");

  try {
    const response = await sendMessage({ type: "test-proxy", proxy });
    if (!response?.ok) {
      throw new Error(response?.error || "测试失败");
    }
    setProxyTestResult(
      result,
      `代理出口 ${response.ip}，响应 ${response.durationMs} ms。`,
      "success"
    );
  } catch (error) {
    setProxyTestResult(result, `测试失败：${error.message}`, "error");
  } finally {
    setProxyTestButtonsDisabled(false);
  }
}

function setProxyTestResult(element, message, type) {
  element.textContent = message;
  element.className = type || "";
}

function setProxyTestButtonsDisabled(disabled) {
  elements.proxyList.querySelectorAll('[data-action="test-proxy"]').forEach((button) => {
    button.disabled = disabled;
  });
}

function sendMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        reject(new Error(error.message));
        return;
      }
      if (response && response.ok === false) {
        reject(new Error(formatProxyTestError(response)));
        return;
      }
      resolve(response);
    });
  });
}

function formatProxyTestError(response) {
  const parts = [response.error || "测试失败"];
  if (response.proxyError) {
    parts.push(response.proxyError);
  }
  if (response.proxyValue) {
    parts.push(response.proxyValue);
  }
  return parts.join("；");
}
