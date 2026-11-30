import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

const json = path => JSON.parse(readFileSync(path, "utf8"));
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const tagPattern = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:[.-][0-9A-Za-z]+)*)?)$/;
const validTag = value => typeof value === "string" && value === value.trim() && tagPattern.test(value);
const commitPattern = /^[0-9a-f]{40}$/;

export function resolveRelease(configuration, environment, resolveTag) {
  const tag = environment.GITHUB_REF_TYPE === "tag" ? environment.GITHUB_REF_NAME : environment.RELEASE_INPUT_TAG || configuration.tag;
  assert.ok(validTag(tag), "必须指定已有的 v主版本.次版本.修订版本 标签");
  const commit = resolveTag(tag);
  assert.ok(commitPattern.test(commit), "版本标签必须解析为真实提交");
  if (tag === configuration.tag) assert.equal(commit, configuration.commit, "引导发布的既有标签被移动，拒绝发布");
  return { tag, commit };
}

export function stageRelease(source, packageResultPath, notesPath, output, tag, commit, reportsDirectory) {
  source = resolve(source); output = resolve(output);
  assert.ok(validTag(tag) && commitPattern.test(commit));
  assert.equal(git(source, "rev-parse", "HEAD"), commit, "打包源码不是选定标签的精确提交");
  const pkg = json(join(source, "package.json")); assert.equal(`v${pkg.version}`, tag);
  for (const name of ["package-lock.json", "npm-shrinkwrap.json"]) assert.equal(json(join(source, name)).version, pkg.version);
  const receipt = json(join(json(packageResultPath).root, "acceptance.json"));
  assert.equal(receipt.full, true); assert.equal(receipt.cleanMathEnvironment, true); assert.equal(receipt.liveRequests, 0);
  assert.equal(receipt.package.credentialAndLocalPathMatches, 0);
  const sourceHash = execFileSync(process.execPath, ["--input-type=module", "-e", "import {sourceVersion} from './scripts/source-version.mjs';console.log(sourceVersion().sha256);"], { cwd: source, encoding: "utf8" }).trim();
  assert.equal(sourceHash, receipt.sourceTreeSha256);
  const tiers = ["unit", "mock", "integration", "endurance"].map(tier => {
    const report = json(join(reportsDirectory, `${tier}.json`));
    assert.equal(report.status, 0); assert.equal(report.fail, 0); assert.equal(report.skipped, 0); assert.ok(report.pass > 0); assert.equal(report.sourceTreeSha256, sourceHash);
    return { tier, node: report.node, tests: report.tests, passed: report.pass, failed: report.fail, skipped: report.skipped, actualDurationMs: report.actualDurationMs, overlaps: tier === "mock" ? ["integration"] : [] };
  });
  const filename = `math-machine-${pkg.version}.tgz`; assert.equal(receipt.package.filename, filename);
  const archive = join(receipt.root, filename), bytes = readFileSync(archive);
  assert.equal(createHash("sha1").update(bytes).digest("hex"), receipt.package.shasum);
  assert.ok(existsSync(notesPath), "发布必须有对应标签的明确说明"); assert.ok(!existsSync(output), "发布附件目录必须是新目录"); mkdirSync(output, { recursive: true });
  copyFileSync(archive, join(output, filename)); copyFileSync(notesPath, join(output, "RELEASE_NOTES.md"));
  const manifest = { schemaVersion: 1, version: pkg.version, tag, targetCommit: commit, automationCommit: process.env.GITHUB_SHA ?? null, sourceTreeSha256: sourceHash,
    package: { filename, sha256: sha256(bytes), bytes: bytes.length, fileCount: receipt.package.files.length },
    validation: { origin: receipt.origin, tiers, independentPackage: { cleanPythonEnvironment: true, commands: receipt.commands.length, credentialPatternMatches: 0 }, actualLiveRequests: 0, fullThirtyMinuteWallclockExecuted: false },
    limitations: ["角色响应和晚期完整答案为脚本，实际Pi和SymPy不等于模型自主发现或形式化证明", "Mock故障层与integration重叠，不相加计数", "真实模型研究及完整30分钟墙钟未执行", "仅发布GitHub附件，不发布npm registry"] };
  writeFileSync(join(output, "release-info.json"), JSON.stringify(manifest, null, 2) + "\n");
  const names = [filename, "RELEASE_NOTES.md", "release-info.json"];
  writeFileSync(join(output, "SHA256SUMS"), names.map(name => `${sha256(readFileSync(join(output, name)))}  ${name}\n`).join(""));
  return { directory: output, tag, commit, packageSha256: manifest.package.sha256, files: [...names, "SHA256SUMS"] };
}

