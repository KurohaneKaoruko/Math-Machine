import { setImmediate as yieldTurn } from "node:timers/promises";
/** 在有界批次之间让出事件循环，使 SIGINT／控制文件能在下一提交或派发之前生效。 */
export async function researchBoundary(signal?: AbortSignal) {
  signal?.throwIfAborted(); await yieldTurn(undefined, { signal }); signal?.throwIfAborted();
}
