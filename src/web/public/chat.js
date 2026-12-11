import { createResearchDetails } from "./research-details.js";
import { renderProviderModels } from "./provider-models.js";
import { createAgentActivity } from "./agent-activity.js";
import { createMessageContent } from "./message-format.js";

const $ = id => document.getElementById(id);
const sessionKey = "math-machine.chat-session";
const modelChoiceKey = "math-machine.active-model";
const themeKey = "math-machine.theme";
const workingDirectoryKey = "math-machine.working-directory";
const workingDirectoryWriteKey = "math-machine.working-directory-writes";
let sessionId = sessionStorage.getItem(sessionKey), activeController = null, sending = false, requiresConfig = false, providers = [], currentProviderId = null, currentProviderName = null, currentModel = null, selectedProviderId = null, addingProvider = false;
let workingDirectory = sessionStorage.getItem(workingDirectoryKey) || ".", allowWorkspaceWrites = sessionStorage.getItem(workingDirectoryWriteKey) === "true", browsePath = ".", selectedDirectory = workingDirectory, commandSelection = 0;
let sessionSummaries = [];
let draftContext = sessionId || "new", workspacePoll = null, workspaceLoading = false;
let navigationVersion = 0, selectingSession = false, changingModel = false;
let approvingPlan = false, sessionReloadRequired = Boolean(sessionId), sessionListVersion = 0;
const draftKey = context => `math-machine.draft.${context}`;
const activities = new WeakMap();
const messageContents = new WeakMap();
const planStates = { draft: "待审批", approved: "已批准", running: "执行中", paused: "已暂停", completed: "已完成", cancelled: "已取消", budget_exhausted: "预算耗尽" };
const taskStates = { pending: "待执行", running: "执行中", succeeded: "执行完成", failed: "失败", blocked: "依赖受阻", cancelled: "已取消", unavailable: "不可用" };
const turnBlocked = () => sending || selectingSession || changingModel || approvingPlan || sessionReloadRequired;
const researchDetails = createResearchDetails({ request, getSessionId: () => sessionId, isSending: turnBlocked, onDocumentsChanged: refreshDocuments, taskStates });
const slashCommands = [
  { command: "/workspace", description: "选择项目目录与文件权限", run: () => openWorkingDirectory() },
  { command: "/help", description: "查看可用命令", run: () => showCommandHelp() },
];

function setWorkingDirectoryState(directory, writable) {
  workingDirectory = directory || "."; allowWorkspaceWrites = writable === true;
  try { sessionStorage.setItem(workingDirectoryKey, workingDirectory); sessionStorage.setItem(workingDirectoryWriteKey, String(allowWorkspaceWrites)); } catch {}
  $("working-directory-label").textContent = workingDirectory;
  $("working-directory-selected").textContent = workingDirectory;
  $("working-directory-write-enabled").checked = allowWorkspaceWrites;
}

function hideCommandSuggestions() {
  const menu = $("command-suggestions"); menu.hidden = true; menu.replaceChildren(); commandSelection = 0;
  $("message-input").setAttribute("aria-expanded", "false"); $("message-input").removeAttribute("aria-activedescendant");
}

function updateCommandSuggestions() {
  const input = $("message-input"), menu = $("command-suggestions"), value = input.value;
  if (!/^\/[A-Za-z-]*$/.test(value)) { hideCommandSuggestions(); return; }
  const matches = slashCommands.filter(item => item.command.startsWith(value.toLowerCase()));
  if (!matches.length) { hideCommandSuggestions(); return; }
  menu.replaceChildren(); commandSelection = Math.min(commandSelection, matches.length - 1);
  for (const [index, item] of matches.entries()) {
    const option = document.createElement("button"); option.type = "button"; option.className = "command-option"; option.id = `command-option-${index}`; option.setAttribute("role", "option"); option.setAttribute("aria-selected", String(index === commandSelection));
    const command = document.createElement("code"), description = document.createElement("small"); command.textContent = item.command; description.textContent = item.description; option.append(command, description);
    option.onmousedown = event => event.preventDefault(); option.onclick = () => runSlashCommand(item);
    menu.append(option);
  }
  menu.hidden = false; input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-controls", "command-suggestions"); input.setAttribute("aria-activedescendant", `command-option-${commandSelection}`);
}

function runSlashCommand(item) {
  hideCommandSuggestions(); $("message-input").value = ""; saveDraft(); item.run();
}

function showCommandHelp() {
  const status = $("command-help"); status.textContent = "/workspace 选择项目目录；/help 显示命令。命令仅在本机执行，不发送给模型。"; status.hidden = false;
  setTimeout(() => { if (status.isConnected) status.hidden = true; }, 6000);
}

async function loadWorkingDirectories(path) {
  const target = $("working-directory-list"); target.replaceChildren(); target.append(Object.assign(document.createElement("p"), { className: "empty-state", textContent: "正在读取目录…" }));
  try {
    const value = await request(`/api/chat/workspace-directories?path=${encodeURIComponent(path)}`);
    browsePath = value.currentPath; $("working-directory-browse-path").textContent = browsePath === "." ? "项目根目录" : browsePath;
    $("working-directory-parent").hidden = !value.parent; $("working-directory-parent").onclick = () => void loadWorkingDirectories(value.parent);
    $("working-directory-select-current").onclick = () => { selectedDirectory = browsePath; $("working-directory-selected").textContent = selectedDirectory; };
    target.replaceChildren();
    for (const name of value.directories) {
      const row = document.createElement("div"), open = document.createElement("button"), choose = document.createElement("button");
      row.className = "working-directory-entry"; open.type = choose.type = "button"; choose.className = "working-directory-select"; open.textContent = `📁 ${name}`; choose.textContent = "选用";
      open.onclick = () => void loadWorkingDirectories(browsePath === "." ? name : `${browsePath}/${name}`);
      choose.onclick = () => { selectedDirectory = browsePath === "." ? name : `${browsePath}/${name}`; $("working-directory-selected").textContent = selectedDirectory; };
      row.append(open, choose); target.append(row);
    }
    if (!value.directories.length) target.append(Object.assign(document.createElement("p"), { className: "empty-state", textContent: "此目录没有可浏览的子目录。" }));
    return true;
  } catch (cause) { target.replaceChildren(Object.assign(document.createElement("p"), { className: "empty-state", textContent: cause.message })); return false; }
}

async function openWorkingDirectory() {
  if (sessionId) {
    try { const value = await request(`/api/chat/sessions/${sessionId}/workspace-directory`); setWorkingDirectoryState(value.workingDirectory, value.allowWorkspaceWrites); }
    catch (cause) { error(cause.message); return; }
  }
  selectedDirectory = workingDirectory; $("working-directory-selected").textContent = selectedDirectory;
  $("working-directory-write-enabled").checked = allowWorkspaceWrites;
  $("working-directory-error").hidden = true;
  if (!$("working-directory-dialog").open) $("working-directory-dialog").showModal();
  const loaded = await loadWorkingDirectories(workingDirectory);
  if (!loaded && workingDirectory !== ".") {
    selectedDirectory = "."; $("working-directory-selected").textContent = selectedDirectory;
    await loadWorkingDirectories(".");
  }
}

async function saveWorkingDirectory() {
  const directory = selectedDirectory, writable = $("working-directory-write-enabled").checked, save = $("working-directory-save");
  save.disabled = true; save.textContent = "正在应用…"; $("working-directory-error").hidden = true;
  try {
    if (sessionId) await request(`/api/chat/sessions/${sessionId}/workspace-directory`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: directory, allowWorkspaceWrites: writable }) });
    setWorkingDirectoryState(directory, writable); $("working-directory-dialog").close();
  } catch (cause) { $("working-directory-error").textContent = cause.message; $("working-directory-error").hidden = false; }
  finally { save.disabled = false; save.textContent = "应用到此对话"; }
}

