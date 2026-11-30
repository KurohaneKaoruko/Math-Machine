import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { loadReleaseAssets, publishRelease, resolveRelease } from "../scripts/release.mjs";

const commit = "a".repeat(40), tag = "v0.1.0", hash = bytes => createHash("sha256").update(bytes).digest("hex");
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "math-release-test-")); t.after(() => rmSync(directory, { recursive: true, force: true }));
  const packageBytes = Buffer.from("仅用于发布治理单元测试的合成压缩包，不是数学成果");
  const manifest = { schemaVersion: 1, version: "0.1.0", tag, targetCommit: commit, package: { filename: "math-machine-0.1.0.tgz", bytes: packageBytes.length, sha256: hash(packageBytes) } };
  writeFileSync(join(directory, manifest.package.filename), packageBytes); writeFileSync(join(directory, "RELEASE_NOTES.md"), "# 离线发布测试\n"); writeFileSync(join(directory, "release-info.json"), JSON.stringify(manifest));
  const names = [manifest.package.filename, "RELEASE_NOTES.md", "release-info.json"];
  writeFileSync(join(directory, "SHA256SUMS"), names.map(name => `${hash(readFileSync(join(directory, name)))}  ${name}\n`).join(""));
  return { directory, tag, commit, repository: "example/release-fixture", token: "synthetic-test-only", notes: readFileSync(join(directory, "RELEASE_NOTES.md"), "utf8") };
}
function transport(options, initial = null) {
  const calls = [], state = { release: initial ? structuredClone(initial) : null, target: commit, failUpload: false };
  const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const request = async (url, init) => {
    assert.ok(url.startsWith("https://api.github.com/") || url.startsWith("https://uploads.github.com/"));
    assert.equal(init.headers.Authorization, "Bearer synthetic-test-only");
    const parsed = new URL(url), path = parsed.pathname, method = init.method ?? "GET"; calls.push({ path, method });
    if (path.endsWith(`/git/ref/tags/${tag}`)) return response({ object: { type: "tag", sha: "b".repeat(40) } });
    if (path.includes("/git/tags/")) return response({ object: { type: "commit", sha: state.target } });
    if (path.endsWith(`/releases/tags/${tag}`)) return state.release && !state.release.draft ? response(state.release) : response({}, 404);
    if (path.endsWith("/releases") && method === "GET") return response(state.release ? [state.release] : []);
    if (path.endsWith("/releases") && method === "POST") {
      assert.equal(state.release, null, "不得重复创建草稿"); const input = JSON.parse(init.body); assert.equal(input.target_commitish, undefined);
      state.release = { ...input, id: 1, assets: [], html_url: "https://github.com/example/release-fixture/releases/tag/v0.1.0" }; return response(state.release, 201);
    }
    if (path.endsWith("/releases/1/assets") && method === "POST") {
      if (state.failUpload) return response({}, 503);
      const asset = { id: state.release.assets.length + 1, name: parsed.searchParams.get("name"), size: init.body.length, digest: `sha256:${hash(init.body)}` }; state.release.assets.push(asset); return response(asset, 201);
    }
    if (path.endsWith("/releases/1") && method === "PATCH") { assert.equal(state.release.assets.length, 4); Object.assign(state.release, JSON.parse(init.body)); return response(state.release); }
    throw new Error(`测试未授权请求：${method} ${path}`);
  };
  return { request, calls, state };
}
function remoteRelease(options, draft = false, count = 4) {
  return { id: 1, tag_name: tag, draft, body: options.notes, assets: loadReleaseAssets(options.directory, tag, commit).assets.slice(0, count).map((asset, index) => ({ id: index + 1, name: asset.name, size: asset.bytes.length, digest: `sha256:${asset.sha256}` })), html_url: "https://github.com/example/release-fixture/releases/tag/v0.1.0" };
}

