import assert from "node:assert/strict";

const replyCode = 'roots = [-1, 1]\nassert all(x*x == 1 for x in roots), "Candidate checks do not prove all solutions"';
export const replyFixture = [
  "已生成待审研究计划。", "", "## 先核对假设", "",
  "- **计算**只提供证据，完整结论仍需证明。",
  String.raw`- 对方程 \(x^2-1=0\)，先检查 $x\in\{-1,1\}$。`, "",
  String.raw`\[x^2-1=(x-1)(x+1)\]`, "",
  "```python", replyCode, "```", "",
  "| 方法 | 输入 | 输出 | 边界 | 后续 |", "| --- | --- | --- | --- | --- |",
  "| 因式分解 | 多项式 | 候选根 | 不是完整证明 | 检查全部解 |",
].join("\n");

export async function checkInitialReply({ evaluate, waitFor, capture }) {
  const result = await evaluate(`(() => { const reply = document.querySelector('.assistant .message-content'); return { heading: reply.querySelector('h2')?.textContent, listItems: reply.querySelectorAll('li').length, formulas: reply.querySelectorAll('.katex').length, accessibleFormulas: reply.querySelectorAll('math').length, code: reply.querySelector('pre code')?.textContent, table: !!reply.querySelector('table'), hasExternalImages: !!reply.querySelector('img') }; })()`);
  assert.deepEqual(result, { heading: "先核对假设", listItems: 2, formulas: 3, accessibleFormulas: 3, code: replyCode, table: true, hasExternalImages: false });
  await evaluate("Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { window.richReplyCopied = text; } } }); document.querySelector('.assistant .copy-message').click()");
  await waitFor("typeof window.richReplyCopied === 'string'", "formatted answer is copied from its original Markdown source");
  assert.equal(await evaluate("window.richReplyCopied"), replyFixture);
  await evaluate("document.querySelector('.assistant .copy-code').click()");
  await waitFor("window.richReplyCopied?.startsWith('roots =')", "code-only clipboard content");
  assert.equal(await evaluate("window.richReplyCopied"), result.code);
  await evaluate("document.querySelector('#chat-view').scrollTop = 0; document.fonts.ready");
  await capture("desktop-rich-reply");
}

// Executed inside Chromium; all hostile strings are fixture output, not instructions.
async function browserReplySuite() {
  const { createMessageContent, MAX_FORMATTED_CHARS, MAX_FORMULA_CHARS, MAX_FORMULAS } = await import("/message-format.js");
  const holder = document.createElement("article"); holder.className = "message-row assistant reply-fixture";
  const body = document.createElement("div"); body.className = "message-body";
  const target = document.createElement("div"); target.className = "message-content"; body.append(target); holder.append(body); document.querySelector("#messages").append(holder);
  const renderer = createMessageContent(target);
  const pause = () => new Promise(resolve => setTimeout(resolve, 180));
  const result = {};
  try {
    const code = "long_value = '" + "x".repeat(300) + "'\n" + "print(long_value)\n".repeat(40);
    const source = "```python\n" + code + "```\n\n" + String.raw`\(x_{1`;
    renderer.set(source);
    result.incompleteFormulaSource = target.querySelector(".math-fallback")?.textContent === String.raw`\(x_{1`;
    renderer.append(String.raw`}^2\)`); renderer.flush();
    result.splitFormulaCompleted = target.querySelectorAll(".katex").length === 1 && !target.querySelector(".math-fallback");
    const pre = target.querySelector("pre"); pre.focus({ preventScroll: true }); pre.scrollLeft = 70; pre.scrollTop = 30;
    const previousPosition = { left: pre.scrollLeft, top: pre.scrollTop, width: pre.clientWidth, height: pre.clientHeight, scrollWidth: pre.scrollWidth, scrollHeight: pre.scrollHeight };
    renderer.append("\n\n## 后续段落"); renderer.flush();
    const replacement = target.querySelector("pre");
    result.scrollAndFocusPreserved = previousPosition.left > 5 && previousPosition.top > 5 && document.activeElement === replacement && Math.abs(replacement.scrollLeft - previousPosition.left) < 2 && Math.abs(replacement.scrollTop - previousPosition.top) < 2 || { before: previousPosition, after: { left: replacement.scrollLeft, top: replacement.scrollTop, focused: document.activeElement === replacement } };
    const codeNode = target.querySelector("pre code").firstChild, range = document.createRange(); range.setStart(codeNode, 0); range.setEnd(codeNode, 12);
    const selection = document.getSelection(); selection.removeAllRanges(); selection.addRange(range); const selected = selection.toString();
    renderer.append("\n\n**选中期间继续收到的内容**"); renderer.flush(); await pause();
    result.selectionPreserved = codeNode.isConnected && selection.toString() === selected && !target.querySelector("strong");
    selection.removeAllRanges(); await pause();
    result.selectionReleasePaintsPending = target.querySelector("strong")?.textContent === "选中期间继续收到的内容";
    result.rawSourceRetained = renderer.text === source + String.raw`}^2\)` + "\n\n## 后续段落\n\n**选中期间继续收到的内容**";
    let paints = 0; const observer = new MutationObserver(() => { paints++; }); observer.observe(target, { childList: true, subtree: true });
    for (let index = 0; index < 30; index++) renderer.append(" 追加");
    await pause(); const afterPaint = target.firstChild; renderer.flush(); await pause(); observer.disconnect();
    result.streamingBatched = paints === 1 && target.firstChild === afterPaint;

    const hostile = [
      '<img src="https://untrusted.invalid/pixel" onerror="window.richUnsafe=true">',
      '<script>window.richUnsafe=true</script>',
      '&lt;img src=x onerror=window.richUnsafe=true&gt;',
      '[unsafe](javascript:window.richUnsafe=true)',
      '[encoded](java&#115;cript:window.richUnsafe=true)',
      '![remote](https://untrusted.invalid/image.png)',
      '[source](https://example.org/paper)',
      String.raw`\(\href{javascript:window.richUnsafe=true}{click}\)`,
      String.raw`\(\includegraphics{https://untrusted.invalid/tex-image}\)`,
      String.raw`\(\htmlClass{unsafe}{x}\)`,
    ].join("\n\n");
    renderer.set(hostile); await pause();
    result.hostileMarkupInert = !target.querySelector("img, script, iframe, object, embed, style, link, [onerror], [onclick], .unsafe") && window.richUnsafe !== true;
    result.safeLinksOnly = [...target.querySelectorAll("a")].every(item => ["http:", "https:"].includes(new URL(item.href).protocol) && item.rel.includes("noreferrer") && item.rel.includes("noopener"));
    result.remoteImageClickOnly = [...target.querySelectorAll("a")].some(item => item.textContent === "查看图片：remote");
    renderer.set(String.raw`\(\def\loop{\loop}\loop\) \(\gdef\custom{x}\custom\) \(\custom\)`);
    result.expansionBoundedAndMacrosIsolated = target.querySelectorAll(".math-fallback").length === 2 && target.querySelectorAll(".katex").length === 1;
    const oversized = "\\(" + "x".repeat(MAX_FORMULA_CHARS + 1) + "\\)";
    renderer.set(oversized); result.longFormulaFallsBack = target.textContent === oversized && !!target.querySelector(".math-fallback");
    renderer.set(Array.from({ length: MAX_FORMULAS + 1 }, () => String.raw`\(x\)`).join(" "));
    result.formulaCountBounded = target.querySelectorAll(".katex").length === MAX_FORMULAS && target.querySelectorAll(".math-fallback").length === 1;
    const long = "原".repeat(MAX_FORMATTED_CHARS + 1);
    renderer.set(long); result.longReplyFallsBackWithoutTruncation = target.classList.contains("plain-message") && target.textContent === long && renderer.text === long;
    const many = "**x** ".repeat(6000);
    renderer.set(many); result.nodeLimitFallsBackWithoutTruncation = target.classList.contains("plain-message") && target.textContent === many;
    return result;
  } finally { document.getSelection().removeAllRanges(); holder.remove(); }
}