function updateTransitionControls() {
  $("new-chat").disabled = sending || changingModel || approvingPlan;
  $("active-model").disabled = turnBlocked() || ![...$("active-model").options].some(item => item.value);
  for (const item of document.querySelectorAll("#session-list button")) item.disabled = sending || changingModel || approvingPlan;
  for (const item of document.querySelectorAll("[data-requires-idle]")) item.disabled = turnBlocked() || item.dataset.pending === "true" || item.dataset.requiresIdle === "blocked" || item.dataset.requiresIdle === "approval" && requiresConfig;
  for (const item of document.querySelectorAll("[data-requires-ready]")) item.disabled = selectingSession || changingModel || approvingPlan || sessionReloadRequired || item.dataset.pending === "true";
  for (const item of document.querySelectorAll("[data-use-model]")) item.disabled = turnBlocked() || item.closest('[aria-busy="true"]') !== null || item.dataset.unavailable === "true" || item.dataset.selected === "true";
  $("save-document").disabled = turnBlocked() || requiresConfig || !sessionId || $("messages").hidden || !$("messages").querySelector(".assistant") || $("save-document").dataset.pending === "true";
  const status = $("chat-flow-status");
  status.textContent = approvingPlan ? "正在确认计划审批；确认后只在当前对话开始执行。" : selectingSession ? "正在读取对话；此时输入的草稿也会保留。" : sessionReloadRequired ? "尚未读取此对话；请重试读取后继续，草稿仍可编辑。" : "";
  status.hidden = !status.textContent;
  $("retry-session").hidden = !sessionReloadRequired || selectingSession;
}

function updateComposer() {
  const input = $("message-input");
  $("message-count").textContent = `${input.value.length} / 8000`;
  $("send-message").disabled = turnBlocked() || !input.value.trim() || input.value.length > 8000 || !(sessionId && !requiresConfig || parseChoice());
  input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
}
function saveDraft() {
  try {
    const text = $("message-input").value;
    if (text) sessionStorage.setItem(draftKey(draftContext), text); else sessionStorage.removeItem(draftKey(draftContext));
    $("draft-status").textContent = text ? "草稿已保留在当前标签页" : "Enter 发送 · Shift+Enter 换行";
  } catch { $("draft-status").textContent = "无法保留草稿，请勿关闭页面"; }
  updateComposer();
}
function loadDraft(context = sessionId || "new") {
  draftContext = context;
  try { $("message-input").value = sessionStorage.getItem(draftKey(context)) || ""; }
  catch { $("message-input").value = ""; }
  saveDraft();
}
function resetResearchView() {
  $("research-state").textContent = "未开始";
  $("research-progress").textContent = "从对话开始一个问题；计划、子任务和预算将在这里显示。";
  $("verification-state").textContent = "未验证";
  $("evidence-list").replaceChildren(Object.assign(document.createElement("p"), { className: "empty-state", textContent: "尚无来源或形式化校验结果。" }));
}

const apiLabels = {
  "openai-responses": "OpenAI Responses",
  "openai-completions": "Chat Completions 兼容",
  "anthropic-messages": "Anthropic Messages",
  "google-generative-ai": "Google Gemini",
  "mistral-conversations": "Mistral Conversations",
};
function choiceValue(providerId, model) { return `${providerId}|${model}`; }
function parseChoice(value = $("active-model").value) {
  const index = value.indexOf("|"); return index < 0 ? null : { providerId: value.slice(0, index), model: value.slice(index + 1) };
}

async function request(path, options = {}) {
  const response = await fetch(path, options);
  const value = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(value.error?.message ?? "请求失败");
  return value;
}

function providerError(message) { const target = $("settings-error"); $("settings-status").hidden = true; target.textContent = message; target.hidden = false; if ($("settings-dialog").open) target.scrollIntoView({ block: "nearest" }); }
function clearProviderError() { $("settings-error").hidden = true; $("settings-error").textContent = ""; }
function providerStatus(message) { clearProviderError(); $("settings-status").textContent = message; $("settings-status").hidden = !message; }
function wireKeyToggle(input, toggle) {
  toggle.onclick = () => { const visible = input.type === "password"; input.type = visible ? "text" : "password"; toggle.textContent = visible ? "隐藏" : "显示"; toggle.setAttribute("aria-label", `${visible ? "隐藏" : "显示"} API Key`); toggle.setAttribute("aria-pressed", String(visible)); };
}
function option(value, label) { const item = document.createElement("option"); item.value = value; item.textContent = label; return item; }
function field(labelText, control) { const label = document.createElement("label"); label.className = "provider-field-label"; label.append(document.createTextNode(labelText), control); return label; }

function setTheme(theme) {
  const selected = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = selected;
  localStorage.setItem(themeKey, selected);
  const dark = selected === "dark";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#111111" : "#ffffff";
  $("theme-label").textContent = dark ? "深色" : "浅色";
  $("theme-toggle").setAttribute("aria-checked", String(dark));
  $("settings-theme-toggle").setAttribute("aria-pressed", String(dark));
  $("settings-theme-toggle").textContent = dark ? "切换到浅色" : "切换到深色";
}

function renderModelPicker() {
  const picker = $("active-model"), previousValue = picker.value;
  picker.replaceChildren();
  let selectedValue = currentProviderId && currentModel ? choiceValue(currentProviderId, currentModel) : previousValue || sessionStorage.getItem(modelChoiceKey) || "";
  if (sessionId && !requiresConfig && !currentProviderId) picker.append(option("", `当前对话 · ${currentModel || "自定义模型"}`));
  if (currentProviderId && currentModel && !providers.some(provider => provider.id === currentProviderId && provider.models.includes(currentModel))) {
    picker.append(option(choiceValue(currentProviderId, currentModel), `${currentProviderName || "已移除提供商"} · ${currentModel}（当前会话）`));
  }
  for (const provider of providers) {
    const group = document.createElement("optgroup"); group.label = provider.name;
    for (const model of provider.models) group.append(option(choiceValue(provider.id, model), model));
    if (!provider.models.length) group.append(option("", "尚未添加模型"));
    picker.append(group);
  }
  if (!picker.options.length) picker.append(option("", providers.length ? "还没有可用模型" : "先配置一个模型"));
  const valid = [...picker.options].some(item => item.value && item.value === selectedValue);
  if (!valid) {
    const first = providers.find(provider => provider.models.length);
    selectedValue = first ? choiceValue(first.id, first.defaultModel && first.models.includes(first.defaultModel) ? first.defaultModel : first.models[0]) : "";
  }
  picker.value = selectedValue;
  if (selectedValue) sessionStorage.setItem(modelChoiceKey, selectedValue);
  if (!sessionId || requiresConfig) {
    const hasChoice = !!selectedValue;
    $("message-input").disabled = false;
    $("send-message").disabled = !hasChoice;
    $("save-document").disabled = true;
    $("sidebar-status").textContent = hasChoice ? "已选模型" : "先配置一个模型";
    $("sidebar-status-dot").classList.toggle("connected", hasChoice);
  }
  updateTransitionControls(); updateComposer();
}

function renderProviderList(preferredId, { preserveConnection = false } = {}) {
  const target = $("provider-list"), detail = $("provider-detail"); target.replaceChildren();
  const previousConnection = preserveConnection ? detail.querySelector(".provider-connection") : null;
  const connectionFocus = previousConnection?.contains(document.activeElement) ? document.activeElement : null;
  if (preferredId && providers.some(provider => provider.id === preferredId)) selectedProviderId = preferredId;
  if (!providers.some(provider => provider.id === selectedProviderId)) selectedProviderId = providers[0]?.id ?? null;
  for (const provider of providers) {
    const item = document.createElement("button"); item.type = "button";
    item.className = `provider-nav-item${provider.id === selectedProviderId ? " selected" : ""}`;
    const title = document.createElement("strong"), meta = document.createElement("small"), status = document.createElement("span");
    title.textContent = provider.name;
    meta.textContent = `${provider.models.length} 个模型`;
    status.className = `provider-connection-state${provider.requiresKey && !provider.hasApiKey ? " needs-key" : ""}`;
    status.textContent = provider.requiresKey && !provider.hasApiKey ? "需填写 Key" : ""; status.hidden = !status.textContent;
    item.append(title, meta, status); item.onclick = () => { selectedProviderId = provider.id; renderProviderList(undefined, { preserveConnection: true }); };
    target.append(item);
  }
  const provider = providers.find(item => item.id === selectedProviderId);
  detail.replaceChildren();
  if (!provider) {
    const empty = document.createElement("div"); empty.className = "provider-detail-empty";
    const heading = document.createElement("strong"), copy = document.createElement("p");
    heading.textContent = "还没有服务商"; copy.textContent = "添加一个模型服务商后，可在这里管理连接和模型目录。";
    empty.append(heading, copy); detail.append(empty); return;
  }

  const host = (() => { try { return new URL(provider.baseUrl).host; } catch { return provider.baseUrl; } })();
  const header = document.createElement("div"); header.className = "provider-detail-heading";
  const headingText = document.createElement("div"), title = document.createElement("h3"), subtitle = document.createElement("p");
  title.textContent = provider.name; subtitle.textContent = `${apiLabels[provider.api] ?? provider.api} · ${host}`;
  headingText.append(title, subtitle);
  const remove = document.createElement("button"); remove.type = "button"; remove.className = "quiet-button provider-remove"; remove.textContent = "移除服务商";
  remove.onclick = async () => {
    remove.disabled = true;
    try { await request(`/api/chat/providers/${provider.id}`, { method: "DELETE" }); await refreshProviders(); }
    catch (cause) { providerError(cause.message); remove.disabled = false; }
  };
  header.append(headingText, remove); detail.append(header);

  const connection = previousConnection?.dataset.providerId === provider.id ? previousConnection : providerConnection(provider);
  const catalog = renderProviderModels(provider, {
    request, onSaved: async id => { if (await refreshProviders(selectedProviderId === id ? id : undefined, { preserveConnection: true })) providerStatus("模型已保存"); },
    onError: providerError, clearError: clearProviderError,
    isSelected: model => $("active-model").value === choiceValue(provider.id, model),
    canUse: !turnBlocked() && (!provider.requiresKey || provider.hasApiKey),
    onUse: async model => { if (!turnBlocked() && await selectActiveModel({ providerId: provider.id, model }, providerError)) $("settings-dialog").close(); },
  });
  if (provider.requiresKey && !provider.hasApiKey) detail.append(connection, catalog); else detail.append(catalog, connection);
  connectionFocus?.focus({ preventScroll: true });
}

