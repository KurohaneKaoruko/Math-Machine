import { createAssistantMessageEventStream, type Model, type AssistantMessage } from "@earendil-works/pi-ai";

export function errorStream(model: Model<any>, error: unknown, aborted = false) {
  const stream = createAssistantMessageEventStream();
  const message: AssistantMessage = {
    role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), stopReason: aborted ? "aborted" : "error",
    errorMessage: String(error).slice(0, 4096),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  stream.push({ type: "error", reason: aborted ? "aborted" : "error", error: message });
  stream.end(message);
  return stream;
}
