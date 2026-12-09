import type { Agent, AgentMessage } from "@earendil-works/pi-agent-core";
import { errorStream } from "../runtime/error-stream.js";
import { digest } from "../storage/store.js";

export interface WorkbenchAgentLimits {
  maxRequests: number;
  maxToolCalls: number;
  maxTimeMs: number;
  maxContextBytes: number;
}
export interface WorkbenchAgentUsage { requests: number; toolCalls: number; stopReason: string | null }
export const DEFAULT_WORKBENCH_AGENT_LIMITS: WorkbenchAgentLimits = {
  maxRequests: 16, maxToolCalls: 64, maxTimeMs: 10 * 60 * 1000, maxContextBytes: 96 * 1024,
};

/** Drop only complete older exchanges, never an in-flight call/result pair or
 * a piece of the current mathematical input. Durable evidence is read via tools. */
export function compactWorkbenchContext(messages: AgentMessage[], maxBytes: number): AgentMessage[] {
  const size = (value: AgentMessage[]) => Buffer.byteLength(JSON.stringify(value), "utf8");
  if (size(messages) <= maxBytes) return messages;
  const system = messages.filter(message => message.role === "system");
  const groups: AgentMessage[][] = [];
  for (const message of messages) {
    if (message.role === "system") continue;
    if (message.role === "user" || !groups.length) groups.push([]);
    groups.at(-1)!.push(message);
  }
  const notice: AgentMessage = { role: "user", content: "[上下文容量提示] 较早的完整对话已从本次模型输入省略，不代表已被证明或执行。持久化研究计划、文档和证据仍可通过研究工具读取；若缺少必要假设，请询问用户，不得自行补造。", timestamp: 0 };
  let retained: AgentMessage[] = [];
  for (let index = groups.length - 1; index >= 0; index--) {
    const candidate = [...system, notice, ...groups[index]!, ...retained];
    if (size(candidate) > maxBytes) {
      if (!retained.length) throw new Error("当前数学输入或工具结果超过上下文容量；请拆分输入，必要条件不会被截断");
      break;
    }
    retained = [...groups[index]!, ...retained];
  }
  if (!retained.length) throw new Error("Agent 上下文超过容量限制");
  return [...system, notice, ...retained];
}

/** Enforce limits at request/tool dispatch, including on injected Pi agents. */
export function boundWorkbenchAgent(agent: Agent, overrides: Partial<WorkbenchAgentLimits> = {}, onSettled?: (usage: WorkbenchAgentUsage) => void) {
  const limits = { ...DEFAULT_WORKBENCH_AGENT_LIMITS, ...overrides };
  for (const value of Object.values(limits)) if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid workbench Agent limit");
  if (limits.maxContextBytes < 4096) throw new Error("Workbench Agent context limit must be at least 4096 bytes");
  const usage: WorkbenchAgentUsage = { requests: 0, toolCalls: 0, stopReason: null };
  const originalStream = agent.streamFunction, beforeToolCall = agent.beforeToolCall, afterToolCall = agent.afterToolCall, transformContext = agent.transformContext;
  // Per-run fingerprints only: never retain raw tool arguments or credentials.
  const failedCalls = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  agent.streamFunction = (model, context, options) => {
    if (options?.signal?.aborted || usage.stopReason) return errorStream(model, usage.stopReason ?? "Agent 已停止", true);
    if (usage.requests >= limits.maxRequests) {
      usage.stopReason = "Agent 模型请求预算耗尽"; return errorStream(model, usage.stopReason);
    }
    if (Buffer.byteLength(JSON.stringify(context), "utf8") > limits.maxContextBytes) {
      usage.stopReason = "Agent 完整请求超过上下文容量"; return errorStream(model, usage.stopReason);
    }
    usage.requests++;
    return originalStream(model, context, options);
  };
  agent.beforeToolCall = async (context, signal) => {
    if (signal?.aborted || usage.stopReason) return { block: true, reason: usage.stopReason ?? "Agent 已停止", terminate: true };
    if (usage.toolCalls >= limits.maxToolCalls) {
      usage.stopReason = "Agent 工具调用预算耗尽";
      return { block: true, reason: usage.stopReason, terminate: true };
    }
    const decision = await beforeToolCall?.(context, signal);
    if (signal?.aborted || usage.stopReason) return { block: true, reason: usage.stopReason ?? "Agent 已停止", terminate: true };
    if (!decision?.block && (failedCalls.get(digest({ name: context.toolCall.name, args: context.args })) ?? 0) >= 2) {
      return { block: true, reason: "同一工具与相同参数已连续失败两次，本次运行不再重复执行。请依据错误修正参数、改用其他已授权工具，或向用户说明缺少的条件；不要把被阻止的调用当作成功。" };
    }
    if (!decision?.block) usage.toolCalls++;
    return decision;
  };
  agent.afterToolCall = async (context, signal) => {
    const key = digest({ name: context.toolCall.name, args: context.args });
    try {
      const result = await afterToolCall?.(context, signal);
      const details = (result?.details ?? context.result.details) as { status?: string; verificationState?: string } | undefined;
      const failed = (result?.isError ?? context.isError) || details?.status === "failed" || details?.status === "unavailable" || details?.verificationState === "failed";
      if (failed) failedCalls.set(key, (failedCalls.get(key) ?? 0) + 1); else failedCalls.delete(key);
      return result;
    } catch (error) {
      failedCalls.set(key, (failedCalls.get(key) ?? 0) + 1);
      throw error;
    }
  };
  agent.transformContext = async (messages, signal) => {
    try { return compactWorkbenchContext(await transformContext?.(messages, signal) ?? messages, limits.maxContextBytes - 1024); }
    catch (error) { usage.stopReason = "Agent 当前数学输入或工具结果超过上下文容量"; throw error; }
  };
  agent.subscribe(event => {
    if (event.type === "agent_start") {
      usage.requests = 0; usage.toolCalls = 0; usage.stopReason = null;
      failedCalls.clear();
      timer = setTimeout(() => { usage.stopReason = "Agent 活动时间预算耗尽"; agent.abort(); }, limits.maxTimeMs);
      timer.unref();
    }
    if (event.type === "agent_end") { clearTimeout(timer); onSettled?.({ ...usage }); }
  });
  return usage;
}
