const params = new URLSearchParams(location.search);
const locale = params.get("lang") || "en";
const chinese = locale.startsWith("zh");
const t = (en, zh) => chinese ? zh : en;
document.documentElement.lang = chinese ? "zh-CN" : "en";
const themeKeys = ["bg", "card", "fg", "fg-2", "muted", "faint", "line", "accent", "accent-soft", "accent-fg", "green", "red", "amber", "font", "code"];
function useTheme(dark, tokens) {
  const root = document.documentElement;
  root.dataset.appearance = dark ? "dark" : "light";
  for (const key of themeKeys) {
    const value = tokens[key];
    if (typeof value === "string" && value.length < 500 && value && !/[{};]|url\s*\(/i.test(value)) {
      root.style.setProperty("--magpie-" + key, value);
      root.style.setProperty("--" + key, value);
    } else {
      root.style.removeProperty("--magpie-" + key);
      root.style.removeProperty("--" + key);
    }
  }
}
useTheme(params.get("appearance") === "dark", Object.fromEntries(new URLSearchParams(location.hash.slice(1))));
addEventListener("message", event => {
  const data = event.data;
  if (event.source === parent && data?.magpie === 1 && data.event === "theme" && data.data?.tokens)
    useTheme(data.data.dark, data.data.tokens);
});
const token = document.querySelector('meta[name="oneclaw-capability"]').content;
const main = document.querySelector("main");
const tabs = document.querySelector("#tabs");
const refresh = document.querySelector("#refresh");
const number = new Intl.NumberFormat(chinese ? "zh-CN" : "en", { notation: "compact", maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat(chinese ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" });
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 5 });
const fields = [["today", t("Today", "今天")], ["7d", t("Last 7 days", "最近 7 天")], ["30d", t("Last 30 days", "最近 30 天")], ["all", t("All time", "全部")], ["day", t("By date", "按日期")]];
const sections = { usage: t("Usage", "用量"), sessions: t("Sessions", "会话"), models: t("Models", "模型") };
let tab = "usage";
let generation = 0;
let usageWindow = "7d";
let usageDate;
let usageOffset = 0;
let sessionOffset = 0;
let search = "";
let sessionId;
let reloadView;
const usageResults = new Map();
const sessionResults = new Map();

function node(tag, value, className) {
  const element = document.createElement(tag);
  if (value !== undefined) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function button(label, action, className) {
  const element = node("button", label, className);
  element.type = "button";
  element.addEventListener("click", action);
  return element;
}

function message(text, kind = "notice") {
  const element = node("p", text, kind);
  element.setAttribute("role", kind === "error" ? "alert" : "status");
  return element;
}

function group(...children) {
  const element = node("div", undefined, "actions");
  element.append(...children);
  return element;
}

function labeled(label, input) {
  const element = node("label");
  element.append(node("span", label), input);
  return element;
}

function select(options, selected) {
  const input = document.createElement("select");
  for (const [value, label] of options) {
    const option = node("option", label);
    option.value = value;
    input.append(option);
  }
  if (selected !== undefined) input.value = selected;
  return input;
}

function box(title, ...contents) {
  const article = node("section", undefined, "card");
  article.append(node("h2", title), ...contents);
  return article;
}

function fmt(value) { return typeof value === "number" ? number.format(value) : "—"; }
function todayDate() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

function timestamp(value) { return typeof value === "number" ? date.format(value) : "—"; }

function remembered(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > 10) cache.delete(cache.keys().next().value);
  return value;
}

function loading(text, className = "loading") {
  return message(text, className);
}

async function request(operation, payload = {}) {
  const response = await fetch("api/manage", {
    method: "POST",
    credentials: "omit",
    headers: { "Content-Type": "application/json", "X-OneClaw-Capability": token },
    body: JSON.stringify({ operation, ...payload }),
  });
  const data = await response.json();
  if (!response.ok) {
    const setup = {
      oneclaw_not_found: "未检测到 OneClaw 桌面端。请安装并打开一次 OneClaw，再回到这里重试。",
      oneclaw_build_unsupported: "已检测到 OneClaw 桌面端。请更新到支持 Magpie 管理的 OneClaw 安装包，再回到这里重试。",
      oneclaw_source_missing: "开发配置指向的源码没有 OneClaw 管理入口。",
    };
    throw Error((chinese && Object.hasOwn(setup, data.code) ? setup[data.code] : data.error) ||
      t("OneClaw request failed", "OneClaw 请求失败"));
  }
  return data;
}

function nav() {
  if (!tabs.children.length) {
    for (const [id, label] of Object.entries(sections)) {
      const tabButton = button(label, () => open(id));
      tabButton.id = `tab-${id}`;
      tabButton.setAttribute("role", "tab");
      tabButton.setAttribute("aria-controls", "main");
      tabs.append(tabButton);
    }
  }
  for (const element of tabs.children) element.setAttribute("aria-selected", String(element.id === `tab-${tab}`));
  main.setAttribute("aria-labelledby", `tab-${tab}`);
}

function open(id) {
  if (id === tab) return;
  tab = id;
  draw();
  window.scrollTo(0, 0);
}

function setBusy(parent, action) {
  return async event => {
    const trigger = event?.currentTarget;
    if (trigger) trigger.disabled = true;
    parent.querySelector(".error")?.remove();
    try { await action(); }
    catch (error) { parent.append(message(error.message, "error")); }
    finally { if (trigger) trigger.disabled = false; }
  };
}

async function draw() {
  const current = ++generation;
  nav();
  reloadView = draw;
  if (tab === "usage" || tab === "sessions") {
    const view = tab === "usage" ? usagePage() : sessionsPage();
    main.replaceChildren(view.page);
    reloadView = view.load;
    void view.load();
    return;
  }
  main.replaceChildren(loading(t("Loading models…", "正在读取模型…")));
  try {
    const content = await modelsPage();
    if (generation === current) main.replaceChildren(content);
  } catch (error) {
    if (generation === current) main.replaceChildren(message(error.message, "error"));
  }
}

async function modelsPage() {
  const { accounts, protocols } = await request("models");
  const page = node("section");
  const toolbar = node("div", undefined, "toolbar");
  const editor = node("div");
  const rows = node("div", undefined, "model-list");
  function edit(account, gateway) {
    editor.replaceChildren(modelForm(protocols, account, gateway, () => editor.replaceChildren()));
    editor.querySelector("input,select")?.focus();
  }
  const useGateway = setBusy(editor, async () => {
    const gateway = await request("gateway-models");
    const account = accounts.find(row => row.vendorId === "custom" && row.label === "Magpie" && row.baseUrl === gateway.baseUrl);
    edit(account, gateway);
  });
  toolbar.append(node("h2", t("Model accounts", "模型账号")),
    group(button(t("Add model", "添加模型"), () => edit(), "primary"),
      button(t("Use Magpie gateway", "使用 Magpie 网关"), useGateway)));
  page.append(toolbar, editor, rows);
  for (const account of [...accounts].sort((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true))) {
    const row = node("article", undefined, "model-row");
    const info = node("div", undefined, "grow");
    const title = node("div", undefined, "row-title");
    title.append(node("strong", account.label));
    if (account.isDefault) title.append(node("span", t("Default", "默认"), "badge"));
    if (!account.enabled) title.append(node("span", t("Disabled", "已停用"), "badge neutral"));
    info.append(title, node("div", account.model || t("No model selected", "未选择模型"), "muted wrap"));
    const actions = group();
    if (account.enabled && account.native && !account.isDefault)
      actions.append(button(t("Set default", "设为默认"), setBusy(editor, async () => {
        await request("default-model", { id: account.id });
        await draw();
      })));
    if (account.vendorId === "custom" && ["api_key", "local"].includes(account.authMode))
      actions.append(button(t("Edit", "编辑"), () => edit(account), "quiet"));
    row.append(info, actions);
    rows.append(row);
  }
  if (!accounts.length) rows.append(message(t("No model accounts yet.", "还没有模型账号。")));
  return page;
}

function modelForm(protocols, account, gateway, close) {
  const form = node("section", undefined, "card edit-form");
  const label = node("input");
  label.value = gateway ? "Magpie" : account?.label || "";
  label.required = true;
  label.maxLength = 120;
  const endpoint = node("input");
  endpoint.type = "url";
  endpoint.required = true;
  endpoint.value = gateway?.baseUrl || account?.baseUrl || "";
  endpoint.readOnly = Boolean(gateway);
  const api = select(protocols.map(value => [value, value]), gateway ? "openai-completions" : account?.apiProtocol);
  api.disabled = Boolean(gateway);
  const auth = select([["api_key", t("API key", "API Key")], ["local", t("No authentication", "无需认证")]], gateway ? "api_key" : account?.authMode);
  auth.disabled = Boolean(gateway);
  const model = gateway
    ? select(gateway.models.map(entry => [entry.id, entry.name === entry.id ? entry.id : `${entry.name} · ${entry.id}`]), account?.model)
    : node("input");
  if (gateway && model.selectedIndex < 0 && gateway.models.length) model.selectedIndex = 0;
  if (!gateway) model.value = account?.model || "";
  model.required = true;
  const key = node("input");
  key.type = "password";
  key.autocomplete = "off";
  key.placeholder = account?.hasKey ? t("Leave blank to keep the saved key", "留空保留已保存的 Key") : "";
  const keyField = labeled(t("API key", "API Key"), key);
  keyField.hidden = Boolean(gateway) || auth.value === "local";
  auth.addEventListener("change", () => { keyField.hidden = auth.value === "local"; });
  const save = button(t("Save model", "保存模型"), () => void submit(), "primary");
  if (gateway && !gateway.models.length) save.disabled = true;
  form.append(node("h3", gateway ? t("Magpie gateway", "Magpie 网关") : account ? t("Edit model", "编辑模型") : t("Add model", "添加模型")));
  const controls = node("div", undefined, "form-grid");
  controls.append(labeled(t("Account name", "账号名称"), label), labeled(t("Model ID", "模型 ID"), model),
    labeled(t("Base URL", "接口地址"), endpoint), labeled(t("Protocol", "协议"), api),
    labeled(t("Authentication", "认证"), auth), keyField);
  form.append(controls);
  if (gateway && !gateway.models.length) form.append(message(t("The Magpie gateway has no available models.", "Magpie 网关暂无可用模型。")));
  form.append(group(save, button(t("Cancel", "取消"), close, "quiet")));
  const submit = setBusy(form, async () => {
    if (save.disabled || ![label, endpoint, model].every(field => field.reportValidity())) return;
    save.disabled = true;
    try {
      await request("save-model", {
        id: account?.id, label: label.value, baseUrl: endpoint.value, api: api.value,
        model: model.value, authMode: auth.value,
        key: gateway ? "magpie-oneclaw" : auth.value === "api_key" ? key.value || undefined : undefined,
      });
      key.value = "";
      if (tab === "models") await draw();
    } finally { save.disabled = false; }
  });
  form.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing && event.target instanceof HTMLInputElement) {
      event.preventDefault();
      void submit();
    }
  });
  return form;
}