export function loadReleaseAssets(directory, tag, commit) {
  assert.ok(validTag(tag) && commitPattern.test(commit));
  const manifest = json(join(directory, "release-info.json"));
  assert.equal(manifest.tag, tag); assert.equal(manifest.targetCommit, commit); assert.equal(`v${manifest.version}`, tag);
  const filename = `math-machine-${manifest.version}.tgz`; assert.equal(manifest.package.filename, filename);
  const names = [filename, "RELEASE_NOTES.md", "release-info.json", "SHA256SUMS"];
  assert.deepEqual(readdirSync(directory).sort(), [...names].sort(), "发布目录出现缺失或非授权附件");
  const assets = names.map(name => { const path = join(directory, name); assert.ok(lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink()); const bytes = readFileSync(path); return { name, bytes, sha256: sha256(bytes) }; });
  const checksums = assets.find(asset => asset.name === "SHA256SUMS").bytes.toString("utf8").trim().split("\n");
  assert.equal(checksums.length, 3);
  for (const asset of assets.filter(asset => asset.name !== "SHA256SUMS")) assert.ok(checksums.includes(`${asset.sha256}  ${asset.name}`), `校验和不符：${asset.name}`);
  assert.equal(assets[0].sha256, manifest.package.sha256); assert.equal(assets[0].bytes.length, manifest.package.bytes);
  return { manifest, assets, notes: assets.find(asset => asset.name === "RELEASE_NOTES.md").bytes.toString("utf8") };
}