function providerConnection(provider) {
  const connection = document.createElement("details"); connection.className = "provider-detail-section provider-connection"; connection.dataset.providerId = provider.id;
  connection.open = provider.requiresKey && !provider.hasApiKey;
  const summary = document.createElement("summary"); summary.textContent = "连接设置"; connection.append(summary);
  const form = document.createElement("form"), fields = document.createElement("div"); form.className = "provider-connection-form"; fields.className = "provider-connection-fields";
  const baseUrl = document.createElement("input"); baseUrl.type = "url"; baseUrl.value = provider.baseUrl; baseUrl.required = true; baseUrl.setAttribute("aria-label", "API 根地址");
  const apiKey = document.createElement("input"); apiKey.type = "password"; apiKey.autocomplete = "new-password"; apiKey.placeholder = provider.hasApiKey ? "留空保持现有 Key" : "粘贴 API Key"; apiKey.setAttribute("aria-label", "替换 API Key");
  const keyField = document.createElement("span"), toggle = document.createElement("button"); keyField.className = "password-field"; toggle.type = "button"; toggle.className = "quiet-button password-toggle"; toggle.textContent = "显示"; toggle.setAttribute("aria-label", "显示 API Key"); toggle.setAttribute("aria-pressed", "false"); wireKeyToggle(apiKey, toggle); keyField.append(apiKey, toggle);
  const keyLabel = field("API Key", keyField), hint = document.createElement("small"); hint.className = "field-hint"; hint.textContent = "重启后需重填"; keyLabel.append(hint); fields.append(field("API 地址", baseUrl), keyLabel);
  const displayName = document.createElement("input"); displayName.value = provider.name; displayName.required = true; displayName.maxLength = 100; displayName.setAttribute("aria-label", "服务商名称");
  const apiSelect = document.createElement("select"); apiSelect.setAttribute("aria-label", "API 协议");
  for (const [api, label] of Object.entries(apiLabels)) apiSelect.append(option(api, label)); apiSelect.value = provider.api;
  const noKey = document.createElement("input"); noKey.type = "checkbox"; noKey.checked = !provider.requiresKey;
  const keyOption = document.createElement("label"); keyOption.className = "provider-key-option"; keyOption.append(noKey, document.createTextNode("无需 API Key"));
  const syncKey = () => { noKey.disabled = !["openai-responses", "openai-completions"].includes(apiSelect.value); if (noKey.disabled) noKey.checked = false; apiKey.disabled = toggle.disabled = noKey.checked; apiKey.required = !noKey.checked && !provider.hasApiKey; if (noKey.checked) apiKey.value = ""; };
  noKey.onchange = apiSelect.onchange = syncKey; syncKey();
  const advanced = document.createElement("details"); advanced.className = "provider-advanced";
  const advancedSummary = document.createElement("summary"); advancedSummary.textContent = "高级设置";
  const maxOutputTokens = document.createElement("input"); maxOutputTokens.type = "number"; maxOutputTokens.min = "16"; maxOutputTokens.max = "8192"; maxOutputTokens.required = true; maxOutputTokens.value = provider.maxOutputTokens; maxOutputTokens.setAttribute("aria-label", "单次回复 Token 上限");
  advanced.append(advancedSummary, field("显示名称", displayName), field("API 协议", apiSelect), field("单次回复 Token 上限", maxOutputTokens), keyOption);
  const save = document.createElement("button"); save.type = "submit"; save.className = "primary-button"; save.textContent = "保存连接";
  let saving = false;
  form.onsubmit = async event => {
    event.preventDefault(); if (saving) return; saving = true; clearProviderError();
    const payload = { name: displayName.value.trim(), api: apiSelect.value, baseUrl: baseUrl.value.trim(), requiresKey: !noKey.checked, ...(noKey.checked ? { clearApiKey: true } : {}), maxOutputTokens: Number(maxOutputTokens.value), ...(apiKey.value.trim() ? { apiKey: apiKey.value.trim() } : {}) };
    const controls = [...form.querySelectorAll("input, select, button")].map(control => [control, control.disabled]);
    for (const [control] of controls) control.disabled = true; save.textContent = "正在保存…";
    try {
      await request(`/api/chat/providers/${provider.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      apiKey.value = ""; if (await refreshProviders(selectedProviderId === provider.id ? provider.id : undefined)) providerStatus("连接已保存");
    } catch (cause) { providerError(cause.message); }
    finally { saving = false; for (const [control, disabled] of controls) control.disabled = disabled; save.textContent = "保存连接"; }
  };
  const actions = document.createElement("div"); actions.className = "provider-detail-actions"; actions.append(save);
  form.append(fields, advanced, actions); connection.append(form); return connection;
}

async function refreshProviders(preferredId, options = {}) {
  try {
    const value = await request("/api/chat/providers"); providers = value.providers ?? [];
    renderModelPicker();
    if (preferredId && (!sessionId || requiresConfig)) {
      const provider = providers.find(item => item.id === preferredId);
      const model = provider?.defaultModel && provider.models.includes(provider.defaultModel) ? provider.defaultModel : provider?.models[0];
      if (provider && model) {
        $("active-model").value = choiceValue(provider.id, model);
        if (!sessionId || requiresConfig) sessionStorage.setItem(modelChoiceKey, $("active-model").value);
      }
    }
    renderProviderList(preferredId, options); updateComposer(); return providers;
  } catch (cause) { providerError(cause.message); return null; }
}

function setConfigured(session) {
  sessionId = session.sessionId;
  requiresConfig = false;
  currentProviderId = session.providerId ?? null; currentModel = session.model;
  currentProviderName = session.providerName ?? null;
  setWorkingDirectoryState(session.workingDirectory ?? workingDirectory, session.allowWorkspaceWrites ?? allowWorkspaceWrites);
  sessionStorage.setItem(sessionKey, sessionId);
  renderModelPicker();
  if (session.providerId) $("active-model").value = choiceValue(session.providerId, session.model);
  if ($("active-model").value) sessionStorage.setItem(modelChoiceKey, $("active-model").value);
  $("sidebar-status").textContent = `${session.providerName || "模型"} · ${session.model}`;
  $("sidebar-status-dot").classList.add("connected");
  $("message-input").disabled = false;
  $("send-message").disabled = false;
  $("save-document").disabled = !(session.turns > 0);
  $("message-input").focus();
  void refreshSessions();
  void refreshDocuments();
  void refreshPlans();
  updateComposer();
}

function setUnconfigured(keepSession = false) {
  researchDetails.close();
  if (!keepSession) { sessionId = null; sessionReloadRequired = false; currentProviderId = null; currentProviderName = null; currentModel = null; sessionStorage.removeItem(sessionKey); }
  requiresConfig = keepSession;
  $("sidebar-status").textContent = keepSession ? "选择模型以恢复此对话" : providers.length ? "选择模型后开始对话" : "先配置一个模型";
  $("sidebar-status-dot").classList.toggle("connected", !!$("active-model").value);
  $("message-input").disabled = false;
  $("send-message").disabled = !$("active-model").value;
  $("save-document").disabled = true;
  $("document-list").replaceChildren(Object.assign(document.createElement("p"), { className: "empty-state", textContent: "尚无研究文档。" }));
  $("plan-summary").replaceChildren(); $("plan-summary").hidden = true;
  resetResearchView(); updateComposer();
}

function renderSessionList(sessions = sessionSummaries) {
  sessionSummaries = sessions;
  const list = $("session-list"); list.replaceChildren();
  const query = $("session-search").value.trim().toLocaleLowerCase();
  $("session-search").closest("label").hidden = sessions.length === 0;
  const matches = sessions.filter(session => !query || [session.title, session.preview, session.model, session.providerName].some(value => value?.toLocaleLowerCase().includes(query)));
  if (!matches.length) { const empty = document.createElement("p"); empty.className = "empty-state sidebar-empty"; empty.textContent = sessions.length ? "没有找到匹配的对话" : "还没有对话"; list.append(empty); return; }
  for (const session of matches) {
    const item = document.createElement("button"); item.type = "button"; item.className = `session-item${session.sessionId === sessionId ? " selected" : ""}`; item.disabled = sending || changingModel || approvingPlan; item.dataset.sessionId = session.sessionId;
    const title = document.createElement("strong"); title.textContent = session.title?.trim().replace(/\s+/g, " ").slice(0, 64) || (session.preview?.trim().replace(/\s+/g, " ").slice(0, 64) || (session.turns ? session.model || "数学对话" : "新对话"));
    const meta = document.createElement("small"); meta.textContent = session.requiresConfig ? `需要重新连接 · ${session.model}` : `${session.providerName || session.model}${session.turns ? ` · ${session.turns} 轮` : ""}${session.active ? " · 生成中" : ""}`;
    item.append(title, meta); item.onclick = () => selectSession(session); list.append(item);
  }
}

async function refreshSessions() {
  const version = ++sessionListVersion, status = $("session-list-status"), refresh = $("refresh-sessions");
  refresh.disabled = true; $("session-list").setAttribute("aria-busy", "true"); status.textContent = "正在读取对话列表…"; status.hidden = false;
  try {
    const value = await request("/api/chat/sessions", { signal: AbortSignal.timeout(15000) });
    if (version !== sessionListVersion) return;
    renderSessionList(value.sessions ?? []); status.hidden = true; refresh.setAttribute("aria-label", "刷新会话");
  } catch {
    if (version !== sessionListVersion) return;
    status.textContent = "列表读取失败，已保留现有对话。点击刷新重试。"; status.hidden = false; refresh.setAttribute("aria-label", "重试读取会话");
  } finally {
    if (version === sessionListVersion) { refresh.disabled = false; $("session-list").removeAttribute("aria-busy"); }
  }
}

async function refreshDocuments() {
  if (!sessionId) return;
  const selectedSession = sessionId;
  try {
    const value = await request(`/api/chat/sessions/${selectedSession}/documents`), list = $("document-list");
    if (sessionId !== selectedSession) return;
    list.replaceChildren();
    if (!value.documents?.length) { const empty = document.createElement("p"); empty.className = "empty-state"; empty.textContent = "尚无研究文档。"; list.append(empty); return; }
    for (const item of value.documents) {
      const card = document.createElement("article"); card.className = "document-item";
      const title = document.createElement("strong"); title.textContent = item.title;
      const metadata = document.createElement("small"); metadata.textContent = `版本 ${item.version} · ${item.verificationState === "stale" ? "需要重新验证" : item.verificationState}`;
      const links = document.createElement("div"); links.className = "document-links";
      const view = document.createElement("button"); view.type = "button"; view.className = "record-link-button document-open"; view.textContent = "查看与修订"; view.onclick = () => void researchDetails.openDocument(item.id); links.append(view);
      for (const [format, label] of [["markdown", "Markdown"], ["json", "JSON"]]) { const link = document.createElement("a"); link.href = `/api/documents/${encodeURIComponent(item.id)}/export?format=${format}`; link.download = `${item.id}.${format === "json" ? "json" : "md"}`; link.textContent = label; links.append(link); }
      card.append(title, metadata, links); list.append(card);
    }
  } catch {}
}

function planEditor(plan, selectedSession) {
  const editor = document.createElement("details"); editor.className = "plan-editor";
  const summary = document.createElement("summary"); summary.textContent = "编辑计划";
  const form = document.createElement("form"); form.className = "plan-editor-form";
  const textarea = (label, value, required = true) => {
    const control = document.createElement("textarea"); control.value = value; control.rows = 2; control.required = required;
    control.setAttribute("aria-label", label); form.append(field(label, control)); return control;
  };
  const goal = textarea("研究计划目标", plan.goal);
  const criteria = textarea("成功标准（每行一项）", plan.successCriteria.join("\n"));
  const unknowns = textarea("未知项（每行一项，可留空）", plan.unknowns.join("\n"), false);
  const tasks = plan.subproblems.map(task => {
    const group = document.createElement("fieldset"); group.className = "plan-task-editor";
    const legend = document.createElement("legend"); legend.textContent = `子问题 · ${task.id}`; group.append(legend);
    const taskGoal = document.createElement("textarea"); taskGoal.value = task.goal; taskGoal.required = true; taskGoal.rows = 2; taskGoal.setAttribute("aria-label", `子问题 ${task.id} 目标`);
    const taskCriteria = document.createElement("textarea"); taskCriteria.value = task.successCriteria.join("\n"); taskCriteria.required = true; taskCriteria.rows = 2; taskCriteria.setAttribute("aria-label", `子问题 ${task.id} 成功标准`);
    group.append(field("目标", taskGoal), field("成功标准（每行一项）", taskCriteria));
    const dependencies = document.createElement("select"); dependencies.multiple = true; dependencies.size = Math.min(3, Math.max(2, plan.subproblems.length - 1)); dependencies.setAttribute("aria-label", `子问题 ${task.id} 前置依赖`);
    for (const candidate of plan.subproblems.filter(item => item.id !== task.id)) {
      const choice = option(candidate.id, `${candidate.id} · ${candidate.goal.slice(0, 40)}`); choice.selected = task.dependsOn.includes(candidate.id); dependencies.append(choice);
    }
    if (dependencies.options.length) group.append(field("前置依赖（可多选）", dependencies));
    form.append(group);
    return { task, goal: taskGoal, criteria: taskCriteria, dependencies };
  });
  const budgets = document.createElement("div"); budgets.className = "plan-budget-fields";
  const number = (label, value, max) => {
    const input = document.createElement("input"); input.type = "number"; input.min = "1"; input.max = String(max); input.step = "1"; input.required = true; input.value = String(value); input.setAttribute("aria-label", label);
    budgets.append(field(label, input)); return input;
  };
  const maxTasks = number("任务数上限", plan.budget.maxTasks, 256), maxConcurrent = number("并行数上限", plan.budget.maxConcurrent, 64);
  const maxTurns = number("每任务模型轮数", plan.budget.maxTurnsPerTask, 128), maxSeconds = number("累计活动时间（秒）", plan.budget.maxTimeMs / 1000, 86400);
  maxSeconds.min = "0.001"; maxSeconds.step = "0.001";
  const validation = document.createElement("p"); validation.className = "plan-editor-error"; validation.hidden = true; validation.setAttribute("role", "alert");
  const save = document.createElement("button"); save.type = "submit"; save.className = "secondary-button"; save.textContent = "保存修改"; save.dataset.requiresIdle = "true"; save.disabled = turnBlocked();
  form.append(budgets, validation, save); editor.append(summary, form);
  const lines = input => input.value.split(/\r?\n/).map(text => text.trim()).filter(Boolean);
  form.onsubmit = async event => {
    event.preventDefault(); if (sessionId !== selectedSession || save.dataset.pending === "true") return;
    if (turnBlocked()) { validation.textContent = "请等待当前操作结束后再保存计划修改。"; validation.hidden = false; return; }
    save.dataset.pending = "true"; save.disabled = true; validation.hidden = true;
    try {
      if (!lines(criteria).length || tasks.some(item => !lines(item.criteria).length)) throw new Error("请为计划和每个子问题填写至少一条成功标准");
      await request(`/api/chat/sessions/${selectedSession}/plans/${encodeURIComponent(plan.id)}/edit`, {
        method: "PATCH", headers: { "content-type": "application/json" },
        body: JSON.stringify({ expectedVersion: plan.version, goal: goal.value.trim(), successCriteria: lines(criteria), unknowns: lines(unknowns),
          subproblems: tasks.map(item => ({ ...item.task, goal: item.goal.value.trim(), successCriteria: lines(item.criteria), dependsOn: [...item.dependencies.selectedOptions].map(choice => choice.value) })),
          budget: { maxTasks: Number(maxTasks.value), maxConcurrent: Number(maxConcurrent.value), maxTurnsPerTask: Number(maxTurns.value), maxTimeMs: Math.round(Number(maxSeconds.value) * 1000) },
        }),
      });
      await refreshPlans();
    } catch (cause) { validation.textContent = cause.message; validation.hidden = false; }
    finally { delete save.dataset.pending; updateTransitionControls(); }
  };
  return editor;
}

async function refreshWorkspace() {
  if (!sessionId || workspaceLoading) return;
  const selectedSession = sessionId; workspaceLoading = true;
  try {
    const value = await request(`/api/chat/sessions/${selectedSession}/workspace`);
    if (sessionId !== selectedSession) return;
    for (const card of document.querySelectorAll(".plan-item[data-plan-id]")) {
      const tasks = (value.tasks || []).filter(task => task.planId === card.dataset.planId);
      const plan = value.plans?.find(item => item.id === card.dataset.planId);
      const total = plan?.taskCount ?? Number(card.dataset.taskCount), completed = plan?.taskCounts?.succeeded ?? tasks.filter(task => task.status === "succeeded").length;
      const progress = card.querySelector("progress"); progress.max = Math.max(1, total); progress.value = completed;
      card.querySelector(".plan-progress-label").textContent = `${completed} / ${total} 项执行完成${value.truncated?.tasks ? "（任务列表已截断）" : ""}`;
      if (plan) {
        card.querySelector(".plan-metadata").textContent = `版本 ${plan.version} · ${planStates[plan.status] || plan.status} · 最多 ${plan.budget.maxTasks} 个任务 / ${plan.budget.maxConcurrent} 并行 / 每任务 ${plan.budget.maxTurnsPerTask} 轮`;
        card.querySelector(".plan-time-usage").textContent = `累计活动时间（含运行中预留）：${(plan.activeTimeMs / 1000).toFixed(1)} / ${plan.budget.maxTimeMs / 1000} 秒`;
      }
      const list = card.querySelector(".plan-task-states"); list.replaceChildren();
      for (const task of tasks) { const item = document.createElement("li"), view = document.createElement("button"); view.type = "button"; view.className = "record-link-button task-open"; view.textContent = `${taskStates[task.status] || task.status} · ${task.goal}`; view.onclick = () => void researchDetails.openTask(task.id); item.append(view); item.dataset.status = task.status; list.append(item); }
    }
    const plans = value.plans || [], active = plans.find(plan => plan.status === "running") || plans.find(plan => plan.status === "draft") || plans[0];
    if (active) {
      $("research-state").textContent = planStates[active.status] || active.status;
      $("research-progress").textContent = active.status === "completed" ? "计划执行已完成；结论仍须结合来源与验证边界审查。" : active.status === "draft" ? "计划等待你审核；批准之前不会委派子任务。" : "任务进度来自已保存的执行状态；失败或受阻不会显示为成功。";
    }
    if (value.evidence?.length || value.citations?.length) {
      $("evidence-list").replaceChildren();
      for (const item of value.evidence || []) addEvidence({ ...item, title: item.toolId, evidenceId: item.id });
      for (const item of value.citations || []) addEvidence({ ...item, citationId: item.id, kind: "literature", verificationState: "unverified", contentUntrusted: true });
      if (value.truncated?.evidence || value.truncated?.citations) { const note = document.createElement("p"); note.className = "empty-state"; note.textContent = "仅显示最近保存的 24 条证据和 24 条来源。"; $("evidence-list").append(note); }
      $("verification-state").textContent = value.evidence.some(item => item.verificationState === "formal") ? "含形式化证据" : value.evidence.some(item => item.verificationState === "computed") ? "有计算证据" : "待验证";
    }
  } catch { /* Keep existing UI on older or temporarily unavailable servers. */ }
  finally { workspaceLoading = false; if (sessionId && sessionId !== selectedSession) void refreshWorkspace(); }
}

async function refreshPlans() {
  if (!sessionId) return;
  const selectedSession = sessionId;
  try {
    const value = await request(`/api/chat/sessions/${selectedSession}/plans`);
    if (sessionId !== selectedSession) return;
    const target = $("plan-summary"); target.replaceChildren(); target.hidden = !value.plans?.length;
    for (const plan of value.plans ?? []) {
      const card = document.createElement("article"); card.className = "plan-item";
      card.dataset.planId = plan.id; card.dataset.taskCount = String(plan.subproblems.length);
      const title = document.createElement("strong"); title.textContent = plan.goal;
      const meta = document.createElement("p"); meta.className = "plan-metadata"; meta.textContent = `版本 ${plan.version} · ${planStates[plan.status] || plan.status} · 最多 ${plan.budget.maxTasks} 个任务 / ${plan.budget.maxConcurrent} 并行 / 每任务 ${plan.budget.maxTurnsPerTask} 轮`;
      const list = document.createElement("ol");
      for (const task of plan.subproblems) {
        const item = document.createElement("li"); item.textContent = `${task.goal}；成功标准：${task.successCriteria.join("、")}${task.dependsOn.length ? `；依赖：${task.dependsOn.join("、")}` : ""}`; list.append(item);
      }
      card.append(title, meta, list);
      const summary = document.createElement("button"); summary.type = "button"; summary.className = "record-link-button plan-results-open"; summary.textContent = "查看结果与未完成项"; summary.onclick = () => void researchDetails.openSummary(plan.id); card.append(summary);
      const progressGroup = document.createElement("div"); progressGroup.className = "plan-progress";
      const progressLabel = document.createElement("small"); progressLabel.className = "plan-progress-label"; progressLabel.textContent = "正在读取任务状态…";
      const progress = document.createElement("progress"); progress.max = plan.subproblems.length; progress.value = 0; progress.setAttribute("aria-label", "研究任务完成进度");
      const timeUsage = document.createElement("small"); timeUsage.className = "plan-time-usage";
      const taskStatesList = document.createElement("ul"); taskStatesList.className = "plan-task-states";
      progressGroup.append(progressLabel, progress, timeUsage, taskStatesList); card.append(progressGroup);
      if (plan.unknowns.length) { const unknowns = document.createElement("p"); unknowns.textContent = `未知项：${plan.unknowns.join("、")}`; card.append(unknowns); }
      if (["draft", "paused"].includes(plan.status)) {
        card.append(planEditor(plan, selectedSession));
      }
      if (["draft", "approved", "paused", "budget_exhausted"].includes(plan.status)) {
        const approve = document.createElement("button"); approve.type = "button"; approve.className = "secondary-button"; approve.textContent = plan.status === "approved" ? "开始已批准计划" : plan.status === "draft" ? "批准计划并开始" : "批准继续未启动任务"; approve.dataset.requiresIdle = "approval"; approve.disabled = turnBlocked() || requiresConfig;
        approve.onclick = async () => {
          if (turnBlocked() || requiresConfig || sessionId !== selectedSession) return;
          const version = navigationVersion;
          approvingPlan = true; approve.disabled = true; approve.textContent = "正在确认…"; clearError(); updateTransitionControls(); updateComposer();
          try {
            if (plan.status !== "approved") await request(`/api/chat/sessions/${selectedSession}/plans/${encodeURIComponent(plan.id)}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: plan.version }), signal: AbortSignal.timeout(15000) });
            if (sessionId !== selectedSession || version !== navigationVersion) return;
            approvingPlan = false;
            await sendMessage(`已在页面批准研究计划 ${plan.id}（版本 ${plan.version}），请在批准的预算和权限范围内执行并汇总。`);
          } catch (cause) { if (sessionId === selectedSession && version === navigationVersion) error(`${cause.message}；审批未确认，未自动启动执行。请核对计划状态后再继续。`); }
          finally { approvingPlan = false; updateTransitionControls(); updateComposer(); if (sessionId === selectedSession) void refreshPlans(); }
        };
        card.append(approve);
      }
      if (!["completed", "cancelled"].includes(plan.status)) {
        const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "quiet-button"; cancel.textContent = "取消计划";
        cancel.dataset.requiresReady = "true";
        cancel.onclick = async () => {
          if (sessionId !== selectedSession || selectingSession || changingModel || approvingPlan || sessionReloadRequired || cancel.dataset.pending === "true") return;
          cancel.dataset.pending = "true"; cancel.disabled = true;
          try { await request(`/api/chat/sessions/${selectedSession}/plans/${encodeURIComponent(plan.id)}/cancel`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "用户在页面取消" }) }); await refreshPlans(); }
          catch (cause) { if (sessionId === selectedSession) error(cause.message); }
          finally { delete cancel.dataset.pending; updateTransitionControls(); }
        };
        card.append(cancel);
      }
      target.append(card);
    }
    updateTransitionControls(); await refreshWorkspace();
  } catch { /* Older servers and injected test sessions may not have a workspace. */ }
}