export async function checkReplySafetyAndStreaming({ evaluate }) {
  const result = await evaluate(`(${browserReplySuite.toString()})()`);
  for (const [name, passed] of Object.entries(result)) assert.equal(passed, true, name);
  assert.equal(Object.keys(result).length, 15);
  return result;
}

export async function checkMobileReply({ evaluate, capture, wheelScroll, cdp, waitFor }) {
  const result = await evaluate("(() => { const reply = document.querySelector('.assistant .message-content'); const regions = [...reply.querySelectorAll('.scroll-region')], pre = reply.querySelector('pre'), chat = document.querySelector('#chat-view'); chat.scrollIntoView({ block: 'start' }); chat.scrollTop = 0; return { pageFits: document.documentElement.scrollWidth <= innerWidth, chatFits: chat.scrollWidth <= chat.clientWidth, regionsKeyboardAccessible: regions.every(item => item.tabIndex === 0 && !!item.getAttribute('aria-label')), codeScrollsInside: pre.scrollWidth > pre.clientWidth || { width: pre.clientWidth, scrollWidth: pre.scrollWidth, whiteSpace: getComputedStyle(pre).whiteSpace, text: pre.textContent.length, replyWidth: reply.clientWidth, viewport: innerWidth }, tableScrollsInside: reply.querySelector('.message-table').scrollWidth > reply.querySelector('.message-table').clientWidth, darkCodeBackground: getComputedStyle(reply.querySelector('.code-block')).backgroundColor !== 'rgb(255, 255, 255)' }; })()");
  await capture("mobile-dark-rich-reply");
  for (const [name, passed] of Object.entries(result)) assert.equal(passed, true, name);
  await evaluate("document.querySelector('.assistant .message-table').scrollIntoView({ block: 'center' })");
  await wheelScroll(".assistant .message-table", { horizontal: true });
  await evaluate("const richPre = document.querySelector('.assistant .code-block pre'); richPre.scrollIntoView({ block: 'center' }); richPre.focus({ preventScroll: true }); richPre.scrollLeft = 0");
  await cdp("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await cdp("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39, nativeVirtualKeyCode: 39 });
  await waitFor("document.querySelector('.assistant .code-block pre').scrollLeft > 5", "native keyboard horizontal code scrolling");
  result.nativeHorizontalTableScroll = true; result.nativeHorizontalCodeKeyboardScroll = true;
  return result;
}
