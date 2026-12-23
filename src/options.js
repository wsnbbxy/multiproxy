import {
  DIRECT, STORAGE_KEY, parseHost, removeProxy,
  createId,
  DEFAULT_CONFIG,
  loadConfig,
  loadHistory, historyBytes, normalizeConfig,
  exportConfig,
  splitDomainPatterns,
  normalizeProxy,
  saveConfig,
  validateConfig
} from "./shared/config.js";
import { findProxyForHost, ruleWarnings } from "./shared/pac.js";

import { bulkRules, prepareImport, importCounts, routeChanges } from "./shared/manage.js";

const results = new Map();
let testing = false;
let stop = false;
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
    group: $("#group-filter").value,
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
    $("#migration").textContent = "";
    render();
    refreshHistory();
    showStatus("已保存并应用。", "success");
  } catch (error) {
    showStatus(`保存失败：${error.message}`, "error");
  } finally {
    document.querySelector("main").inert = false;
  }
});

function exportForm(download) {
  syncFromDom();
  const validation = validateConfig(state.config);
  if (!validation.ok) return showStatus(validation.errors.join("；"), "error");
  const json = exportConfig(validation.config, elements.passwords.checked);
  elements.passwords.checked = false;
  if (download) {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([json], { type: "application/json" }));
    link.download = "multiproxy.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } else elements.configJson.value = json;
  showStatus(download ? "已请求下载。" : "已导出到文本框。", "success");
}
$("#export-config").onclick = () => exportForm(false);
$("#download").onclick = () => exportForm(true);
$("#upload").onclick = () => $("#file").click();
$("#file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  try { previewImport(JSON.parse(await file.text())); }
  catch (error) { showStatus(error.message, "error"); }
};
$("#import-config").onclick = () => {
  try { previewImport(JSON.parse(elements.configJson.value)); }
  catch (error) { showStatus(error.message, "error"); }
};

function previewImport(parsed, restore = false) {
  syncFromDom();
  const merge = !restore && $("#mode").value === "merge";
  const { config, missing, skipped } = prepareImport(state.config, parsed, merge, !restore && $("#keep").checked);
  const before = normalizeConfig(state.config);
  const diff = key => {
    const { added, changed, removed } = importCounts(before[key], config[key]);
    return "新增 " + added + "，修改 " + changed + "，删除 " + removed;
  };
  const changes = routeChanges(before, config);
  const impact = changes.length ? "\n规则域名路由变化 " + changes.length + " 个（含转直连 " +
    changes.filter(c => c.to === "DIRECT").length + " 个）\n" +
    changes.slice(0, 12).map(c => c.host + "：" + c.from + " → " + c.to).join("\n") +
    (changes.length > 12 ? "\n仅展示前 12 个" : "") : "";
  const warning = missing ? "\n" + missing + " 个账号缺少密码，请保存前补填。" : "";
  if (!confirm((merge ? "合并" : "替换") + "当前表单？\n代理：" + diff("proxies") +
      "\n规则：" + diff("rules") + "\n跳过重复域名 " + skipped + " 个" + impact + warning)) return;
  markDirty();
  clearFilters();
  state.config = { ...config, revision: state.config.revision };
  results.clear();
  render();
  showStatus("已载入，点击保存后生效。" + warning, "success");
}

let historyEntries = [];
async function refreshHistory() {
  try {
    const { entries, limit } = await loadHistory();
    historyEntries = entries;
    $("#storage-size").textContent = "历史占用约 " + (historyBytes(entries) / 1024).toFixed(1) + " KiB";
    $("#raw-backup").disabled = !entries.length;
    $("#limit").value = limit;
    $("#history").replaceChildren(...entries.map(({time, config}, i) =>
      new Option((time ? new Date(time).toLocaleString() : "旧版备份") +
        " · " + config.rules.length + " 条规则", i)));
    if (!entries.length) $("#history").add(new Option("暂无备份", ""));
    $("#restore-config").disabled = !entries.length;
  } catch (error) { showStatus(error.message, "error"); }
}
$("#raw-backup").onclick = () => {
  const backup = historyEntries[$("#history").value];
  if (!backup || !confirm("下载包含明文密码的原始备份？")) return;
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(backup.config)], { type: "application/json" }));
  link.download = "multiproxy-backup.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};