function pagination(offset, total, change) {
  const page = group(
    button(t("Previous", "上一页"), () => change(Math.max(0, offset - 30))),
    node("span", total ? `${offset + 1}–${Math.min(offset + 30, total)} / ${total}` : "0", "muted"),
    button(t("Next", "下一页"), () => change(offset + 30)),
  );
  page.classList.add("pager");
  page.firstElementChild.disabled = offset === 0;
  page.lastElementChild.disabled = offset + 30 >= total;
  return page;
}

function table(headings, rows) {
  const wrap = node("div", undefined, "table-wrap");
  const grid = node("table");
  const header = node("tr");
  for (const title of headings) header.append(node("th", title));
  const head = node("thead");
  head.append(header);
  const body = node("tbody");
  for (const fields of rows) {
    const line = node("tr");
    for (const value of fields) {
      const cell = node("td");
      if (value instanceof Node) cell.append(value);
      else cell.textContent = value;
      line.append(cell);
    }
    body.append(line);
  }
  grid.append(head, body);
  wrap.append(grid);
  return wrap;
}

function autoSyncPanel() {
  const panel = node("section", undefined, "card sync-panel");
  const toggle = node("input");
  toggle.type = "checkbox";
  const label = labeled(t("Automatically sync direct usage", "自动同步直连用量"), toggle);
  label.className = "sync-toggle";
  const status = node("div", undefined, "sync-status");
  status.setAttribute("role", "status");
  panel.append(label, node("p", t(
    "While the Magpie plugin is running, check the past 7 days every 10 minutes. Find synced requests under Usage → Requests → OneClaw.",
    "Magpie 插件运行时，每 10 分钟检查最近 7 天。在「用量 → 请求」中选择 OneClaw 查看同步结果。",
  ), "muted"), status);

  let timer;
  let revision = 0;
  function render(state) {
    toggle.checked = state.enabled;
    const last = state.result;
    status.replaceChildren();
    if (state.error) status.append(node("p", state.error, "sync-error"));
    if (state.running) status.append(node("p", t("Syncing direct usage…", "正在同步直连用量…")));
    else if (state.enabled && !last && !state.error) status.append(node("p", t("Waiting for the first sync…", "等待首次同步…")));
    if (last) status.append(node("p", t(
      `Last sync ${timestamp(last.time)} · ${fmt(last.accepted)} added · ${fmt(last.skipped + last.covered)} already recorded or handled by Magpie · ${fmt(last.unknown)} without enough source or usage information.`,
      `上次同步 ${timestamp(last.time)} · 新增 ${fmt(last.accepted)} 条 · 已有记录或由网关统计 ${fmt(last.skipped + last.covered)} 条 · 缺少来源或用量信息 ${fmt(last.unknown)} 条。`,
    )));
  }

  function watch() {
    clearTimeout(timer);
    if (!toggle.checked) return;
    timer = setTimeout(async () => {
      if (!panel.isConnected || toggle.disabled) return;
      const current = revision;
      try {
        const state = await request("sync-state");
        if (revision === current) render(state);
      } catch (error) {
        if (revision === current) status.replaceChildren(node("p", error.message, "sync-error"));
      } finally {
        if (revision === current) watch();
      }
    }, 8_000);
  }

  toggle.addEventListener("change", async () => {
    revision++;
    clearTimeout(timer);
    toggle.disabled = true;
    const enabled = toggle.checked;
    try { render(await request("set-auto-sync", { enabled })); }
    catch (error) {
      toggle.checked = !enabled;
      status.replaceChildren(node("p", error.message, "sync-error"));
    } finally {
      toggle.disabled = false;
      watch();
    }
  });
  toggle.disabled = true;
  request("sync-state")
    .then(render, error => render({ enabled: false, error: error.message }))
    .finally(() => { toggle.disabled = false; watch(); });
  return panel;
}