test("bootstrap and tag triggers resolve immutable tags and reject moved or injected names", () => {
  const config = { tag, commit };
  assert.deepEqual(resolveRelease(config, {}, value => { assert.equal(value, tag); return commit; }), { tag, commit });
  assert.deepEqual(resolveRelease(config, { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v0.2.0" }, () => "c".repeat(40)), { tag: "v0.2.0", commit: "c".repeat(40) });
  assert.throws(() => resolveRelease(config, {}, () => "c".repeat(40)), /标签被移动/);
  for (const bad of ["main", "v0.1.0\n", "v0.1.0\nother", "v0.1.0;echo secret", "../v0.1.0"]) assert.throws(() => resolveRelease(config, { RELEASE_INPUT_TAG: bad }, () => commit));
});
test("new releases upload all verified attachments as a draft before publication", async t => {
  const options = fixture(t), api = transport(options), result = await publishRelease({ ...options, request: api.request });
  assert.equal(result.status, "published"); assert.equal(result.assets.length, 4); assert.equal(api.state.release.draft, false);
  assert.equal(api.calls.filter(call => call.method === "POST").length, 5); assert.equal(api.calls.filter(call => call.method === "PATCH").length, 1);
});
test("a published identical release is verified without any writes", async t => {
  const options = fixture(t), api = transport(options, remoteRelease(options));
  assert.equal((await publishRelease({ ...options, request: api.request })).status, "already_published_verified"); assert.ok(api.calls.every(call => call.method === "GET"));
});
test("an interrupted draft is found through the release list and resumes only missing uploads", async t => {
  const options = fixture(t), api = transport(options, remoteRelease(options, true, 1));
  await publishRelease({ ...options, request: api.request }); assert.equal(api.calls.filter(call => call.method === "POST").length, 3); assert.equal(api.state.release.assets.length, 4);
});
test("a changed tag or corrupt local checksum cannot create or modify a release", async t => {
  const options = fixture(t), api = transport(options); api.state.target = "c".repeat(40);
  await assert.rejects(publishRelease({ ...options, request: api.request }), /标签已变化/); assert.ok(api.calls.every(call => call.method === "GET"));
  writeFileSync(join(options.directory, "RELEASE_NOTES.md"), "changed"); const count = api.calls.length;
  await assert.rejects(publishRelease({ ...options, request: api.request }), /校验和不符/); assert.equal(api.calls.length, count);
});
test("existing changed notes or attachments are never overwritten", async t => {
  const options = fixture(t), release = remoteRelease(options); release.assets[0].digest = `sha256:${"0".repeat(64)}`;
  const api = transport(options, release); await assert.rejects(publishRelease({ ...options, request: api.request }), /附件内容不同/); assert.ok(api.calls.every(call => call.method === "GET"));
  const altered = remoteRelease(options); altered.body = "用户另写的发布说明"; const other = transport(options, altered);
  await assert.rejects(publishRelease({ ...options, request: other.request }), /不覆盖用户内容/); assert.ok(other.calls.every(call => call.method === "GET"));
});
test("an upload failure leaves the release unpublished and does not delete anything", async t => {
  const options = fixture(t), api = transport(options); api.state.failUpload = true;
  await assert.rejects(publishRelease({ ...options, request: api.request }), /503/); assert.equal(api.state.release.draft, true); assert.ok(!api.calls.some(call => ["PATCH", "DELETE"].includes(call.method)));
});
test("missing Actions authentication fails before network or publication", async t => {
  const options = fixture(t); await assert.rejects(publishRelease({ ...options, token: "", request: () => { throw new Error("不应派发请求"); } }), /GH_TOKEN/);
});
test("workflow pins actions, separates write permission and publishes the selected tag rather than main", () => {
  const text = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8");
  assert.ok(text.includes("tags: ['v[0-9]*']")); assert.ok(text.includes("ref: ${{ steps.target.outputs.commit }}")); assert.ok(text.includes("contents: read")); assert.equal(text.match(/contents: write/g).length, 1);
  assert.ok(text.includes("GH_TOKEN: ${{ github.token }}")); assert.ok(text.includes("MATH_MACHINE_LIVE: '0'")); assert.ok(text.includes("npm run test:endurance")); assert.ok(text.includes("check-package.mjs --full"));
  assert.ok([...text.matchAll(/uses: ([^\s]+)/g)].every(match => /^actions\/[a-z-]+@[0-9a-f]{40}$/.test(match[1])));
});
