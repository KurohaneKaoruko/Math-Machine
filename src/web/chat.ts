import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import { randomUUID } from "node:crypto";
import { createMathWorkbenchRegistry, registerProjectWorkspaceTools, registerWorkbenchResearchTools, type WorkbenchToolRegistry } from "../research/workbench-tools.js";
import { WorkbenchStore } from "../storage/workbench-store.js";
import { redactor, streamingRedactor } from "../storage/redaction.js";
import { createWorkbenchAgent, type WorkbenchAgentConfig, type WorkbenchModelApi } from "../agents/workbench-agent.js";
import { ResearchPlanManager } from "../research/orchestration.js";
import { ResearchAggregator } from "../research/aggregation.js";
import { ResearchDocumentManager } from "../research/documents.js";
import { ResearchDelegator } from "../research/delegation.js";
import { LiteratureService } from "../research/literature.js";
import type { LeanEnvironmentConfig } from "../research/workbench-schemas.js";
import { readWorkbenchContext } from "../research/workbench-context.js";
import { readResearchEvidence, readResearchTask } from "../research/workbench-inspection.js";
import { boundWorkbenchAgent, type WorkbenchAgentUsage, type WorkbenchAgentLimits } from "../agents/workbench-runtime.js";
import { ProjectWorkspace } from "../research/project-workspace.js";

const SESSION_TTL_MS = 4 * 60 * 60 * 1000;
const MAX_SESSIONS = 64;
const MAX_TURNS = 48;
const MAX_USER_CHARS = 8000;

interface ChatSession {
  id: string; workspaceId?: string; agent: Agent; tools: AgentTool<any>[]; usage: WorkbenchAgentUsage; apiKey: string; model: string; baseUrl: string; api: WorkbenchModelApi;
  providerId?: string; providerName?: string; workingDirectory: string; allowWorkspaceWrites: boolean; turns: number; active: boolean; stopRequested?: boolean; lastUsedAt: number; persisted: boolean;
}
export interface ChatSessionView { sessionId: string; model: string; baseUrl: string; api: WorkbenchModelApi; providerId?: string; providerName?: string; workingDirectory: string; allowWorkspaceWrites: boolean; turns: number }
export interface ChatVisibleMessage { role: "user" | "assistant"; text: string; activity?: Array<Extract<ChatEvent, { type: "tool" }>>; incomplete?: boolean; activityTruncated?: boolean }
export interface ChatSessionState extends ChatSessionView { messages: ChatVisibleMessage[]; active: boolean; requiresConfig?: boolean }
export interface ChatSessionSummary extends ChatSessionView { active: boolean; requiresConfig?: boolean; title?: string; preview?: string }
export interface ManagedChatProvider {
  id: string; name: string; api: WorkbenchModelApi; baseUrl: string; models: string[]; defaultModel: string | null;
  requiresKey: boolean; hasApiKey: boolean; maxOutputTokens: number; createdAt: string; updatedAt: string;
}
interface PrivateChatProvider extends Omit<ManagedChatProvider, "hasApiKey"> { apiKey: string }
const CHAT_MODEL_APIS = ["openai-responses", "openai-completions", "anthropic-messages", "google-generative-ai", "mistral-conversations"] as const;
export type ChatEvent =
  | { type: "token"; text: string }
  | { type: "tool"; name: string; callId?: string; status: "running" | "done" | "error"; kind: "calculation" | "literature" | "formal" | "research"; evidenceId?: string; verificationState?: "unverified" | "computed" | "formal" | "stale" | "failed" | "unavailable" }
  | { type: "progress"; phase: "starting" | "generating" | "finishing" | "stopped" }
  | { type: "citation"; citationId: string; title: string; url?: string; contentStatus?: "metadata" | "fetched" | "unavailable"; contentUntrusted?: boolean };
export interface ChatAgentConfig extends WorkbenchAgentConfig { history?: Array<{ role: "user" | "assistant"; text: string }> }
export interface ChatSessionManagerOptions {
  createAgent?: (config: ChatAgentConfig, tools: AgentTool<any>[]) => Agent;
  store?: WorkbenchStore;
  workspaceId?: string;
  workspaceRoot?: string;
  projectWorkspace?: ProjectWorkspace;
  literature?: LiteratureService;
  lean?: { config: LeanEnvironmentConfig };
  agentLimits?: Partial<WorkbenchAgentLimits>;
}

function normalizeBaseUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2048) throw new Error("请输入有效的模型 API 地址");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("API 地址必须是完整的 http(s) URL"); }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("API 地址只支持 HTTP 或 HTTPS");
  if (url.username || url.password || url.search || url.hash) throw new Error("API 地址不能包含账号、密码、查询参数或片段");
  if (url.protocol === "http:" && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(url.hostname)) throw new Error("非本机 API 地址必须使用 HTTPS");
  return url.toString().replace(/\/+$/, "");
}
function toolKind(name: string): "calculation" | "literature" | "formal" | "research" {
  if (name.startsWith("literature")) return "literature";
  if (name.startsWith("lean")) return "formal";
  if (name === "math_calculate") return "calculation";
  return "research";
}
function assistantText(agent: Agent) {
  const message = [...agent.state.messages].reverse().find(item => item.role === "assistant") as any;
  return message?.content?.filter((part: any) => part.type === "text").map((part: any) => part.text).join("") ?? "";
}

export class ChatSessionManager {
  private readonly sessions = new Map<string, ChatSession>();
  private readonly delegators = new Map<string, ResearchDelegator>();
  private readonly providers = new Map<string, PrivateChatProvider>();
  private readonly childConfigs = new Map<string, { current: ChatAgentConfig }>();
  private providersLoaded = false;
  private readonly projectWorkspace: ProjectWorkspace;
  constructor(private readonly options: ChatSessionManagerOptions = {}) { this.projectWorkspace = options.projectWorkspace ?? new ProjectWorkspace(options.workspaceRoot); }

  create(value: unknown): ChatSessionView { return this.createSession(this.validateConfig(value)); }

  createFromProvider(providerId: string, model: string) {
    this.ensureProvidersLoaded();
    const provider = this.requireProvider(providerId), selectedModel = this.validateProviderModel(provider, model);
    if (provider.requiresKey && !provider.apiKey) throw new Error("此提供商需要重新配置 API Key");
    const config = this.providerConfig(provider, selectedModel);
    return this.createSession(config, randomUUID(), 0, { id: provider.id, name: provider.name });
  }

  listProviders(): ManagedChatProvider[] { this.ensureProvidersLoaded(); return [...this.providers.values()].map(provider => this.publicProvider(provider)); }

