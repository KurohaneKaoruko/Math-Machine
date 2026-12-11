import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

test("web assets keep the chat homepage focused and preserve the structured API client asset", () => {
  const root = join(process.cwd(), "dist/src/web/public");
  for (const file of ["index.html", "style.css", "app.js", "research-details.js", "provider-models.js", "agent-activity.js", "message-format.js"]) assert.ok(existsSync(join(root, file)), file);
  const html = readFileSync(join(root, "index.html"), "utf8"), script = readFileSync(join(root, "app.js"), "utf8"), chat = readFileSync(join(root, "chat.js"), "utf8");
  assert.match(html, /chat\.js/);
  assert.doesNotMatch(html, /app\.js|Problem JSON|结构化研究|legacy-console|id="create-form"/);
  assert.match(script, /\/api\/runs/);
  assert.match(script, /remainingObligations|coverageTruncated|validityPending/);
  assert.match(script, /resource-grant|审计|报告|历史/);
   for (const id of ["sidebar-menu-trigger", "open-settings", "open-app-settings", "theme-toggle", "app-settings-dialog", "provider-manager-layout", "session-search", "research-detail-dialog", "research-detail-back", "working-directory-open", "working-directory-dialog", "command-suggestions"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(chat, /import.*research-details\.js/);
  assert.match(chat, /math-machine\.theme/);
  assert.match(chat, /settings-theme-toggle/);
  assert.match(chat, /先配置一个模型/);
   assert.match(chat, /没有找到匹配的对话/);
   assert.match(chat, /ArrowDown/); assert.match(chat, /runSlashCommand/); assert.match(chat, /workspace-directories/);
});

test("provider setup uses presets and individual model controls rather than a multiline catalog", () => {
  const root = join(process.cwd(), "dist/src/web/public"), html = readFileSync(join(root, "index.html"), "utf8"), chat = readFileSync(join(root, "chat.js"), "utf8"), models = readFileSync(join(root, "provider-models.js"), "utf8");
  assert.match(html, /id="provider-preset"/);
  assert.doesNotMatch(html, /id="provider-models"|每行一个/);
  assert.match(html, /保存连接/);
  assert.match(html, /provider-first-model/);
  assert.match(chat, /保存并使用/);
  assert.match(chat, /wireKeyToggle/);
  assert.match(models, /dataset.useModel/);
  assert.match(chat, /import.*provider-models\.js/);
  assert.doesNotMatch(chat, /modelIdLines|provider-models"\)\.value/);
  assert.match(models, /preview: true/); assert.match(models, /添加所选模型/);
  assert.match(models, /该模型已添加/); assert.match(models, /if \(saving \|\| !catalog.isConnected\)/);
});

test("tool activity is per-answer, bounded, inert, and accessible without scrollbars", () => {
  const root = join(process.cwd(), "dist/src/web/public"), html = readFileSync(join(root, "index.html"), "utf8"), chat = readFileSync(join(root, "chat.js"), "utf8"), activity = readFileSync(join(root, "agent-activity.js"), "utf8");
  assert.doesNotMatch(html + chat, /id="tool-status"|\$\("tool-status"\)/);
  assert.match(chat, /import.*agent-activity\.js/);
  assert.match(chat, /停止请求未确认/);
  assert.match(activity, /entries.size >= 64/); assert.match(activity, /slice\(0, 128\)/);
  assert.match(activity, /list.tabIndex = 0/); assert.match(activity, /仅显示前 64 项调用/);
  assert.doesNotMatch(activity, /工具完成不等于数学结论已获证明/);
  assert.doesNotMatch(activity, /innerHTML/);
});

test("rich replies ship pinned local rendering assets and retain a separate copy source", () => {
  const root = join(process.cwd(), "dist/src/web/public"), html = readFileSync(join(root, "index.html"), "utf8"), chat = readFileSync(join(root, "chat.js"), "utf8"), format = readFileSync(join(root, "message-format.js"), "utf8");
  for (const file of ["vendor/marked.js", "vendor/marked-LICENSE.md", "vendor/katex.js", "vendor/katex.min.css", "vendor/katex-LICENSE.txt", "vendor/fonts/KaTeX_Main-Regular.woff2"]) assert.ok(existsSync(join(root, file)), file);
  assert.match(html, /href="\/vendor\/katex\.min\.css"/);
  assert.match(chat, /import.*message-format\.js/); assert.match(chat, /writeText\(renderer.text\)/); assert.match(chat, /messageContents.get\(assistant\)\?\.flush\(\)/);
  assert.match(format, /trust: false/); assert.match(format, /maxExpand: 200/);
  assert.doesNotMatch(format, /innerHTML|createElement\(["']img["']|https?:\/\//);
  assert.match(format, /intersectsNode\(target\)/);
});

test("workbench stylesheet handles hidden states, compact three-pane layout, and mobile stacking", () => {
  const css = readFileSync(join(process.cwd(), "dist/src/web/public/style.css"), "utf8"), html = readFileSync(join(process.cwd(), "dist/src/web/public/index.html"), "utf8");
  assert.match(css, /\[hidden\]\s*\{\s*display:\s*none\s*!important/);
  assert.match(css, /\.dialog-heading\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.settings-dialog\s*\{[^}]*max-height:\s*calc\(100dvh - 32px\)/);
  assert.match(css, /@media\s*\(min-width:\s*1001px\)/);
  assert.match(css, /@media\s*\(max-width:\s*1000px\)/);
  assert.match(css, /grid-template-columns:\s*minmax\(0, 1fr\) minmax\(220px, 29%\)/);
  assert.match(css, /\.provider-manager-layout\s*\{[^}]*grid-template-columns:\s*184px/);
  assert.match(css, /\.model-catalog > \.provider-section-heading\s*\{[^}]*position:\s*sticky/);
  assert.match(css, /\.provider-model-actions \.model-use/);
  assert.match(css, /\.password-toggle/);
  assert.match(css, /\.suggestion:nth-child\(3\)\s*\{\s*grid-column:\s*1 \/ -1/);
  assert.match(html, /theme-color" content="#ffffff"/);
});

test("scrollbars stay hidden without removing native scrolling or keyboard access", () => {
  const root = join(process.cwd(), "dist/src/web/public"), css = readFileSync(join(root, "style.css"), "utf8"), html = readFileSync(join(root, "index.html"), "utf8"), details = readFileSync(join(root, "research-details.js"), "utf8");
  assert.match(css, /\*\s*\{[^}]*scrollbar-width:\s*none/);
  assert.match(css, /\*::-webkit-scrollbar\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.chat-view\s*\{[^}]*overflow:\s*auto/);
  assert.match(css, /\.research-sidebar\s*\{[^}]*overflow:\s*auto/);
  assert.match(css, /\.scroll-region:focus-visible\s*\{[^}]*outline:[^;]+;[^}]*outline-offset:\s*-3px/);
  assert.match(css, /\.settings-dialog\s*>\s*\.dialog-heading\s*\{[^}]*position:\s*sticky/);
  for (const label of ["对话内容", "研究状态", "提供商详情"]) assert.match(html, new RegExp(`class="[^"]*scroll-region[^"]*" tabindex="0" aria-label="${label}"`));
  assert.match(details, /content\.tabIndex\s*=\s*0/);
  assert.match(details, /content\.setAttribute\("aria-label", label\)/);
});

test("composer focus uses its rounded frame without suppressing other controls' focus", () => {
  const css = readFileSync(join(process.cwd(), "dist/src/web/public/style.css"), "utf8");
  assert.match(css, /\.composer:focus-within\s*\{[^}]*outline:\s*2px solid var\(--line-strong\);[^}]*outline-offset:\s*-2px/);
  assert.match(css, /\.composer textarea:focus-visible\s*\{\s*outline:\s*none;?\s*\}/);
  assert.match(css, /button:focus-visible,[^{}]*textarea:focus-visible[^{}]*\{[^}]*outline:\s*2px solid var\(--ink\)/);
  assert.doesNotMatch(css, /(?:^|\})\s*(?:\*|textarea|button):focus(?:-visible)?\s*\{[^}]*outline:\s*(?:0|none)/);
});

test("history search keeps focus styling on the outer rounded field", () => {
  const css = readFileSync(join(process.cwd(), "dist/src/web/public/style.css"), "utf8");
  assert.match(css, /\.session-search-wrap:focus-within\s*\{[^}]*border-color:\s*var\(--line-strong\)/);
  assert.match(css, /\.session-search-wrap input:focus-visible\s*\{\s*outline:\s*0;\s*box-shadow:\s*none;?\s*\}/);
});

test("chat transitions keep approval and recovery explicit without silently dispatching turns", () => {
  const root = join(process.cwd(), "dist/src/web/public"), html = readFileSync(join(root, "index.html"), "utf8"), chat = readFileSync(join(root, "chat.js"), "utf8");
  for (const id of ["session-list-status", "chat-flow-status", "retry-session"]) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(chat, /sessionReloadRequired = Boolean\(sessionId\)/);
  assert.match(chat, /const turnBlocked = .*approvingPlan.*sessionReloadRequired/);
  assert.match(chat, /version !== navigationVersion/);
  assert.match(chat, /version !== sessionListVersion/);
  assert.match(chat, /列表读取失败，已保留现有对话/);
  assert.match(chat, /审批未确认，未自动启动执行/);
  assert.match(chat, /开始已批准计划/);
  assert.match(chat, /saveDraft\(\); researchDetails.close\(\); sessionId = summary.sessionId/);
  const suggestions = chat.slice(chat.indexOf('for (const item of document.querySelectorAll(".suggestion"))'), chat.indexOf("function addEvidence"));
  assert.match(suggestions, /next.length > 8000/); assert.match(suggestions, /input.value = next; saveDraft\(\)/);
  assert.doesNotMatch(suggestions, /requestSubmit|sendMessage|openSettings/);
});
