import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

// 仅执行相关源码与输入；文档和 OpenSpec 清单另行审查，不将测试生成物纳入版本。
export function sourceVersion() {
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  const walk = path => existsSync(path) ? readdirSync(path, { withFileTypes: true }).flatMap(entry => entry.isDirectory() && entry.name !== "__pycache__" ? walk(join(path, entry.name)) : entry.isFile() ? [join(path, entry.name)] : []) : [];
  const paths = ["package.json", "package-lock.json", "npm-shrinkwrap.json", "tsconfig.json", ...["src", "tests", "scripts", "workers", "configs", "examples/new-harness", "evaluation", "schemas"].flatMap(walk)].filter(path => /\.(?:ts|js|mjs|css|html|json|py|lock)$/.test(path)).sort();
  const files = Object.fromEntries(paths.map(path => [path, hash(readFileSync(path))]));
  return { algorithm: "sha256", sha256: hash(JSON.stringify(files)), files };
}