  addProvider(value: unknown): ManagedChatProvider {
    this.ensureProvidersLoaded();
    const input = this.providerInput(value);
    const timestamp = new Date().toISOString(), provider: PrivateChatProvider = {
      id: randomUUID(), name: input.name, api: input.api, baseUrl: input.baseUrl, apiKey: input.apiKey,
      models: input.models, defaultModel: input.models[0] ?? null, requiresKey: input.requiresKey,
      maxOutputTokens: input.maxOutputTokens, createdAt: timestamp, updatedAt: timestamp,
    };
    if (provider.requiresKey && !provider.apiKey) throw new Error("请填写此提供商的 API Key；本地无认证服务可选择免 Key 模式");
    this.options.store?.saveChatProvider(this.publicProfile(provider));
    if (provider.apiKey) this.options.store?.registerSecret(provider.apiKey);
    this.providers.set(provider.id, provider);
    return this.publicProvider(provider);
  }

  updateProvider(providerId: string, value: unknown): ManagedChatProvider {
    this.ensureProvidersLoaded();
    const current = this.requireProvider(providerId);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("提供商配置格式不正确");
    const input = value as Record<string, unknown>;
    const name = input.name === undefined ? current.name : this.providerName(input.name);
    if (input.api !== undefined && (typeof input.api !== "string" || !(CHAT_MODEL_APIS as readonly string[]).includes(input.api))) throw new Error("请选择受支持的模型协议");
    const api = input.api === undefined ? current.api : input.api as WorkbenchModelApi;
    const baseUrl = input.baseUrl === undefined ? current.baseUrl : normalizeBaseUrl(input.baseUrl);
    if (input.requiresKey !== undefined && typeof input.requiresKey !== "boolean") throw new Error("requiresKey 必须是布尔值");
    const requiresKey = input.requiresKey === undefined ? current.requiresKey : input.requiresKey;
    const apiKey = input.clearApiKey === true ? "" : typeof input.apiKey === "string" && input.apiKey.trim() ? this.validateApiKey(input.apiKey) : current.apiKey;
    if (requiresKey && !apiKey) throw new Error("请重新填写此提供商的 API Key");
    if (!requiresKey && api !== "openai-responses" && api !== "openai-completions") throw new Error("该协议需要 API Key；只有 OpenAI 兼容服务可使用免 Key 模式");
    const models = input.models === undefined ? current.models : this.modelIds(input.models);
    const requestedDefault = input.defaultModel === undefined ? current.defaultModel : input.defaultModel === null ? null : this.validateProviderModel({ ...current, models }, input.defaultModel);
    const previousKey = current.apiKey;
    const updated: PrivateChatProvider = {
      ...current, name, api, baseUrl, requiresKey, apiKey, models,
      defaultModel: requestedDefault && models.includes(requestedDefault) ? requestedDefault : models[0] ?? null,
      maxOutputTokens: input.maxOutputTokens === undefined ? current.maxOutputTokens : this.outputLimit(input.maxOutputTokens),
      updatedAt: new Date().toISOString(),
    };
    this.options.store?.saveChatProvider(this.publicProfile(updated));
    if (previousKey !== apiKey) { if (previousKey) this.options.store?.unregisterSecret(previousKey); if (apiKey) this.options.store?.registerSecret(apiKey); }
    this.providers.set(providerId, updated);
    return this.publicProvider(updated);
  }

  removeProvider(providerId: string) {
    this.ensureProvidersLoaded();
    const provider = this.requireProvider(providerId);
    this.options.store?.deleteChatProvider(providerId);
    if (provider.apiKey) this.options.store?.unregisterSecret(provider.apiKey);
    this.providers.delete(providerId);
    return { deleted: true };
  }

  async discoverProviderModels(providerId: string): Promise<ManagedChatProvider> {
    const { models } = await this.previewProviderModels(providerId), provider = this.requireProvider(providerId);
    provider.models = [...new Set([...provider.models, ...models])].slice(0, 2048);
    provider.defaultModel ??= models[0] ?? null;
    provider.updatedAt = new Date().toISOString();
    this.options.store?.saveChatProvider(this.publicProfile(provider));
    return this.publicProvider(provider);
  }

  async previewProviderModels(providerId: string): Promise<{ models: string[] }> {
    this.ensureProvidersLoaded();
    const provider = this.requireProvider(providerId);
    if (provider.requiresKey && !provider.apiKey) throw new Error("请先为此提供商配置 API Key");
    const endpoint = this.modelListUrl(provider);
    const controller = new AbortController(), timeout = setTimeout(() => controller.abort(new Error("model list timeout")), 12_000);
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (provider.api === "anthropic-messages") { if (provider.apiKey) headers["x-api-key"] = provider.apiKey; headers["anthropic-version"] = "2023-06-01"; }
      else if (provider.api === "google-generative-ai") { if (provider.apiKey) headers["x-goog-api-key"] = provider.apiKey; }
      else if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
      const discovered: string[] = [], seen = new Set<string>();
      let pageUrl = new URL(endpoint);
      if (provider.api === "anthropic-messages") pageUrl.searchParams.set("limit", "1000");
      if (provider.api === "google-generative-ai") pageUrl.searchParams.set("pageSize", "1000");
      for (let page = 0; page < 8 && discovered.length < 2048; page++) {
        const response = await fetch(pageUrl, { method: "GET", headers, signal: controller.signal, redirect: "error" });
        if (!response.ok) throw new Error(`模型列表请求失败（HTTP ${response.status}）`);
        const declared = Number(response.headers.get("content-length") ?? 0);
        if (Number.isFinite(declared) && declared > 1_048_576) throw new Error("模型列表响应超过 1 MiB 限制");
        if (!response.body) throw new Error("提供商没有返回模型列表正文");
        const reader = response.body.getReader(), chunks: Uint8Array[] = []; let size = 0;
        try {
          while (true) {
            const { value, done } = await reader.read(); if (done) break;
            size += value.byteLength; if (size > 1_048_576) { await reader.cancel(); throw new Error("模型列表响应超过 1 MiB 限制"); }
            chunks.push(value);
          }
        } finally { reader.releaseLock(); }
        const bytes = new Uint8Array(size); let offset = 0;
        for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
        let payload: any;
        try { payload = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new Error("提供商返回的模型列表不是有效 JSON"); }
        const entries = provider.api === "google-generative-ai" ? payload.models : payload.data;
        if (!Array.isArray(entries)) throw new Error("提供商返回的模型列表格式不受支持");
        for (const entry of entries) {
          if (!entry || typeof entry !== "object") continue;
          if (provider.api === "google-generative-ai" && Array.isArray(entry.supportedGenerationMethods) && !entry.supportedGenerationMethods.includes("generateContent")) continue;
          const id = typeof entry.id === "string" ? entry.id : typeof entry.name === "string" ? entry.name.replace(/^models\//, "") : "";
          if (!id || seen.has(id)) continue;
          seen.add(id); discovered.push(id);
          if (discovered.length >= 2048) break;
        }
        const cursor = typeof payload.nextPageToken === "string" ? payload.nextPageToken
          : typeof payload.last_id === "string" ? payload.last_id
            : typeof payload.data?.at(-1)?.id === "string" ? payload.data.at(-1).id : "";
        if (payload.has_more !== true && !payload.nextPageToken) break;
        if (!cursor) break;
        if (provider.api === "google-generative-ai") pageUrl.searchParams.set("pageToken", cursor);
        else if (provider.api === "anthropic-messages") pageUrl.searchParams.set("after_id", cursor);
        else pageUrl.searchParams.set("after", cursor);
      }
      const validDiscovered = this.modelIds(discovered);
      if (!validDiscovered.length) throw new Error("没有发现可用的聊天模型；可在提供商配置中手动添加模型 ID");
      const current = this.requireProvider(providerId);
      if (current.api !== provider.api || current.baseUrl !== provider.baseUrl || current.apiKey !== provider.apiKey) throw new Error("模型列表获取期间连接已更改，请重新获取模型列表");
      return { models: validDiscovered };
    } catch (error) {
      if (controller.signal.aborted) throw new Error("获取模型列表超时或已取消");
      if (error instanceof Error && /模型列表|模型 ID/.test(error.message)) throw error;
      throw new Error("无法连接提供商或解析模型列表；请检查协议、API 地址和凭据");
    } finally { clearTimeout(timeout); }
  }

