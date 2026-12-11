import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { Agent } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { scriptedDriver } from "../dist/src/agents/runner.js";
import { ChatSessionManager } from "../dist/src/web/chat.js";
import { createWebServer } from "../dist/src/web/server.js";
import { WorkbenchStore } from "../dist/src/storage/workbench-store.js";
import { sourceVersion } from "./source-version.mjs";
import { replyFixture, checkInitialReply, checkReplySafetyAndStreaming, checkMobileReply } from "./reply-browser-checks.mjs";
import { checkSuggestionDrafts, checkApprovalBoundary, checkHistoryTransitions } from "./conversation-browser-checks.mjs";

const browserBinary = process.env.MATH_MACHINE_CHROMIUM ?? "chromium";
const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "mm-chat-browser-"));
const dataRoot = join(root, "data");
const store = new WorkbenchStore(join(dataRoot, "workbench"));
const draftArgs = {
  goal: "浏览器端研究计划审批流程",
  subproblems: [{ id: "definitions", goal: "核对问题定义", successCriteria: ["明确假设"], allowedTools: ["math_calculate"] }],
  successCriteria: ["子任务结果已汇总"],
  budget: { maxTasks: 1, maxConcurrent: 1, maxTurnsPerTask: 2, maxTimeMs: 5000 },
};
const mainDriver = scriptedDriver([
  fauxAssistantMessage([fauxToolCall("research_plan_create", draftArgs)], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxText(replyFixture)]),
  fauxAssistantMessage([fauxToolCall("research_delegate", { planId: "plan-browser-placeholder" })], { stopReason: "toolUse" }),
  fauxAssistantMessage([fauxText("已完成获批子任务并保留其来源。")]),
], "browser-main-fixture");
let childNumber = 0;
let childRequests = 0;
let mainRequests = 0;
let createdPlanId;
const chat = new ChatSessionManager({ store, createAgent(config, tools) {
  if (config.systemPrompt?.includes("独立数学探索者")) {
    const childDriver = scriptedDriver([
      fauxAssistantMessage([fauxToolCall("math_calculate", { request: { operation: "evaluate", expression: { kind: "operation", op: "add", args: [{ kind: "integer", value: "1" }, { kind: "integer", value: "1" }] } } })], { stopReason: "toolUse" }),
      fauxAssistantMessage([fauxText(`浏览器 fixture 子任务 ${++childNumber} 已完成；计算结果为 2。`)]),
    ], `browser-child-${childNumber}`);
    return new Agent({ initialState: { model: childDriver.model, systemPrompt: config.systemPrompt, tools }, streamFn: async (...args) => { if (++childRequests === 1) await delay(2300); return childDriver.streamFn(...args); } });
  }
  const instrumentedTools = tools.map(tool => {
    if (tool.name === "research_plan_create") return { ...tool, async execute(callId, args, signal, update) {
      const result = await tool.execute(callId, args, signal, update);
      createdPlanId = result.details?.plan?.id;
      return result;
    } };
    if (tool.name === "research_delegate") return { ...tool, async execute(callId, args, signal, update) {
      return tool.execute(callId, { ...args, planId: createdPlanId }, signal, update);
    } };
    return tool;
  });
  return new Agent({ initialState: { model: mainDriver.model, systemPrompt: "browser fixture", tools: instrumentedTools }, streamFn: (...args) => { mainRequests++; return mainDriver.streamFn(...args); } });
} });
const server = createWebServer({ host: "127.0.0.1", port: 0, dataRoot, chatSessions: chat });
let modelListRequests = 0;
const modelListServer = createServer((request, response) => {
  if (request.url !== "/v1/models") { response.writeHead(404); response.end(); return; }
  modelListRequests++;
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({ data: ["fixture-model", "fixture-model-old", ...Array.from({ length: 105 }, (_, index) => `discovery-${index}`)].map(id => ({ id })) }));
});
let socket;
let chromium;
const pending = new Map();
const browserErrors = [];
const pageRequests = [];
const composerFocusChecks = [];
let nextId = 0;
const artifactDirectory = process.env.MATH_MACHINE_BROWSER_ARTIFACTS;
if (artifactDirectory) mkdirSync(artifactDirectory, { recursive: true });

async function capture(name) {
  if (!artifactDirectory) return;
  const screenshot = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  writeFileSync(join(artifactDirectory, `${name}.png`), Buffer.from(screenshot.data, "base64"));
}

function cdp(method, params = {}) {
  const id = ++nextId;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15_000);
    pending.set(id, { resolve, reject, timer });
  });
}

async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "Browser evaluation failed");
  return result.result?.value;
}

async function waitFor(expression, description) {
  const end = Date.now() + 20_000;
  while (Date.now() < end) {
    if (await evaluate(expression)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}; page state=${String(await evaluate(`(${expression})`)).slice(0, 500)}; error=${String(await evaluate("document.querySelector('#chat-error')?.innerText ?? ''")).slice(0, 500)}`);
}

async function addModel(model) {
  await evaluate(`(() => { const input = document.querySelector('.provider-add-model input'); input.value = ${JSON.stringify(model)}; document.querySelector('.provider-add-model').requestSubmit(); })()`);
  await waitFor(`[...document.querySelectorAll('#provider-detail .provider-model-row strong')].some(item => item.textContent === ${JSON.stringify(model)}) && !document.querySelector('.model-catalog')?.hasAttribute('aria-busy')`, `individual model ${model} is saved`);
}

async function wheelScroll(selector, { horizontal = false, edge = false } = {}) {
  const point = await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}), rect = element.getBoundingClientRect(); return { x: ${edge ? "rect.left + 4" : "Math.max(rect.left, 0) + Math.min(rect.width, innerWidth - rect.left) / 2"}, y: Math.max(rect.top, 0) + Math.min(rect.height, innerHeight - Math.max(rect.top, 0)) / 2, before: element.${horizontal ? "scrollLeft" : "scrollTop"} }; })()`);
  await cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x: point.x, y: point.y });
  await cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: point.x, y: point.y, deltaX: horizontal ? 240 : 0, deltaY: horizontal ? 0 : 280 });
  await waitFor(`document.querySelector(${JSON.stringify(selector)}).${horizontal ? "scrollLeft" : "scrollTop"} > ${point.before + 5}`, `native ${horizontal ? "horizontal " : ""}wheel scrolling: ${selector}`);
}

async function pageDown(selector) {
  await evaluate(`(() => { const element = document.querySelector(${JSON.stringify(selector)}); element.focus({ preventScroll: true }); element.scrollTop = 0; })()`);
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "PageDown", code: "PageDown", windowsVirtualKeyCode: 34, nativeVirtualKeyCode: 34 });
  await waitFor(`document.querySelector(${JSON.stringify(selector)}).scrollTop > 5`, `keyboard scrolling: ${selector}`);
}

async function tabKey(shift = false) {
  const params = { key: "Tab", code: "Tab", windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9, modifiers: shift ? 8 : 0 };
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", ...params });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", ...params });
}

async function checkComposerFocus(name, { touch = false, checkSend = false } = {}) {
  const before = await evaluate("(() => { document.activeElement?.blur(); const input = document.querySelector('#message-input'), frame = document.querySelector('.composer'); input.scrollIntoView({ block: 'center' }); const rect = input.getBoundingClientRect(), bounds = frame.getBoundingClientRect(); return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, width: bounds.width, height: bounds.height, outline: getComputedStyle(frame).outlineStyle }; })()");
  assert.equal(before.outline, "none", `${name}: an unfocused composer has only its ordinary border`);
  if (touch) {
    await cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: before.x, y: before.y }] });
    await cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: before.x, y: before.y, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: before.x, y: before.y, button: "left", clickCount: 1 });
  }
  await waitFor("document.activeElement === document.querySelector('#message-input')", `${name}: native input focus`);
  const readFocus = () => evaluate("(() => { const input = document.querySelector('#message-input'), frame = document.querySelector('.composer'), inner = getComputedStyle(input), outer = getComputedStyle(frame), bounds = frame.getBoundingClientRect(); return { focused: document.activeElement === input, focusVisible: input.matches(':focus-visible'), innerOutline: inner.outlineStyle, outerOutline: outer.outlineStyle, outerWidth: outer.outlineWidth, outerOffset: outer.outlineOffset, outerColor: outer.outlineColor, radius: outer.borderRadius, width: bounds.width, height: bounds.height }; })()");
  const pointer = await readFocus();
  assert.equal(pointer.innerOutline, "none", `${name}: no rectangular outline inside the composer`);
  assert.equal(pointer.outerOutline, "solid", `${name}: the rounded container owns the focus indicator`);
  assert.equal(pointer.outerWidth, "2px");
  assert.equal(pointer.outerOffset, "-2px", `${name}: the focus frame overlaps the existing border`);
  assert.ok(parseFloat(pointer.radius) > 0);
  assert.deepEqual([pointer.width, pointer.height], [before.width, before.height], `${name}: focus does not shift layout`);
  await tabKey(true);
  await tabKey();
  const keyboard = await readFocus();
  assert.equal(keyboard.focused && keyboard.focusVisible, true, `${name}: native Tab reaches the input`);
  assert.equal(keyboard.innerOutline, "none");
  assert.equal(keyboard.outerOutline, "solid");
  let sendFocus;
  if (checkSend) {
    assert.equal(await evaluate("document.querySelector('#send-message').disabled"), false);
    await tabKey();
    sendFocus = await evaluate("(() => { const button = document.querySelector('#send-message'), style = getComputedStyle(button); return { focused: document.activeElement === button, focusVisible: button.matches(':focus-visible'), outline: style.outlineStyle, width: style.outlineWidth }; })()");
    assert.equal(sendFocus.focused && sendFocus.focusVisible, true, `${name}: Tab reaches send without submitting`);
    assert.equal(sendFocus.outline, "solid", `${name}: the send button keeps its own keyboard focus indicator`);
    assert.equal(sendFocus.width, "2px");
    await tabKey(true);
  }
  await capture(`${name}-composer-focus`);
  await evaluate("document.activeElement?.blur()");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.composer')).outlineStyle"), "none", `${name}: the focus frame clears on blur`);
  composerFocusChecks.push({ name, interaction: touch ? "touch" : "mouse", pointer, keyboard, sendFocus });
}