async function selectSession(summary, { force = false } = {}) {
  if (sending || changingModel || approvingPlan || !force && !sessionReloadRequired && summary.sessionId === sessionId && !summary.requiresConfig && !selectingSession) return;
  const version = ++navigationVersion;
  selectingSession = true; saveDraft(); clearError(); renderModelPicker();
  try {
    const session = await request(`/api/chat/sessions/${summary.sessionId}`, { signal: AbortSignal.timeout(15000) });
    if (version !== navigationVersion) return;
    // Save again at commit time: the input stays editable while the request is pending.
    saveDraft(); researchDetails.close(); sessionId = summary.sessionId; sessionReloadRequired = false; sessionStorage.setItem(sessionKey, sessionId); loadDraft(); resetResearchView(); renderMessages(session.messages ?? []);
    setWorkingDirectoryState(session.workingDirectory ?? ".", session.allowWorkspaceWrites ?? false);
    if (session.requiresConfig) { currentProviderId = null; currentProviderName = null; currentModel = session.model; setUnconfigured(true); renderModelPicker(); }
    else setConfigured(session);
    void refreshPlans(); void refreshDocuments(); renderSessionList(); scrollToBottom();
  } catch (cause) { if (version === navigationVersion) error(cause.message); }
  finally { if (version === navigationVersion) { selectingSession = false; renderModelPicker(); updateComposer(); } }
}

