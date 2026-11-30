import type { ResumeOptions } from "./resume.js";
import { withRecoveredResearch, activateRecoveredResearch } from "../research/recovery.js";
import { researchSnapshot } from "../research/snapshot.js";
import { researchProviderHealth, permanentProviderError } from "../research/provider-health.js";
import { resumeResearchAfterProviderFix } from "../research/provider-resume.js";
import { executeContinuousResearch } from "./research.js";
import { exportResearch } from "../research/exports.js";
import { projectContext } from "../agents/roles.js";

/** 显式恢复沿用封存配置；唯一写锁涵盖完整审计、授权、对账与执行。 */
export async function resumeContinuousResearch(options: ResumeOptions) {
  if (options.answers) throw new Error("answers.domains cannot overwrite schema 2 sealed semantic choices; non-domain clarification requires an explicit structured problem, not an implicit root rewrite");
  return withRecoveredResearch(options.directory, async store => {
    const health = researchProviderHealth(store);
    if (store.head().lifecycle === "awaiting_input" && health?.status === "blocked") {
      const row = store.db.prepare("SELECT id FROM records WHERE kind='task' ORDER BY sequence DESC,id LIMIT 1").get() as { id: string } | undefined;
      if (!row) throw new Error("Blocked Provider has no recoverable task identity");
      const task = store.get("task", row.id)!.data;
      // 驱动创建只检查同源身份／授权；不把 inactive 任务冒充可执行任务，不恢复私有会话。
      const context = projectContext({ task, problem: store.get("problem", task.problemId)!.data, branch: store.get("branch", task.branchId)!.data, claims: [], evidence: [], reviews: [], feedback: { providerRepair: true }, research: { originalProblem: store.get("problem", store.head().rootProblemId)!.data, references: [], dependencyTasks: [], notes: [], agenda: [] } });
      let driver;
      try { driver = options.driverFactory(task, context); }
      catch (error) { if (!permanentProviderError(error)) throw error; await exportResearch(store, { signal: options.signal }); return researchSnapshot(store); }
      resumeResearchAfterProviderFix(store, driver);
    } else activateRecoveredResearch(store);
    return executeContinuousResearch(store, options);
  }, { signal: options.signal, resourceGrant: options.resourceGrant });
}