  list(): ChatSessionSummary[] {
    this.expireOldSessions();
    const current = [...this.sessions.values()].map(session => ({ ...this.view(session), active: session.active, title: this.firstUserMessage(session), preview: this.lastUserMessage(session) }));
    const persisted = this.options.store
      ? this.options.store.listSessions(this.options.workspaceId).filter(saved => !this.sessions.has(saved.id)).map(saved => ({ sessionId: saved.id, model: saved.model, baseUrl: "", api: "openai-responses" as const, providerName: saved.provider, workingDirectory: saved.workingDirectory ?? ".", allowWorkspaceWrites: saved.allowWorkspaceWrites ?? false, turns: Math.floor(saved.messageCount / 2), active: false, requiresConfig: true, title: this.options.store!.firstUserMessage(saved.id) ?? "", preview: this.options.store!.lastUserMessage(saved.id) ?? "" }))
      : [];
    return [...current, ...persisted];
  }

  private firstUserMessage(session: ChatSession): string {
    if (session.persisted && this.options.store) return this.options.store.firstUserMessage(session.id) ?? "";
    const message = session.agent.state.messages.find(item => item.role === "user") as any;
    const content = message?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("") : "";
    return this.sanitizeText(session, text);
  }

  private lastUserMessage(session: ChatSession): string {
    if (session.persisted && this.options.store) return this.options.store.lastUserMessage(session.id) ?? "";
    const message = [...session.agent.state.messages].reverse().find(item => item.role === "user") as any;
    const content = message?.content;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("") : "";
    return this.sanitizeText(session, text);
  }

  restore(sessionId: string, value: unknown): ChatSessionView {
    const saved = this.options.store?.getSession(sessionId);
    if (!saved) throw new Error("可恢复聊天会话不存在");
    const history = this.options.store?.listMessages(sessionId).filter(message => message.role === "user" || message.role === "assistant").map(message => ({ role: message.role as "user" | "assistant", text: message.text }));
    const input = value as Record<string, unknown>;
    let config: ChatAgentConfig, profile: { id: string; name: string } | undefined;
    if (input && typeof input.providerId === "string") {
      this.ensureProvidersLoaded();
      const provider = this.requireProvider(input.providerId), model = this.validateProviderModel(provider, input.model);
      if (provider.requiresKey && !provider.apiKey) throw new Error("此提供商需要重新配置 API Key");
      config = this.providerConfig(provider, model);
      profile = { id: provider.id, name: provider.name };
    } else config = this.validateConfig(value);
    return this.createSession({ ...config, history }, sessionId, saved.messageCount, profile);
  }

  private createSession(config: ChatAgentConfig, sessionId: string = randomUUID(), messageCount = 0, profile?: { id: string; name: string }): ChatSessionView {
    this.expireOldSessions();
    if (this.sessions.has(sessionId)) throw new Error("该聊天会话已在当前进程中恢复");
    if (this.sessions.size >= MAX_SESSIONS) throw new Error("当前聊天会话已满，请关闭不再使用的会话后重试");
    const saved = this.options.store?.getSession(sessionId) ?? null;
    const workspaceId = this.options.store ? saved?.workspaceId ?? this.ensureWorkspace(sessionId) : undefined;
    if (saved && this.options.store) {
      if (saved.active) this.options.store.setSessionActive(saved.id, false);
      const plans = new ResearchPlanManager(this.options.store);
      for (const plan of plans.list(saved.workspaceId)) if (plan.status === "running") plans.setStatus(plan.id, "paused");
    }
    const workingDirectory = saved?.workingDirectory ?? ".", allowWorkspaceWrites = saved?.allowWorkspaceWrites ?? false;
    const tools = this.toolsForChat(config, sessionId, workspaceId, workingDirectory, allowWorkspaceWrites), agent = this.options.createAgent ? this.options.createAgent(config, tools) : createWorkbenchAgent(config, tools);
    const usage = boundWorkbenchAgent(agent, this.options.agentLimits);
    const session: ChatSession = { id: sessionId, ...(workspaceId ? { workspaceId } : {}), agent, tools, usage, apiKey: config.apiKey, model: config.model, baseUrl: config.baseUrl, api: config.api ?? (config.protocol === "chat-completions" ? "openai-completions" : "openai-responses"), ...(profile ? { providerId: profile.id, providerName: profile.name } : {}), workingDirectory, allowWorkspaceWrites, turns: Math.floor(messageCount / 2), active: false, lastUsedAt: Date.now(), persisted: false };
    this.childConfigs.set(sessionId, { current: config });
    if (this.options.store && !this.options.store.getSession(session.id)) {
      this.options.store.createSession({ id: session.id, workspaceId: workspaceId!, model: this.sanitizeText(session, config.model), provider: this.sanitizeText(session, profile?.name ?? "custom") }); session.persisted = true;
    } else if (this.options.store) session.persisted = true;
    if (config.apiKey) this.options.store?.registerSecret(config.apiKey);
    this.sessions.set(session.id, session); return this.view(session);
  }

