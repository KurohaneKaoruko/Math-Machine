import { readFile, writeFile } from "node:fs/promises";
// npm pack 排除 package-lock.json；发布 shrinkwrap 以锁住实际传递依赖。
const lock = await readFile(new URL("../package-lock.json", import.meta.url), "utf8");
const parsed = JSON.parse(lock), pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
if (parsed.version !== pkg.version || JSON.stringify(parsed.packages[""].dependencies) !== JSON.stringify(pkg.dependencies)) throw new Error("Package and dependency lock have drifted; update the lock explicitly");
await writeFile(new URL("../npm-shrinkwrap.json", import.meta.url), lock);