export async function publishRelease({ directory, tag, commit, repository, token, request = fetch }) {
  assert.match(repository ?? "", /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/); assert.ok(token, "发布只允许使用Actions提供的GH_TOKEN");
  const { assets, notes } = loadReleaseAssets(directory, tag, commit), prefix = `/repos/${repository}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  async function api(path, method = "GET", value, allowMissing = false, upload = false) {
    const response = await request(`https://${upload ? "uploads" : "api"}.github.com${path}`, { method, headers: { ...headers, ...(value === undefined ? {} : { "Content-Type": upload ? "application/octet-stream" : "application/json" }) }, ...(value === undefined ? {} : { body: upload ? value : JSON.stringify(value) }), signal: AbortSignal.timeout(120000) });
    if (response.status === 404 && allowMissing) return null;
    assert.ok(response.ok, `GitHub ${method} ${path.split("?")[0]} 返回 ${response.status}；不会覆盖已有发布或回显凭据`);
    return response.json();
  }
  async function verifyTag() {
    let object = (await api(`${prefix}/git/ref/tags/${encodeURIComponent(tag)}`)).object;
    for (let depth = 0; object.type === "tag" && depth < 4; depth++) object = (await api(`${prefix}/git/tags/${object.sha}`)).object;
    assert.equal(object.type, "commit"); assert.equal(object.sha, commit, "远端标签已变化，拒绝发布");
  }
  async function verifyAsset(remote, asset) {
    assert.equal(remote.size, asset.bytes.length, `已有附件大小不同：${asset.name}`);
    if (remote.digest) assert.equal(remote.digest, `sha256:${asset.sha256}`, `已有附件内容不同：${asset.name}`);
    else {
      const response = await request(`https://api.github.com${prefix}/releases/assets/${remote.id}`, { headers: { ...headers, Accept: "application/octet-stream" }, signal: AbortSignal.timeout(120000) });
      assert.ok(response.ok); assert.equal(sha256(Buffer.from(await response.arrayBuffer())), asset.sha256, `已有附件内容不同：${asset.name}`);
    }
  }
  await verifyTag();
  let release = await api(`${prefix}/releases/tags/${encodeURIComponent(tag)}`, "GET", undefined, true);
  if (!release) {
    // 按标签接口只返回已发布版本；失败后的草稿必须从有写权限的列表中恢复。
    for (let page = 1; ; page++) {
      assert.ok(page <= 20, "Release历史超过安全查询上限，拒绝创建潜在重复草稿");
      const rows = await api(`${prefix}/releases?per_page=100&page=${page}`), matches = rows.filter(item => item.tag_name === tag);
      assert.ok(matches.length <= 1, "同一标签存在多个草稿，需人工核对");
      if (matches.length) { release = matches[0]; break; }
      if (rows.length < 100) break;
    }
  }
  // 标签已独立核实存在；不要求GITHUB_TOKEN创建标签或修改工作流。
  if (!release) release = await api(`${prefix}/releases`, "POST", { tag_name: tag, name: `Math Machine ${tag}`, body: notes, draft: true, prerelease: tag.includes("-") });
  assert.equal(release.tag_name, tag); assert.equal(release.body?.trimEnd(), notes.trimEnd(), "已有Release说明不同，不覆盖用户内容");
  const expected = new Set(assets.map(asset => asset.name));
  assert.ok(release.assets.every(asset => expected.has(asset.name)), "已有Release包含其他附件，不擅自修改");
  const alreadyPublished = !release.draft;
  for (const asset of assets) {
    const remote = release.assets.find(item => item.name === asset.name);
    if (remote) { await verifyAsset(remote, asset); continue; }
    assert.ok(release.draft, "已发布Release缺少附件，不原地补写或覆盖");
    const uploaded = await api(`${prefix}/releases/${release.id}/assets?name=${encodeURIComponent(asset.name)}`, "POST", asset.bytes, false, true);
    await verifyAsset(uploaded, asset);
  }
  await verifyTag();
  if (release.draft) release = await api(`${prefix}/releases/${release.id}`, "PATCH", { draft: false, make_latest: tag.includes("-") ? "false" : "true" });
  const final = await api(`${prefix}/releases/tags/${encodeURIComponent(tag)}`);
  assert.equal(final.draft, false); assert.equal(final.tag_name, tag); assert.equal(final.assets.length, assets.length);
  for (const asset of assets) { const remote = final.assets.find(item => item.name === asset.name); assert.ok(remote); await verifyAsset(remote, asset); }
  await verifyTag();
  return { status: alreadyPublished ? "already_published_verified" : "published", tag, commit, url: final.html_url, assets: final.assets.map(asset => ({ name: asset.name, bytes: asset.size, digest: asset.digest ?? null })) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const [operation, ...args] = process.argv.slice(2);
    let result;
    if (operation === "resolve") {
      result = resolveRelease(json(".github/release.json"), process.env, tag => git(process.cwd(), "rev-parse", "--verify", `refs/tags/${tag}^{commit}`));
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tag=${result.tag}\ncommit=${result.commit}\n`);
    } else if (operation === "stage") result = stageRelease(...args);
    else if (operation === "publish") {
      const [directory, tag, commit] = args; result = await publishRelease({ directory, tag, commit, repository: process.env.GITHUB_REPOSITORY, token: process.env.GH_TOKEN });
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Math Machine ${tag}\n\n状态：${result.status}\n\n${result.url}\n\n提交：\`${commit}\`\n\n${result.assets.map(asset => `- ${asset.name}（${asset.bytes} bytes）`).join("\n")}\n\n未执行真实模型研究或完整30分钟墙钟测试。\n`);
    } else throw new Error("用法：release.mjs resolve | stage <source> <package-result> <notes> <output> <tag> <commit> <reports> | publish <assets> <tag> <commit>");
    console.log(JSON.stringify(result, null, 2));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
