import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
// npm pack 排除 package-lock.json；发布 shrinkwrap 以锁住实际传递依赖。
const lock = await readFile(new URL("../package-lock.json", import.meta.url), "utf8");
const parsed = JSON.parse(lock), pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
if (parsed.version !== pkg.version || JSON.stringify(parsed.packages[""].dependencies) !== JSON.stringify(pkg.dependencies)) throw new Error("Package and dependency lock have drifted; update the lock explicitly");
await writeFile(new URL("../npm-shrinkwrap.json", import.meta.url), lock);
await cp(new URL("../src/web/public/", import.meta.url), new URL("../dist/src/web/public/", import.meta.url), { recursive: true, force: true });
// Serve pinned rendering assets locally: no CDN, remote fonts or runtime bundler.
const vendor = new URL("../dist/src/web/public/vendor/", import.meta.url);
await mkdir(vendor, { recursive: true });
for (const [source, target] of [
  ["marked/lib/marked.esm.js", "marked.js"], ["marked/LICENSE.md", "marked-LICENSE.md"],
  ["katex/dist/katex.mjs", "katex.js"], ["katex/dist/katex.min.css", "katex.min.css"],
  ["katex/dist/fonts", "fonts"], ["katex/LICENSE", "katex-LICENSE.txt"],
]) await cp(new URL(`../node_modules/${source}`, import.meta.url), new URL(target, vendor), { recursive: true, force: true });