function usagePage() {
  const page = node("section");
  const bar = node("div", undefined, "toolbar");
  const period = node("div", undefined, "segments");
  period.setAttribute("role", "group");
  period.setAttribute("aria-label", t("Usage window", "用量时间范围"));
  const dateInput = node("input");
  dateInput.type = "date";
  dateInput.setAttribute("aria-label", t("Date", "日期"));
  dateInput.max = todayDate();
  const range = () => ({ window: usageWindow, date: usageWindow === "day" ? usageDate : undefined });
  const summary = node("div");
  const requests = node("div");
  const freshness = node("div", undefined, "freshness");
  freshness.setAttribute("role", "status");
  let revision = 0;
  let shownSummary;
  let shownKey;

  function choose(window, date) {
    usageWindow = window;
    usageDate = date || usageDate || todayDate();
    usageOffset = 0;
    void load();
  }
  for (const [id, label] of fields) {
    const chip = button(label, () => choose(id));
    chip.dataset.window = id;
    period.append(chip);
  }
  dateInput.addEventListener("change", () => {
    if (dateInput.value && dateInput.validity.valid) choose("day", dateInput.value);
  });
  const syncSettings = node("details", undefined, "sync-settings");
  syncSettings.append(node("summary", t("Sync settings", "同步设置")), autoSyncPanel());
  const syncStatus = node("div");
  const sync = setBusy(syncStatus, async () => {
    syncStatus.replaceChildren(message(t("Syncing direct usage…", "正在同步直连用量…")));
    try {
      const { accepted, skipped, covered, unknown } = await request("sync-usage", range());
      syncStatus.replaceChildren(message(t(
        `${fmt(accepted)} added to Magpie Requests · ${fmt(skipped + covered)} already recorded or handled by Magpie · ${fmt(unknown)} without enough source or usage information.`,
        `已同步 ${fmt(accepted)} 条到 Magpie「请求」 · ${fmt(skipped + covered)} 条已有记录或由网关统计 · ${fmt(unknown)} 条缺少来源或用量信息。`,
      )));
    } catch (error) {
      syncStatus.replaceChildren();
      throw error;
    }
  });
  const syncButton = button(t("Sync direct usage to Magpie", "同步直连用量到 Magpie"), sync);
  syncButton.title = t("Syncs the selected time range to Usage → Requests", "同步当前时间范围到「用量 → 请求」");
  bar.append(node("h2", t("Usage overview", "用量概览")), syncButton);
  const filters = group(period, dateInput, syncSettings);
  filters.classList.add("usage-filters");
  page.append(bar, filters, freshness, syncStatus, summary, requests);

  function renderSummary(data, isPreview) {
    shownSummary = data;
    summary.replaceChildren(usageSummary(data, day => choose("day", day)));
    if (isPreview) freshness.textContent = t(
      `Showing saved totals from ${timestamp(data.readAt)} · refreshing…`,
      `显示 ${timestamp(data.readAt)} 的汇总 · 正在更新…`,
    );
  }

  function renderRequests(data) {
    requests.replaceChildren(data.totalRows ? usageRequests(data, offset => {
      usageOffset = offset;
      void load();
    }) : message(t("No requests in this window.", "这个时间范围内没有请求。"), "empty"));
  }

  async function load(force = false) {
    const current = ++revision;
    const selection = range();
    const offset = usageOffset;
    const key = JSON.stringify([selection.window, selection.date, selection.window === "today" ? todayDate() : undefined]);
    const pageKey = `${key}:${offset}`;
    for (const chip of period.children) chip.setAttribute("aria-pressed", String(chip.dataset.window === selection.window));
    dateInput.hidden = selection.window !== "day";
    dateInput.value = selection.date || "";
    if (shownKey !== key) {
      shownKey = key;
      shownSummary = undefined;
      summary.replaceChildren();
    }
    const cached = usageResults.get(pageKey);
    if (cached) {
      renderSummary(cached, false);
      renderRequests(cached);
    } else {
      if (!shownSummary) summary.replaceChildren(usageSkeleton());
      requests.replaceChildren(...(offset ? [loading(t("Loading this page…", "正在读取这一页…"), "empty loading")] : []));
    }
    freshness.textContent = t("Reading usage…", "正在读取用量…");
    if (!cached && !shownSummary && selection.window === "7d" && offset === 0) {
      request("usage-preview").then(preview => {
        if (preview && current === revision && page.isConnected && !shownSummary) renderSummary(preview, true);
      }).catch(() => {});
    }
    try {
      const data = await request("usage", { ...selection, offset, refresh: force });
      remembered(usageResults, pageKey, data);
      if (current !== revision || !page.isConnected) return;
      renderSummary(data, false);
      renderRequests(data);
      freshness.textContent = t(`Updated ${timestamp(data.readAt)}`, `更新于 ${timestamp(data.readAt)}`);
    } catch (error) {
      if (current !== revision || !page.isConnected) return;
      freshness.replaceChildren(message(error.message, "error"));
      if (!shownSummary) summary.replaceChildren();
      requests.append(button(t("Try again", "重试"), () => void load(true)));
    }
  }
  return { page, load };
}

