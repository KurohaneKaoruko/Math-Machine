import { Agent, type AgentEvent, type AgentMessage, type AgentTool, type StreamFn } from "@earendil-works/pi-agent-core";
import { createModels, fauxProvider, type AssistantMessage, type Model } from "@earendil-works/pi-ai";
import { compile } from "@earendil-works/pi-schema";
import type { Role } from "../domain/schemas.js";
import { runtimeIdentity } from "../runtime/identity.js";
import { errorStream } from "../runtime/error-stream.js";
import { randomUUID } from "node:crypto";
import type { FauxResponseStep } from "@earendil-works/pi-ai/providers/faux";

export interface Driver {
  model: Model<any>;
  streamFn: StreamFn;
  origin: "mock" | "live";
  requestPolicy?: { maxOutputTokens: number; timeoutMs: number; transport: "mock" | "openai-http"; pricing?: import("../runtime/pricing.js").PricingPolicy };
}

/** 每个 handle 拥有自己的响应队列，不能在并发 Agent 之间共享。 */
export function scriptedDriver(responses: FauxResponseStep[], providerId: string): Driver {
  const faux = fauxProvider({ provider: providerId });
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  return { model: faux.getModel(), streamFn: models.streamSimple.bind(models), origin: "mock", requestPolicy: { maxOutputTokens: 2048, timeoutMs: 30000, transport: "mock" } };
}

export class RoleExecutionError extends Error {
  constructor(message: string, readonly reason: string) { super(message); this.name = "RoleExecutionError"; }
}

export interface RoleOptions {
  role: Role;
  taskId: string;
  systemPrompt: string;
  context: unknown;
  driver: Driver;
  tools?: AgentTool<any>[];
  signal?: AbortSignal;
  maxTurns?: number;
  maxOutputRepairs?: number;
  cleanupTimeoutMs?: number;
  outputSchema?: object;
  onEvent?: (event: AgentEvent, signal: AbortSignal) => void | Promise<void>;
  beforeRequest?: () => void | Promise<void>;
  session?: PiRoleSession;
}

/** 仅单角色基线在同一运行内复用；私有会话不序列化或跨运行传递。 */
export class PiRoleSession { agent?: Agent; readonly instanceId = randomUUID(); role?: Role; systemPrompt?: string; runKey?: string }

export interface RoleResult {
  instanceId: string;
  taskId: string;
  role: Role;
  origin: "mock" | "live";
  output: unknown;
  turns: number;
  outputRepairs: number;
  events: string[];
  transcript: AgentMessage[];
}

/** 仅管理角色生命周期与输出边界；所有模型/工具续跑均由 Pi Agent 完成。 */
export async function executeRole(options: RoleOptions): Promise<RoleResult> {
  runtimeIdentity();
  const maxTurns = options.maxTurns ?? 12;
  const maxRepairs = options.maxOutputRepairs ?? 1;
  if (options.cleanupTimeoutMs !== undefined && (!Number.isSafeInteger(options.cleanupTimeoutMs) || options.cleanupTimeoutMs < 1)) throw new Error("Invalid role cleanup limit");
  if (!Number.isSafeInteger(maxTurns) || maxTurns < 1 || !Number.isSafeInteger(maxRepairs) || maxRepairs < 0) {
    throw new Error("Invalid role turn/repair limit");
  }
  options.signal?.throwIfAborted();
  let turns = 0;
  const session = options.session;
  if (session?.role && (session.role !== options.role || session.systemPrompt !== options.systemPrompt)) throw new Error("Single Pi session cannot acquire another role/prompt");
  const instanceId = session?.instanceId ?? randomUUID();
  const events: string[] = [];
  const streamFn: StreamFn = async (model, context, request) => {
    try { return await options.driver.streamFn(model, context, request); }
    catch (error) { return errorStream(model, error, request?.signal?.aborted); }
  };
  const agent = session?.agent ?? new Agent({
    initialState: { model: options.driver.model, systemPrompt: options.systemPrompt, tools: options.tools ?? [] },
    streamFn,
    identity: { attribution: null },
  });
  if (session) { session.agent = agent; session.role = options.role; session.systemPrompt = options.systemPrompt; }
  agent.state.model = options.driver.model; agent.state.tools = options.tools ?? []; agent.streamFunction = streamFn;
  agent.prepareRequest = async () => {
      if (turns >= maxTurns) throw new RoleExecutionError("Pi turn budget exhausted", "turn_limit");
      await options.beforeRequest?.();
  };
  agent.finishTurn = async () => { turns++; if (turns >= maxTurns) return { action: "end" }; };
  const unsubscribe = agent.subscribe(async (event, signal) => {
    if (event.type !== "message_update" && event.type !== "tool_execution_update") events.push(event.type);
    await options.onEvent?.(event, signal);
  });
  const abort = () => agent.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  try {
    await agent.prompt(JSON.stringify(options.context));
    const validator = options.outputSchema ? compile(options.outputSchema) : undefined;
    for (let repair = 0; ; repair++) {
      options.signal?.throwIfAborted();
      const last = [...agent.state.messages].reverse().find(m => m.role === "assistant") as AssistantMessage | undefined;
      if (!last || last.stopReason !== "stop") {
        throw new RoleExecutionError(`Role ${options.role} did not produce a complete response`, last?.stopReason ?? "missing_response");
      }
      const text = last.content.filter(b => b.type === "text").map(b => b.text).join("");
      let output: unknown;
      let valid = false;
      try { output = JSON.parse(text); valid = !validator || validator.check(output); } catch { /* 有界输出修复，不执行半截输出。 */ }
      if (valid) {
        return {
          instanceId, taskId: options.taskId, role: options.role, origin: options.driver.origin, output, turns, outputRepairs: repair, events,
          transcript: agent.state.messages.map(m => m.role === "assistant" ? { ...m, content: m.content.filter(b => b.type !== "thinking"), errorMessage: undefined } : structuredClone(m)),
        };
      }
      if (repair >= maxRepairs || turns >= maxTurns) throw new RoleExecutionError("Invalid structured role output", "invalid_output");
      await agent.prompt("上一次输出未通过结构校验。仅返回符合要求的完整 JSON，不得声称已完成未经执行的操作。");
    }
  } finally {
    options.signal?.removeEventListener("abort", abort);
    if (options.signal?.aborted) agent.abort();
    let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await (options.cleanupTimeoutMs === undefined ? agent.waitForIdle() : Promise.race([
        agent.waitForIdle(),
        new Promise<never>((_, reject) => { cleanupTimer = setTimeout(() => { agent.abort(); reject(new RoleExecutionError("Pi cleanup deadline exceeded", "cleanup_timeout")); }, options.cleanupTimeoutMs); }),
      ]));
    } finally { if (cleanupTimer) clearTimeout(cleanupTimer); unsubscribe(); }
  }
}
