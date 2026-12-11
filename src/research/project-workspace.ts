import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, linkSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

const MAX_FILE_BYTES = 128 * 1024;
const BLOCKED_SEGMENTS = new Set([".git", ".ssh", ".aws", "node_modules"]);
const BLOCKED_FILE = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|\.netrc|credentials(?:\.json)?|id_(?:rsa|ed25519)|.*\.(?:pem|p12|pfx|key))$/i;

function safeRelativePath(value: unknown, allowEmpty = false) {
  if (typeof value !== "string" || value.length > 1024 || value.includes("\\") || value.includes("\0") || isAbsolute(value)) throw new Error("路径必须是工作目录内的相对路径");
  const parts = value.split("/").filter(part => part && part !== ".");
  if ((!allowEmpty && !parts.length) || parts.some(part => part === ".." || part.length > 255 || BLOCKED_SEGMENTS.has(part.toLowerCase()) || BLOCKED_FILE.test(part))) throw new Error("路径无效或指向受保护的文件");
  return parts.join("/");
}

function sha256(text: string | Buffer) { return createHash("sha256").update(text).digest("hex"); }

export class ProjectWorkspace {
  readonly root: string;

  constructor(root = process.env.MATH_MACHINE_WORKSPACE_ROOT ?? process.cwd()) {
    const resolved = resolve(root);
    if (!existsSync(resolved) || !lstatSync(resolved).isDirectory() || lstatSync(resolved).isSymbolicLink()) throw new Error("工作区根目录必须是已存在的普通目录");
    this.root = realpathSync(resolved);
  }

  normalizeDirectory(value: unknown) {
    const path = safeRelativePath(value, true);
    this.resolveInside(path, true);
    return path || ".";
  }

  listDirectories(directory: string) {
    const normalized = this.normalizeDirectory(directory), absolute = this.resolveInside(normalized, true);
    const directories = readdirSync(absolute, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && !BLOCKED_SEGMENTS.has(entry.name.toLowerCase()) && !BLOCKED_FILE.test(entry.name))
      .map(entry => entry.name).sort((left, right) => left.localeCompare(right)).slice(0, 200);
    const parent = normalized === "." ? null : dirname(normalized).replaceAll(sep, "/").replace(/^\.$/, ".");
    return { currentPath: normalized, parent, directories };
  }

  listFiles(directory: string, subpath = ".") {
    const base = this.normalizeDirectory(directory), child = safeRelativePath(subpath, true), path = [base, child].filter(item => item && item !== ".").join("/") || ".";
    const absolute = this.resolveInside(path, true), entries = readdirSync(absolute, { withFileTypes: true }).filter(entry => !entry.isSymbolicLink() && !BLOCKED_SEGMENTS.has(entry.name.toLowerCase()) && !BLOCKED_FILE.test(entry.name));
    return { path, entries: entries.slice(0, 200).map(entry => ({ name: entry.name, type: entry.isDirectory() ? "directory" : entry.isFile() ? "file" : "other" })).filter(entry => entry.type !== "other") };
  }