function usageSkeleton() {
  const stats = node("div", undefined, "stats skeleton");
  stats.setAttribute("aria-hidden", "true");
  for (let i = 0; i < 4; i++) {
    const card = node("div", undefined, "stat");
    card.append(node("span"), node("strong"));
    stats.append(card);
  }
  return stats;
}

function usageSummary(data, selectDay) {
  const overview = node("div");
  const stats = node("div", undefined, "stats");
  const estimated = data.metrics?.estimatedCostUsd;
  const cost = data.metrics?.costUsd;
  for (const [label, value] of [
    [t("Requests", "请求"), fmt(data.totals.requests)],
    [t("Tokens", "Token"), data.totals.reported ? fmt(data.totals.total) : "—"],
    [t("Cache read", "缓存读取"), data.totals.cacheReadReported ? fmt(data.totals.cacheRead) : "—"],
    [t("Cost", "费用"), cost ? (estimated ? "≈ " : "") + money.format(cost.sum) : "—"],
  ]) {
    const card = node("div", undefined, "stat");
    card.append(node("span", label), node("strong", value));
    stats.append(card);
  }
  overview.append(stats);
  if (data.unavailable || data.untrackedSessions || data.totals.reported < data.totals.requests)
    overview.append(message(t("Some requests or older sessions have incomplete usage records.", "部分请求或旧会话的用量记录不完整。"), "usage-warning"));
  if (!data.totalRows) return overview;

  const extras = node("div", undefined, "usage-panels");
  if (data.days.length > 1) {
    const days = data.days.slice(-31);
    const max = Math.max(1, ...days.map(day => day.total));
    const trend = node("div", undefined, "days");
    for (const day of days) {
      const label = `${day.date} · ${fmt(day.total)} tokens`;
      const column = button("", () => selectDay(day.date), "day");
      column.title = label;
      column.setAttribute("aria-label", label);
      const track = node("span", undefined, "day-track");
      const bar = node("span", undefined, "day-bar");
      bar.style.height = `${100 * day.total / max}%`;
      track.append(bar);
      column.append(track, node("span", day.date.slice(5)));
      trend.append(column);
    }
    extras.append(box(t("Daily usage", "每日用量"), trend));
  }
  const modelRows = data.models.slice(0, 15).map(model => [model.model, fmt(model.requests), model.reported ? fmt(model.input) : "—", model.reported ? fmt(model.output) : "—", model.cacheReadReported ? fmt(model.cacheRead) : "—"]);
  extras.append(box(t("By model", "模型用量"), table([
    t("Model", "模型"), t("Requests", "请求"), t("Input", "输入"), t("Output", "输出"), t("Cache read", "缓存读取"),
  ], modelRows)));
  overview.append(extras);
  return overview;
}