  switchModel(sessionId: string, providerId: string, model: string) {
    this.ensureProvidersLoaded();
    const session = this.require(sessionId);
    if (session.active) throw new Error("生成期间不能切换模型；请先停止或等待回复结束");
    const provider = this.requireProvider(providerId), selectedModel = this.validateProviderModel(provider, model);
    if (provider.requiresKey && !provider.apiKey) throw new Error("此提供商需要重新配置 API Key");
    const config = this.providerConfig(provider, selectedModel);
    const tools = this.toolsForChat(config, sessionId, session.workspaceId, session.workingDirectory, session.allowWorkspaceWrites);
    const nextAgent = this.options.createAgent ? this.options.createAgent(config, tools) : createWorkbenchAgent(config, tools);
    nextAgent.state.messages = this.handoffMessages(session.agent.state.messages);
    const nextUsage = boundWorkbenchAgent(nextAgent, this.options.agentLimits);
    if (session.apiKey !== config.apiKey) {
      if (session.apiKey) this.options.store?.unregisterSecret(session.apiKey);
      if (config.apiKey) this.options.store?.registerSecret(config.apiKey);
    }
    session.agent = nextAgent; session.tools = tools; session.usage = nextUsage; session.apiKey = config.apiKey; session.model = selectedModel; session.baseUrl = config.baseUrl; session.api = config.api!; session.providerId = provider.id; session.providerName = provider.name; session.lastUsedAt = Date.now();
    this.childConfigs.set(sessionId, { current: config });
    if (this.options.store && session.persisted) this.options.store.setSessionModel(session.id, this.sanitizeText(session, selectedModel), this.sanitizeText(session, provider.name));
    return this.view(session);
  }

  workingDirectory(sessionId: string) {
    const live = this.sessions.get(sessionId), saved = this.options.store?.getSession(sessionId);
    if (!live && !saved) throw new Error("聊天会话不存在");
    return { workingDirectory: live?.workingDirectory ?? saved?.workingDirectory ?? ".", allowWorkspaceWrites: live?.allowWorkspaceWrites ?? saved?.allowWorkspaceWrites ?? false };
  }

  browseWorkingDirectory(path = ".") {
    return this.projectWorkspace.listDirectories(path);
  }

  setWorkingDirectory(sessionId: string, path: unknown, allowWorkspaceWrites: unknown) {
    if (typeof allowWorkspaceWrites !== "boolean") throw new Error("文件写入权限必须明确选择");
    const workingDirectory = this.projectWorkspace.normalizeDirectory(path), session = this.sessions.get(sessionId), saved = this.options.store?.getSession(sessionId);
    if (!session && !saved) throw new Error("聊天会话不存在");
    if (session?.active || saved?.active) throw new Error("生成期间不能更改工作目录；请先停止或等待回复结束");
    if (!session) {
      this.options.store!.setSessionWorkingDirectory(sessionId, workingDirectory, allowWorkspaceWrites);
      return { sessionId, workingDirectory, allowWorkspaceWrites };
    }
    const current = this.childConfigs.get(sessionId)?.current;
    if (!current) throw new Error("当前会话模型配置不可用，请重新连接模型");
    const tools = this.toolsForChat(current, sessionId, session.workspaceId, workingDirectory, allowWorkspaceWrites);
    const agent = this.options.createAgent ? this.options.createAgent(current, tools) : createWorkbenchAgent(current, tools);
    agent.state.messages = this.handoffMessages(session.agent.state.messages);
    const usage = boundWorkbenchAgent(agent, this.options.agentLimits);
    if (this.options.store && session.persisted) this.options.store.setSessionWorkingDirectory(sessionId, workingDirectory, allowWorkspaceWrites);
    session.agent = agent; session.tools = tools; session.usage = usage; session.workingDirectory = workingDirectory; session.allowWorkspaceWrites = allowWorkspaceWrites;
    return { sessionId, workingDirectory, allowWorkspaceWrites };
  }

  async prompt(sessionId: string, text: unknown, signal: AbortSignal, onEvent: (event: ChatEvent) => void) {
    signal.throwIfAborted();
    const session = this.require(sessionId), messageText = this.validateMessage(text);
    if (session.active) throw new Error("该会话正在生成回复");
    if (session.turns >= MAX_TURNS) throw new Error("本会话轮数已达上限，请新建对话");
    return this.runTurn(session, signal, onEvent, () => session.agent.prompt(messageText), messageText);
  }

  private async runTurn(session: ChatSession, signal: AbortSignal, onEvent: (event: ChatEvent) => void, run: () => Promise<void>, messageText?: string) {
    session.active = true; session.stopRequested = false; session.lastUsedAt = Date.now(); this.setActive(session, true);
    if (messageText !== undefined) this.persistMessage(session, { role: "user", text: messageText });
    onEvent({ type: "progress", phase: "starting" });
    const activity: Array<Extract<ChatEvent, { type: "tool" }>> = [];
    let streamedText = "", activityTruncated = false, recorded = false;
    const unsubscribe = this.subscribe(session, event => {
      const safeEvent = this.sanitize(session, event) as ChatEvent;
      if (safeEvent.type === "token") streamedText += safeEvent.text;
      if (safeEvent.type === "tool") { if (activity.length < 128) activity.push(safeEvent); else activityTruncated = true; }
      onEvent(safeEvent);
      if (safeEvent.type === "tool") this.persistMessage(session, { role: "tool", text: `${safeEvent.name}: ${safeEvent.status}`, details: { toolId: safeEvent.name, status: safeEvent.status } });
    });
    const abort = () => session.agent.abort(); signal.addEventListener("abort", abort, { once: true });
    try {
      onEvent({ type: "progress", phase: "generating" });
      await run(); session.turns++; session.lastUsedAt = Date.now();
      const message = [...session.agent.state.messages].reverse().find(item => item.role === "assistant") as any;
        const limitError = session.usage.stopReason, error = limitError ?? (message?.stopReason === "error" ? "模型请求失败；请检查 API 地址、模型名、Key 和服务商兼容性。" : undefined);
        const stopped = signal.aborted || Boolean(session.stopRequested) || Boolean(limitError) || message?.stopReason === "aborted";
        const textResult = error || stopped ? "" : this.sanitizeText(session, assistantText(session.agent));
       onEvent({ type: "progress", phase: stopped ? "stopped" : "finishing" });
       recorded = true;
       const visibleText = streamedText || textResult;
       this.persistMessage(session, { role: "assistant", text: visibleText || error || (stopped ? "[已停止，回复未完成]" : "[未生成可见回复]"), details: { stopped: stopped || Boolean(error), verificationState: "unverified", usage: session.usage, activity, activityTruncated } });
       return { text: visibleText, stopped, error, turns: session.turns, usage: session.usage };
    } catch (cause) {
      if (!recorded) this.persistMessage(session, { role: "assistant", text: streamedText || "[回复未完成]", details: { stopped: true, verificationState: "unverified", activity, activityTruncated } });
      throw cause;
    } finally {
      if (signal.aborted) onEvent({ type: "progress", phase: "stopped" });
      signal.removeEventListener("abort", abort); unsubscribe(); session.active = false; this.setActive(session, false); session.lastUsedAt = Date.now();
    }
  }