  readFile(directory: string, file: string) {
    const path = this.filePath(directory, file, true), stat = statSync(path);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error("仅支持读取不超过 128 KiB 的普通文本文件");
    const content = readFileSync(path);
    if (content.includes(0)) throw new Error("不支持读取二进制文件");
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(content); }
    catch { throw new Error("文件不是有效的 UTF-8 文本"); }
    return { path: this.displayPath(directory, file), content: text, bytes: content.byteLength, sha256: sha256(content) };
  }

  writeFile(directory: string, file: string, content: string, expectedSha256: string | null) {
    if (typeof content !== "string" || content.includes("\0") || Buffer.byteLength(content, "utf8") > MAX_FILE_BYTES) throw new Error("文件内容必须是有效文本且不能超过 128 KiB");
    if (expectedSha256 !== null && (typeof expectedSha256 !== "string" || !/^[a-f0-9]{64}$/.test(expectedSha256))) throw new Error("expectedSha256 必须是文件读取时返回的摘要，或 null（新文件）");
    const target = this.filePath(directory, file, false), parent = dirname(target), exists = existsSync(target);
    if (exists) {
      const stat = lstatSync(target);
      if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("只允许更新普通文件，不能覆盖符号链接或特殊文件");
      if (expectedSha256 === null || sha256(readFileSync(target)) !== expectedSha256) throw new Error("文件已变化或未先读取；请重新读取后再修改");
    } else if (expectedSha256 !== null) throw new Error("文件已不存在；请按新文件重新创建");
    const temp = join(parent, `.math-machine-write-${randomUUID()}`), mode = exists ? statSync(target).mode & 0o777 : 0o644;
    try {
      writeFileSync(temp, content, { flag: "wx", mode });
      if (exists && sha256(readFileSync(target)) !== expectedSha256) throw new Error("文件在写入期间发生变化；本次修改未应用");
      if (exists) renameSync(temp, target);
      else { linkSync(temp, target); unlinkSync(temp); }
    } finally { if (existsSync(temp)) unlinkSync(temp); }
    return { status: "succeeded", path: this.displayPath(directory, file), bytes: Buffer.byteLength(content, "utf8"), sha256: sha256(content) };
  }

  async validateFile(directory: string, file: string, signal: AbortSignal) {
    const path = this.filePath(directory, file, true), extension = file.slice(file.lastIndexOf(".")).toLowerCase();
    const fileStat = statSync(path);
    if (!fileStat.isFile() || fileStat.size > MAX_FILE_BYTES) throw new Error("仅支持验证不超过 128 KiB 的普通文本文件");
    if ([".md", ".markdown", ".tex"].includes(extension)) {
      const source = readFileSync(path, "utf8");
      if (source.includes("\0")) throw new Error("不支持验证二进制文件");
      const issues = extension === ".tex" ? this.validateTex(source) : this.validateMarkdown(source);
      return { status: issues.length ? "failed" : "succeeded", language: extension === ".tex" ? "latex-structure" : "markdown-structure", path: this.displayPath(directory, file), output: issues.join("\n") || (extension === ".tex" ? "大括号与环境结构检查通过（未运行 LaTeX 编译器）" : "Markdown 代码围栏检查通过") };
    }
    if (extension === ".js" || extension === ".mjs" || extension === ".cjs") {
      const result = await this.run(process.execPath, ["--check", path], dirname(path), signal);
      return { status: result.code === 0 ? "succeeded" : "failed", language: "javascript", path: this.displayPath(directory, file), output: result.output.slice(0, 8192) || (result.code === 0 ? "语法检查通过" : "语法检查失败") };
    }
    if (extension === ".py") {
      const source = readFileSync(path, "utf8");
      const python = process.env.MATH_MACHINE_PYTHON ?? "python3";
      const result = await this.run(python, ["-I", "-S", "-c", "import ast,sys; ast.parse(sys.stdin.read(), filename=sys.argv[1]); print('syntax ok')", basename(path)], dirname(path), signal, source);
      return { status: result.code === 0 ? "succeeded" : "failed", language: "python", path: this.displayPath(directory, file), output: result.output.slice(0, 8192) || (result.code === 0 ? "语法检查通过" : "语法检查失败") };
    }
    throw new Error("检查仅支持 JavaScript/Python 语法，或 Markdown/TeX 结构；不会执行代码");
  }

  private validateMarkdown(source: string) {
    let fence: { character: string; length: number; line: number } | null = null;
    const issues: string[] = [];
    source.split(/\r?\n/).forEach((line, index) => {
      const match = line.match(/^\s*(`{3,}|~{3,})/); if (!match) return;
      const marker = match[1]!, current = { character: marker[0]!, length: marker.length, line: index + 1 };
      if (!fence) fence = current;
      else if (current.character === fence.character && current.length >= fence.length) fence = null;
    });
    const openFence = fence as { character: string; length: number; line: number } | null;
    if (openFence) issues.push(`未闭合代码围栏（第 ${openFence.line} 行）`);
    return issues;
  }

  private validateTex(source: string) {
    const issues: string[] = [], environments: Array<{ name: string; line: number }> = [];
    let depth = 0, braceLine = 1;
    source.split(/\r?\n/).forEach((raw, index) => {
      const lineNumber = index + 1, line = raw.replace(/(?<!\\)%.*$/, "");
      for (let i = 0; i < line.length; i++) {
        if (line[i] === "\\") { i++; continue; }
        if (line[i] === "{") { if (depth++ === 0) braceLine = lineNumber; }
        else if (line[i] === "}" && --depth < 0) { issues.push(`多余的右大括号（第 ${lineNumber} 行）`); depth = 0; }
      }
      const expression = /\\(begin|end)\{([^}]+)\}/g; let match: RegExpExecArray | null;
      while ((match = expression.exec(line))) {
        if (match[1] === "begin") environments.push({ name: match[2]!, line: lineNumber });
        else {
          const open = environments.pop();
          if (!open) issues.push(`没有对应 begin 的 end{${match[2]}}（第 ${lineNumber} 行）`);
          else if (open.name !== match[2]) issues.push(`环境不匹配：begin{${open.name}}（第 ${open.line} 行）与 end{${match[2]}}（第 ${lineNumber} 行）`);
        }
      }
    });
    if (depth > 0) issues.push(`未闭合左大括号（第 ${braceLine} 行）`);
    for (const open of environments) issues.push(`未闭合环境 begin{${open.name}}（第 ${open.line} 行）`);
    return issues;
  }

  private displayPath(directory: string, file: string) {
    const base = this.normalizeDirectory(directory), child = safeRelativePath(file);
    return [base === "." ? "" : base, child].filter(Boolean).join("/");
  }

  private filePath(directory: string, file: string, mustExist: boolean) {
    const display = this.displayPath(directory, file);
    return this.resolveInside(display, mustExist);
  }

  private resolveInside(path: string, mustExist: boolean) {
    const normalized = safeRelativePath(path, true), absolute = resolve(this.root, ...normalized.split("/").filter(Boolean));
    const relativePath = relative(this.root, absolute);
    if (relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) throw new Error("路径超出已选择的工作区");
    let current = this.root;
    for (const part of relativePath.split(sep).filter(Boolean)) {
      current = join(current, part);
      if (!existsSync(current)) {
        if (mustExist) throw new Error("工作区路径不存在");
        continue;
      }
      const stat = lstatSync(current);
      if (stat.isSymbolicLink()) throw new Error("工作区不跟随符号链接");
    }
    if (mustExist && !existsSync(absolute)) throw new Error("工作区路径不存在");
    if (!mustExist && !existsSync(dirname(absolute))) throw new Error("目标目录不存在；请先选择已存在的目录");
    return absolute;
  }

  private run(command: string, args: string[], cwd: string, signal: AbortSignal, input?: string): Promise<{ code: number; output: string }> {
    return new Promise((resolvePromise, reject) => {
      signal.throwIfAborted();
      const child = spawn(command, args, { cwd, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, env: { PATH: process.env.PATH ?? "", LANG: "C.UTF-8", PYTHONIOENCODING: "utf-8" } });
      let output = "", settled = false;
      const finish = (error?: Error, code = 1) => { if (settled) return; settled = true; clearTimeout(timer); signal.removeEventListener("abort", abort); error ? reject(error) : resolvePromise({ code, output }); };
      const abort = () => { child.kill("SIGKILL"); finish(new Error("验证已取消")); };
      const timer = setTimeout(() => { child.kill("SIGKILL"); finish(new Error("语法检查超时")); }, 10_000);
      child.stdout.setEncoding("utf8"); child.stderr.setEncoding("utf8");
      child.stdout.on("data", chunk => { if (output.length < 8192) output += chunk.slice(0, 8192 - output.length); });
      child.stderr.on("data", chunk => { if (output.length < 8192) output += chunk.slice(0, 8192 - output.length); });
      child.once("error", error => finish(new Error(`语法检查工具不可用：${error.message}`)));
      child.once("close", code => finish(undefined, code ?? 1));
      signal.addEventListener("abort", abort, { once: true });
      child.stdin.end(input);
    });
  }
}
