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

`maxPlanningRounds` 默认 2，`stagnationLimit` 默认 2；真实证据参数／结果没有新增的连续轮次达到阈值后记录 `route_pruned`，重复候选有内容指纹，纯计算重复仅记 cache-hit，不假记实际执行。总运行预算将在费用治理层同时约束所有角色与修复；次数上限不是收费保证。