function messageBubble(role, text = "", metadata = {}) {
  const row = document.createElement("article"); row.className = `message-row ${role}`;
  const avatar = document.createElement("div"); avatar.className = "message-avatar"; avatar.textContent = role === "assistant" ? "∑" : "你";
  const body = document.createElement("div"); body.className = "message-body";
  const label = document.createElement("div"); label.className = "message-label"; label.textContent = role === "assistant" ? "MATH MACHINE" : "你";
  const content = document.createElement("div"); content.className = "message-content"; content.textContent = text;
  body.append(label, content);
  if (role === "assistant") {
    const renderer = createMessageContent(content, {
      beforeRender: () => ({ follow: nearBottom(), top: $("chat-view").scrollTop }),
      afterRender: state => { if (state.follow) scrollToBottom(); else { $("chat-view").scrollTop = state.top; updateLatestButton(); } },
    });
    messageContents.set(content, renderer); renderer.set(text);
    activities.set(content, createAgentActivity(content, { onEvidence: id => researchDetails.openEvidence(id), running: metadata.running === true, events: metadata.activity ?? [], incomplete: metadata.incomplete, truncated: metadata.activityTruncated }));
    if (metadata.incomplete) { const warning = document.createElement("small"); warning.className = "message-incomplete"; warning.textContent = "回复未完成 · 已保留现有内容，未自动重试"; content.after(warning); }
    const actions = document.createElement("div"); actions.className = "message-actions";
    const copy = document.createElement("button"); copy.type = "button"; copy.className = "quiet-button copy-message"; copy.textContent = "复制"; copy.setAttribute("aria-label", "复制助手回答");
    copy.onclick = async () => {
      if (!renderer.text.trim()) return;
      try { await navigator.clipboard.writeText(renderer.text); copy.textContent = "已复制"; }
      catch { copy.textContent = "复制失败，请选择文本"; }
      setTimeout(() => { copy.textContent = "复制"; }, 2000);
    };
    actions.append(copy); body.append(actions);
  }
  row.append(avatar, body); $("messages").append(row); return content;
}