function usageRequests(data, go) {
  const requests = data.rows.map(row => [
    timestamp(row.startedAt),
    button(row.title || row.sessionId, () => { search = ""; sessionOffset = 0; sessionId = row.sessionId; open("sessions"); }, "text-button"),
    row.reportedModel || row.model || "—",
    fmt(row.inputTokens), fmt(row.outputTokens),
    row.cost === undefined ? "—" : (row.estimatedCost ? "≈ " : "") + money.format(row.cost),
  ]);
  const card = box(t("Requests", "请求明细"), table([
    t("Time", "时间"), t("Session", "会话"), t("Model", "模型"), t("Input", "输入"), t("Output", "输出"), t("Cost", "费用"),
  ], requests));
  if (data.totalRows > 30) card.append(pagination(data.offset, data.totalRows, go));
  return card;
}

function sessionsPage() {
  const page = node("section");
  const layout = node("div", undefined, "sessions-layout");
  const sidebar = node("div", undefined, "session-list");
  const sidebarHead = node("div", undefined, "session-list-head");
  const count = node("span", undefined, "muted");
  const list = node("div", undefined, "session-rows");
  const listPager = node("div", undefined, "session-list-footer");
  const detail = node("div", undefined, "session-detail");
  const back = button(t("‹ Sessions", "‹ 返回会话"), () => {
    delete layout.dataset.detail;
    list.querySelector('[aria-current="true"]')?.focus();
  }, "session-back quiet");
  const searchField = node("input");
  searchField.type = "search";
  searchField.value = search;
  searchField.placeholder = t("Search sessions", "搜索会话");
  searchField.setAttribute("aria-label", searchField.placeholder);
  searchField.title = t("Search by title or project path", "按标题或项目路径搜索");
  sidebarHead.append(group(node("h2", sections.sessions), count), searchField);
  sidebar.append(sidebarHead, list, listPager);
  const detailPane = node("div", undefined, "session-pane");
  detailPane.append(back, detail);
  layout.append(sidebar, detailPane);
  page.append(layout);
  let listRevision = 0;
  let detailRevision = 0;
  let searchTimer;

  function filter() {
    clearTimeout(searchTimer);
    if (!page.isConnected) return;
    const query = searchField.value.trim();
    if (search === query) return;
    search = query;
    detailRevision++;
    sessionId = undefined;
    sessionOffset = 0;
    delete layout.dataset.detail;
    void load();
  }
  searchField.addEventListener("input", event => {
    if (event.isComposing) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(filter, 180);
  });
  searchField.addEventListener("compositionend", filter);
  searchField.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) filter();
  });
  searchField.addEventListener("search", () => { if (searchField.value === "" && search) filter(); });

  function highlight() {
    for (const row of list.querySelectorAll("[data-session]"))
      row.setAttribute("aria-current", String(row.dataset.session === sessionId));
  }

  function choose(id, show, title) {
    sessionId = id;
    if (show) {
      layout.dataset.detail = "true";
      window.scrollTo(0, 0);
    }
    highlight();
    void loadDetail(id, {}, title);
  }

  async function loadDetail(id, options, title) {
    const { before, offset = 0, showPrompts, refresh } = options;
    const current = ++detailRevision;
    const key = JSON.stringify([id, before, offset]);
    const cached = sessionResults.get(key);
    const update = data => {
      const open = detail.querySelector(".prompts")?.open && detail.dataset.session === id;
      detail.dataset.session = id;
      detail.replaceChildren(sessionDetail(data, before, offset, showPrompts ?? open, next => void loadDetail(id, next)));
    };
    if (cached) update(cached);
    else if (detail.dataset.session !== id || !detail.children.length) {
      const pending = loading(t("Loading session…", "正在读取会话…"), "empty loading");
      detail.replaceChildren(...(title ? [node("h2", title)] : []), pending);
    }
    detail.setAttribute("aria-busy", "true");
    try {
      const data = await request("session", { id, before, offset, refresh });
      if (current !== detailRevision || !page.isConnected) return;
      if (!cached || cached.readAt !== data.readAt) update(remembered(sessionResults, key, data));
    } catch (error) {
      if (current !== detailRevision || !page.isConnected) return;
      detail.querySelector(".detail-retry")?.remove();
      const retry = node("div", undefined, "detail-retry");
      retry.append(message(error.message, "error"), button(t("Try again", "重试"),
        () => void loadDetail(id, { ...options, refresh: true })));
      if (cached || detail.dataset.session === id) detail.prepend(retry);
      else detail.replaceChildren(retry);
    } finally {
      if (current === detailRevision) detail.setAttribute("aria-busy", "false");
    }
  }

  async function load(force = false) {
    const current = ++listRevision;
    if (!list.children.length) list.append(loading(t("Loading sessions…", "正在读取会话…"), "empty loading"));
    list.setAttribute("aria-busy", "true");
    if (sessionId && (force || detail.dataset.session !== sessionId)) {
      if (!detail.children.length) layout.dataset.detail = "true";
      void loadDetail(sessionId, { refresh: force });
    }
    try {
      const data = await request("sessions", { offset: sessionOffset, query: search, refresh: force });
      if (current !== listRevision || !page.isConnected) return;
      count.textContent = fmt(data.total);
      const fragment = document.createDocumentFragment();
      for (const session of data.sessions) {
        const title = session.title || t("Untitled session", "未命名会话");
        const row = button("", () => choose(session.id, true, title), "session-row");
        row.dataset.session = session.id;
        const project = node("span", session.cwd.split(/[/\\]/).filter(Boolean).at(-1) || session.cwd, "ellipsis");
        project.title = session.cwd;
        const meta = group(project, node("time", timestamp(session.updatedAt)));
        meta.className = "session-meta";
        row.append(node("strong", title), meta);
        fragment.append(row);
      }
      list.replaceChildren(data.sessions.length ? fragment : message(t("No matching sessions.", "没有找到会话。"), "empty"));
      listPager.replaceChildren(...(data.total > 30 ? [pagination(data.offset, data.total, offset => {
        sessionOffset = offset;
        void load();
        list.scrollTop = 0;
      })] : []));
      listPager.hidden = !listPager.children.length;
      if (!sessionId && data.sessions[0]) choose(data.sessions[0].id, false, data.sessions[0].title);
      else if (!sessionId) {
        detailRevision++;
        delete detail.dataset.session;
        detail.setAttribute("aria-busy", "false");
        detail.replaceChildren(message(t("Select a session to view its messages.", "选择会话查看消息。"), "empty"));
      }
      highlight();
    } catch (error) {
      if (current !== listRevision || !page.isConnected) return;
      list.replaceChildren(message(error.message, "error"), button(t("Try again", "重试"), () => void load(true)));
    } finally {
      if (current === listRevision) list.setAttribute("aria-busy", "false");
    }
  }
  return { page, load };
}

