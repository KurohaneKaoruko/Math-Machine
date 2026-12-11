const node = (tag, className = "", text = "") => Object.assign(document.createElement(tag), { className, textContent: text });
const button = (text, className = "secondary-button") => Object.assign(node("button", className, text), { type: "button" });
const validModel = value => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(value);

export function renderProviderModels(provider, { request, onSaved, onError, clearError, isSelected = () => false, canUse = true, onUse = async () => {} }) {
  const catalog = node("section", "provider-detail-section model-catalog");
  catalog.dataset.providerId = provider.id;
  let saving = false;
  const heading = node("div", "provider-section-heading"), discover = button("获取模型列表");
  discover.disabled = provider.requiresKey && !provider.hasApiKey;
  heading.append(node("h4", "", `模型 · ${provider.models.length}`), discover); catalog.append(heading);
  const search = Object.assign(node("input", "model-search"), { type: "search", placeholder: "搜索已添加模型" });
  search.setAttribute("aria-label", "搜索已添加模型"); search.hidden = provider.models.length < 6;
  const list = node("div", "provider-model-list");
  async function save(models, defaultModel, control) {
    if (saving || !catalog.isConnected) return false;
    saving = true; clearError();
    const states = [...catalog.querySelectorAll("button, input")].map(element => [element, element.disabled]);
    for (const [element] of states) element.disabled = true;
    catalog.setAttribute("aria-busy", "true");
    try {
      await request(`/api/chat/providers/${provider.id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ models, defaultModel }) });
      await onSaved(provider.id); return true;
    } catch (cause) { onError(cause.message); return false; }
    finally { saving = false; catalog.removeAttribute("aria-busy"); for (const [element, disabled] of states) element.disabled = disabled; }
  }
  function renderList() {
    list.replaceChildren();
    const models = provider.models.filter(model => model.toLowerCase().includes(search.value.trim().toLowerCase()));
    if (!models.length) list.append(node("p", "provider-model-empty", provider.models.length ? "没有匹配的模型" : "输入模型 ID，或获取模型列表。"));
    for (const model of models) {
      const row = node("div", "provider-model-row"), actions = node("div", "provider-model-actions");
      const selected = isSelected(model); row.dataset.selected = String(selected);
      const use = button(selected ? "当前" : "使用", selected ? "quiet-button model-use selected" : "secondary-button model-use");
      use.dataset.useModel = "true"; use.dataset.selected = String(selected); use.dataset.unavailable = String(provider.requiresKey && !provider.hasApiKey); use.disabled = selected || !canUse;
      use.setAttribute("aria-label", `${selected ? "当前模型" : "使用模型"} ${model}`);
      use.onclick = async () => { if (saving || !catalog.isConnected) return; try { await onUse(model); } catch (cause) { onError(cause.message); } }; actions.append(use);
      if (provider.defaultModel === model) actions.append(node("span", "provider-default-badge", "默认"));
      else { const makeDefault = button("设为默认", "quiet-button"); makeDefault.onclick = () => void save(provider.models, model, makeDefault); actions.append(makeDefault); }
      const remove = button("移除", "quiet-button provider-model-delete"); remove.setAttribute("aria-label", `移除模型 ${model}`);
      remove.onclick = () => { const next = provider.models.filter(item => item !== model); void save(next, provider.defaultModel === model ? next[0] ?? null : provider.defaultModel, remove); };
      actions.append(remove); row.append(node("strong", "", model), actions); list.append(row);
    }
  }
  search.oninput = renderList; renderList();
  const add = node("form", "provider-add-model"), input = Object.assign(node("input"), { type: "text", placeholder: "输入模型 ID", maxLength: 128, required: true });
  input.setAttribute("aria-label", "手动添加模型 ID"); input.autocomplete = "off"; input.spellcheck = false;
  const submit = button("添加模型"); submit.type = "submit"; add.append(input, submit);
  add.onsubmit = async event => {
    event.preventDefault(); if (event.isComposing) return;
    const model = input.value.trim();
    if (!validModel(model)) { onError("请输入一个有效的模型 ID，不需要逗号或换行"); input.focus(); return; }
    if (provider.models.includes(model)) { onError("该模型已添加"); input.focus(); return; }
    if (await save([...provider.models, model], provider.defaultModel ?? model, submit)) {
      const current = document.querySelector(".model-catalog");
      if (current?.dataset.providerId === provider.id) current.querySelector('.provider-add-model input')?.focus();
    }
  };
  input.addEventListener("keydown", event => { if (event.key === "Enter" && (event.isComposing || event.keyCode === 229)) event.preventDefault(); });
  catalog.append(search, list, add);
  const results = node("section", "model-discovery"); results.hidden = true; results.setAttribute("aria-label", "可添加的模型"); catalog.append(results);
  discover.onclick = async () => {
    discover.disabled = true; discover.textContent = "正在获取…"; clearError();
    try {
      const response = await request(`/api/chat/providers/${provider.id}/discover`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ preview: true }) });
      if (!catalog.isConnected) return;
      results.replaceChildren(); results.hidden = false;
      const selected = new Set(), models = response.models ?? [];
      const filter = Object.assign(node("input"), { type: "search", placeholder: "搜索服务商返回的模型" }); filter.setAttribute("aria-label", "搜索可添加模型");
      const choices = node("div", "model-discovery-list"), footer = node("div", "model-discovery-actions"), count = node("span", "model-selection-count"), apply = button("添加所选模型", "primary-button"), cancel = button("取消");
      choices.tabIndex = 0; choices.classList.add("scroll-region"); choices.setAttribute("aria-label", "可添加模型列表");
      const update = () => { count.textContent = `已选 ${selected.size} 个`; apply.disabled = selected.size === 0; };
      const renderChoices = () => {
        choices.replaceChildren(); const filtered = models.filter(model => model.toLowerCase().includes(filter.value.trim().toLowerCase()));
        for (const model of filtered.slice(0, 100)) {
          const label = node("label", "model-discovery-choice"), checkbox = Object.assign(node("input"), { type: "checkbox", checked: selected.has(model), disabled: provider.models.includes(model) });
          checkbox.setAttribute("aria-label", `选择模型 ${model}`); checkbox.onchange = () => { if (checkbox.checked) selected.add(model); else selected.delete(model); update(); };
          label.append(checkbox, node("span", "", model)); if (checkbox.disabled) label.append(node("small", "", "已添加")); choices.append(label);
        }
        if (!filtered.length) choices.append(node("p", "provider-model-empty", "没有匹配的模型"));
        if (filtered.length > 100) choices.append(node("p", "provider-model-empty", `共 ${filtered.length} 个匹配，仅显示前 100 个，请搜索缩小范围。`));
      };
      filter.oninput = renderChoices;
      cancel.onclick = () => { results.hidden = true; results.replaceChildren(); discover.focus(); };
      apply.onclick = () => void save([...new Set([...provider.models, ...selected])], provider.defaultModel ?? [...selected][0], apply);
      footer.append(count, cancel, apply); results.append(node("h4", "", `可用模型 · ${models.length}`), filter, choices, footer); renderChoices(); update(); results.scrollIntoView({ block: "nearest" }); filter.focus({ preventScroll: true });
    } catch (cause) { onError(cause.message); }
    finally { discover.disabled = provider.requiresKey && !provider.hasApiKey; discover.textContent = "获取模型列表"; }
  };
  return catalog;
}