function showConversation() { $("welcome").hidden = true; $("messages").hidden = false; }
function showWelcome() { $("welcome").hidden = false; $("messages").hidden = true; $("messages").replaceChildren(); $("jump-latest").hidden = true; }
function renderMessages(messages) { $("messages").replaceChildren(); for (const message of messages) messageBubble(message.role, message.text, message); if (messages.length) showConversation(); else showWelcome(); }
function nearBottom() { const view = $("chat-view"); return view.scrollHeight - view.scrollTop - view.clientHeight < 100; }
function updateLatestButton() { $("jump-latest").hidden = $("messages").hidden || nearBottom(); }
function scrollToBottom() { const view = $("chat-view"); view.scrollTop = view.scrollHeight; updateLatestButton(); }
function error(message) { const target = $("chat-error"); target.textContent = message; target.hidden = false; }
function clearError() { const target = $("chat-error"); target.textContent = ""; target.hidden = true; }
function setSending(value) {
  sending = value; $("send-message").hidden = value; $("stop-generation").hidden = !value;
  $("stop-generation").disabled = false; $("stop-generation").textContent = "停止";
  if (value) $("save-document").disabled = true;
  if (value && !workspacePoll) workspacePoll = setInterval(() => void refreshWorkspace(), 1800);
  if (!value) { clearInterval(workspacePoll); workspacePoll = null; }
  updateTransitionControls(); updateComposer();
}

function parseSseFrame(frame) {
  let event = "message", data = "";
  for (const line of frame.split("\n")) {
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) data += `${line.slice(5).trimStart()}\n`;
  }
  if (!data) return null;
  try { return { event, data: JSON.parse(data.trimEnd()) }; } catch { return null; }
}

async function consumeStream(response, assistantContent) {
  if (!response.ok || !response.body) throw new Error("无法连接聊天服务");
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = "", completed = false, stopped = false;
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let boundary;
    while ((boundary = buffer.indexOf("\n\n")) >= 0) {
      const frame = parseSseFrame(buffer.slice(0, boundary)); buffer = buffer.slice(boundary + 2);
      if (!frame) continue;
      if (frame.event === "token" && typeof frame.data.text === "string") messageContents.get(assistantContent)?.append(frame.data.text);
      if (frame.event === "tool") {
        activities.get(assistantContent)?.update(frame.data);
        const labels = { calculation: "精确计算", literature: "文献来源", formal: "Lean 形式化校验", research: "研究工具" };
        const label = labels[frame.data.kind] ?? "研究工具";
        if (frame.data.status !== "running" && frame.data.kind !== "research") addEvidence({ kind: frame.data.kind, title: label, evidenceId: frame.data.evidenceId, verificationState: frame.data.status === "error" ? "failed" : frame.data.verificationState });
        if (frame.data.kind === "research") void refreshWorkspace();
      }
      if (frame.event === "progress") {
        const state = $("research-state");
        state.textContent = frame.data.phase === "starting" ? "准备中" : frame.data.phase === "generating" ? "研究中" : frame.data.phase === "stopped" ? "已停止" : "整理中";
        $("research-progress").textContent = frame.data.phase === "stopped" ? "本次生成已停止，未完成内容不会被当作结论。" : "Agent 正在处理当前问题；工具结果和验证边界会逐步显示。";
      }
      if (frame.event === "citation") addEvidence({ kind: "literature", title: frame.data.title, citationId: frame.data.citationId, url: frame.data.url, verificationState: "unverified", contentStatus: frame.data.contentStatus, contentUntrusted: frame.data.contentUntrusted });
      if (frame.event === "done") {
        completed = true; stopped = Boolean(frame.data.stopped);
        if (frame.data.error) throw new Error(frame.data.error);
        if (!messageContents.get(assistantContent)?.text && typeof frame.data.text === "string") messageContents.get(assistantContent)?.set(frame.data.text);
        if (frame.data.stopped) { const warning = document.createElement("small"); warning.className = "message-incomplete"; warning.textContent = "已停止 · 已保留现有内容，未自动重试"; assistantContent.after(warning); }
      }
      if (frame.event === "error") throw new Error(frame.data.message ?? "生成失败");
    }
    if (done) break;
  }
  if (!completed) throw new Error("连接在回复完成前中断；已保留收到的内容。请检查网络后再继续。");
  return stopped ? "stopped" : "completed";
}

