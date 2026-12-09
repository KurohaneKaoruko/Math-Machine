import { Marked } from "./vendor/marked.js";
import katex from "./vendor/katex.js";

export const MAX_FORMATTED_CHARS = 100_000;
export const MAX_FORMULA_CHARS = 4000;
export const MAX_FORMULAS = 128;

function mathToken(source, block = false) {
  const pair = source.startsWith("\\[") ? ["\\[", "\\]", true] : source.startsWith("\\(") ? ["\\(", "\\)", false] : source.startsWith("$$") ? ["$$", "$$", true] : source.startsWith("$") ? ["$", "$", false] : null;
  if (!pair || block && !pair[2]) return;
  const [open, close, displayMode] = pair;
  let end = open.length;
  while ((end = source.indexOf(close, end)) >= 0) {
    // An escaped dollar is part of the formula, not its closing delimiter.
    let slashes = 0; for (let at = end - 1; at >= 0 && source[at] === "\\"; at--) slashes++;
    if (close[0] === "$" && slashes % 2) { end += close.length; continue; }
    const text = source.slice(open.length, end);
    if (!text.trim() || open === "$" && (/^\s|\s$|\n/.test(text) || /\d/.test(source[end + 1] ?? ""))) return;
    if (block && !/^(?:[ \t]*\n|[ \t]*$)/.test(source.slice(end + close.length))) return;
    return { type: "math", raw: source.slice(0, end + close.length), text, displayMode };
  }
  if (!block && open[0] === "\\") return { type: "math", raw: source, text: source.slice(open.length), displayMode, incomplete: true };
}

