# 任务计划与协作审计

Planner 使用原生 Pi `submit_plan` 提议路线，不在宿主重写模型／工具循环。计划包含 `reason`、可选 `parentPlanId/inputVersion` 和有界 `nodes`。节点用本版本 key 声明角色、目标、依赖、输入证据、允许工具与预期结果；Reviewer 节点另含 `targetClaimId`。禁止循环、递归 Planner、权限升级、旧版本任务冒充本版本节点、跨问题／假设引用。非法计划不产生可执行任务。

就绪节点可并行，角色拥有独立 Pi 实例、Provider handle 和 transcript。每个 Solver 候选获得并行 Skeptic／Verifier；原问题、公开推导、当前证据和审查反馈可共享，Solver 私有会话不广播。引理必须显式 `scope=lemma` 和 `lemmaGoal`，只建立其自身目标；可以在同条件后继的 `dependsOn` 引用，不能单独算原目标完成。

有效反例从原问题独立重算后记录 `conflicts`、传递失效并立即移出接受集合；晚到旧版通过意见保留历史，不得复活旧候选。Planner 接收 `planningFeedback` 中具体缺口、反例证据和审查建议，再提交有父版本的新计划。Solver 使用 `revisionOf` 追加新候选，旧正文与审查不覆盖；新候选重新审查。

```sh
npm run build
node scripts/demo-repair.mjs
node scripts/audit-run.mjs artifacts/new-harness-demos/repair-<实际时间戳>
node --test dist/tests/integration/replanning.test.js dist/tests/integration/review-race.test.js dist/tests/integration/stagnation.test.js
```

演示链为“只有根 1 → 重算遗漏根 -1 → Planner 新计划 → 完整根集新候选 → 重新审查与精确接受”，角色为标注 Mock，计算是真实 worker。SQLite 事件中可追溯 `planner_scheduled`、`plan_submitted`、`candidate_submitted`、`review_submitted`、`acceptance_checked`、`replanning_requested` 与最终原因。结果保存计划父版本、公开反馈和旧候选失效历史。

## 有界策略保留有限结束规则

bounded 的 `maxPlanningRounds` 默认 2，`stagnationLimit` 默认 2；真实证据参数／结果没有新增的连续轮次达到阈值后记录 `route_pruned`，纯计算重复仅记 cache-hit，不假记实际执行。次数上限不是收费保证。下面的持续议程不会改变 solve、bounded research 或固定预算对照的有限终止语义。

## 持续议程：方法路线不是语义分支

`src/research/agenda.ts` 单独保存 ResearchRoute 和 AgendaItem。路线包含原问题版本、方法、结构化参数、假设、依赖、状态、失败原因、重开条件及来源；状态为 ready／active／cooling／blocked／exhausted／satisfied。路线和议程的改变追加历史修订，不覆盖失败依据。

`maxActiveRoutes` 仅限制同时 active 的方法路线。已冷却或结束的历史不占用活跃名额；不同方法不会新建问题解释或消耗永久语义分支名额。跨分支依赖、改变分支假设或用不同假设的引理直接充当当前证据均被拒绝。当前议程不自动合并分支。

## 公平选择与审计

调度只考察依赖当前就绪的合法路线，宿主按原目标剩余义务计算优先级，Planner 不能自定分数。实现使用两个各至多 16 条的索引窗口：高优先级和最久未选择；按缺口优先加等待老化选择。每五次选择强制给予最久未调度的就绪路线一次机会，避免低价值高频路线使其他持续就绪路线饥饿。保证适用于合法且获得累计授权的工作，不突破任何资源限制。

`research_route_selection` 的幂等结果保存 selection ordinal、routeId、agendaId、priority、waitingSelections、score、fairness、reason 和 validityGeneration。选择序号跨重开不清零；相同选择动作不会重复占用名额。失效或不再就绪的候选先阻塞，窗口之外的历史不装入热工作集。

## 进展与指纹的边界

结构化路线指纹绑定问题版本、假设、原目标种类／义务、方法、参数和依赖，忽略展示标题与 reason。候选指纹基于可检查目标、答案值、条件、证据内容及依赖，不依赖随机新 ID、statement 或 derivation 措辞；答案集合顺序不产生新候选。**这不是任意数学文字或代数表达式的语义等价判定器**：无可检查结构的证明草稿仍保留公开正文，但不能靠换措辞制造数学成果。

`ProgressDelta` 分别记录新有效证据、已独立建立的作用域引理、减少的原目标义务和已重算反例。重复缓存或重复引用同一反例只是活动；反过来，复用旧证据并补齐独立审查确实减少义务，即使没有新 worker 执行也算实质进展。心跳、调用数量和运行时长不算进展；无成果周期不更新 lastProgressAt。义务的覆盖还须通过当前性读取，不能借旧接受记录复活已失效引理。

## 诊断、冷却与重开

持续 Planner 的 `submit_plan` 使用研究专用 schema，提交可选的有界 plan 与 diagnosis。诊断携带当前路线修订、有效性世代、具体 gaps、sourceRefs 和下一动作：继续、修复、分情况、引理、改写、反例、实验或冷却。停滞后的计划必须引用实际失败、截断结果或具体缺口，并选择不同动作；下一路线保留诊断来源。诊断、路线建议和受限 DAG 同一事务提交，权限或版本错误全部回滚。

持续路径的 `stagnationLimit` 默认仍为 2，但只冷却当前路线，不代表研究完成或失败。新有效输入或依赖修复可以重开；新近通过真实数学门禁和双角色审查的引理，以其当前版本和摘要作为恢复依据。历史失败、来源和累计消耗保留。没有输入变化时，仅允许冷却到期后使用一次相同输入的有界重新探索依据；之后须有新条件，不能每个周期原样重试。永久权限／配置失败不能用时间经过或自动新建周期重开。

议程刷新本身至少间隔 1 秒；连续三次刷新仍只有被拒绝的重复路线后，探索冷却至少 60 秒，随后指数增至最多 15 分钟。nextRefreshAt 持久化，提前调用不创建新事件或 Planner；进程内主循环应可取消地等待，而不是忙等。这是自动节流，不是数学终态，也不是仅因“模型不会做”就进入能力等待。

```sh
npm run build
node --test dist/tests/unit/research-agenda.test.js dist/tests/integration/research-progress.test.js dist/tests/integration/research-planner.test.js
node --test dist/tests/integration/stagnation.test.js dist/tests/integration/replanning.test.js
```

这些测试的角色响应为 faux 脚本，真实 Pi 执行工具循环，数学核验使用真实 worker。调度、公平性和冷却测试不证明真实模型研究质量；虚拟时钟也不等于长时墙钟验收。持续主循环和公共默认入口已接通，另外由 research-engine、research-api、research-cli 及显式百周期耐久测试核对，不能只用内部调度测试替代这些执行证据。参见[持续契约](continuous-research.md)、[运行契约](runtime-contracts.md)和[验证边界](verification.md)。
