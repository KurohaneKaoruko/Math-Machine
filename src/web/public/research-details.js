const $ = id => document.getElementById(id);
const verificationLabels = { unverified: "未验证", candidate: "候选结论", computed: "计算证据", formal: "形式化校验", stale: "需要重新验证", failed: "验证失败", unavailable: "不可用" };
const summaryLabels = { completed: "执行完成", partial: "尚未完成", cancelled: "已取消", budget_exhausted: "预算耗尽" };
const element = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
const button = (text, action, className = "secondary-button") => { const control = element("button", className, text); control.type = "button"; control.onclick = action; return control; };
const scrollText = (text, label) => { const content = element("pre", "detail-text scroll-region", text); content.tabIndex = 0; content.setAttribute("role", "region"); content.setAttribute("aria-label", label); return content; };
const textBlock = (title, text) => { const section = element("section", "detail-section"); section.append(element("h3", "", title), scrollText(text, title)); return section; };
const field = (label, input) => { const item = element("label", "detail-field", label); item.append(input); return item; };

export function createResearchDetails({ request, getSessionId, isSending, onDocumentsChanged, taskStates }) {
  const dialog = $("research-detail-dialog"), target = $("research-detail-body"), notice = $("research-detail-error");
  let sequence = 0, currentView = null, goingBack = false;
  const history = [], back = $("research-detail-back");
  const url = (session, resource) => `/api/chat/sessions/${session}/${resource}`;
  const fail = cause => { notice.textContent = cause.message || String(cause); notice.hidden = false; };
  const begin = (title, reopen) => {
    if (!dialog.open) history.length = 0;
    else if (currentView && !goingBack) history.push(currentView);
    goingBack = false; currentView = reopen; back.hidden = !history.length;
    const selected = getSessionId(), version = ++sequence;
    $("research-detail-title").textContent = title; notice.hidden = true;
    target.replaceChildren(element("p", "empty-state", "正在读取已保存内容…"));
    dialog.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    return { session: selected, alive: () => dialog.open && sequence === version && getSessionId() === selected };
  };
  const metadata = pairs => {
    const list = element("dl", "detail-metadata");
    for (const [label, value] of pairs) list.append(element("dt", "", label), element("dd", "", String(value ?? "—")));
    return list;
  };
  const copy = text => {
    const control = button("复制内容", async () => {
      try { await navigator.clipboard.writeText(text); control.textContent = "已复制"; }
      catch { fail(new Error("复制失败，请选择正文手动复制。")); }
    });
    return control;
  };
  const sourceLinks = (evidence = [], citations = [], emptyText = "没有关联的证据或文献；正文仍为未验证研究内容。") => {
    const section = element("section", "detail-section"); section.append(element("h3", "", "来源与验证"));
    for (const item of evidence) section.append(button(`${item.toolId || item.id} · ${verificationLabels[item.verificationState] || "查看记录"}`, () => openEvidence(item.id), "detail-source-button"));
    for (const item of citations) {
      const line = element("p", "detail-source", item.title);
      if (item.url && /^https?:\/\//i.test(item.url)) { const link = element("a", "", "打开来源"); link.href = item.url; link.target = "_blank"; link.rel = "noopener noreferrer"; line.append(" · ", link); }
      section.append(line);
    }
    if (!evidence.length && !citations.length) section.append(element("p", "empty-state", emptyText));
    return section;
  };
  async function openTask(id) {
    const state = begin("研究任务详情", () => openTask(id));
    try {
      const value = await request(url(state.session, `tasks/${encodeURIComponent(id)}`)); if (!state.alive()) return;
      const task = value.task;
      target.replaceChildren(metadata([["目标", task.goal], ["执行状态", taskStates[task.status] || task.status], ["任务来源", task.id], ["计划修订", `${task.planVersion}${task.currentRevision ? " · 当前修订" : " · 历史修订，不计入当前进度"}`], ["活动时间", `${task.activeTimeMs / 1000} 秒（运行中含预留）`]]));
      let output;
      try { if (!value.output.truncated) output = JSON.parse(value.output.text); } catch {}
      const conclusion = typeof output?.conclusion === "string" ? output.conclusion : null, failure = typeof output?.failure === "string" ? output.failure : null;
      target.append(textBlock(failure ? "失败原因" : "已保存结论", conclusion || failure || value.output.text));
      if (value.output.truncated) target.append(element("p", "detail-warning", `仅显示结果前 ${value.output.limitBytes} 字节；原结果 ${value.output.totalBytes} 字节，不能把片段当作完整结论。`));
      target.append(sourceLinks(task.evidenceIds.map(evidenceId => ({ id: evidenceId }))));
      target.append(copy(conclusion || failure || value.output.text));
    } catch (cause) { if (state.alive()) fail(cause); }
  }
  async function openEvidence(id) {
    const state = begin("工具证据详情", () => openEvidence(id));
    try {
      const value = await request(url(state.session, `evidence/${encodeURIComponent(id)}`)); if (!state.alive()) return;
      const item = value.evidence;
      target.replaceChildren(metadata([["工具", `${item.toolId} · ${item.toolVersion}`], ["验证状态", verificationLabels[item.verificationState] || item.verificationState], ["证据 ID", item.id], ["来源任务 / 会话", item.sourceTaskId], ["输入摘要", item.inputDigest], ["结果摘要", value.resultDigest]]));
      let result;
      try { if (!value.result.truncated) result = JSON.parse(value.result.text); } catch {}
      if (item.kind === "calculation" && typeof result?.result?.display === "string") target.append(textBlock("计算输出（不等于完整证明）", result.result.display));
      const raw = element("details", "detail-section"); raw.append(element("summary", "", value.result.truncated ? "原始工具记录（已截断）" : "原始工具记录"), scrollText(result ? JSON.stringify(result, null, 2) : value.result.text, "原始工具记录"));
      target.append(raw);
      if (value.result.truncated) target.append(element("p", "detail-warning", `原结果 ${value.result.totalBytes} 字节，仅显示前 ${value.result.limitBytes} 字节；验证状态只绑定记录中的输入与工具版本。`));
      target.append(sourceLinks([], value.citations, "没有附带文献引用；工具验证状态以本记录为准，不等于完整证明。"), copy(value.result.text));
      if (value.citationsTruncated) target.append(element("p", "detail-warning", "仅显示前 16 条引用；其余引用 ID 保留在证据记录中。"));
    } catch (cause) { if (state.alive()) fail(cause); }
  }
  async function openSummary(id) {
    const state = begin("研究结果与未完成项", () => openSummary(id));
    try {
      const value = await request(url(state.session, `plans/${encodeURIComponent(id)}/summary`)); if (!state.alive()) return;
      target.replaceChildren(metadata([["结果状态", summaryLabels[value.status] || value.status], ["计划修订", value.revision], ["已记录任务", value.totalFindings], ["未完成任务", value.incompleteTaskIds.length], ["尚未启动子问题", value.missingSubproblemIds.join("、") || "无"]]));
      target.append(element("p", "detail-warning", value.verificationBoundary));
      if (value.totalConflicts) {
        target.append(element("p", "detail-warning", `发现 ${value.totalConflicts} 组显式冲突。不能用模型多数意见替代验证；下方最多列出 16 组、每组 16 个来源。`));
        for (const conflict of value.conflicts) {
          const sources = element("details", "detail-section"); sources.append(element("summary", "", `冲突：${conflict.claim}${conflict.truncated ? "（预览已截断）" : ""}`));
          for (const finding of conflict.findings) sources.append(button(`复查 ${finding.sourceTaskId}`, () => openTask(finding.sourceTaskId), "detail-source-button"));
          target.append(sources);
        }
      }
      if (value.truncated) target.append(element("p", "detail-warning", `这是有界预览（${value.findings.length} / ${value.totalFindings} 项任务），部分正文或来源已截断，请打开任务详情核对。`));
      if (!value.findings.length) target.append(element("p", "empty-state", "尚无任务结果；读取汇总不会批准或启动研究。"));
      for (const finding of value.findings) {
        const card = element("article", "detail-finding");
        card.append(element("h3", "", `${taskStates[finding.status] || finding.status} · ${finding.goal}`), element("p", "detail-text", finding.conclusion || finding.failure || "尚无可见结论"), button("查看任务与证据", () => openTask(finding.sourceTaskId)));
        if (finding.truncated) card.append(element("p", "empty-state", "此任务的预览已截断，详情保留更多内容和来源。"));
        target.append(card);
      }
      if (value.omittedTaskIds.length) {
        const remaining = element("details", "detail-section"); remaining.append(element("summary", "", `查看其余 ${value.omittedTaskIds.length} 项任务（按 ID）`));
        for (const taskId of value.omittedTaskIds) remaining.append(button(taskId, () => openTask(taskId), "detail-source-button"));
        target.append(remaining);
      }
      if (value.findings.length) {
        const save = button("保存结果为研究草稿", async () => {
          if (isSending()) { fail(new Error("请等待当前生成结束后保存结果。")); return; }
          save.disabled = true;
          try { const result = await request(url(state.session, `plans/${encodeURIComponent(id)}/document`), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }); await onDocumentsChanged(); if (state.alive()) await openDocument(result.document.id); }
          catch (cause) { if (state.alive()) { fail(cause); save.disabled = false; } }
        });
        save.dataset.requiresIdle = "true"; save.disabled = isSending(); target.append(save);
      }
    } catch (cause) { if (state.alive()) fail(cause); }
  }
  async function openDocument(id, version) {
    const state = begin("研究文档", () => openDocument(id, version));
    try {
      const base = `documents/${encodeURIComponent(id)}`;
      const [view, history] = await Promise.all([request(url(state.session, `${base}${version ? `?version=${version}` : ""}`)), request(url(state.session, `${base}/versions`))]);
      if (!state.alive()) return;
      const historical = view.version.version !== view.latestVersion;
      target.replaceChildren(metadata([["标题", view.document.title], ["正文版本", `${view.version.version} / ${view.latestVersion}${historical ? " · 历史正文，只读" : " · 当前版本"}`], ["验证状态", verificationLabels[view.version.verificationState] || "未验证"]]));
      const picker = element("select"); picker.setAttribute("aria-label", "文档正文版本");
      for (const item of history.versions) { const choice = element("option", "", `版本 ${item.version}${item.version === view.latestVersion ? "（最新）" : ""} · ${item.author}`); choice.value = String(item.version); picker.append(choice); }
      if (!history.versions.some(item => item.version === view.version.version)) { const choice = element("option", "", `版本 ${view.version.version}（较早历史）`); choice.value = String(view.version.version); picker.append(choice); }
      picker.value = String(view.version.version); picker.onchange = () => void openDocument(id, Number(picker.value)); target.append(field("查看正文版本（切换不覆盖未保存草稿）", picker));
      if (history.truncated) target.append(element("p", "empty-state", `共 ${history.total} 个版本，选择器显示最近 64 个；历史正文仍保留。`));
      if (view.needsReverification) target.append(element("p", "detail-warning", "关联证据已过期或不可用；该文档需要重新验证。"));
      if (historical) target.append(textBlock("历史正文（标题为当前文档标题）", view.version.body), copy(view.version.body));
      else renderDocumentEditor(id, view, state);
      target.append(sourceLinks(view.evidence, view.citations));
    } catch (cause) { if (state.alive()) fail(cause); }
  }
  function renderDocumentEditor(id, view, state) {
    const key = `math-machine.document-draft.${id}`;
    let draft;
    try { const saved = JSON.parse(sessionStorage.getItem(key) || "null"); if (saved && Number.isSafeInteger(saved.baseVersion) && typeof saved.title === "string" && saved.title.length <= 4096 && typeof saved.body === "string" && saved.body.length <= 100_000) draft = saved; } catch {}
    const baseVersion = draft?.baseVersion ?? view.latestVersion, staleDraft = baseVersion !== view.latestVersion;
    const form = element("form", "document-editor-form"); let saving = false;
    const title = element("input"); title.value = draft?.title ?? view.document.title; title.maxLength = 4096; title.required = true; title.setAttribute("aria-label", "研究文档标题");
    const body = element("textarea"); body.value = draft?.body ?? view.version.body; body.maxLength = 100_000; body.rows = 16; body.required = true; body.setAttribute("aria-label", "研究文档正文");
    const status = element("p", "document-draft-status", draft ? `当前标签页有未保存修改（基于版本 ${baseVersion}）` : "修改保留在当前标签页，点击保存才创建新版本。"); status.setAttribute("role", "status");
    if (staleDraft) form.append(element("p", "detail-warning", `未保存草稿基于旧版本 ${baseVersion}，服务器已是版本 ${view.latestVersion}。为避免覆盖，不能直接保存；请先复制草稿，或明确放弃后重新编辑。`));
    const save = button("保存为新版本", null); save.type = "submit"; save.dataset.requiresIdle = staleDraft ? "blocked" : "true"; save.disabled = staleDraft || isSending();
    const discard = button("放弃未保存修改", () => { try { sessionStorage.removeItem(key); void openDocument(id); } catch { fail(new Error("无法移除标签页草稿，请检查浏览器存储设置。")); } }); discard.disabled = !draft;
    const draftValue = () => JSON.stringify({ baseVersion, title: title.value, body: body.value });
    const persist = () => {
      discard.disabled = false;
      try { sessionStorage.setItem(key, draftValue()); status.textContent = `草稿已保留在当前标签页 · 基于版本 ${baseVersion} · ${body.value.length} / 100000`; }
      catch { status.textContent = "无法保存标签页草稿，请先复制正文，不要关闭页面。"; }
    };
    title.oninput = persist; body.oninput = persist;
    form.append(field("标题", title), field("正文（Markdown 文本）", body), status, element("p", "empty-state", "整篇正文修订会取消旧分节的验证标记，保留证据与文献关联；新版本仍为未验证。"));
    const actions = element("div", "detail-actions");
    const copyBody = button("复制正文", async () => { try { await navigator.clipboard.writeText(body.value); status.textContent = "正文已复制"; } catch { fail(new Error("复制失败，请选择正文手动复制。")); } });
    actions.append(save, copyBody, discard); form.append(actions);
    const setBusy = disabled => { saving = disabled; title.disabled = body.disabled = discard.disabled = disabled; const picker = target.querySelector("select"); if (picker) picker.disabled = disabled; save.dataset.requiresIdle = disabled || staleDraft ? "blocked" : "true"; save.disabled = disabled || staleDraft || isSending(); };
    form.onsubmit = async event => {
      event.preventDefault(); if (!state.alive() || saving || staleDraft || isSending()) return;
      if (!title.value.trim() || !body.value.trim()) { fail(new Error("标题和正文不能为空。")); return; }
      persist(); const submittedDraft = draftValue(); setBusy(true); notice.hidden = true;
      try {
        await request(url(state.session, `documents/${encodeURIComponent(id)}`), { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ expectedVersion: baseVersion, title: title.value.trim(), body: body.value }) });
        try { if (sessionStorage.getItem(key) === submittedDraft) sessionStorage.removeItem(key); } catch {}
        await onDocumentsChanged(); if (state.alive()) await openDocument(id);
      } catch (cause) { if (state.alive()) { fail(new Error(`${cause.message}；未保存草稿仍保留在当前标签页，请勿覆盖其他版本。`)); setBusy(false); } }
    };
    target.append(form);
  }
  const close = () => { sequence++; history.length = 0; currentView = null; if (dialog.open) dialog.close(); };
  back.onclick = () => { const reopen = history.pop(); if (reopen) { goingBack = true; void reopen(); } };
  $("close-research-detail").onclick = close;
  dialog.addEventListener("close", () => { if (!dialog.open) close(); });
  return { openTask, openEvidence, openSummary, openDocument, close };
}