async function sendMessage(text) {
  const localCommand = slashCommands.find(item => item.command === text.trim());
  if (localCommand) { runSlashCommand(localCommand); return; }
  if (turnBlocked() || !text.trim()) return;
  if (text.length > 8000) { error("消息不能超过 8000 个字符"); return; }
  saveDraft(); setSending(true);
  try { await ensureSession(); } catch (cause) { setSending(false); error(cause.message); return; }
  clearError();
  showConversation(); messageBubble("user", text.trim());
  const assistant = messageBubble("assistant", "", { running: true });
  assistant.closest(".message-row").setAttribute("aria-busy", "true");
  activeController = new AbortController(); scrollToBottom();
  try {
    const response = await fetch(`/api/chat/sessions/${sessionId}/messages`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: text.trim() }), signal: activeController.signal,
    });
    if (!response.ok) { const failure = await response.json().catch(() => ({})); throw new Error(failure.error?.message || "无法连接聊天服务"); }
    if ($("message-input").value.trim() === text.trim()) { $("message-input").value = ""; saveDraft(); }
    const outcome = await consumeStream(response, assistant);
    activities.get(assistant)?.finish(outcome);
  } catch (cause) {
    activities.get(assistant)?.finish(cause.name === "AbortError" ? "stopped" : "error");
    if (cause.name !== "AbortError") {
      if (!messageContents.get(assistant)?.text) messageContents.get(assistant)?.set("回复未完成，请核对错误信息后重试。");
      const warning = document.createElement("small"); warning.className = "message-incomplete"; warning.textContent = "回复未完成 · 已保留现有内容，未自动重试"; assistant.after(warning);
      error(cause.message); if (!$("message-input").value) { $("message-input").value = text; saveDraft(); }
    }
  } finally {
    messageContents.get(assistant)?.flush();
    assistant.closest(".message-row").removeAttribute("aria-busy");
    activeController = null; setSending(false); $("message-input").focus({ preventScroll: true }); updateLatestButton();
    void refreshDocuments(); void refreshPlans(); void refreshSessions();
  }
}

async function restoreSession() {
  if (!sessionId) { setUnconfigured(); renderModelPicker(); await refreshSessions(); return; }
  await selectSession({ sessionId }, { force: true });
  await refreshSessions();
}

function openSettings() {
  closeSidebarMenu();
  clearProviderError(); $("settings-status").hidden = true;
  addingProvider = false; $("provider-manager-layout").hidden = false; $("provider-form-card").hidden = true;
  if (!$('settings-dialog').open) $('settings-dialog').showModal();
  void refreshProviders(undefined, { preserveConnection: true });
}

function closeSidebarMenu(restoreFocus = false) {
  $("sidebar-menu").hidden = true;
  $("sidebar-menu-trigger").setAttribute("aria-expanded", "false");
  if (restoreFocus) $("sidebar-menu-trigger").focus();
}
function toggleSidebarMenu() {
  const menu = $("sidebar-menu"), open = menu.hidden;
  menu.hidden = !open; $("sidebar-menu-trigger").setAttribute("aria-expanded", String(open));
}
function openAppSettings() {
  closeSidebarMenu();
  if (!$("app-settings-dialog").open) $("app-settings-dialog").showModal();
}

function beginAddProvider() {
  if (!addingProvider) { $("provider-form").reset(); $("provider-api-key").type = "password"; $("toggle-provider-key").textContent = "显示"; $("toggle-provider-key").setAttribute("aria-pressed", "false"); $("toggle-provider-key").setAttribute("aria-label", "显示 API Key"); syncNewProviderKey(); }
  addingProvider = true; $("provider-manager-layout").hidden = true; $("provider-form-card").hidden = false;
  $("cancel-add-provider").hidden = providers.length === 0;
  clearProviderError(); $("settings-status").hidden = true; $("provider-base-url").focus();
}
function cancelAddProvider() {
  addingProvider = false; $("provider-manager-layout").hidden = false; $("provider-form-card").hidden = true;
  $("provider-api-key").value = ""; clearProviderError();
}