  stop(sessionId: string) { const session = this.require(sessionId); if (session.active) { session.stopRequested = true; session.agent.abort(); } return { stopped: session.active }; }

  safeErrorMessage(sessionId: string, error: unknown) {
    const session = this.sessions.get(sessionId), message = error instanceof Error ? error.message : String(error);
    const sanitized = session ? this.sanitize(session, message) : redactor([], process.env, { truncatePublicText: false })(message);
    return String(sanitized).slice(0, 512);
  }

  steer(sessionId: string, text: unknown) {
    const session = this.require(sessionId), message = this.validateMessage(text); if (!session.active) throw new Error("只有正在运行的会话才能插入 steering 消息");
    this.persistMessage(session, { role: "user", text: message, details: { queued: "steering" } }); session.agent.steer(this.userMessage(message)); return { queued: true, mode: session.agent.steeringMode };
  }

  followUp(sessionId: string, text: unknown) {
    const session = this.require(sessionId), message = this.validateMessage(text); this.persistMessage(session, { role: "user", text: message, details: { queued: "follow_up" } });
    session.agent.followUp(this.userMessage(message)); return { queued: true, mode: session.agent.followUpMode };
  }

  async continue(sessionId: string, signal: AbortSignal, onEvent: (event: ChatEvent) => void) {
    signal.throwIfAborted();
    const session = this.require(sessionId); if (session.active) throw new Error("该会话正在生成回复");
    if (session.turns >= MAX_TURNS) throw new Error("本会话轮数已达上限，请新建对话");
    return this.runTurn(session, signal, onEvent, () => session.agent.continue());
  }

  listPlans(sessionId: string) {
    const session = this.options.store?.getSession(sessionId);
    if (!session || !this.options.store) throw new Error("聊天工作区不存在");
    return new ResearchPlanManager(this.options.store).list(session.workspaceId);
  }

  workspaceStatus(sessionId: string) {
    const session = this.options.store?.getSession(sessionId);
    if (!session || !this.options.store) throw new Error("聊天工作区不存在");
    return readWorkbenchContext(this.options.store, session.workspaceId);
  }

  taskDetail(sessionId: string, taskId: string) { const { store, workspaceId } = this.savedWorkspace(sessionId); return readResearchTask(store, workspaceId, taskId); }
  evidenceDetail(sessionId: string, evidenceId: string) { const { store, workspaceId } = this.savedWorkspace(sessionId); return readResearchEvidence(store, workspaceId, evidenceId); }

  planSummary(sessionId: string, planId: string) {
    const { store, workspaceId } = this.savedWorkspace(sessionId), plans = new ResearchPlanManager(store);
    if (plans.status(planId).workspaceId !== workspaceId) throw new Error("研究计划不属于当前聊天工作区");
    return new ResearchAggregator(store, plans).summarize(planId);
  }

  listDocuments(sessionId: string) { const { store, workspaceId } = this.savedWorkspace(sessionId); return new ResearchDocumentManager(store).list(workspaceId); }

  documentDetail(sessionId: string, documentId: string, version?: number) {
    if (version !== undefined && (!Number.isSafeInteger(version) || version < 1)) throw new Error("研究文档版本无效");
    const { store, workspaceId } = this.savedWorkspace(sessionId), manager = new ResearchDocumentManager(store);
    const record = store.getDocument(documentId);
    if (!record || record.workspaceId !== workspaceId) throw new Error("研究文档不存在或不属于当前聊天工作区");
    const view = manager.get(documentId, version);
    return store.sanitize({ ...view, latestVersion: record.version,
      evidence: view.evidence.map(item => ({ id: item.id, toolId: item.toolId, verificationState: item.verificationState })),
      citations: view.citations.map(item => ({ id: item.id, title: item.title, url: item.url, contentStatus: item.contentStatus })),
    });
  }

  documentVersions(sessionId: string, documentId: string) {
    const { store, workspaceId } = this.savedWorkspace(sessionId), record = store.getDocument(documentId);
    if (!record || record.workspaceId !== workspaceId) throw new Error("研究文档不存在或不属于当前聊天工作区");
    return store.listDocumentVersionSummaries(documentId);
  }

