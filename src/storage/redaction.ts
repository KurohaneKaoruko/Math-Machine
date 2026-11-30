export function redactor(secrets: string[] = [], env: NodeJS.ProcessEnv = process.env, options: { truncatePublicText?: boolean } = {}) {
  const values = [...new Set([...secrets, ...Object.entries(env).filter(([name]) => /(?:API_KEY|TOKEN|SECRET|PASSWORD)$/.test(name)).map(([, value]) => value ?? "")])].filter(Boolean).sort((a, b) => b.length - a.length);
  const scrub = (input: string, limit = 32_768) => {
    let text = input;
    for (const secret of values) text = text.split(secret).join("[REDACTED]");
    text = text.replace(/(Bearer\s+)[^\s"']+/gi, "$1[REDACTED]").replace(/\bsk-[A-Za-z0-9_-]{8,}/g, "[REDACTED]");
    return text.length > limit ? text.slice(0, limit) + "…[TRUNCATED]" : text;
  };
  const visit = (value: any, key = ""): any => {
    if (value instanceof Error) return scrub(`${value.name}: ${value.message}`, 4096);
    if (/^(?:authorization|apiKey|password|secret|accessToken|refreshToken|thinking|thinkingSignature|signature)$/i.test(key)) return "[REDACTED]";
    if (value && typeof value === "object" && value.type === "thinking") return undefined;
    if (typeof value === "string") return scrub(value, /error|stderr/i.test(key) ? 4096 : options.truncatePublicText === false ? Infinity : 32_768);
    if (Array.isArray(value)) return value.map(v => visit(v)).filter(v => v !== undefined);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => {
      const clean = visit(v, k); return clean === undefined ? [] : [[k, clean]];
    }));
    return value;
  };
  return visit;
}