function sessionDetail(data, before, promptOffset, showPrompts, navigate) {
  const content = document.createDocumentFragment();
  const header = node("header", undefined, "detail-heading");
  header.append(node("h2", data.session.title || t("Untitled session", "未命名会话")),
    node("div", data.session.cwd, "muted wrap"), node("time", timestamp(data.session.updatedAt), "muted"));
  const prompts = node("details", undefined, "prompts");
  prompts.open = Boolean(showPrompts);
  prompts.append(node("summary", t("Prompt details", "提示词详情")));
  const promptBody = node("div", undefined, "prompt-body");
  const runtimeSource = entry => entry.role === "user" ?
    /^\[Runtime context[:;] not a new user task\]\n\[Context source: ([a-z][a-z0-9_.-]{0,100})\]\n/i.exec(entry.content)?.[1] : undefined;
  const stored = data.entries.filter(entry => entry.role === "system" || runtimeSource(entry));
  if (stored.length) {
    promptBody.append(node("h3", t("Saved system context", "已保存的系统上下文")));
    for (const entry of stored) {
      const item = node("details", undefined, "context-frame");
      const source = runtimeSource(entry);
      item.append(node("summary", source || t("System prompt", "系统提示词")),
        node("pre", entry.content + (entry.truncated ? "…" : "")));
      promptBody.append(item);
    }
  }
  const items = data.requests.map(row => [
    timestamp(row.startedAt), row.model || "—", fmt(row.prompt.messages),
    row.prompt.sources?.join(", ") || "—", row.prompt.reasons?.join(", ") || "—",
  ]);
  if (items.length)
    promptBody.append(table([t("Time", "时间"), t("Model", "模型"), t("Messages", "消息数"), t("Sources", "来源"), t("Context changes", "上下文变化")], items));
  if (data.requestsTotal > 30)
    promptBody.append(pagination(promptOffset, data.requestsTotal, offset => navigate({ before, offset, showPrompts: true })));
  if (!items.length) promptBody.append(message(t("No request context in this session.", "该会话没有请求上下文记录。")));
  if (data.unavailable) promptBody.append(message(t("Some older request context is unavailable.", "部分旧请求的上下文不可用。")));
  prompts.append(promptBody);
  const transcript = node("div", undefined, "transcript");
  for (const entry of data.entries) {
    if (entry.role === "system" || runtimeSource(entry)) continue;
    const labels = { user: t("You", "你"), assistant: "OneClaw", tool: t("Tool result", "工具结果") };
    const tool = entry.role === "tool";
    const item = node(tool ? "details" : "article", undefined, `message ${entry.role}`);
    const byline = node(tool ? "summary" : "header", undefined, "message-meta");
    byline.append(node("strong", labels[entry.role] || entry.role));
    if (entry.createdAt) byline.append(node("time", timestamp(entry.createdAt)));
    item.append(byline);
    if (entry.content) item.append(node("pre", entry.content + (entry.truncated ? "…" : "")));
    if (entry.tools?.length) item.append(node("div", entry.tools.join(" · "), "tools"));
    transcript.append(item);
  }
  if (!transcript.childNodes.length) transcript.append(message(t("No saved messages.", "没有已保存的消息。")));
  const pages = group();
  pages.classList.add("transcript-pages");
  if (data.before !== undefined) pages.append(button(t("Older messages", "更早的消息"), () => navigate({ before: data.before, offset: promptOffset })));
  if (before !== undefined) pages.append(button(t("Latest messages", "最新的消息"), () => navigate({ offset: promptOffset })));
  content.append(header, prompts, pages, transcript);
  return content;
}

refresh.textContent = t("Refresh", "刷新");
refresh.addEventListener("click", () => void reloadView(true));
draw();