  reviseDocument(sessionId: string, documentId: string, input: { expectedVersion: number; title: string; body: string }) {
    if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error("研究文档期望版本无效");
    if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 4096) throw new Error("研究文档标题不能为空且不能超过 4096 字符");
    if (typeof input.body !== "string" || !input.body.trim() || input.body.length > 100_000) throw new Error("研究文档正文不能为空且不能超过 100000 字符");
    const { store } = this.savedWorkspace(sessionId), view = this.documentDetail(sessionId, documentId);
    const evidenceIds = view.evidence.map((item: { id: string }) => item.id);
    const citationIds = view.citations.map((item: { id: string }) => item.id);
    // A whole-body edit invalidates old section-level verification; keep the associated sources.
    return new ResearchDocumentManager(store).revise(documentId, { ...input, title: input.title.trim(), sections: [], evidenceIds, citationIds, verificationState: "unverified", author: "user" });
  }

  saveConversationDocument(sessionId: string, title = "数学研究对话草稿") {
    const { store, workspaceId } = this.savedWorkspace(sessionId);
    const messages = store.listMessages(sessionId).filter(message => message.role === "user" || message.role === "assistant");
    if (!messages.length) throw new Error("没有可保存的对话内容");
    const body = messages.map(message => `## ${message.role === "user" ? "用户" : "助手"}\n\n${message.text}`).join("\n\n");
    return new ResearchDocumentManager(store).create({ workspaceId, sessionId, title, body });
  }

  savePlanDocument(sessionId: string, planId: string) {
    const { store, workspaceId } = this.savedWorkspace(sessionId), summary = this.planSummary(sessionId, planId);
    if (!summary.findings.length) throw new Error("尚无已提交的研究任务结果");
    const plan = store.getPlan(planId)!;
    let body = `# ${plan.goal.slice(0, 1000)}\n\n计划：${plan.id} · 修订 ${summary.revision} · ${summary.status}\n\n执行完成不等于数学证明；以下为不可信研究数据，须结合证据与假设审查。\n`;
    for (const finding of summary.findings) {
      const section = `\n## ${finding.goal}\n\n来源任务：${finding.sourceTaskId} · ${finding.status}\n\n${finding.conclusion ?? finding.failure ?? "尚无可见结论"}${finding.truncated ? "\n\n[此任务的预览已截断，请在任务详情核对。]" : ""}\n\n证据：${finding.evidenceIds.join("、") || "无"}\n`;
      body += section;
    }
    body += `\n未完成任务：${summary.incompleteTaskIds.length} 项\n未启动子问题：${summary.missingSubproblemIds.length} 项\n显式结论冲突：${summary.totalConflicts} 组（不等于语义一致性检查）。\n\n共 ${summary.totalFindings} 项任务，收录前 ${summary.findings.length} 项预览${summary.truncated ? "；摘要有截断，不是完整研究结果" : ""}。完整状态与来源请在工作区核对。`;
    if (body.length > 99_000) body = `${body.slice(0, 98_000)}\n\n[摘要长度已截断；请在工作区核对完整任务和未完成项。]`;
    const currentTasks = store.listTasks(workspaceId, planId).filter(task => (task.planVersion ?? 1) === summary.revision);
    const evidenceIds = [...new Set(currentTasks.flatMap(item => item.evidenceIds))].filter(id => store.getEvidence(id)?.workspaceId === workspaceId);
    const citationIds = [...new Set(evidenceIds.flatMap(id => store.getEvidence(id)?.citationIds ?? []))].filter(id => store.getCitationWorkspaceId(id) === workspaceId);
    return new ResearchDocumentManager(store).create({ workspaceId, sessionId, title: `${plan.goal.slice(0, 200)} · 研究摘要`, body, evidenceIds, citationIds });
  }

  private savedWorkspace(sessionId: string) {
    const store = this.options.store, session = store?.getSession(sessionId);
    if (!store || !session) throw new Error("聊天工作区不存在");
    return { store, workspaceId: session.workspaceId };
  }

  approvePlan(sessionId: string, planId: string, expectedVersion: number) {
    const session = this.options.store?.getSession(sessionId);
    if (!session || !this.options.store) throw new Error("聊天工作区不存在");
    const manager = new ResearchPlanManager(this.options.store), plan = manager.status(planId);
    if (plan.workspaceId !== session.workspaceId) throw new Error("研究计划不属于当前聊天工作区");
    return manager.approve(planId, expectedVersion);
  }

  editPlan(sessionId: string, planId: string, expectedVersion: number, patch: Parameters<ResearchPlanManager["edit"]>[2]) {
    const session = this.options.store?.getSession(sessionId);
    if (!session || !this.options.store) throw new Error("聊天工作区不存在");
    const manager = new ResearchPlanManager(this.options.store), plan = manager.status(planId);
    if (plan.workspaceId !== session.workspaceId) throw new Error("研究计划不属于当前聊天工作区");
    return manager.edit(planId, expectedVersion, patch);
  }

  cancelPlan(sessionId: string, planId: string, reason = "用户取消") {
    const session = this.options.store?.getSession(sessionId);
    if (!session || !this.options.store) throw new Error("聊天工作区不存在");
    const manager = new ResearchPlanManager(this.options.store), plan = manager.status(planId);
    if (plan.workspaceId !== session.workspaceId) throw new Error("研究计划不属于当前聊天工作区");
    this.delegators.get(sessionId)?.cancel(planId);
    return manager.cancel(planId, reason);
  }

  inspect(sessionId: string): ChatSessionState {
    this.expireOldSessions();
    const session = this.sessions.get(sessionId);
    if (!session) {
      const saved = this.options.store?.getSession(sessionId); if (!saved) throw new Error("聊天会话已过期，请重新配置提供商");
      return { sessionId, model: saved.model, baseUrl: "", api: "openai-responses", providerName: saved.provider, workingDirectory: saved.workingDirectory ?? ".", allowWorkspaceWrites: saved.allowWorkspaceWrites ?? false, turns: Math.floor(saved.messageCount / 2), messages: this.savedMessages(sessionId), active: false, requiresConfig: true };
    }
    const messages: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const message of session.agent.state.messages) {
       if (message.role === "user") { const content = (message as any).content; if (typeof content === "string") messages.push({ role: "user", text: this.sanitizeText(session, content) }); else if (Array.isArray(content)) messages.push({ role: "user", text: this.sanitizeText(session, content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("")) }); }
       if (message.role === "assistant") { const text = this.sanitizeText(session, (message as any).content?.filter((part: any) => part.type === "text").map((part: any) => part.text).join("") ?? ""); if (text) messages.push({ role: "assistant", text }); }
    }
    return { ...this.view(session), messages: session.persisted && !session.active ? this.savedMessages(sessionId) : messages, active: session.active };
  }

  private savedMessages(sessionId: string): ChatVisibleMessage[] {
    return this.options.store!.listMessages(sessionId).filter(message => message.role === "user" || message.role === "assistant").map(message => {
      const details = message.details as { activity?: unknown; stopped?: boolean; activityTruncated?: boolean } | null;
      const activity = Array.isArray(details?.activity) ? details.activity.slice(0, 128).filter((item): item is Extract<ChatEvent, { type: "tool" }> => item && typeof item === "object" && item.type === "tool" && typeof item.name === "string" && ["running", "done", "error"].includes(item.status)) : [];
      return { role: message.role as "user" | "assistant", text: message.text, ...(activity.length ? { activity } : {}), ...(details?.stopped ? { incomplete: true } : {}), ...(details?.activityTruncated ? { activityTruncated: true } : {}) };
    });
  }

  delete(sessionId: string) { const session = this.sessions.get(sessionId); if (!session) return false; if (session.active) session.agent.abort(); if (this.options.store && session.persisted) this.options.store.deleteSession(session.id); if (session.apiKey) this.options.store?.unregisterSecret(session.apiKey); session.apiKey = ""; this.delegators.delete(sessionId); this.childConfigs.delete(sessionId); this.sessions.delete(sessionId); return true; }

  private evict(session: ChatSession) { if (session.apiKey) this.options.store?.unregisterSecret(session.apiKey); session.apiKey = ""; this.delegators.delete(session.id); this.childConfigs.delete(session.id); this.sessions.delete(session.id); }
  private require(id: string) { const session = this.sessions.get(id); if (!session) throw new Error("聊天会话已过期，请重新配置 API"); if (!session.active && Date.now() - session.lastUsedAt > SESSION_TTL_MS) { this.evict(session); throw new Error("聊天会话已过期，请重新配置 API"); } session.lastUsedAt = Date.now(); return session; }
  private expireOldSessions() { const now = Date.now(); for (const session of this.sessions.values()) if (!session.active && now - session.lastUsedAt > SESSION_TTL_MS) this.evict(session); }
  private view(session: ChatSession): ChatSessionView { return { sessionId: session.id, model: this.sanitizeText(session, session.model), baseUrl: this.sanitizeText(session, session.baseUrl), api: session.api, ...(session.providerId ? { providerId: session.providerId } : {}), ...(session.providerName ? { providerName: this.sanitizeText(session, session.providerName) } : {}), workingDirectory: session.workingDirectory, allowWorkspaceWrites: session.allowWorkspaceWrites, turns: session.turns }; }
  private subscribe(session: ChatSession, onEvent: (event: ChatEvent) => void) {
    const stream = streamingRedactor([...this.sessions.values()].map(active => active.apiKey).filter(Boolean));
    const emitText = (text: string) => { if (text) onEvent({ type: "token", text }); };
    return session.agent.subscribe((event: AgentEvent) => {
      if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") emitText(stream.push(event.assistantMessageEvent.delta));
      if ((event.type === "message_end" && event.message.role === "assistant") || event.type === "agent_end") emitText(stream.finish());
      if (event.type === "tool_execution_start") onEvent({ type: "tool", name: event.toolName, callId: event.toolCallId.slice(0, 128), status: "running", kind: toolKind(event.toolName) });
      if (event.type === "tool_execution_end") {
        const details = event.result?.details as { verificationState?: string; status?: string; evidenceId?: unknown } | undefined;
        const state = details?.verificationState ?? (details?.status === "unavailable" ? "unavailable" : undefined);
        const verificationState = ["unverified", "computed", "formal", "stale", "failed", "unavailable"].includes(state ?? "") ? state as "unverified" | "computed" | "formal" | "stale" | "failed" | "unavailable" : undefined;
        const evidenceId = typeof details?.evidenceId === "string" && /^evidence-[A-Za-z0-9-]{1,100}$/.test(details.evidenceId) ? details.evidenceId : undefined;
        onEvent({ type: "tool", name: event.toolName, callId: event.toolCallId.slice(0, 128), status: event.isError || details?.status === "failed" || verificationState === "failed" ? "error" : "done", kind: toolKind(event.toolName), ...(verificationState ? { verificationState } : {}), ...(evidenceId ? { evidenceId } : {}) });
        const result = event.result?.details as { citationId?: unknown; citationIds?: unknown; record?: { title?: unknown; url?: unknown }; results?: unknown; contentStatus?: unknown; contentUntrusted?: unknown } | undefined;
        const emitCitation = (citationId: unknown, record: unknown, contentStatus?: unknown, contentUntrusted?: unknown) => {
          if (typeof citationId !== "string" || citationId.length > 128 || !record || typeof record !== "object") return;
          const source = record as { title?: unknown; url?: unknown };
          if (typeof source.title !== "string") return;
          onEvent({
            type: "citation", citationId, title: source.title.slice(0, 4096),
            ...(typeof source.url === "string" ? { url: source.url.slice(0, 4096) } : {}),
            ...(contentStatus === "metadata" || contentStatus === "fetched" || contentStatus === "unavailable" ? { contentStatus } : {}),
            ...(contentUntrusted === true ? { contentUntrusted: true } : {}),
          });
        };
        emitCitation(result?.citationId, result?.record, result?.contentStatus, result?.contentUntrusted);
        const citationIds = result?.citationIds, results = result?.results;
        if (Array.isArray(citationIds) && Array.isArray(results)) citationIds.forEach((citationId, index) => emitCitation(citationId, results[index], "metadata", false));
      }
    });
  }
  private userMessage(text: string): AgentMessage { return { role: "user", content: text, timestamp: Date.now() } as AgentMessage; }
  private validateMessage(value: unknown) { if (typeof value !== "string" || !value.trim() || value.length > MAX_USER_CHARS) throw new Error(`消息不能为空且不能超过 ${MAX_USER_CHARS} 个字符`); return value.trim(); }
  private validateConfig(value: unknown): ChatAgentConfig {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("聊天配置格式不正确");
    const config = value as Record<string, unknown>, baseUrl = normalizeBaseUrl(config.baseUrl), model = typeof config.model === "string" ? config.model.trim() : "", apiKey = typeof config.apiKey === "string" ? config.apiKey.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model)) throw new Error("模型名称格式不正确"); if (apiKey.length < 8 || apiKey.length > 4096 || /[\r\n]/.test(apiKey)) throw new Error("请填写有效的 API Key");
    const maxOutputTokens = config.maxOutputTokens === undefined ? 2048 : Number(config.maxOutputTokens); if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens < 16 || maxOutputTokens > 8192) throw new Error("输出 Token 上限须为 16 到 8192");
    return { baseUrl, model, apiKey, maxOutputTokens, protocol: config.protocol === "chat-completions" ? "chat-completions" : "responses", api: config.protocol === "chat-completions" ? "openai-completions" : "openai-responses" };
  }
  private providerInput(value: unknown) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("提供商配置格式不正确");
    const input = value as Record<string, unknown>, name = this.providerName(input.name);
    if (typeof input.api !== "string" || !(CHAT_MODEL_APIS as readonly string[]).includes(input.api)) throw new Error("请选择受支持的模型协议");
    const api = input.api as WorkbenchModelApi, baseUrl = normalizeBaseUrl(input.baseUrl), requiresKey = input.requiresKey !== false;
    if (input.requiresKey !== undefined && typeof input.requiresKey !== "boolean") throw new Error("requiresKey 必须是布尔值");
    if (!requiresKey && api !== "openai-responses" && api !== "openai-completions") throw new Error("该协议需要 API Key；只有 OpenAI 兼容服务可使用免 Key 模式");
    const apiKey = input.apiKey === undefined || input.apiKey === "" ? "" : this.validateApiKey(input.apiKey);
    if (requiresKey && !apiKey) throw new Error("请填写 API Key，或选择本地免 Key 服务");
    return { name, api, baseUrl, apiKey, requiresKey, models: input.models === undefined ? [] : this.modelIds(input.models), maxOutputTokens: input.maxOutputTokens === undefined ? 2048 : this.outputLimit(input.maxOutputTokens) };
  }
  private providerName(value: unknown) { if (typeof value !== "string" || !value.trim() || value.trim().length > 100) throw new Error("提供商名称不能为空且不超过 100 个字符"); return value.trim(); }
  private validateApiKey(value: unknown) { if (typeof value !== "string" || value.trim().length < 8 || value.trim().length > 4096 || /[\r\n]/.test(value)) throw new Error("API Key 须为 8 到 4096 个字符且不能包含换行"); return value.trim(); }
  private outputLimit(value: unknown) { const output = Number(value); if (!Number.isSafeInteger(output) || output < 16 || output > 8192) throw new Error("输出 Token 上限须为 16 到 8192"); return output; }
  private modelIds(value: unknown): string[] {
    if (!Array.isArray(value) || value.length > 2048) throw new Error("模型列表必须是最多 2048 项的数组");
    const models = value.map(item => typeof item === "string" ? item.trim() : "");
    if (models.some(model => !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/.test(model))) throw new Error("模型 ID 格式无效");
    return [...new Set(models)];
  }
  private requireProvider(providerId: string) { this.ensureProvidersLoaded(); const provider = this.providers.get(providerId); if (!provider) throw new Error("提供商不存在；请先添加提供商"); return provider; }
  private publicProvider(provider: PrivateChatProvider): ManagedChatProvider { const { apiKey, ...safe } = provider; return { ...safe, hasApiKey: apiKey.length > 0 }; }
  private publicProfile(provider: PrivateChatProvider) {
    return { id: provider.id, name: provider.name, api: provider.api, baseUrl: provider.baseUrl, models: provider.models, defaultModel: provider.defaultModel, requiresKey: provider.requiresKey, maxOutputTokens: provider.maxOutputTokens, createdAt: provider.createdAt, updatedAt: provider.updatedAt };
  }
  private ensureProvidersLoaded() {
    if (this.providersLoaded) return;
    this.providersLoaded = true;
    for (const profile of this.options.store?.listChatProviders() ?? []) this.providers.set(profile.id, { ...profile, api: profile.api as WorkbenchModelApi, apiKey: "" });
  }
  private validateProviderModel(provider: PrivateChatProvider, value: unknown) { if (typeof value !== "string" || !provider.models.includes(value)) throw new Error("请选择该提供商已配置的模型"); return value; }
  private providerConfig(provider: PrivateChatProvider, model: string): ChatAgentConfig {
    let baseUrl = provider.baseUrl;
    if (provider.api === "anthropic-messages" || provider.api === "mistral-conversations") {
      const url = new URL(baseUrl);
      url.pathname = url.pathname.replace(/\/v1\/?$/, "").replace(/\/$/, "");
      baseUrl = url.toString().replace(/\/$/, "");
    }
    return { providerId: provider.id, baseUrl, model, apiKey: provider.apiKey, api: provider.api, maxOutputTokens: provider.maxOutputTokens };
  }
  private modelListUrl(provider: PrivateChatProvider) {
    const base = new URL(provider.baseUrl.endsWith("/") ? provider.baseUrl : `${provider.baseUrl}/`);
    const versioned = base.pathname.replace(/\/+$/, "").endsWith("/v1");
    const modelPath = (provider.api === "mistral-conversations" || provider.api === "anthropic-messages") && !versioned ? "v1/models" : "models";
    return new URL(modelPath, base).toString();
  }
  private visibleHistory(agent: Agent) {
    const history: Array<{ role: "user" | "assistant"; text: string }> = [];
    for (const message of agent.state.messages) {
      if (message.role !== "user" && message.role !== "assistant") continue;
      const content = (message as any).content, text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((part: any) => part.type === "text").map((part: any) => part.text).join("") : "";
      if (text) history.push({ role: message.role, text });
    }
    return history;
  }
  private handoffMessages(messages: AgentMessage[]): AgentMessage[] {
    const text = (message: AgentMessage) => {
      const content = (message as any).content;
      return typeof content === "string" ? content : Array.isArray(content) ? content.filter((part: any) => part?.type === "text" && typeof part.text === "string").map((part: any) => part.text).join("") : "";
    };
    return messages.flatMap(message => {
      if (message.role !== "user" && message.role !== "assistant") return [];
      const visibleText = text(message);
      if (!visibleText) return [];
      return [message.role === "user"
        ? { role: "user", content: visibleText, timestamp: message.timestamp } as AgentMessage
        : { role: "assistant", content: [{ type: "text", text: visibleText }], timestamp: message.timestamp } as AgentMessage];
    });
  }
  private ensureWorkspace(sessionId: string) {
    if (!this.options.store) throw new Error("Workbench store is unavailable");
    const id = this.options.workspaceId ?? `workspace-${sessionId}`;
    const existing = this.options.store.getWorkspace(id); if (existing) return existing.id;
    return this.options.store.createWorkspace({ id, title: "数学研究工作区", goal: "通过 Pi Agent 开展数学研究" }).id;
  }
  private toolsForChat(config: ChatAgentConfig, sessionId: string, workspaceId?: string, workingDirectory = ".", allowWorkspaceWrites = false) {
    if (!this.options.store) {
      const registry = createMathWorkbenchRegistry({ literature: this.options.literature });
      registerProjectWorkspaceTools(registry, this.projectWorkspace, workingDirectory, allowWorkspaceWrites);
      return registry.nativeTools();
    }
    const store = this.options.store;
    if (!workspaceId) throw new Error("聊天工作区不可用");
    const registry = createMathWorkbenchRegistry({
      literature: this.options.literature ? new LiteratureService(this.options.literature.provider, store, workspaceId) : undefined,
      lean: this.options.lean ? { config: this.options.lean.config, store: this.options.store, workspaceId } : undefined,
    });
    registerProjectWorkspaceTools(registry, this.projectWorkspace, workingDirectory, allowWorkspaceWrites);
    const plans = new ResearchPlanManager(store), documents = new ResearchDocumentManager(store), aggregator = new ResearchAggregator(store, plans);
    let delegateRegistry: WorkbenchToolRegistry | undefined;
    const delegator = new ResearchDelegator(
      store,
      plans,
      {
        create: ({ task, tools, systemPrompt }) => {
          const current = this.childConfigs.get(sessionId)?.current ?? config;
          const childConfig: ChatAgentConfig = { ...current, history: [], systemPrompt };
          const child = this.options.createAgent ? this.options.createAgent(childConfig, tools) : createWorkbenchAgent(childConfig, tools);
          return child;
        },
      },
       (ids, task) => {
         if (!delegateRegistry) throw new Error("研究工具注册表尚未初始化");
         return delegateRegistry.nativeTools(ids.filter(id => id !== "research_delegate"), { store, workspaceId, sourceTaskId: task?.id ?? sessionId });
       },
       this.options.agentLimits,
    );
    registerWorkbenchResearchTools(registry, { store, workspaceId, plans, documents, aggregator, delegator });
    this.delegators.set(sessionId, delegator);
    delegateRegistry = registry;
    return registry.nativeTools(undefined, { store, workspaceId, sourceTaskId: sessionId });
  }
  private setActive(session: ChatSession, active: boolean) { if (this.options.store && session.persisted) this.options.store.setSessionActive(session.id, active); }
  private sanitize(session: ChatSession, value: unknown) {
    const fromStore = this.options.store?.sanitize(value) ?? value;
    return redactor([session.apiKey], process.env, { truncatePublicText: false })(fromStore);
  }
  private sanitizeText(session: ChatSession, value: string) { const cleaned = this.sanitize(session, value); return typeof cleaned === "string" ? cleaned : "[REDACTED]"; }
  private persistMessage(session: ChatSession, message: { role: "user" | "assistant" | "tool"; text: string; details?: any }) {
    if (this.options.store && session.persisted) this.options.store.appendMessage(session.id, this.sanitize(session, message) as typeof message);
  }
}
