# 验证范围与证据审计

`executionStatus=succeeded` 只说明程序执行完成；`taskOutcome` 是任务的数学产出。结论的性质、验证方法、审查意见和当前性分别记录，不能从一个状态推断另一个状态：

- `candidate`：公开候选或证明草稿；`observation`：明确实验范围的观察；`conjecture`／`open_question`：猜想／开放问题。
- `established`：当前证书覆盖对应义务，且标准多角色流程的独立审查完整。一般文字证明没有可执行证书时不提升。
- `none`：没有满足验证要求；`empirical`：有限实验；`exact-check`：受支持的精确代数或有限域检查。不是通用证明等级分数。
- `formal` 当前不可用。`FormalCertificate.schema.json` 仅定义未来适配器必须提供的规范化命题／假设摘要、真实内核及执行版本、证明产物、退出状态和覆盖映射。模型说 Lean 成功、提供代码或机器存在可执行文件均不算形式化验证。
- `reviewStatus=accepted` 可与 `coverage.complete=false` 共存；独立模型意见**不是数学证明**，同模型多角色也不代表统计独立。
- `validityStatus=stale|withdrawn` 的旧结论不能作为当前结果。schema 1 在单事务内传递失效；schema 2 先提交有效性世代屏障，再按关系索引分批失效依赖。旧推导、审查和失效前修订保留。

## 两种存储格式共用的数学门禁

`src/storage/domain-repository.ts` 为计划、候选、审查和接受门禁提供按 ID 读取与预期版本提交。schema 1 适配原有状态；schema 2 仅读取任务及必要证明闭包、提交发生变化的记录，不把裁剪后的工作集写回为完整状态。必要闭包超出配置容量时明确拒绝，不省略依赖。[存储与审计](storage.md)说明历史保留和完整审计的成本。

门禁 `checkClaim` 始终从不可变问题、原域、原式及验证义务生成真实 worker 请求，并检查已提交产物和成功执行绑定。Solver 提供的是候选，不是最终证书。持续路径不能使用单 Agent 对照的 `independentReview=false`；Skeptic、Verifier 的身份、目标修订和权限必须有效，即使二者均批准也不能替代确定性检查。

原问题、证明引理、全部解候选和开放实验的作用域分别保留：

- 一个额外合法根可推翻不完整的“全部解／唯一性”候选，但不说明原方程无解。
- 原域且满足原完整前提的普遍命题反例，可形成决定性的原命题反证；一般文字假设未被机器检查时，不宣称反例覆盖这些前提。
- 引理反例或额外假设下的局部否定只在其作用域内有效，不升级为原问题的全局反证。
- 有效引理的 established 只覆盖该引理；无限域有限实验保持 empirical，不能因实验更多或模型一致而变成一般证明。

反证记录保存 `claimVersion`、`problemVersion`、根问题版本、分支、assumptions、goalKind、witnesses、真实 evidenceIds，以及 originalDomain／originalPremises／originalNegation 覆盖。`target=candidate|lemma|proposition` 与 `global` 明确其适用范围；不能仅凭出现一个 problemId 就终结持续研究。全局终态控制器已接通并核对必要语义覆盖、当前世代和原目标反证范围；底层局部反证记录本身不会把 lifecycle 改成 completed。

## 增量失效与并发接受

schema 2 撤回在同一短事务内提高 `validityGeneration`、标记根并持久化队列。屏障存在期间，当前实现保守地阻止整个运行的新派发和接受，而非继续信任尚未遍历到的旧接受集合。消费者须通过有效性读取接口判断当前性，不能只查看一个尚未更新的 `validityStatus=current` 字段。

随后每个事务最多扩展一个节点的 32 条反向关系，使用持久化游标；大扇出和完整闭包不进入单个数组或 head。中断后可继续处理，队列清空前屏障不解除。失效保留历史审查及修订，追加失效依据和重验索引，不删除旧证据。接受时再次核对世代与记录版本；旧门禁即使在屏障处理完成后返回，也不能提交旧接受结果。

跨撤回边界才返回的 worker 结果照实保存并结算实际消耗，但标为 stale 且不进入有效缓存。Pi 会话也绑定开始时的世代，不能在依赖变化后继续使用旧私有上下文。后续角色须从新的有界公开输入开始。[Pi 契约](runtime-contracts.md)说明循环归属及清理边界。

## 从结果到实际计算

```sh
npm run build
node scripts/demo.mjs
node scripts/audit-run.mjs artifacts/new-harness-demos/solve-<上一步时间戳>
```

审计脚本只读核对 SQLite 事件摘要链、result 与 manifest 的同一状态版本、全部产物摘要、引用权限和无环证据图。它列出角色来源（Mock／live）、验证方法、覆盖义务及缺口，而不是只输出“通过”。将路径替换为上一步实际输出的 `directory`，不要使用历史运行冒充当前验收。

`claims[].evidenceIds → evidence[].attemptId → attempts[]` 关联真实工具执行；Evidence 的 `artifactPath/sha256` 与 manifest 对照。`parameters` 必须绑定原问题解释版本、原式、分支假设、权限、工具版本、资源策略与 seed。只验合法根的证据不覆盖全部解；有限样本不覆盖无限域。原域外、原前提不成立和原式奇点处的“反例”不能接受。缓存复用记录 cache-hit，不伪造新的实际执行。

schema 1 的 `result.json` 中 `coverage.missingObligations`、`refutations`、`validityHistory` 和 `revalidationQueue` 是重要诊断。schema 2 的接受、反证、失效和重验依据是可索引的记录，公共 `readHistory` 与 CLI 分页已接通，检查点使用追加分片而非无限数组。报告只把有效世代下的 current 结论列为当前结果，历史记录仍可审查。摘要用于检测损坏，不抵御同时改写本机数据库与文件的全权限攻击者。

可重复的离线边界测试（真实 Pi 与真实数学 worker；模型响应是脚本，不是在线研究质量验收）：

```sh
npm run build
node --test dist/tests/integration/gate.test.js dist/tests/integration/review-race.test.js dist/tests/integration/obligations.test.js dist/tests/integration/consensus.test.js
node --test dist/tests/integration/research-gate.test.js dist/tests/integration/research-invalidation.test.js
```
