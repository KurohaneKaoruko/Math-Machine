const labels = {
  math_calculate: "精确计算", literature_search: "检索文献", literature_fetch: "读取文献", lean_check: "Lean 形式化校验",
  workspace_list: "浏览项目文件", workspace_read: "读取项目文件", workspace_write: "修改项目文件", workspace_validate: "语法检查",
  research_workspace_status: "读取研究状态", research_task_read: "复查任务", research_evidence_read: "核对证据",
  research_plan_create: "创建研究计划", research_plan_status: "读取计划", research_plan_edit: "更新计划", research_plan_cancel: "取消计划",
  research_delegate: "执行研究子任务", research_summary: "汇总研究结果", research_document_create: "创建文档",
  research_document_read: "读取文档", research_document_append: "追加文档", research_document_revise: "修订文档", research_document_export: "导出文档",
};
const node = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });

export function createAgentActivity(content, { onEvidence, running = true, events = [], incomplete = false, truncated = false } = {}) {
  const details = node("details", "agent-activity"), summary = node("summary", "agent-activity-summary"), list = node("ol", "agent-activity-list"), note = node("small", "activity-note");
  list.tabIndex = 0; list.classList.add("scroll-region"); list.setAttribute("aria-label", "工具执行记录");
  details.append(summary, list, note); content.before(details);
  const entries = new Map(); let serial = 0, active = running, stopped = incomplete;
  function render() {
    const items = [...entries.values()], pending = items.filter(item => item.status === "running"), failed = items.filter(item => item.status === "error" || item.verificationState === "unavailable");
    summary.textContent = active ? pending.length ? `正在${labels[pending.at(-1).name] ?? "调用工具"}…` : items.length ? "正在整理回答…" : "正在处理…" : `${stopped ? "运行未完成" : "工具调用记录"} · ${items.length} 项${failed.length ? ` · ${failed.length} 项失败或不可用` : ""}`;
    details.dataset.running = String(active); details.hidden = !active && !items.length;
    list.hidden = !items.length;
    list.replaceChildren();
    for (const item of items) {
      const row = node("li", "agent-activity-row"); row.dataset.status = item.status;
      const status = item.status === "running" ? "执行中" : item.status === "interrupted" ? "已中断" : item.status === "error" ? "失败" : item.verificationState === "unavailable" ? "不可用" : "调用完成";
      row.append(node("span", "activity-tool", labels[item.name] ?? "工具调用"), node("span", "activity-state", status));
      if (typeof item.evidenceId === "string" && /^evidence-[A-Za-z0-9-]{1,100}$/.test(item.evidenceId) && onEvidence) {
        const link = node("button", "record-link-button", "查看证据"); link.type = "button"; link.onclick = () => onEvidence(item.evidenceId); row.append(link);
      }
      list.append(row);
    }
    note.textContent = truncated ? "仅显示前 64 项调用" : ""; note.hidden = !truncated;
  }
  function update(event) {
    if (!event || typeof event.name !== "string") return;
    let key = event.callId;
    if (!key) key = [...entries].reverse().find(([, item]) => item.name === event.name && item.status === "running")?.[0] ?? `activity-${++serial}`;
    if (!entries.has(key) && entries.size >= 64) { truncated = true; render(); return; }
    entries.set(key, { ...event }); render();
  }
  function finish(state = "completed") {
    active = false; stopped = state !== "completed";
    for (const item of entries.values()) if (item.status === "running") item.status = "interrupted";
    render();
  }
  for (const event of events.slice(0, 128)) update(event);
  if (!running) finish(incomplete ? "incomplete" : "completed"); else render();
  return { update, finish };
}