try {
  await new Promise(resolve => modelListServer.listen(0, "127.0.0.1", resolve));
  const modelListAddress = modelListServer.address();
  const modelListUrl = `http://127.0.0.1:${modelListAddress.port}/v1`;
  const address = await server.listen(), baseUrl = `http://${address.host}:${address.port}`;
  chromium = spawn(browserBinary, ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--remote-allow-origins=*", "--remote-debugging-port=0", `--user-data-dir=${join(root, "chromium")}`, "about:blank"], { stdio: "ignore" });
  let debugPort;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { debugPort = Number(readFileSync(join(root, "chromium", "DevToolsActivePort"), "utf8").split("\n")[0]); break; }
    catch { if (chromium.exitCode !== null) throw new Error(`Chromium exited with ${chromium.exitCode}`); await delay(50); }
  }
  assert.ok(debugPort, "Chromium DevTools endpoint did not start");
  const page = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: "PUT" }).then(response => response.json());
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
   socket.addEventListener("message", event => {
     const message = JSON.parse(String(event.data));
      if (message.method === "Runtime.exceptionThrown") browserErrors.push(message.params?.exceptionDetails?.exception?.description ?? message.params?.exceptionDetails?.text ?? "Unknown browser exception");
      if (message.method === "Network.requestWillBeSent") pageRequests.push(message.params.request.url);
    if (!message.id) return;
    const call = pending.get(message.id); if (!call) return;
    clearTimeout(call.timer); pending.delete(message.id);
    if (message.error) call.reject(new Error(message.error.message)); else call.resolve(message.result ?? {});
  });
  await cdp("Page.enable"); await cdp("Runtime.enable"); await cdp("Network.enable"); await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp("Page.navigate", { url: baseUrl });
   await waitFor("document.readyState === 'complete' && !!document.querySelector('#sidebar-menu-trigger')", "workbench page load");
   assert.equal(await evaluate("document.querySelector('.legacy-console, #create-form, #problem, #config') === null && !document.documentElement.innerHTML.includes('研究运行与审计工具') && ![...document.scripts].some(script => new URL(script.src, location.href).pathname === '/app.js')"), true, "legacy JSON console and script are not part of the chat homepage");
    await waitFor("!document.querySelector('#settings-dialog').open", "model manager stays closed until requested");
    assert.ok(await evaluate("document.querySelector('#active-model').disabled"), "model picker is disabled until a provider has a model");
      assert.equal(await evaluate("document.querySelector('#active-model').selectedOptions[0]?.textContent"), "先配置一个模型", "empty model picker must explain how to get started");
      assert.equal(await evaluate("document.querySelector('#message-input').disabled"), false, "unconfigured users can still draft their question");
      const unconfiguredSuggestionSafety = await checkSuggestionDrafts({ evaluate, capture, name: "unconfigured" });
     await evaluate("const input = document.querySelector('#message-input'); input.value = '未配置也能保存的草稿'; input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true }))");
     assert.equal(mainRequests, 0, "IME composition must not accidentally send a model request");
      await cdp("Page.reload");
      await waitFor("document.readyState === 'complete' && document.querySelector('#message-input')?.value === '未配置也能保存的草稿'", "new-conversation draft survives reload");
      assert.match(await evaluate("document.querySelector('#draft-status').textContent"), /当前标签页/);
      await evaluate("(() => { const input = document.querySelector('#message-input'); input.value = '/'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
      assert.equal(await evaluate("!document.querySelector('#command-suggestions').hidden && document.querySelectorAll('#command-suggestions [role=option]').length === 2"), true, "slash opens the local command menu without a model request");
      await evaluate("(() => { const input = document.querySelector('#message-input'); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); return input.getAttribute('aria-activedescendant'); })()");
      assert.equal(await evaluate("document.querySelector('#command-suggestions [aria-selected=true] code')?.textContent"), "/help", "ArrowDown changes the active command");
      await evaluate("document.querySelector('#message-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))");
      assert.equal(await evaluate("document.querySelector('#command-suggestions').hidden && !document.querySelector('#command-help').hidden && document.querySelector('#message-input').value === ''"), true, "Enter runs a local command and clears only that command");
      assert.equal(mainRequests, 0, "slash commands never trigger a model request");
      await evaluate("(() => { const input = document.querySelector('#message-input'); input.value = '未配置也能保存的草稿'; input.dispatchEvent(new Event('input', { bubbles: true })); })()");
      await evaluate("document.querySelector('#working-directory-open').click()");
      await waitFor("document.querySelector('#working-directory-dialog').open && !document.querySelector('#working-directory-list').innerText.includes('正在读取目录')", "working-directory browser");
      assert.equal(await evaluate("document.querySelector('#working-directory-write-enabled').checked"), false, "project writes are off by default");
      await evaluate("document.querySelector('#working-directory-cancel').click()");
      assert.equal(await evaluate("!document.querySelector('#working-directory-dialog').open"), true);
     await cdp("Emulation.setDeviceMetricsOverride", { width: 912, height: 720, deviceScaleFactor: 1, mobile: false });
    const welcomeGrid = JSON.parse(await evaluate("JSON.stringify([...document.querySelectorAll('.suggestion')].map(item => ({left:item.getBoundingClientRect().left,top:item.getBoundingClientRect().top,width:item.getBoundingClientRect().width})))"));
    assert.equal(welcomeGrid.length, 3);
    assert.ok(welcomeGrid[0].top === welcomeGrid[1].top && welcomeGrid[2].top > welcomeGrid[1].top, "compact desktop welcome cards use a balanced two-column layout");
    await cdp("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.querySelector('#sidebar-menu-trigger').click()");
    await waitFor("!document.querySelector('#sidebar-menu').hidden", "left-bottom menu expands");
      assert.match(await evaluate("document.querySelector('#sidebar-menu').innerText"), /模型设置[\s\S]*设置[\s\S]*外观/);
     await evaluate("document.querySelector('#theme-toggle').click()");
    assert.equal(await evaluate("document.documentElement.dataset.theme"), "dark");
    assert.equal(await evaluate("localStorage.getItem('math-machine.theme')"), "dark");
    await evaluate("document.querySelector('#theme-toggle').click(); document.querySelector('#open-app-settings').click()");
    await waitFor("document.querySelector('#app-settings-dialog').open", "separate application settings page");
    await evaluate("document.querySelector('#settings-theme-toggle').click()");
    assert.equal(await evaluate("document.documentElement.dataset.theme"), "dark");
    await evaluate("document.querySelector('#settings-theme-toggle').click(); document.querySelector('#close-app-settings').click(); document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
    await waitFor("document.querySelector('#settings-dialog').open", "model settings dialog");
   const desktopLayout = await evaluate("JSON.stringify({viewport:[innerWidth,innerHeight],page:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],chat:document.querySelector('#chat-view').getBoundingClientRect().toJSON(),composer:document.querySelector('.composer-area').getBoundingClientRect().toJSON(),research:document.querySelector('.research-sidebar').getBoundingClientRect().toJSON(),emptyPlan:{hidden:document.querySelector('#plan-summary').hidden,display:getComputedStyle(document.querySelector('#plan-summary')).display,height:document.querySelector('#plan-summary').getBoundingClientRect().height},close:document.querySelector('#close-settings').getBoundingClientRect().toJSON(),heading:document.querySelector('.dialog-heading').getBoundingClientRect().toJSON()})");
  const desktop = JSON.parse(desktopLayout);
  assert.ok(desktop.page[1] <= desktop.viewport[1], "desktop workspace must not add a page-level vertical scrollbar");
  assert.equal(desktop.emptyPlan.display, "none", "hidden empty plan card must not reserve space");
  assert.ok(desktop.close.left > desktop.heading.left + desktop.heading.width / 2, "dialog close button stays aligned to the heading's right edge");
  assert.ok(desktop.close.top < desktop.heading.bottom, "dialog close button stays in the heading row");
     await evaluate("document.querySelector('#add-provider-open').click()");
      assert.equal(await evaluate("document.querySelector('#provider-models') === null && !document.querySelector('#provider-form textarea')"), true, "provider creation never asks for a multiline model catalog");
      await evaluate("document.querySelector('#provider-preset').value = 'ollama'; document.querySelector('#provider-preset').dispatchEvent(new Event('change'))");
      assert.equal(await evaluate("document.querySelector('#provider-no-key').checked && document.querySelector('#provider-api-key').disabled"), true, "local quick-connect fills no-key mode without contacting a model");
      await evaluate("document.querySelector('#provider-preset').value = 'google'; document.querySelector('#provider-preset').dispatchEvent(new Event('change'))");
      assert.equal(await evaluate("document.querySelector('#provider-api').value === 'google-generative-ai' && document.querySelector('#provider-no-key').disabled && !document.querySelector('#provider-api-key').disabled"), true, "quick-connect chooses the matching protocol and credential mode");
      await evaluate(`document.querySelector('#provider-preset').value = 'custom'; document.querySelector('#provider-preset').dispatchEvent(new Event('change')); document.querySelector('#provider-name').value = 'Browser Fixture'; document.querySelector('#provider-base-url').value = ${JSON.stringify(modelListUrl)}; document.querySelector('#provider-api-key').value = 'browser-fixture-secret'; document.querySelector('#provider-form').requestSubmit()`);
      await waitFor("document.querySelector('#provider-list .provider-nav-item') && !!document.querySelector('.provider-add-model input')", "provider connection is saved before models are configured");
      assert.equal(await evaluate("(() => { const input = document.querySelector('.provider-add-model input'), rect = input.getBoundingClientRect(), pane = document.querySelector('#provider-detail').getBoundingClientRect(); return document.activeElement === input && rect.top >= pane.top && rect.bottom <= pane.bottom; })()"), true, "saving a provider brings the individual model input into view");
      assert.equal(await evaluate("document.querySelector('#active-model').disabled"), true, "saving a connection does not invent or automatically select a model");
      assert.equal(modelListRequests, 0); assert.equal(mainRequests, 0);
      await addModel("fixture-model");
      await evaluate("document.querySelector('.provider-add-model input').value = 'fixture-model'; document.querySelector('.provider-add-model').requestSubmit()");
      await waitFor("!document.querySelector('#settings-error').hidden && document.querySelector('#settings-error').textContent.includes('该模型已添加')", "duplicate model error stays within settings");
      assert.equal(await evaluate("document.querySelectorAll('.provider-model-row').length === 1 && document.querySelector('#chat-error').hidden"), true);
      await evaluate("document.querySelector('.provider-add-model input').value = 'bad,model'; document.querySelector('.provider-add-model').requestSubmit()");
      assert.match(await evaluate("document.querySelector('#settings-error').textContent"), /一个有效的模型 ID/);
      await evaluate("document.querySelector('.model-catalog .provider-section-heading button').click()");
      await waitFor("!document.querySelector('.model-discovery').hidden && document.querySelectorAll('.model-discovery-choice').length === 100", "bounded model-list preview");
      await pageDown('.model-discovery-list');
      assert.equal(await evaluate("document.querySelectorAll('.provider-model-row').length"), 1, "fetching the model list does not silently add it");
      await evaluate("(() => { const filter = document.querySelector('.model-discovery > input'); filter.value = 'fixture-model'; filter.dispatchEvent(new Event('input')); document.querySelector('[aria-label=\"选择模型 fixture-model-old\"]').click(); })()");
      assert.equal(await evaluate("document.querySelector('[aria-label=\"选择模型 fixture-model\"]').disabled"), true, "existing models cannot be selected twice");
      assert.match(await evaluate("document.querySelector('.model-selection-count').textContent"), /已选 1 个/);
      await capture("desktop-model-preview");
      await evaluate("document.querySelector('.model-discovery-actions .secondary-button').click()");
      assert.equal(await evaluate("document.querySelector('.model-discovery').hidden && document.querySelectorAll('.provider-model-row').length === 1"), true, "cancel discards preview selections without saving");
      await evaluate("document.querySelector('.model-catalog .provider-section-heading button').click()");
      await waitFor("!document.querySelector('.model-discovery').hidden && !!document.querySelector('.model-discovery-choice')", "model preview reopens");
      await evaluate("(() => { const filter = document.querySelector('.model-discovery > input'); filter.value = 'fixture-model-old'; filter.dispatchEvent(new Event('input')); document.querySelector('.model-discovery-choice input').click(); filter.value = 'discovery-104'; filter.dispatchEvent(new Event('input')); })()");
      assert.match(await evaluate("document.querySelector('.model-selection-count').textContent"), /已选 1 个/, "search does not discard checked choices");
      await evaluate("document.querySelector('.model-discovery-actions .primary-button').click()");
      await waitFor("document.querySelectorAll('.provider-model-row').length === 2 && document.querySelector('.model-discovery').hidden", "only selected models are added");
      assert.equal(modelListRequests, 2); assert.equal(mainRequests, 0);
    const initialChoice = await evaluate("document.querySelector('#active-model').value");
    assert.match(await evaluate("document.querySelector('#provider-list').innerText"), /2 个模型/);
    await evaluate("document.querySelector('#close-settings').click()");
     await waitFor("!document.querySelector('#settings-dialog').open", "provider manager closes");
     await checkComposerFocus("desktop-light", { checkSend: true });
     await evaluate("document.querySelector('#theme-toggle').click()");
     await checkComposerFocus("desktop-dark", { checkSend: true });
     await evaluate("document.querySelector('#theme-toggle').click()");
     await cdp("Emulation.setEmulatedMedia", { features: [{ name: "forced-colors", value: "active" }] });
     await checkComposerFocus("forced-colors", { checkSend: true });
     await cdp("Emulation.setEmulatedMedia", { features: [] });
      assert.equal(mainRequests, 0, "focus navigation never submits or requests a model");
      const suggestionSafety = await checkSuggestionDrafts({ evaluate, capture });
      assert.equal(mainRequests, 0, "selecting a suggestion drafts the question without starting potentially charged inference");
  await evaluate("document.querySelector('#message-input').value = '请创建一个研究计划并等待我审核'; document.querySelector('#chat-form').requestSubmit()");
  await waitFor("Array.from(document.querySelectorAll('#plan-summary .plan-item button')).some(button => button.textContent === '批准计划并开始')", "draft plan with explicit approval control");
  assert.match(await evaluate("document.querySelector('#plan-summary').innerText"), /明确假设/);
   await waitFor("document.querySelector('#stop-generation').hidden", "initial draft response finishes");
   await checkInitialReply({ evaluate, waitFor, capture });
   assert.equal(await evaluate("document.querySelector('#messages .assistant .agent-activity').open"), false, "tool traces stay collapsed by default");
   await evaluate("document.querySelector('#messages .assistant .agent-activity-summary').click()");
    assert.match(await evaluate("document.querySelector('#messages .assistant .agent-activity').innerText"), /创建研究计划[\s\S]*调用完成/);
    assert.doesNotMatch(await evaluate("document.querySelector('#messages .assistant .agent-activity').innerText"), /工具完成不等于数学结论已获证明/);
   await capture("desktop-agent-activity");
  const eventsBeforeEmptySummary = store.verify().events;
  await evaluate("document.querySelector('.plan-results-open').click()");
  await waitFor("document.querySelector('#research-detail-body').innerText.includes('尚无任务结果')", "empty summary is partial and read-only");
  assert.match(await evaluate("document.querySelector('#research-detail-body').innerText"), /尚未完成[\s\S]*definitions/);
  assert.equal(store.verify().events, eventsBeforeEmptySummary);
  await evaluate("document.querySelector('#close-research-detail').click()");
  await evaluate("document.querySelector('#plan-summary details summary').click(); const goal = document.querySelector('[aria-label=\"研究计划目标\"]'); goal.value += '（浏览器审核修改）'; document.querySelector('#plan-summary details button').click()");
   await waitFor("document.querySelector('#plan-summary .plan-item p')?.textContent.includes('版本 2 · 待审批')", "versioned plan edit");
   assert.match(await evaluate("document.querySelector('#plan-summary').innerText"), /浏览器审核修改/);
   assert.equal(await evaluate("[...document.querySelectorAll('.plan-editor-form textarea')].some(item => /JSON/.test(item.getAttribute('aria-label')))"), false, "plan editor does not require raw JSON");
   await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#theme-toggle').click(); document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('.plan-editor').open = true");
   assert.equal(await evaluate("getComputedStyle(document.querySelector('.plan-editor-form textarea')).backgroundColor === 'rgb(255, 255, 255)'"), false, "dark-theme plan editor does not keep a white background");
   await capture("dark-plan-editor");
   await evaluate("document.querySelector('.plan-editor').open = false; document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#theme-toggle').click(); document.querySelector('#sidebar-menu-trigger').click()");
   assert.equal(await evaluate("document.querySelector('#message-input').value"), "", "accepted sends clear their own draft");
   assert.equal(await evaluate("sessionStorage.getItem('math-machine.draft.new')"), null, "draft migration does not resurrect an already sent new-chat draft");
   await evaluate("document.querySelector('#message-input').value = '暂不发送的补充问题'; document.querySelector('#message-input').dispatchEvent(new Event('input', { bubbles: true }))");
    const approvalSafety = await checkApprovalBoundary({ evaluate, waitFor, capture });
    assert.equal(mainRequests, 2, "failed or lost approval acknowledgement does not dispatch a model request");
    assert.equal(store.getPlan(createdPlanId).status, "approved", "an approval whose response was lost is shown from the saved server state");
    await evaluate("Array.from(document.querySelectorAll('#plan-summary button')).find(button => button.textContent === '开始已批准计划').click()");
   await waitFor("document.querySelector('.plan-task-states [data-status=running]')", "actual running task state");
   assert.equal(await evaluate("document.querySelector('#message-input').disabled"), false, "next-turn drafting remains available during generation");
   assert.equal(await evaluate("document.querySelector('#new-chat').disabled && document.querySelector('#active-model').disabled"), true, "generation cannot accidentally be moved to another session or model");
   assert.match(await evaluate("document.querySelector('.plan-progress-label').textContent"), /0 \/ 1/);
   await waitFor("document.querySelector('#plan-summary').innerText.includes('已完成')", "approved delegated research to complete");
    await waitFor("document.querySelector('#messages').innerText.includes('已完成获批子任务')", "assistant summary after delegation");
    await waitFor("document.querySelector('#stop-generation').hidden && document.querySelector('.plan-task-states [data-status=succeeded]')", "saved final progress");
    assert.match(await evaluate("document.querySelector('.plan-progress-label').textContent"), /1 \/ 1/);
    assert.equal(await evaluate("document.querySelector('#message-input').value"), "暂不发送的补充问题", "approval sends must not erase unrelated user drafts");
    await evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.fixtureCopiedAnswer = text; } } }); [...document.querySelectorAll('.copy-message')].at(-1).click()");
    await waitFor("window.fixtureCopiedAnswer?.includes('已完成获批子任务')", "answer copy through an isolated clipboard fixture");
     await capture("desktop-research");
     const firstSessionId = await evaluate("sessionStorage.getItem('math-machine.chat-session')");
     const eventsBeforeInspection = store.verify().events;
     await evaluate("document.querySelector('.task-open').click()");
      await waitFor("document.querySelector('#research-detail-body').innerText.includes('浏览器 fixture 子任务 1')", "persisted task conclusion and source");
       assert.match(await evaluate("document.querySelector('#research-detail-body').innerText"), /当前修订[\s\S]*计算结果为 2/);
      assert.equal(await evaluate("document.querySelector('#research-detail-body pre').tabIndex === 0 && !!document.querySelector('#research-detail-body pre').getAttribute('aria-label')"), true, "read-only records remain keyboard accessible without a scrollbar");
     await evaluate("document.querySelector('#research-detail-body .detail-source-button').click()");
     await waitFor("document.querySelector('#research-detail-title').textContent === '工具证据详情' && document.querySelector('#research-detail-body').innerText.includes('输入摘要')", "persisted evidence details");
     assert.match(await evaluate("document.querySelector('#research-detail-body').innerText"), /math_calculate[\s\S]*计算证据[\s\S]*计算输出/);
     assert.match(await evaluate("document.querySelector('#research-detail-body').textContent"), /workerVersion/);
     await capture("desktop-evidence-detail");
     await evaluate("document.querySelector('#research-detail-back').click()");
     await waitFor("document.querySelector('#research-detail-title').textContent === '研究任务详情' && document.querySelector('#research-detail-body').innerText.includes('浏览器 fixture 子任务 1')", "back navigation restores the previous research record");
     await evaluate("document.querySelector('#close-research-detail').click(); document.querySelector('.plan-results-open').click()");
     await waitFor("document.querySelector('#research-detail-body .detail-finding')", "current revision summary previews");
     assert.equal(store.verify().events, eventsBeforeInspection, "task, evidence, back navigation and summary reads never modify the audit chain");
     await capture("desktop-results-summary");
     await evaluate("[...document.querySelectorAll('#research-detail-body button')].find(item => item.textContent === '保存结果为研究草稿').click()");
     await waitFor("document.querySelector('.document-editor-form textarea')?.value.includes('浏览器 fixture 子任务 1')", "summary saved as a source-linked research document");
     const researchDocument = store.listDocuments(store.getSession(firstSessionId).workspaceId).find(item => item.title.endsWith('研究摘要'));
     assert.ok(researchDocument);
     assert.equal(store.getDocumentVersion(researchDocument.id).evidenceIds.length, 1);
     await evaluate(`document.querySelector('.document-editor-form input').value = '浏览器研究成果'; document.querySelector('.document-editor-form input').dispatchEvent(new Event('input')); document.querySelector('.document-editor-form textarea').value = ${JSON.stringify("## 未保存的研究修订\n\n<img src=x onerror=window.fixtureUnsafeMarkup=true>\n修订仍不是证明。")}; document.querySelector('.document-editor-form textarea').dispatchEvent(new Event('input')); document.querySelector('#close-research-detail').click(); document.querySelector('.document-open').click()`);
     await waitFor("document.querySelector('.document-editor-form textarea')?.value.includes('未保存的研究修订')", "document editor restores a closed unsaved draft");
     await cdp("Page.reload");
      await waitFor("document.readyState === 'complete' && !!document.querySelector('.document-open')", "document records survive reload");
      assert.equal(await evaluate("[...document.querySelectorAll('#messages .assistant .agent-activity')].filter(item => !item.hidden).length"), 2, "per-answer tool traces survive a page reload");
       assert.equal(await evaluate("document.querySelectorAll('.agent-activity-row[data-status=running]').length"), 0, "completed history never displays running tools");
        assert.equal(await evaluate("document.querySelector('.assistant .message-content h2')?.textContent === '解方程' && document.querySelector('.assistant')?.querySelectorAll('.katex').length === 5"), true, "saved raw Markdown and TeX are rendered again after reload");
     await evaluate("document.querySelector('.document-open').click()");
     await waitFor("document.querySelector('.document-editor-form textarea')?.value.includes('未保存的研究修订')", "document draft survives reload in this tab");
     assert.equal(await evaluate("window.fixtureUnsafeMarkup === true || !!document.querySelector('#research-detail-dialog img')"), false, "research markup is displayed as text, not executable HTML");
     await evaluate("document.querySelector('.document-editor-form').requestSubmit()");
     await waitFor("document.querySelector('.document-editor-form') && document.querySelector('#research-detail-body').innerText.includes('2 / 2')", "whole-body edit creates a new unverified document version");
     assert.equal(store.getDocumentVersion(researchDocument.id, 2).verificationState, "unverified");
     await evaluate("(() => { const picker = document.querySelector('[aria-label=\"文档正文版本\"]'); picker.value = '1'; picker.dispatchEvent(new Event('change')); })()");
     await waitFor("!document.querySelector('.document-editor-form') && document.querySelector('#research-detail-body').innerText.includes('历史正文，只读')", "historical document bodies are read-only");
     assert.match(await evaluate("document.querySelector('#research-detail-body').innerText"), /浏览器 fixture 子任务 1/);
     await evaluate("(() => { const picker = document.querySelector('[aria-label=\"文档正文版本\"]'); picker.value = '2'; picker.dispatchEvent(new Event('change')); })()");
     await waitFor("!!document.querySelector('.document-editor-form')", "return to current document version");
     await evaluate("document.querySelector('.document-editor-form textarea').value = '不能覆盖其他版本的标签页草稿'; document.querySelector('.document-editor-form textarea').dispatchEvent(new Event('input'))");
     assert.equal(await evaluate(`(async () => { const response = await fetch('/api/chat/sessions/${firstSessionId}/documents/${researchDocument.id}', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ expectedVersion: 2, title: '浏览器研究成果', body: '另一个编辑者保存的版本三' }) }); return response.status; })()`), 200);
     await evaluate("document.querySelector('.document-editor-form').requestSubmit()");
     await waitFor("!document.querySelector('#research-detail-error').hidden && document.querySelector('#research-detail-error').textContent.includes('版本已变化')", "concurrent document revision is rejected rather than overwritten");
     assert.equal(store.getDocument(researchDocument.id).version, 3);
     await evaluate("document.querySelector('#close-research-detail').click(); document.querySelector('.document-open').click()");
     await waitFor("document.querySelector('.document-editor-form [type=submit]')?.disabled && document.querySelector('#research-detail-body').innerText.includes('草稿基于旧版本')", "stale local document draft remains visible but cannot overwrite a newer version");
     assert.equal(await evaluate("document.querySelector('.document-editor-form textarea').value"), "不能覆盖其他版本的标签页草稿");
     await evaluate("[...document.querySelectorAll('.document-editor-form button')].find(item => item.textContent === '放弃未保存修改').click()");
     await waitFor("document.querySelector('.document-editor-form textarea')?.value === '另一个编辑者保存的版本三'", "explicit discard restores the current saved document");
     await capture("desktop-document-editor");
     await evaluate("document.querySelector('#close-research-detail').click()");
    await evaluate("document.querySelector('#save-document').click()");
       await waitFor("document.querySelectorAll('#document-list .document-item').length === 2", "saved conversation and source-linked research draft");
       const savedConversation = store.listDocuments(store.getSession(firstSessionId).workspaceId).find(item => item.title === "数学研究对话草稿");
       assert.ok(store.getDocumentVersion(savedConversation.id).body.includes(replyFixture), "saved conversation retains original Markdown and TeX, not rendered toolbars or MathML");
    const secondSessionStatus = await evaluate("(async () => { const [providerId, model] = document.querySelector('#active-model').value.split('|'); const response = await fetch('/api/chat/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ providerId, model }) }); return response.status; })()");
     assert.equal(secondSessionStatus, 201, "browser fixture can create a second empty conversation without sending a model request");
    await evaluate("document.querySelector('#refresh-sessions').click()");
    await waitFor("document.querySelectorAll('#session-list .session-item').length === 2", "conversation history refresh");
    assert.match(await evaluate("document.querySelector('#session-list .session-item.selected strong').textContent"), /创建一个研究计划/);
    await evaluate("(() => { const search = document.querySelector('#session-search'); search.value = '研究计划'; search.dispatchEvent(new Event('input', { bubbles: true })); })()");
    assert.equal(await evaluate("document.querySelectorAll('#session-list .session-item').length"), 1, "conversation search matches the user's recent prompt");
    assert.match(await evaluate("document.querySelector('#session-list .session-item strong').textContent"), /创建一个研究计划/);
    await evaluate("(() => { const search = document.querySelector('#session-search'); search.value = '完全不存在的内容'; search.dispatchEvent(new Event('input', { bubbles: true })); })()");
    assert.match(await evaluate("document.querySelector('#session-list').innerText"), /没有找到匹配的对话/);
    await evaluate("(() => { const search = document.querySelector('#session-search'); search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); })()");
     assert.equal(await evaluate("document.querySelectorAll('#session-list .session-item').length"), 2, "clearing conversation search restores history");
     await evaluate("[...document.querySelectorAll('#session-list .session-item')].find(item => !item.classList.contains('selected')).click()");
     await waitFor(`sessionStorage.getItem('math-machine.chat-session') !== ${JSON.stringify(firstSessionId)} && document.querySelector('#message-input').value === '' && document.querySelector('#plan-summary').hidden`, "switching sessions resets research state without mixing drafts");
     const secondSessionId = await evaluate("sessionStorage.getItem('math-machine.chat-session')");
     await evaluate("document.querySelector('#message-input').value = '另一个会话的草稿'; document.querySelector('#message-input').dispatchEvent(new Event('input', { bubbles: true })); [...document.querySelectorAll('#session-list .session-item')].find(item => item.querySelector('strong').textContent.includes('创建一个研究计划')).click()");
     await waitFor(`sessionStorage.getItem('math-machine.chat-session') === ${JSON.stringify(firstSessionId)} && document.querySelector('#message-input').value === '暂不发送的补充问题' && !!document.querySelector('#document-list .document-item')`, "returning to history restores the matching draft and documents");
     await evaluate(`(() => { const original = window.fetch; window.fetch = async (input, options) => { const response = await original(input, options); if (String(input) === '/api/chat/sessions/${secondSessionId}') { window.fixtureHistoryHeld = true; return new Promise(resolve => { window.releaseFixtureHistory = () => { window.fetch = original; resolve(response); }; }); } return response; }; [...document.querySelectorAll('#session-list .session-item')].find(item => !item.classList.contains('selected')).click(); })()`);
     await waitFor("window.fixtureHistoryHeld === true", "delayed history fixture");
     await evaluate("document.querySelector('#session-list .session-item.selected').click()");
     await waitFor("!document.querySelector('#active-model').disabled", "latest history selection finishes first");
     await evaluate("window.releaseFixtureHistory()");
     await delay(200);
     assert.equal(await evaluate("sessionStorage.getItem('math-machine.chat-session')"), firstSessionId, "a stale history response cannot replace the newest selection");
      assert.equal(await evaluate(`sessionStorage.getItem('math-machine.draft.${secondSessionId}')`), "另一个会话的草稿");
      const eventsBeforeHistorySafety = store.verify().events;
      const historySafety = await checkHistoryTransitions({ evaluate, waitFor, cdp, capture, firstSessionId, secondSessionId });
      assert.equal(store.verify().events, eventsBeforeHistorySafety, "history recovery and suggestion drafting never change saved conversations or research approval");
      await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
     await waitFor("document.querySelectorAll('#provider-list .provider-nav-item').length === 1", "provider manager after research session setup");
      await evaluate(`(() => { const original = window.fetch; window.fixtureCatalogWrites = 0; window.fetch = async (input, options) => { const response = await original(input, options); if (String(input).startsWith('/api/chat/providers/') && options?.method === 'PATCH') { window.fixtureCatalogWrites++; return new Promise(resolve => { window.releaseCatalogWrite = () => { window.fetch = original; resolve(response); }; }); } return response; }; const row = [...document.querySelectorAll('#provider-detail .provider-model-row')].find(item => item.querySelector('strong')?.textContent === 'fixture-model'); row.querySelector('.provider-model-delete').click(); })()`);
      await waitFor("typeof window.releaseCatalogWrite === 'function'", "held model catalog save");
      assert.equal(await evaluate("[...document.querySelectorAll('.model-catalog button, .model-catalog input')].every(item => item.disabled)"), true, "all catalog edits wait for the outstanding save");
      await evaluate("document.querySelectorAll('.provider-model-delete')[1].click(); window.releaseCatalogWrite()");
      assert.equal(await evaluate("window.fixtureCatalogWrites"), 1, "rapid repeated edits cannot overwrite one another with stale catalogs");
      await waitFor("document.querySelector('.model-catalog .provider-section-heading h4')?.textContent === '模型 · 1'", "saving a catalog that removes its previous default model");
    assert.equal(await evaluate("document.querySelector('#active-model').value"), initialChoice, "provider edits must not silently change the active session model");
    assert.match(await evaluate("document.querySelector('#provider-detail').innerText"), /默认/);
      await evaluate("document.querySelector('#add-provider-open').click()");
       await evaluate(`document.querySelector('#provider-name').value = 'Browser Fixture 2'; document.querySelector('#provider-base-url').value = 'http://127.0.0.1:1234/v1'; document.querySelector('#provider-api-key').value = 'browser-fixture-secret-2'; document.querySelector('#provider-first-model').value = 'fixture-model-c'; document.querySelector('#provider-form').requestSubmit()`);
       await waitFor("!document.querySelector('#settings-dialog').open && document.querySelector('#active-model').value.split('|')[1] === 'fixture-model-c'", "saving a connection with a model immediately selects it");
       assert.equal(mainRequests, 4, "saving and using a model does not send a chat completion");
       await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
       await waitFor("document.querySelectorAll('#provider-list .provider-nav-item').length === 2 && document.querySelector('#provider-detail h3')?.textContent === 'Browser Fixture 2'", "newly saved provider opens its own details");
       assert.equal(await evaluate("document.querySelector('#provider-detail .provider-model-row strong').textContent"), "fixture-model-c");
       await addModel("fixture-model-d");
       await evaluate("[...document.querySelectorAll('#provider-detail .provider-model-row')].find(item => item.querySelector('strong')?.textContent === 'fixture-model-d').querySelector('.model-use').click()");
       await waitFor("!document.querySelector('#settings-dialog').open && document.querySelector('#sidebar-status').textContent.includes('fixture-model-d')", "using a model from the catalog switches the conversation");
    assert.match(await evaluate("document.querySelector('#messages').innerText"), /已完成获批子任务/);
    const secondChoice = await evaluate("document.querySelector('#active-model').value");
      await evaluate("document.querySelector('#close-settings').click()");
     await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#theme-toggle').click()");
     await cdp("Page.reload");
     await waitFor("document.readyState === 'complete' && document.documentElement.dataset.theme === 'dark' && document.querySelector('#message-input')?.value === '暂不发送的补充问题' && !!document.querySelector('.plan-item')", "theme, session, draft and research state survive reload");
     assert.equal(await evaluate("getComputedStyle(document.querySelector('.plan-item')).backgroundColor === 'rgb(255, 255, 255)'"), false, "reloaded dark-theme progress cards stay readable");
     await capture("dark-research");
      await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#theme-toggle').click(); document.querySelector('#sidebar-menu-trigger').click()");
      await evaluate("(() => { const original = window.fetch; window.fixtureStopRequests = 0; window.restoreStopFixture = () => { window.fetch = original; }; window.fetch = async (input, options) => { if (String(input).endsWith('/messages') && options?.method === 'POST') return new Response(new ReadableStream({ start(controller) { window.fixtureStopStream = controller; controller.enqueue(new TextEncoder().encode('event: tool\\ndata: ' + JSON.stringify({ type: 'tool', name: 'math_calculate', callId: 'ui-stopped-call', status: 'running', kind: 'calculation' }) + '\\n\\nevent: token\\ndata: ' + JSON.stringify({ text: '停止前收到的片段' }) + '\\n\\n')); } }), { headers: { 'content-type': 'text/event-stream' } }); if (String(input).endsWith('/stop') && options?.method === 'POST') { window.fixtureStopRequests++; if (window.fixtureStopRequests === 1) return new Response(JSON.stringify({ error: { message: 'fixture stop unavailable' } }), { status: 503 }); return new Promise(resolve => { window.confirmStopFixture = () => resolve(new Response(JSON.stringify({ stopped: true }), { headers: { 'content-type': 'application/json' } })); }); } return original(input, options); }; document.querySelector('#message-input').value = '离线停止交互检查'; document.querySelector('#chat-form').requestSubmit(); })()");
      await waitFor("document.querySelector('#messages .assistant:last-child .message-content')?.textContent === '停止前收到的片段'", "stop fixture streams an incomplete tool and partial text");
      await evaluate("document.querySelector('#message-input').value = '暂不发送的补充问题'; document.querySelector('#message-input').dispatchEvent(new Event('input')); document.querySelector('#stop-generation').click()");
      await waitFor("!document.querySelector('#chat-error').hidden && !document.querySelector('#stop-generation').disabled", "unconfirmed stop exposes a retryable error");
      assert.match(await evaluate("document.querySelector('#chat-error').textContent"), /停止请求未确认/);
      assert.equal(await evaluate("document.querySelector('#send-message').hidden"), true, "a failed stop must not pretend the generation finished");
      await evaluate("document.querySelector('#stop-generation').click(); document.querySelector('#stop-generation').click()");
      await waitFor("typeof window.confirmStopFixture === 'function'", "second stop request waits for acknowledgement");
      assert.equal(await evaluate("window.fixtureStopRequests"), 2, "the pending stop button prevents duplicate requests");
      assert.equal(await evaluate("document.querySelector('#stop-generation').disabled && document.querySelector('#stop-generation').textContent === '正在停止…'"), true);
      await evaluate("window.confirmStopFixture(); window.fixtureStopStream.enqueue(new TextEncoder().encode('event: done\\ndata: ' + JSON.stringify({ stopped: true }) + '\\n\\n')); window.fixtureStopStream.close()");
      await waitFor("document.querySelector('#stop-generation').hidden && document.querySelector('#messages .assistant:last-child .agent-activity-row[data-status=interrupted]')", "stopped tools are interrupted rather than completed");
      await waitFor("document.querySelector('#chat-error').hidden", "successful stop acknowledgement clears only the prior stop error");
      assert.match(await evaluate("document.querySelector('#messages .assistant:last-child .message-incomplete').textContent"), /已停止/);
      assert.equal(await evaluate("document.querySelector('#messages .assistant:last-child .message-content').textContent"), "停止前收到的片段", "stop labels never modify the copyable answer text");
      assert.equal(await evaluate("document.querySelector('#message-input').value"), "暂不发送的补充问题");
      await capture('desktop-stopped-agent');
      await evaluate("window.restoreStopFixture()");
      await evaluate("(() => { const original = window.fetch; window.fixtureMessageRequests = 0; window.restoreFixtureFetch = () => { window.fetch = original; }; window.fetch = async (input, options) => { if (String(input).endsWith('/messages') && options?.method === 'POST') { window.fixtureMessageRequests++; return new Response(new ReadableStream({ start(controller) { window.fixtureStreamController = controller; controller.enqueue(new TextEncoder().encode('event: token\\ndata: ' + JSON.stringify({text: '离线生成片段\\n'.repeat(100)}) + '\\n\\n')); } }), { headers: { 'content-type': 'text/event-stream' } }); } return original(input, options); }; document.querySelector('#message-input').value = '离线断流测试'; document.querySelector('#chat-form').requestSubmit(); })()");
     await waitFor("document.querySelector('#messages .assistant:last-child .message-content')?.textContent.includes('离线生成片段')", "partial stream fixture");
     await evaluate("document.querySelector('#chat-view').scrollTop = 0; document.querySelector('#chat-view').dispatchEvent(new Event('scroll')); document.querySelector('#message-input').value = '生成期间写好的下一条草稿'; document.querySelector('#message-input').dispatchEvent(new Event('input', { bubbles: true })); window.fixtureStreamController.enqueue(new TextEncoder().encode('event: token\\ndata: ' + JSON.stringify({text: '末尾追加内容'}) + '\\n\\n'))");
     await waitFor("document.querySelector('#messages .assistant:last-child .message-content')?.textContent.includes('末尾追加内容')", "stream continues while user reads history");
     assert.equal(await evaluate("document.querySelector('#chat-view').scrollTop"), 0, "streaming does not drag the user away from older content");
     assert.equal(await evaluate("document.querySelector('#jump-latest').hidden"), false);
     await evaluate("window.fixtureStreamController.close()");
     await waitFor("!!document.querySelector('.message-incomplete') && !document.querySelector('#send-message').hidden", "unexpected stream end is explicitly incomplete");
     assert.equal(await evaluate("document.querySelector('#message-input').value"), "生成期间写好的下一条草稿", "stream failure does not overwrite the next draft");
     assert.match(await evaluate("document.querySelector('#messages .assistant:last-child .message-content').textContent"), /离线生成片段[\s\S]*末尾追加内容/);
     assert.equal(await evaluate("window.fixtureMessageRequests"), 1, "stream failure never silently retries a potentially charged request");
     await evaluate("window.restoreFixtureFetch(); document.querySelector('#jump-latest').click()");
     assert.equal(await evaluate("document.querySelector('#jump-latest').hidden"), true);
     await waitFor("!document.querySelector('#settings-dialog').open", "provider manager closes after switching");
      await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
      await waitFor("document.querySelectorAll('#provider-list .provider-nav-item').length === 2", "reopened provider manager");
     assert.equal(await evaluate("document.querySelector('#active-model').value"), secondChoice, "reopening settings must preserve the current session model");
      await evaluate("document.querySelector('#close-settings').click()");
     const composerBeforeScroll = await evaluate("document.querySelector('.composer-area').getBoundingClientRect().bottom");
     await pageDown('#chat-view');
     assert.equal(await evaluate("document.activeElement.matches('#chat-view') && getComputedStyle(document.activeElement).outlineStyle !== 'none'"), true, "keyboard scrolling has a visible focus indicator");
     await evaluate("document.querySelector('#chat-view').scrollTop = 0; document.querySelector('.research-sidebar').scrollTop = 0");
     await wheelScroll('#chat-view');
     assert.equal(await evaluate("document.querySelector('.research-sidebar').scrollTop"), 0, "chat wheel scrolling does not move the research pane");
     await pageDown('.research-sidebar');
     await evaluate("document.querySelector('.research-sidebar').scrollTop = 0");
     await wheelScroll('.research-sidebar');
     assert.equal(await evaluate("document.querySelector('.composer-area').getBoundingClientRect().bottom"), composerBeforeScroll, "scrolling either pane keeps the composer anchored to the viewport bottom");
     const scrollingStyles = await evaluate("['#chat-view', '.research-sidebar', '#session-list', '#message-input', '#settings-dialog', '#provider-list', '#provider-detail', '#research-detail-dialog'].map(selector => { const element = document.querySelector(selector); return { selector, scrollbarWidth: getComputedStyle(element).scrollbarWidth, webkitDisplay: getComputedStyle(element, '::-webkit-scrollbar').display }; })");
     assert.ok(scrollingStyles.every(item => item.scrollbarWidth === 'none' && item.webkitDisplay === 'none'), "all workspace and dialog scrollbars are hidden rather than disabling overflow");
     await evaluate("window.fixtureComposerDraft = document.querySelector('#message-input').value; document.querySelector('#message-input').value = '滚动输入草稿\\n'.repeat(60); document.querySelector('#message-input').dispatchEvent(new Event('input')); document.querySelector('#message-input').scrollTop = 0");
     await wheelScroll('#message-input');
     await evaluate("document.querySelector('#message-input').value = window.fixtureComposerDraft; document.querySelector('#message-input').dispatchEvent(new Event('input')); document.querySelector('#jump-latest').click(); document.activeElement?.blur()");
     await capture('desktop-hidden-scrollbars');
     await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
     await waitFor("document.querySelector('#settings-dialog').open && !!document.querySelector('#provider-detail input')", "model management scrolling controls");
      const providerDetailScrollable = await evaluate("(() => { const element = document.querySelector('#provider-detail'); return element.scrollHeight > element.clientHeight + 5; })()");
      if (providerDetailScrollable) {
        await pageDown('#provider-detail');
        await evaluate("document.querySelector('#provider-detail').scrollTop = 0");
        await wheelScroll('#provider-detail', { edge: true });
      }
      await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 600, deviceScaleFactor: 1, mobile: false });
      await evaluate("document.querySelector('#add-provider-open').click(); document.querySelector('#settings-dialog').scrollTop = 0");
      const settingsDialogScrollable = await evaluate("(() => { const element = document.querySelector('#settings-dialog'); return element.scrollHeight > element.clientHeight + 5; })()");
      if (settingsDialogScrollable) await wheelScroll('#settings-dialog', { edge: true });
     const stickyClose = await evaluate("(() => { const dialog = document.querySelector('#settings-dialog').getBoundingClientRect(), close = document.querySelector('#close-settings').getBoundingClientRect(); return close.top >= dialog.top && close.bottom < dialog.bottom && !!document.elementFromPoint(close.left + close.width / 2, close.top + close.height / 2)?.closest('#close-settings'); })()");
     assert.equal(stickyClose, true, "the settings close button stays visible and clickable while its dialog scrolls");
     await capture('scrolled-model-settings');
     await evaluate("document.querySelector('#cancel-add-provider').click(); document.querySelector('#close-settings').click()");
     await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
     await evaluate("document.querySelector('.task-open').click()");
     await waitFor("!!document.querySelector('#research-detail-body pre')", "scrollable research result text");
     await evaluate("document.querySelector('#research-detail-body pre').textContent += '\\n离线滚动验收内容'.repeat(100); document.querySelector('#research-detail-body pre').scrollIntoView({ block: 'center' })");
     await pageDown('#research-detail-body pre');
     await evaluate("document.querySelector('#research-detail-body pre').scrollTop = 0");
     await wheelScroll('#research-detail-body pre');
     await evaluate("document.querySelector('#close-research-detail').click()");
    const visible = await evaluate("document.body.innerText");
   assert.doesNotMatch(visible, /browser-fixture-secret/);
   assert.doesNotMatch(visible, /browser-fixture-secret-2/);
     assert.equal(childNumber, 1);
     assert.equal(childRequests, 2, "one child performs an actual local calculation and then returns its fixture conclusion");
     assert.equal(mainRequests, 4, "reload, copying, drafts and history changes dispatch no extra model requests");
     const replySafetyAndStreaming = await checkReplySafetyAndStreaming({ evaluate });
   await cdp("Emulation.setDeviceMetricsOverride", { width: 912, height: 720, deviceScaleFactor: 1, mobile: false });
   const compactLayout = JSON.parse(await evaluate("JSON.stringify({viewport:[innerWidth,innerHeight],page:[document.documentElement.scrollWidth,document.documentElement.scrollHeight],chat:document.querySelector('#chat-view').getBoundingClientRect().toJSON(),composer:document.querySelector('.composer-area').getBoundingClientRect().toJSON(),research:document.querySelector('.research-sidebar').getBoundingClientRect().toJSON()})"));
   assert.ok(compactLayout.page[1] <= compactLayout.viewport[1], "compact desktop must not become a long stacked page");
    assert.ok(compactLayout.research.top < compactLayout.composer.top && compactLayout.research.left >= compactLayout.chat.right - 1, "research pane remains beside chat at compact desktop widths");
    await capture("compact-desktop");
   await cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
   await waitFor("document.documentElement.scrollWidth <= innerWidth && document.querySelector('.research-sidebar').getBoundingClientRect().top >= document.querySelector('.composer-area').getBoundingClientRect().top", "stacked mobile layout without horizontal overflow");
    await capture("mobile");
     await evaluate("window.scrollTo(0, 0)");
     await cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
     await cdp('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 200, y: 700 }] });
     for (let step = 1; step <= 12; step++) {
       await cdp('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 200, y: 700 - step * 30 }] });
       await delay(16);
     }
     await delay(200);
     await cdp('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
     try { await waitFor('document.scrollingElement.scrollTop > 20', 'native mobile touch scrolling with hidden page scrollbar'); }
     catch (error) { console.error(await evaluate("JSON.stringify({scrollY,active:document.activeElement?.tagName,panes:['html','body','#chat-view','.main-panel'].map(selector=>{const el=document.querySelector(selector);return {selector,top:el.scrollTop,height:el.clientHeight,content:el.scrollHeight,overflow:getComputedStyle(el).overflowY,overscroll:getComputedStyle(el).overscrollBehaviorY};})})")); throw error; }
     assert.equal(await evaluate("getComputedStyle(document.documentElement).scrollbarWidth === 'none' && getComputedStyle(document.documentElement, '::-webkit-scrollbar').display === 'none'"), true);
     await delay(200);
     await evaluate("window.scrollTo(0, 0); (() => { const list = document.querySelector('#session-list'), source = list.querySelector('.session-item'); for (let index = 0; index < 5; index++) { const clone = source.cloneNode(true); clone.dataset.scrollFixture = 'true'; list.append(clone); } list.scrollLeft = 0; list.scrollIntoView({ block: 'center' }); })()");
     await wheelScroll('#session-list', { horizontal: true });
     await evaluate("document.querySelector('#session-list .session-item:last-child').focus(); document.querySelectorAll('[data-scroll-fixture]').forEach(item => item.remove()); document.querySelector('#session-list').scrollLeft = 0");
    await evaluate("document.querySelector('.composer-area').scrollIntoView({ block: 'center' })");
     await capture("mobile-composer");
     await checkComposerFocus("mobile-light", { touch: true });
     await evaluate("document.querySelector('#theme-toggle').click()");
      await checkComposerFocus("mobile-dark", { touch: true });
      const mobileReply = await checkMobileReply({ evaluate, capture, wheelScroll, cdp, waitFor });
     await evaluate("document.documentElement.dataset.theme = 'dark'; document.querySelector('.document-open').click()");
     await waitFor("!!document.querySelector('.document-editor-form textarea')", "mobile document editor opens");
     assert.equal(await evaluate("getComputedStyle(document.querySelector('.document-editor-form textarea')).backgroundColor === 'rgb(255, 255, 255)'"), false, "dark document editor remains readable");
     assert.equal(await evaluate("document.querySelector('#research-detail-dialog').scrollWidth <= document.querySelector('#research-detail-dialog').clientWidth && document.querySelector('#research-detail-dialog').getBoundingClientRect().right <= innerWidth"), true, "mobile research details do not overflow the viewport");
      await capture("mobile-dark-document");
      await evaluate("window.fixtureDocumentBody = document.querySelector('.document-editor-form textarea').value; document.querySelector('.document-editor-form textarea').value = '离线长正文滚动检查\\n'.repeat(100); document.querySelector('.document-editor-form textarea').scrollIntoView({ block: 'center' }); document.querySelector('.document-editor-form textarea').scrollTop = 0");
      await wheelScroll('.document-editor-form textarea');
      assert.equal(await evaluate("getComputedStyle(document.querySelector('.document-editor-form textarea')).scrollbarWidth === 'none' && getComputedStyle(document.querySelector('#research-detail-dialog')).scrollbarWidth === 'none'"), true, "mobile document and dialog scrollbars stay hidden");
      await evaluate("document.querySelector('.document-editor-form textarea').value = window.fixtureDocumentBody");
      await evaluate("document.querySelector('#close-research-detail').click()");
      const boundedActivity = await evaluate("(async () => { const { createAgentActivity } = await import('/agent-activity.js'); const root = document.createElement('div'), content = document.createElement('div'); root.hidden = true; root.append(content); document.body.append(root); let evidence; const activity = createAgentActivity(content, { onEvidence: id => { evidence = id; } }); for (let index = 0; index < 66; index++) activity.update({ name: '<img src=x onerror=alert(1)>', callId: 'bounded-' + index, status: 'running' }); activity.update({ name: 'math_calculate', callId: 'bounded-0', status: 'done', evidenceId: 'evidence-ui-fixture', verificationState: 'computed' }); activity.finish('stopped'); root.querySelector('.record-link-button').click(); const result = { rows: root.querySelectorAll('li').length, done: root.querySelectorAll('[data-status=done]').length, interrupted: root.querySelectorAll('[data-status=interrupted]').length, inert: !root.querySelector('img'), bounded: root.querySelector('.activity-note').textContent.includes('前 64 项'), evidence, collapsed: !root.querySelector('details').open }; root.remove(); return result; })()");
      assert.deepEqual(boundedActivity, { rows: 64, done: 1, interrupted: 63, inert: true, bounded: true, evidence: 'evidence-ui-fixture', collapsed: true }, "activity matches calls by ID, bounds large traces and never renders tool text as markup");
      await evaluate("document.querySelector('#sidebar-menu-trigger').click(); document.querySelector('#open-settings').click()");
      await waitFor("document.querySelector('#settings-dialog').open && document.querySelectorAll('#provider-list button').length === 2", "mobile provider settings opens");
      assert.equal(await evaluate("[...document.querySelectorAll('#provider-list button strong')].every(item => { const rect = item.getBoundingClientRect(), tile = item.closest('button').getBoundingClientRect(); return rect.height >= 10 && rect.top >= tile.top && rect.bottom <= tile.bottom; })"), true, "mobile provider names remain visible even when protocol labels are long");
      await evaluate("document.querySelector('#provider-list button').click(); document.querySelector('.model-catalog .provider-section-heading button').click()");
      await waitFor("!document.querySelector('.model-discovery').hidden && !!document.querySelector('.model-discovery-choice')", "mobile dark model preview opens");
      assert.equal(await evaluate("document.querySelector('#settings-dialog').scrollWidth <= document.querySelector('#settings-dialog').clientWidth && getComputedStyle(document.querySelector('.model-discovery input')).backgroundColor !== 'rgb(255, 255, 255)'"), true, "mobile model preview fits and follows the dark theme");
      await pageDown('.model-discovery-list');
      await capture('mobile-dark-model-preview');
      await evaluate("document.querySelector('.model-discovery-actions .secondary-button').click(); document.querySelector('#close-settings').click()");
       assert.deepEqual(browserErrors, [], "browser interactions must not raise uncaught JavaScript exceptions");
       const externalPageRequests = pageRequests.filter(url => /^https?:/.test(url) && new URL(url).origin !== new URL(baseUrl).origin);
       assert.deepEqual(externalPageRequests, [], "rendering never fetches external fonts, images or model-supplied URLs");
      const report = { status: "passed", checkedAt: new Date().toISOString(), sourceTreeSha256: sourceVersion().sha256, browser: browserBinary, browserErrors, liveRequests: 0, mainFixtureRequests: mainRequests, childFixtureRequests: childRequests, childFixtureAgents: childNumber, artifactDirectory, scrollingStyles, checks: ["legacy JSON console and script removed from homepage", "unconfigured draft and reload", "IME composition does not submit", "empty model picker guidance", "compact desktop welcome cards", "conversation history search", "stable first-question titles", "desktop viewport fit", "compact-desktop side-by-side research pane", "left-bottom settings menu", "persistent light/dark theme", "dark plan editor contrast", "provider list/detail management", "dialog close alignment", "mobile stacked layout", "multi-provider model setup", "default-model removal", "active model remains stable across provider edits", "session-scoped draft restoration", "stale navigation response ignored", "form-based versioned plan edit", "explicit user approval", "actual running and completed task progress", "drafting during generation", "isolated answer-copy fixture", "document save", "partial stream retained after disconnect", "next draft preserved on failure", "no implicit paid retry", "scroll position retained while reading", "jump to latest", "credential not rendered", "empty summary stays partial and read-only", "task conclusions and evidence provenance", "actual local worker result inspection", "back navigation between research records", "summary saved as a source-linked draft", "document draft restoration and reload", "research markup is inert text", "whole-body document revision", "historical bodies are read-only", "concurrent document version conflict", "stale draft cannot overwrite a new version", "explicit document draft discard", "mobile dark document editor", "workspace and dialog scrollbars hidden", "native wheel scrolling in independent panes", "PageDown and visible keyboard focus", "composer stays fixed during pane scrolling", "long composer still scrolls", "provider details retain keyboard and wheel scrolling", "sticky settings close button while scrolling", "read-only results retain keyboard scrolling", "mobile page retains touch scrolling", "mobile history retains horizontal scrolling", "mobile long document retains scrolling"] };
     report.composerFocusChecks = composerFocusChecks;
      report.checks.push("local slash-command menu supports ArrowUp/ArrowDown and Enter without model requests", "working-directory browser opens with writes disabled");
     report.checks.push("single rounded composer focus with no inner outline", "composer focus supports mouse Tab and mobile touch", "send button retains its keyboard focus indicator", "composer focus remains visible in dark and forced colors");
      report.modelListFixtureRequests = modelListRequests;
      report.conversationSafety = { unconfiguredSuggestions: unconfiguredSuggestionSafety, suggestions: suggestionSafety, approval: approvalSafety, history: historySafety };
      for (const [section, checks] of Object.entries(report.conversationSafety)) for (const name of Object.keys(checks)) report.checks.push(`conversation ${section}: ${name}`);
     report.replySafetyAndStreaming = replySafetyAndStreaming; report.mobileReply = mobileReply; report.externalPageRequests = externalPageRequests.length;
     report.checks.push("native horizontal wheel scrolling in mobile reply tables", "native horizontal keyboard scrolling in code blocks");
     report.checks.push("Markdown headings lists tables and code blocks", "inline and display math with accessible MathML", "copy original Markdown and TeX without toolbar labels", "copy code block content only", "raw reply re-rendered after reload", "saved conversation preserves raw Markdown and TeX", "streamed incomplete formula preserves delimiters", "streamed formula completes after split chunks", "stream updates preserve code scroll and keyboard focus", "stream updates preserve native text selection", "pending rendering resumes after selection is released", "stream rendering batches updates and skips unchanged content", "raw HTML and unsafe URL/TeX commands remain inert", "remote images are click-to-open only", "TeX macro expansion bounded and definitions isolated", "long formulas and reply node count fall back without truncation", "mobile rich reply scrolls locally and follows dark theme", "all rendering resources are local with zero external page requests");
     report.checks.push("mobile provider names remain visible with long protocol labels");
     report.checks.push("provider presets select protocol and credential mode", "no multiline model configuration", "new provider opens its individual model input", "duplicate and invalid model errors stay in settings", "read-only bounded model-list preview", "preview selection survives search and cancel does not save", "only selected discovered models are added", "model catalog writes are serialized", "collapsed per-answer tool activity", "tool activity survives reload without fake running states", "unconfirmed stop remains running and retryable", "pending stop blocks duplicate requests", "stopped tools are interrupted and partial text remains copyable", "bounded inert activity matched by call ID", "mobile dark model preview fits and retains keyboard scrolling");
    if (artifactDirectory) writeFileSync(join(artifactDirectory, "browser-acceptance.json"), JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify(report));
} finally {
  for (const call of pending.values()) { clearTimeout(call.timer); call.reject(new Error("Browser acceptance ended")); }
  socket?.close();
  if (chromium && chromium.exitCode === null) { chromium.kill("SIGTERM"); await new Promise(resolve => chromium.once("exit", resolve)); }
  await server.close(); await new Promise(resolve => modelListServer.close(resolve)); store.close(); rmSync(root, { recursive: true, force: true });
}
