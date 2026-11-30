# 验证范围与证据审计

`executionStatus=succeeded` 只说明程序执行完成；`taskOutcome` 是任务的数学产出。结论的性质、验证方法、审查意见和当前性分别记录，不能从一个状态推断另一个状态：

- `candidate`：公开候选或证明草稿；`observation`：明确实验范围的观察；`conjecture`／`open_question`：猜想／开放问题。
- `established`：当前证书覆盖对应义务，且标准多角色流程的独立审查完整。一般文字证明没有可执行证书时不提升。
- `none`：没有满足验证要求；`empirical`：有限实验；`exact-check`：受支持的精确代数或有限域检查。不是通用证明等级分数。
- `formal` 当前不可用。`FormalCertificate.schema.json` 仅定义未来适配器必须提供的规范化命题／假设摘要、真实内核及执行版本、证明产物、退出状态和覆盖映射。模型说 Lean 成功、提供代码或机器存在可执行文件均不算形式化验证。
- `reviewStatus=accepted` 可与 `coverage.complete=false` 共存；独立模型意见**不是数学证明**，同模型多角色也不代表统计独立。
- `validityStatus=stale|withdrawn` 的旧结论不能作为当前结果。撤回共享引理在一个事务内传递失效、移出接受集合并排队重验；旧推导、审查和失效前快照保留。

## 从结果到实际计算

```sh
npm run build
node scripts/demo.mjs
node scripts/audit-run.mjs artifacts/new-harness-demos/solve-<上一步时间戳>
```

审计脚本只读核对 SQLite 事件摘要链、result 与 manifest 的同一状态版本、全部产物摘要、引用权限和无环证据图。它列出角色来源（Mock／live）、验证方法、覆盖义务及缺口，而不是只输出“通过”。将路径替换为上一步实际输出的 `directory`，不要使用历史运行冒充当前验收。

`claims[].evidenceIds → evidence[].attemptId → attempts[]` 关联真实工具执行；Evidence 的 `artifactPath/sha256` 与 manifest 对照。`parameters` 必须绑定原问题解释版本、原式、分支假设、权限、工具版本、资源策略与 seed。只验合法根的证据不覆盖全部解；有限样本不覆盖无限域。原域外、原前提不成立和原式奇点处的“反例”不能接受。缓存复用记录 cache-hit，不伪造新的实际执行。

`result.json` 中 `coverage.missingObligations`、`refutations`、`validityHistory` 和 `revalidationQueue` 是重要诊断。报告只把 current 结论列为当前结果，历史记录仍可审查。摘要用于检测损坏，不抵御同时改写本机数据库与文件的全权限攻击者。