$("#restore-config").onclick = () => {
  try { previewImport(historyEntries[$("#history").value].config, true); }
  catch (error) { showStatus(error.message, "error"); }
};
async function manage(clear) {
  const limit = Number($("#limit").value);
  if ((clear || limit < historyEntries.length) && !confirm("确认永久删除相关历史备份？")) return;
  try {
    await sendMessage({ type: "history", limit, clear });
    await refreshHistory();
    showStatus("历史备份已更新。");
  } catch (error) { showStatus(error.message, "error"); }
}
$("#clear-history").onclick = () => manage(true);
$("#set-limit").onclick = () => manage(false);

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

let proxyMetadataDirty = false;
const pages = ["proxies", "rules", "routing", "test", "backup"];
function selectPage(key) {
  if (key === "backup") refreshHistory();
  document.querySelectorAll("[data-page]").forEach(panel => panel.hidden = panel.dataset.page !== key);
  document.querySelectorAll("nav button").forEach((button,i) =>
    button.setAttribute("aria-pressed", String(pages[i] === key)));
}
document.querySelectorAll("nav button").forEach((button,i) => {
  button.onclick = () => {
    if (proxyMetadataDirty) {
      syncFromDom();
      renderRules();
      refreshFilter();
      renderGlobalProxy();
      updateWarnings();
      filterRows();
      proxyMetadataDirty = false;
    }
    selectPage(pages[i]);
  };
});
selectPage("proxies");

function compact(row) {
  const headers = row.closest("table").tHead.rows[0].cells;
  [...row.cells].forEach((cell,i) => cell.dataset.label = headers[i].textContent.split("（")[0]);
  row.querySelector('[data-action="copy"]').onclick = () => {
    syncFromDom();
    const rule = row.parentElement === elements.ruleList;
    const items = rule ? state.config.rules : state.config.proxies;
    if (!rule) $("#group-filter").value = "";
    const copy = structuredClone(items.find(item => item.id === row.dataset.id));
    copy.id = createId(rule ? "rule" : "proxy");
    if (rule) clearFilters();
    else copy.name += " 副本";
    items.push(copy);
    markDirty();
    render();
    (rule ? elements.ruleList : elements.proxyList).lastElementChild.querySelector('[data-action="edit"]').click();
    if (rule) showStatus("已复制，请修改重复域名后保存。");
  };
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
  const destination = $("#destination").value;
  $("#destination").replaceChildren(new Option("请选择目标代理", ""), new Option("直连", DIRECT),
    ...state.config.proxies.map(p => new Option(p.name || p.host, p.id)));
  $("#destination").value = destination;
  if ($("#destination").selectedIndex < 0) $("#destination").selectedIndex = 0;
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
  $("#select-all").checked = false;
  for (const row of elements.ruleList.rows) if (row.hidden) row.querySelector(".pick").checked = false;
  $("#matches").textContent = count + " / " + elements.ruleList.rows.length + " 条";
}

$(".filters").oninput = event => {
  if (event.target.id !== "select-all") filterRows();
};
$("#select-all").onchange = event => {
  for (const row of elements.ruleList.rows) if (!row.hidden) row.querySelector(".pick").checked = event.target.checked;
};
$("#bulk").onchange = () => $("#destination").hidden = $("#bulk").value !== "move";
$("#apply-bulk").onclick = () => {
  syncFromDom();
  const ids = new Set([...elements.ruleList.rows].filter(r => !r.hidden && r.querySelector(".pick").checked)
    .map(r => r.dataset.id));
  try {
    state.config.rules = bulkRules(state.config.rules, ids, $("#bulk").value, $("#destination").value);
    markDirty();
    render();
  } catch (error) { showStatus(error.message, "error"); }
};
async function init() {
  try {
    state.config = await loadConfig();
    $("#migration").textContent = state.config.warnings?.join("；") || "";
    results.clear();
    markDirty(false);
    showStatus("");
    render();
  } catch (error) {
    showStatus(`加载配置失败：${error.message}`, "error");
  }
}

