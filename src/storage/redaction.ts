export function redactor(secrets: string[] = [], env: NodeJS.ProcessEnv = process.env, options: { truncatePublicText?: boolean; redactPaths?: boolean; preserveStructuralPaths?: boolean } = {}) {
  const values = [...new Set([...secrets, ...Object.entries(env).filter(([name]) => /(?:API_KEY|TOKEN|SECRET|PASSWORD)$/.test(name)).map(([, value]) => value ?? "")])].filter(Boolean).sort((a, b) => b.length - a.length);
  const environmentNames = new Set(Object.keys(env).map(name => name.toUpperCase()));
  const environmentPattern = environmentNames.size ? new RegExp(`\\b(?:${[...environmentNames].map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\s*[:=]\\s*(?:"[^"]*"|'[^']*'|[^\\s,;]+)`, "gi") : null;
  const scrub = (input: string, limit = 32_768, redactPaths = options.redactPaths !== false) => {
    let text = input;
    for (const secret of values) text = text.split(secret).join("[REDACTED]");
    text = text
      .replace(/(Bearer\s+)[^\s"']+/gi, "$1[REDACTED]")
      .replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g, "[REDACTED]")
      .replace(/\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*["']?[^\s,"'&]+/gi, match => `${match.slice(0, match.search(/[:=]/) + 1)} [REDACTED]`)
      .replace(environmentPattern ?? /$^/g, match => `${match.slice(0, match.search(/[:=]/) + 1)}[REDACTED]`);
    if (redactPaths) text = text
      .replace(/(^|[\s("'=,])\/(?:[^\s`"'<>:]+\/)*[^\s`"'<>:]+/g, "$1[REDACTED_PATH]")
      .replace(/[A-Za-z]:\\[^\s`"']+/g, "[REDACTED_PATH]");
    return text.length > limit ? text.slice(0, limit) + "…[TRUNCATED]" : text;
  };
  const visit = (value: any, key = ""): any => {
    if (value instanceof Error) return scrub(`${value.name}: ${value.message}`, 4096);
    // `reasoning` is also a public pricing dimension.  Keep numeric rates while
    // still removing textual hidden reasoning.  Structural signatures/digests
    // are integrity metadata, not credentials; only the explicit thinking
    // signature field is private.
    if ((key === key.toUpperCase() && environmentNames.has(key)) || /^(?:authorization|proxy[_-]?authorization|api[_-]?key|password|secret|credentials?|access[_-]?token|refresh[_-]?token|environment|env(?:ironment)?(?:vars?)?|thinking|chain[_-]?of[_-]?thought|thinkingSignature)$/i.test(key) || /^reasoning$/i.test(key) && typeof value !== "number") return "[REDACTED]";
    if (value && typeof value === "object" && ["thinking", "reasoning"].includes(value.type)) return undefined;
    if (typeof value === "string") {
      // These are authoritative structural references used by recovery and
      // local audit tooling.  Redacting them changes integrity digests and
      // makes a persisted run impossible to reopen; free-form text remains
      // path-scrubbed by default.
      const structuralPath = options.preserveStructuralPaths && (key === "runRoot" || key === "directory");
      return scrub(value, /error|stderr/i.test(key) ? 4096 : options.truncatePublicText === false ? Infinity : 32_768, structuralPath ? false : undefined);
    }
    if (Array.isArray(value)) return value.map(v => visit(v)).filter(v => v !== undefined);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => {
      const clean = visit(v, k); return clean === undefined ? [] : [[k, clean]];
    }));
    return value;
  };
  return visit;
}

/** Hold incomplete words/credential prefixes so splitting a secret across model
 * deltas cannot bypass the same redaction used for final responses. */
export function streamingRedactor(secrets: string[] = [], env: NodeJS.ProcessEnv = process.env) {
  const scrub = redactor(secrets, env, { truncatePublicText: false });
  const values = [...secrets, ...Object.entries(env).filter(([name]) => /(?:API_KEY|TOKEN|SECRET|PASSWORD)$/.test(name)).map(([, value]) => value ?? "")];
  const tail = Math.max(256, ...values.map(value => value.length + 64), ...Object.keys(env).map(name => name.length + 64));
  const names = ["Bearer", "api[_-]?key", "access[_-]?token", "secret", "password", ...Object.keys(env).map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))];
  const dangling = new RegExp(`\\b(?:${names.join("|")})\\s*[:=]?\\s*$`, "i");
  let buffer = "";
  const flush = (final: boolean) => {
    let end = final ? buffer.length : Math.max(0, buffer.length - tail);
    if (!final) {
      while (end > 0 && !/\s/.test(buffer[end - 1]!)) end--;
      for (const secret of values) {
        if (!secret) continue;
        let start = buffer.indexOf(secret, Math.max(0, end - secret.length));
        while (start >= 0 && start < end) {
          if (start + secret.length > end) { end = start; break; }
          start = buffer.indexOf(secret, start + 1);
        }
      }
      const match = buffer.slice(0, end).match(dangling);
      if (match?.index !== undefined) end = match.index;
    }
    const text = buffer.slice(0, end); buffer = buffer.slice(end);
    return text ? String(scrub(text)) : "";
  };
  return { push(text: string) { buffer += text; return flush(false); }, finish() { return flush(true); } };
}