async function ensureSession() {
  if (sessionReloadRequired) throw new Error("请先重试读取此对话，再继续发送");
  if (sessionId && !requiresConfig) return;
  const choice = parseChoice();
  if (!choice) throw new Error("请先配置并选择一个模型");
  const payload = { providerId: choice.providerId, model: choice.model };
  let next = sessionId && requiresConfig
    ? await request(`/api/chat/sessions/${sessionId}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) })
    : await request("/api/chat/sessions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (!requiresConfig && (workingDirectory !== (next.workingDirectory ?? ".") || allowWorkspaceWrites !== (next.allowWorkspaceWrites ?? false))) {
    const directory = await request(`/api/chat/sessions/${next.sessionId}/workspace-directory`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: workingDirectory, allowWorkspaceWrites }) });
    next = { ...next, ...directory };
  }
  setConfigured(next);
  if (draftContext !== sessionId) {
    const previousDraft = draftContext; draftContext = sessionId; saveDraft();
    if (previousDraft === "new") { try { sessionStorage.removeItem(draftKey(previousDraft)); } catch {} }
  }
  if (!next.turns) showWelcome();
}

async function selectActiveModel(choice = parseChoice(), reportError = error) {
  if (turnBlocked() || !choice) return false;
  changingModel = true; renderModelPicker(); updateComposer();
  try {
    $("active-model").value = choiceValue(choice.providerId, choice.model);
    sessionStorage.setItem(modelChoiceKey, $("active-model").value);
    if (!sessionId) { setUnconfigured(); return true; }
    if (!requiresConfig) {
      if (currentProviderId !== choice.providerId || currentModel !== choice.model) {
        const next = await request(`/api/chat/sessions/${sessionId}/model`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(choice) });
        setConfigured(next);
      }
      return true;
    }
    const next = await request(`/api/chat/sessions/${sessionId}/restore`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(choice) });
    setConfigured(next); const restored = await request(`/api/chat/sessions/${sessionId}`); renderMessages(restored.messages ?? []); return true;
  } catch (cause) { reportError(cause.message); return false; }
  finally { changingModel = false; renderModelPicker(); updateComposer(); renderSessionList(); if ($("settings-dialog").open && !addingProvider) renderProviderList(undefined, { preserveConnection: true }); }
}

$("open-settings").onclick = openSettings;
$("close-settings").onclick = () => $("settings-dialog").close();
$("sidebar-menu-trigger").onclick = toggleSidebarMenu;
$("open-app-settings").onclick = openAppSettings;
$("close-app-settings").onclick = () => $("app-settings-dialog").close();
$("settings-manage-providers").onclick = () => { $("app-settings-dialog").close(); openSettings(); };
$("theme-toggle").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
$("settings-theme-toggle").onclick = () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
$("add-provider-open").onclick = beginAddProvider;
$("cancel-add-provider").onclick = cancelAddProvider;
$("active-model").onchange = () => void selectActiveModel();
wireKeyToggle($("provider-api-key"), $("toggle-provider-key"));
function syncNewProviderKey() {
  const noKey = $("provider-no-key"), input = $("provider-api-key");
  noKey.disabled = !["openai-responses", "openai-completions"].includes($("provider-api").value);
  if (noKey.disabled) noKey.checked = false;
  input.disabled = $("toggle-provider-key").disabled = noKey.checked; input.required = !noKey.checked;
  if (noKey.checked) input.value = "";
  $("add-provider").textContent = $("provider-first-model").value.trim() ? "保存并使用" : "保存连接";
}
$("provider-first-model").oninput = syncNewProviderKey;
$("provider-preset").onchange = event => {
  const preset = event.currentTarget.selectedOptions[0];
  $("provider-name").value = preset.dataset.name;
  $("provider-api").value = preset.dataset.api;
  $("provider-base-url").value = preset.dataset.base || "";
  $("provider-no-key").checked = preset.dataset.key === "false";
  syncNewProviderKey();
};
$("provider-api").onchange = event => {
  const selected = event.currentTarget.selectedOptions[0], current = $("provider-base-url").value.trim();
  if (!current || current === $("provider-api").dataset.lastBase) $("provider-base-url").value = selected.dataset.base;
  $("provider-api").dataset.lastBase = selected.dataset.base;
  syncNewProviderKey();
};
$("provider-no-key").onchange = syncNewProviderKey;
$("provider-form").onsubmit = async event => {
  event.preventDefault(); const button = $("add-provider"); if (button.disabled || event.isComposing) return;
  const model = $("provider-first-model").value.trim();
  if (model && !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) { providerError("请输入一个有效的模型 ID"); $("provider-first-model").focus(); return; }
  const controls = [...$("provider-form").querySelectorAll("button, input, select")].map(control => [control, control.disabled]);
  for (const [control] of controls) control.disabled = true; button.textContent = "正在保存…"; clearProviderError();
  try {
    const baseUrl = $("provider-base-url").value.trim(), name = $("provider-name").value.trim() || new URL(baseUrl).host;
    const payload = { name, api: $("provider-api").value, baseUrl, apiKey: $("provider-api-key").value.trim(), requiresKey: !$("provider-no-key").checked, models: model ? [model] : [], maxOutputTokens: Number($("provider-max-tokens").value) };
    const created = await request("/api/chat/providers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    $("provider-api-key").value = ""; $("provider-name").value = "";
    addingProvider = false; $("provider-manager-layout").hidden = false; $("provider-form-card").hidden = true;
    if (!await refreshProviders(created.id)) return;
    clearError();
    providerStatus("连接已保存");
    if (model) { if (await selectActiveModel({ providerId: created.id, model }, providerError)) $("settings-dialog").close(); }
    else document.querySelector('.provider-add-model input')?.focus();
  } catch (cause) { providerError(cause.message); }
  finally { for (const [control, disabled] of controls) control.disabled = disabled; syncNewProviderKey(); }
};
$("settings-dialog").addEventListener("close", () => {
  for (const input of document.querySelectorAll('#settings-dialog input[autocomplete="new-password"]')) { input.value = ""; input.type = "password"; const toggle = input.parentElement.querySelector(".password-toggle"); if (toggle) { toggle.textContent = "显示"; toggle.setAttribute("aria-label", "显示 API Key"); toggle.setAttribute("aria-pressed", "false"); } }
});

$("chat-form").onsubmit = event => { event.preventDefault(); void sendMessage($("message-input").value); };
$("message-input").addEventListener("input", () => { $("command-help").hidden = true; saveDraft(); updateCommandSuggestions(); });
$("message-input").addEventListener("keydown", event => {
  const menu = $("command-suggestions"), options = [...menu.querySelectorAll("[role=option]")];
  if (!menu.hidden && options.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    event.preventDefault(); commandSelection = (commandSelection + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
    options.forEach((item, index) => item.setAttribute("aria-selected", String(index === commandSelection)));
    $("message-input").setAttribute("aria-activedescendant", options[commandSelection].id); options[commandSelection].scrollIntoView({ block: "nearest" }); return;
  }
  if (event.key === "Escape" && !menu.hidden) { event.preventDefault(); hideCommandSuggestions(); return; }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229 && !menu.hidden && options.length) {
    event.preventDefault(); const command = slashCommands.find(item => item.command === options[commandSelection]?.querySelector("code")?.textContent); if (command) runSlashCommand(command); return;
  }
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing && event.keyCode !== 229) { event.preventDefault(); if (!sending) $("chat-form").requestSubmit(); }
});
$("working-directory-open").onclick = () => void openWorkingDirectory();
$("working-directory-close").onclick = $("working-directory-cancel").onclick = () => $("working-directory-dialog").close();
$("working-directory-save").onclick = () => void saveWorkingDirectory();
$("working-directory-dialog").addEventListener("close", () => { if (!$("working-directory-dialog").open) $("working-directory-error").hidden = true; });
$("stop-generation").onclick = async () => {
  if (!sessionId || !sending || $("stop-generation").disabled) return;
  const button = $("stop-generation"); button.disabled = true; button.textContent = "正在停止…";
  const stopError = "停止请求未确认，Agent 可能仍在运行。请重试停止，不要重复发送问题。";
  try {
    await request(`/api/chat/sessions/${sessionId}/stop`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(10000) });
    if ($("chat-error").textContent === stopError) clearError();
  } catch { if (sending) { button.disabled = false; button.textContent = "停止"; error(stopError); } }
};
$("new-chat").onclick = () => {
  if (sending || changingModel || approvingPlan) return;
  navigationVersion++; selectingSession = false;
  saveDraft(); setUnconfigured(); setWorkingDirectoryState(".", false); loadDraft(); hideCommandSuggestions(); showWelcome(); clearError(); renderModelPicker(); renderSessionList(); $("message-input").focus();
};
$("chat-view").addEventListener("scroll", updateLatestButton, { passive: true });
$("jump-latest").onclick = scrollToBottom;
for (const item of document.querySelectorAll(".suggestion")) item.onclick = () => {
  if (turnBlocked()) return;
  const input = $("message-input"), next = input.value.trim() ? `${input.value}\n\n${item.dataset.prompt}` : item.dataset.prompt;
  if (next.length > 8000) { error("加入示例会超过 8000 字符，现有草稿未改动。"); return; }
  input.value = next; saveDraft(); clearError(); input.focus(); input.setSelectionRange(next.length, next.length);
};

function addEvidence(item) {
  const list = $("evidence-list"); if (list.querySelector(".empty-state")) list.replaceChildren();
  if (item.evidenceId && [...list.children].some(card => card.dataset.evidenceId === item.evidenceId)) return;
  if (item.citationId && [...list.children].some(card => card.dataset.citationId === item.citationId)) return;
  const card = document.createElement("article"); card.className = "evidence-item"; const title = document.createElement("strong"); title.textContent = item.title || item.kind || "证据";
  if (item.evidenceId) card.dataset.evidenceId = item.evidenceId;
  if (item.citationId) card.dataset.citationId = item.citationId;
  if (item.evidenceId) { const view = document.createElement("button"); view.type = "button"; view.className = "record-link-button evidence-open"; view.textContent = "查看工具结果与来源"; view.onclick = () => void researchDetails.openEvidence(item.evidenceId); card.append(view); }
  const state = document.createElement("small");
  const states = { computed: "计算结果", formal: "Lean 校验通过", stale: "已过期 · 需要重新验证", failed: "校验失败", unavailable: "工具不可用", unverified: "未验证" };
  if (item.kind === "literature" && item.contentStatus === "fetched") state.textContent = "已获取正文";
  else if (item.kind === "literature" && item.contentStatus === "unavailable") state.textContent = "正文不可用 · 仅保留元数据";
  else state.textContent = item.verificationState ? states[item.verificationState] ?? "未验证" : item.kind === "literature" ? "文献元数据" : item.kind === "formal" ? "Lean 结果 · 未校验" : "计算结果";
  card.append(title, state); if (item.url && /^https?:\/\//i.test(item.url)) { const link = document.createElement("a"); link.href = item.url; link.target = "_blank"; link.rel = "noreferrer"; link.textContent = "打开来源"; card.append(link); } list.append(card);
}

$("refresh-sessions").onclick = () => void refreshSessions();
$("retry-session").onclick = () => { if (sessionReloadRequired && !selectingSession) void selectSession({ sessionId }, { force: true }); };
$("session-search").addEventListener("input", () => renderSessionList());
$("save-document").onclick = async () => {
  if (!sessionId || turnBlocked() || $("save-document").disabled) return;
  const selectedSession = sessionId, button = $("save-document"); button.dataset.pending = "true"; button.disabled = true;
  try { await request(`/api/chat/sessions/${selectedSession}/documents`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "数学研究对话草稿" }) }); if (sessionId === selectedSession) await refreshDocuments(); }
  catch (cause) { if (sessionId === selectedSession) error(cause.message); }
  finally { delete button.dataset.pending; updateTransitionControls(); }
};
document.addEventListener("click", event => {
  if (!event.target.closest(".sidebar-menu-wrap")) closeSidebarMenu();
});
document.addEventListener("keydown", event => { if (event.key === "Escape" && !$("sidebar-menu").hidden) closeSidebarMenu(true); });
setTheme(localStorage.getItem(themeKey) ?? "light");
setWorkingDirectoryState(workingDirectory, allowWorkspaceWrites);
loadDraft(); updateTransitionControls();
const startupNavigation = navigationVersion;
void refreshProviders().then(() => navigationVersion === startupNavigation && !sending && !selectingSession && !changingModel && !approvingPlan ? restoreSession() : refreshSessions());