function render() {
  proxyMetadataDirty = false;
  clearTimeout(warningTimer);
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

function filterGroups() {
  const group = $("#group-filter").value;
  for (const row of elements.proxyList.rows) row.hidden = !!group && getValue(row, "group") !== group;
}
$("#group-filter").onchange = filterGroups;

function renderProxies() {
  const group = $("#group-filter");
  const selected = group.value;
  const names = new Set(state.config.proxies.map(p => p.group).filter(Boolean));
  group.replaceChildren(new Option("全部分组", ""), ...[...names].map(name => new Option(name, name)));
  if (names.has(selected)) group.value = selected;
  elements.proxyList.textContent = "";

  state.config.proxies.forEach((proxy) => {
    const row = elements.proxyTemplate.content.firstElementChild.cloneNode(true);
    row.dataset.id = proxy.id;
    setValue(row, "name", proxy.name);
    setValue(row, "group", proxy.group);
    const recent = results.get(proxy.id);
    if (recent) setProxyTestResult(row.querySelector('[data-field="testResult"]'), recent.message, recent.type);
    setValue(row, "scheme", proxy.scheme);
    setValue(row, "host", proxy.host);
    setValue(row, "port", proxy.port);
    setValue(row, "username", proxy.username);
    setValue(row, "password", proxy.password);
    row.querySelector('[data-action="test-proxy"]').addEventListener("click", () => {
      runTests(proxy.id);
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
  filterGroups();
}

function updateWarnings() {
  const warnings = ruleWarnings(state.config.rules);
  [...elements.ruleList.rows].forEach((row, i) => {
    const element = row.querySelector(".warning");
    const message = warnings[i].join("；");
    if (element.textContent !== message) element.textContent = message;
  });
}
let warningTimer;
elements.ruleList.addEventListener("input", event => {
  const field = event.target.dataset.field;
  if (!field) return;
  const row = event.target.closest("tr");
  const rule = state.config.rules[row.sectionRowIndex];
  rule[field] = field === "patterns" ? splitDomainPatterns(event.target.value)
    : field === "enabled" ? event.target.checked : event.target.value;
  if (field !== "patterns" && field !== "enabled") return;
  clearTimeout(warningTimer);
  warningTimer = setTimeout(() => {
    updateWarnings();
    updateSummary();
    if ($("#filter-state").value === "warn") filterRows();
  }, 180);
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
      option.textContent = (proxy.group ? "[" + proxy.group + "] " : "") + (proxy.name || `${proxy.scheme}://${proxy.host}:${proxy.port}`);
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
    option.textContent = (proxy.group ? "[" + proxy.group + "] " : "") + (proxy.name || `${proxy.scheme}://${proxy.host}:${proxy.port}`);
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
    group: getValue(row, "group"),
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

$("#test-all").onclick = () => runTests();
$("#stop").onclick = () => { stop = true; };
$("#sort").onclick = () => {
  syncFromDom();
  const duration = p => results.get(p.id)?.duration ?? Infinity;
  state.config.proxies.sort((a,b) => duration(a) - duration(b));
  markDirty();
  render();
};
elements.proxyList.addEventListener("input", event => {
  const row = event.target.closest("tr");
  if (["name", "group", "host"].includes(event.target.dataset.field)) proxyMetadataDirty = true;
  results.delete(row.dataset.id);
  setProxyTestResult(row.querySelector('[data-field="testResult"]'), "待测试", "");
});

async function runTests(id) {
  if (testing) return;
  syncFromDom();
  if (!id) { $("#group-filter").value = ""; filterGroups(); }
  const proxies = state.config.proxies.filter(p => !id || p.id === id);
  if (!proxies.length) return showStatus("请先添加代理。", "error");
  testing = true;
  stop = false;
  let completed = 0, success = 0;
  const locked = document.querySelectorAll("nav, .footer, [data-page=proxies] .table-wrap, #add-proxy, #test-all, #sort");
  locked.forEach(el => el.inert = true);
  $("#stop").disabled = false;
  try {
    for (const proxy of proxies) {
      if (stop) break;
      $("#progress").textContent = "测试中 " + (completed + 1) + "/" + proxies.length;
      const row = [...elements.proxyList.rows].find(r => r.dataset.id === proxy.id);
      const element = row.querySelector('[data-field="testResult"]');
      setProxyTestResult(element, "正在检测出口…", "");
      const result = {};
      try {
        if (!normalizeProxy(proxy)) throw new Error("地址或端口无效");
        const response = await sendMessage({ type: "test-proxy", proxy });
        result.duration = response.durationMs;
        result.message = response.ip + " · " + result.duration + " ms";
        result.type = "success";
        success++;
      } catch (error) {
        result.message = error.message;
        result.type = "error";
        if (/恢复代理失败|请先启用代理/.test(error.message)) stop = true;
      }
      result.message += " · " + new Date().toLocaleTimeString();
      results.set(proxy.id, result);
      setProxyTestResult(element, result.message, result.type);
      completed++;
    }
  } finally {
    testing = false;
    locked.forEach(el => el.inert = false);
    $("#stop").disabled = true;
    $("#progress").textContent = (stop ? "已停止 · " : "") + completed + "/" + proxies.length + "，成功 " + success;
  }
}

function setProxyTestResult(element, message, type) {
  element.textContent = message;
  element.className = type || "";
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

init();