const markdown = new Marked({ gfm: true, breaks: true, extensions: [
  { name: "math", level: "block", start: source => source.search(/^(?:\$\$|\\\[)/m), tokenizer: source => mathToken(source, true) },
  { name: "math", level: "inline", start: source => source.search(/\$|\\[([]/), tokenizer: source => mathToken(source) },
] });

export function tokenizeMessage(text) { return markdown.lexer(text); }

const entities = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0", copy: "©", reg: "®", mdash: "—", ndash: "–", hellip: "…" };
function decodeText(text = "") {
  return text.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (raw, value) => {
    if (value[0] !== "#") return entities[value] ?? raw;
    const point = value[1].toLowerCase() === "x" ? parseInt(value.slice(2), 16) : Number(value.slice(1));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : "\ufffd";
  });
}

export function safeLinkHref(value) {
  if (typeof value !== "string" || /[\u0000-\u0020\u007f]/.test(value)) return null;
  try {
    const url = new URL(decodeText(value));
    return ["http:", "https:"].includes(url.protocol) && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

/** Only known Markdown tokens become DOM elements. Raw HTML remains text;
 * images become click-to-open links, never automatic network requests. */
export function formatMessage(document, text) {
  const plain = () => ({ content: document.createTextNode(text), plain: true });
  if (text.length > MAX_FORMATTED_CHARS) return plain();
  let nodes = 0, formulas = 0;
  const node = (tag, className = "", content) => {
    if (++nodes > 10_000) throw new Error("message node limit");
    const item = document.createElement(tag); item.className = className;
    if (content !== undefined) item.textContent = content;
    return item;
  };
  const link = (href, title) => {
    const safe = safeLinkHref(href), item = node(safe ? "a" : "span");
    if (safe) { item.href = safe; item.target = "_blank"; item.rel = "noopener noreferrer"; }
    if (title) item.title = title;
    return item;
  };
  const render = (tokens, depth = 0) => {
    if (depth > 32) throw new Error("message nesting limit");
    const fragment = document.createDocumentFragment();
    for (const token of tokens ?? []) {
      if (++nodes > 10_000) throw new Error("message node limit");
      let item;
      switch (token.type) {
        case "space": continue;
        case "heading": item = node(`h${Math.max(1, Math.min(6, token.depth))}`); item.append(render(token.tokens, depth + 1)); break;
        case "paragraph": item = node("p"); item.append(render(token.tokens, depth + 1)); break;
        case "text": if (token.tokens) { item = render(token.tokens, depth + 1); break; } item = document.createTextNode(decodeText(token.text)); break;
        case "escape": item = document.createTextNode(decodeText(token.text)); break;
        case "html": item = document.createTextNode(token.raw); break;
        case "strong": case "em": case "del": item = node(token.type); item.append(render(token.tokens, depth + 1)); break;
        case "codespan": item = node("code", "inline-code", token.text); break;
        case "br": case "hr": item = node(token.type); break;
        case "link": item = link(token.href, token.title); item.append(render(token.tokens, depth + 1)); break;
        case "image": item = link(token.href, token.title); item.textContent = `查看图片：${decodeText(token.text || "图片")}`; break;
        case "blockquote": item = node("blockquote"); item.append(render(token.tokens, depth + 1)); break;
        case "list": {
          item = node(token.ordered ? "ol" : "ul");
          if (token.ordered && Number.isSafeInteger(token.start)) item.start = token.start;
          for (const entry of token.items) {
            const li = node("li");
            if (entry.task) { const check = node("input"); check.type = "checkbox"; check.checked = entry.checked; check.disabled = true; check.setAttribute("aria-label", entry.checked ? "已完成事项" : "未完成事项"); li.append(check); }
            li.append(render(entry.tokens, depth + 1)); item.append(li);
          }
          break;
        }
        case "code": {
          item = node("div", "code-block");
          const header = node("div", "code-heading"), language = token.lang?.match(/^[A-Za-z0-9_+-]{1,32}/)?.[0] || "代码";
          const copy = node("button", "quiet-button copy-code", "复制代码"); copy.type = "button"; copy.setAttribute("aria-label", "复制代码");
          copy.onclick = async () => {
            try { await document.defaultView.navigator.clipboard.writeText(token.text); copy.textContent = "已复制"; }
            catch { copy.textContent = "复制失败，请选择文本"; }
            setTimeout(() => { if (copy.isConnected) copy.textContent = "复制代码"; }, 2000);
          };
          header.append(node("span", "", language), copy);
          const pre = node("pre", "scroll-region"); pre.tabIndex = 0; pre.setAttribute("aria-label", "代码块，可横向滚动"); pre.append(node("code", "", token.text));
          item.append(header, pre); break;
        }
        case "table": {
          item = node("div", "message-table scroll-region"); item.tabIndex = 0; item.setAttribute("role", "region"); item.setAttribute("aria-label", "表格，可横向滚动");
          const table = node("table"), head = node("thead"), body = node("tbody");
          const row = (cells, heading = false) => {
            const tr = node("tr");
            for (const cell of cells) { const td = node(heading ? "th" : "td"); if (heading) td.scope = "col"; if (["left", "center", "right"].includes(cell.align)) td.style.textAlign = cell.align; td.append(render(cell.tokens, depth + 1)); tr.append(td); }
            return tr;
          };
          head.append(row(token.header, true)); for (const cells of token.rows) body.append(row(cells)); table.append(head, body); item.append(table); break;
        }
        case "math": {
          item = node("span", token.displayMode ? "message-math math-display scroll-region" : "message-math");
          try {
            if (token.incomplete || ++formulas > MAX_FORMULAS || token.text.length > MAX_FORMULA_CHARS) throw new Error("formula limit");
            katex.render(token.text, item, { displayMode: token.displayMode, throwOnError: true, trust: false, strict: "ignore", maxExpand: 200, maxSize: 20, macros: {}, output: "htmlAndMathml" });
          } catch { item.replaceChildren(document.createTextNode(token.raw)); item.classList.add("math-fallback"); item.title = "公式无法排版，已保留原文"; }
          if (token.displayMode) { item.tabIndex = 0; item.setAttribute("role", "region"); item.setAttribute("aria-label", "公式，可横向滚动"); }
          break;
        }
        default: item = document.createTextNode(token.raw ?? token.text ?? "");
      }
      fragment.append(item);
    }
    return fragment;
  };
  try { return { content: render(tokenizeMessage(text)), plain: false }; } catch { return plain(); }
}

/** Keep the source separate from rendered DOM so copy/history never contain
 * toolbar labels or duplicated MathML. Batch streaming paints, flush on exit. */
export function createMessageContent(target, { beforeRender = () => {}, afterRender = () => {} } = {}) {
  let text = "", paintedText = null, timer = null;
  const schedule = () => { if (timer === null) timer = setTimeout(() => { timer = null; if (target.isConnected) paint(); }, 80); };
  function paint() {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (text === paintedText) return;
    const selection = target.ownerDocument.getSelection();
    if (selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(target)) { schedule(); return; }
    const state = target.isConnected ? beforeRender() : undefined;
    const regions = [...target.querySelectorAll(".scroll-region")].map(item => [item.scrollLeft, item.scrollTop]);
    const controls = [...target.querySelectorAll("button, [tabindex]")], focused = controls.indexOf(target.ownerDocument.activeElement);
    const formatted = formatMessage(target.ownerDocument, text);
    target.classList.add("formatted-message"); target.classList.toggle("plain-message", formatted.plain); target.replaceChildren(formatted.content);
    paintedText = text;
    [...target.querySelectorAll(".scroll-region")].forEach((item, index) => { if (regions[index]) [item.scrollLeft, item.scrollTop] = regions[index]; });
    if (focused >= 0) target.querySelectorAll("button, [tabindex]")[focused]?.focus({ preventScroll: true });
    if (target.isConnected) afterRender(state);
  }
  return {
    get text() { return text; },
    set(value) { text = value; paint(); },
    append(value) { text += value; schedule(); },
    flush: paint,
  };
}
