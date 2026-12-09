import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const { tokenizeMessage, safeLinkHref, MAX_FORMATTED_CHARS, MAX_FORMULA_CHARS, MAX_FORMULAS } = await import(pathToFileURL(join(process.cwd(), "dist/src/web/public/message-format.js")).href);
const walk = (tokens: unknown): any[] => Array.isArray(tokens) ? tokens.flatMap(token => [token, ...walk(token.tokens), ...walk(token.items), ...walk(token.header), ...(token.rows ?? []).flatMap((row: any[]) => walk(row))]) : [];

test("reply lexer handles Markdown structure without interpreting math as emphasis", () => {
  const source = String.raw`## 核对

- **假设**：\(a_b^2 + c_d^2\)
- 结论仍需证明，参见 [来源](https://example.org/paper)。

| 方法 | 状态 |
| --- | --- |
| 计算 | 未证明 |`;
  const tokens = walk(tokenizeMessage(source));
  for (const type of ["heading", "list", "strong", "link", "table"]) assert.ok(tokens.some(token => token.type === type), type);
  assert.deepEqual(tokens.filter(token => token.type === "math").map(token => ({ text: token.text, raw: token.raw, displayMode: token.displayMode })), [{ text: "a_b^2 + c_d^2", raw: String.raw`\(a_b^2 + c_d^2\)`, displayMode: false }]);
  assert.ok(!tokens.some(token => token.type === "em"), "underscores within TeX are not Markdown emphasis");
});

for (const [source, displayMode] of [[String.raw`\(\frac{1}{2}\)`, false], [String.raw`$x_1^2$`, false], [String.raw`\[\sum_{i=1}^n i\]`, true], ["$$x=1$$", true], ["$$\nx=1\n$$", true]] as const) {
  test(`reply lexer preserves the formula delimiters: ${source.replaceAll("\n", " ")}`, () => {
    const math = walk(tokenizeMessage(source)).filter(token => token.type === "math");
    assert.equal(math.length, 1); assert.equal(math[0].raw, source); assert.equal(math[0].displayMode, displayMode);
  });
}

test("code, escaped dollars and common currency prose are not rendered as mathematics", () => {
  const tokens = walk(tokenizeMessage("`$x$`\n\n```tex\n\\[x^2\\]\n```\n\n价格 $5 and $10；转义 \\$x\\$。"));
  assert.equal(tokens.filter(token => token.type === "math").length, 0);
  assert.equal(tokens.find(token => token.type === "codespan").text, "$x$");
  assert.equal(tokens.find(token => token.type === "code").text, String.raw`\[x^2\]`);
});

test("an incomplete streamed TeX delimiter keeps its original source until closed", () => {
  const source = String.raw`片段：\(x_{1`;
  const tokens = walk(tokenizeMessage(source));
  assert.equal(tokens.find(token => token.type === "math").raw, String.raw`\(x_{1`);
  assert.equal(tokens.find(token => token.type === "math").incomplete, true);
  const complete = walk(tokenizeMessage(source + String.raw`}^2\)`)).find(token => token.type === "math");
  assert.equal(complete.incomplete, undefined); assert.equal(complete.text, "x_{1}^2");
});

test("raw HTML remains a distinct inert token rather than trusted output", () => {
  const source = '<img src="https://example.org/pixel" onerror="alert(1)">';
  const token = walk(tokenizeMessage(source)).find(token => token.type === "html");
  assert.equal(token.raw, source);
});

test("only explicit credential-free HTTP(S) links can become clickable", () => {
  assert.equal(safeLinkHref("https://example.org/paper?a=1&amp;b=2"), "https://example.org/paper?a=1&b=2");
  assert.equal(safeLinkHref("http://127.0.0.1:8787/"), "http://127.0.0.1:8787/");
  for (const value of ["javascript:alert(1)", "java&#115;cript:alert(1)", "data:text/html,x", "file:///etc/passwd", "//example.org", "/api/chat/sessions", "#fragment", "mailto:x@example.org", "https://user:pass@example.org", "https://example.org/\nfoo", "\thttps://example.org", undefined, 1]) assert.equal(safeLinkHref(value), null, String(value));
});

test("rich reply and formula rendering have explicit bounded limits", () => {
  assert.equal(MAX_FORMATTED_CHARS, 100_000); assert.equal(MAX_FORMULA_CHARS, 4000); assert.equal(MAX_FORMULAS, 128);
});
