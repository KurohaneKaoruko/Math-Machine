const problemExample = { original: "在实数域求 x²−1=0 的全部解。", variables: { x: { kind: "real" } }, quantifiers: [], assumptions: [], degeneracies: [], ambiguities: [], goal: { kind: "all", statement: "求全部实根", obligations: [] }, operation: "equation", expression: { kind: "operation", op: "add", args: [{ kind: "operation", op: "power", args: [{ kind: "symbol", name: "x" }, { kind: "integer", value: "2" }] }, { kind: "integer", value: "-1" }] } };
const $ = id => document.getElementById(id);
$("problem").value = JSON.stringify(problemExample, null, 2);
let selected = null, eventSource = null, historyCursor = null;

async function api(path, options) {
  const response = await fetch(path, options), value = await response.json();
  if (!response.ok) throw new Error(value.error?.message ?? "请求失败");
  return value;
}
function button(label, handler) { const value = document.createElement("button"); value.textContent = label; value.onclick = handler; return value; }
function pre(value) { const valueNode = document.createElement("pre"); valueNode.textContent = JSON.stringify(value, null, 2); return valueNode; }

async function showDetail(run) {
  const data = run.snapshot && run.configuration ? run : await api(`/api/runs/${run.runId}`);
  selected = data.runId; historyCursor = null; $("detail-panel").hidden = false; renderDetail(data); connectEvents();
}

function renderDetail(run) {
  const snapshot = run.snapshot, target = $("detail"); target.replaceChildren();
  const title = document.createElement("h3"); title.textContent = `${run.runId} · ${snapshot.lifecycle} · ${snapshot.mathematicalOutcome}`; target.append(title);
  const provider = run.configuration?.provider?.mode ?? "unknown";
  const meta = document.createElement("p"); meta.textContent = `schema ${snapshot.schemaVersion} · stateVersion ${snapshot.stateVersion} · 来源 ${provider === "mock" ? "Mock（离线）" : provider}`; target.append(meta);
  const controls = document.createElement("div");
  controls.append(button("暂停", () => control("pause")), button("取消", () => control("cancel")), button("显式恢复", () => control("resume")), button("报告", () => loadReport()), button("审计", () => loadAudit()), button("历史", () => loadHistory()));
  target.append(controls);
  const grant = document.createElement("textarea"); grant.id = "resource-grant"; grant.placeholder = "ResourceGrant JSON（必须扩展累计授权）"; grant.value = ""; grant.setAttribute("aria-label", "ResourceGrant JSON"); target.append(grant, button("提交 ResourceGrant 并继续", () => submitGrant(grant.value)));
  const progress = document.createElement("section"); progress.innerHTML = "<h4>运行进度与累计消耗</h4>"; progress.append(pre({
    epochNumber: snapshot.epochNumber,
    currentEpochId: snapshot.currentEpochId,
    selectionOrdinal: snapshot.selectionOrdinal,
    usage: snapshot.usage,
    activeTimeMs: snapshot.clock?.activeMs,
    historyCount: snapshot.history?.count,
  })); target.append(progress);
  const routes = document.createElement("section"); routes.innerHTML = "<h4>当前路线</h4>"; routes.append(pre((snapshot.routes ?? []).map(route => ({ id: route.id, status: route.status, branchId: route.branchId, taskIds: route.taskIds })))); target.append(routes);
  const obligations = document.createElement("section"); obligations.innerHTML = `<h4>剩余义务</h4>`; const list = document.createElement("ul"); for (const item of snapshot.remainingObligations ?? []) { const li = document.createElement("li"); li.textContent = item; list.append(li); } if (!list.children.length) { const li = document.createElement("li"); li.textContent = "当前摘要没有列出剩余义务"; list.append(li); } obligations.append(list); target.append(obligations);
  const blockers = document.createElement("section"); blockers.innerHTML = "<h4>阻塞与验证边界</h4>"; blockers.append(pre({ blockers: snapshot.blockers, suspensionReason: snapshot.suspensionReason, terminationReason: snapshot.terminationReason, coverageTruncated: snapshot.coverageTruncated, validityPending: snapshot.validityPending, exportStatus: snapshot.exportStatus ?? null })); target.append(blockers);
  const output = document.createElement("div"); output.id = "detail-output"; target.append(output);
}

function connectEvents() {
  if (!selected || eventSource) return;
  eventSource = new EventSource(`/api/runs/${selected}/events`);
  eventSource.addEventListener("commit", () => { void refresh(); });
  eventSource.addEventListener("snapshot", event => { try { const value = JSON.parse(event.data); if (value.snapshot && selected) void api(`/api/runs/${selected}`).then(renderDetail); } catch {} });
  eventSource.onerror = () => { eventSource?.close(); eventSource = null; };
}
function stopEvents() { eventSource?.close(); eventSource = null; }

async function control(action) {
  try {
    if (action === "resume") await api(`/api/runs/${selected}/resume`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    else await api(`/api/runs/${selected}/control`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action }) });
    await refresh();
  } catch (error) { alert(error.message); }
}
async function submitGrant(value) {
  try { await api(`/api/runs/${selected}/resource-grant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ resourceGrant: JSON.parse(value) }) }); await refresh(); }
  catch (error) { alert(error.message); }
}
async function loadHistory(cursor = null) {
  try { const value = await api(`/api/runs/${selected}/history?limit=20${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`), output = $("detail-output"); output.replaceChildren(document.createElement("h4"), pre({ records: value.records, stateVersion: value.stateVersion, nextCursor: value.nextCursor })); output.firstChild.textContent = "历史分页（有界）"; historyCursor = value.nextCursor; if (historyCursor) output.append(button("下一页", () => loadHistory(historyCursor))); }
  catch (error) { alert(error.message); }
}
async function loadReport() { try { const value = await api(`/api/runs/${selected}/report`); $("detail-output").replaceChildren(pre({ exportStatus: value.exportStatus, report: value.report })); } catch (error) { alert(error.message); } }
async function loadAudit() { try { $("detail-output").replaceChildren(pre(await api(`/api/runs/${selected}/audit`))); } catch (error) { alert(error.message); } }

async function refresh() {
  try {
    const value = await api("/api/runs"), container = $("runs"); container.replaceChildren();
    for (const run of value.runs) { const item = document.createElement("div"); item.className = "run"; item.append(button(`${run.runId} · ${run.snapshot.lifecycle} · ${run.snapshot.mathematicalOutcome}`, () => showDetail(run))); container.append(item); }
    if (selected) { try { renderDetail(await api(`/api/runs/${selected}`)); } catch { selected = null; stopEvents(); } }
  } catch (error) { $("runs").textContent = error.message; }
}

$("refresh").onclick = refresh;
$("create-form").onsubmit = async event => { event.preventDefault(); const status = $("create-status"); status.textContent = "正在创建…"; try { const problem = JSON.parse($("problem").value), config = JSON.parse($("config").value), run = await api("/api/runs", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ problem, config }) }); status.textContent = `已创建 ${run.runId}`; await refresh(); await showDetail(run); } catch (error) { status.textContent = error.message; status.className = "error"; } };
refresh();
