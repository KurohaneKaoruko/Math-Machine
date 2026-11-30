# 暂停、取消与恢复

运行状态、数学结果和验证覆盖互不替代。`paused` 可以恢复；`cancelled` 和 `completed` 是终态，不能通过 resume 追加探索，必须新建派生运行。预算耗尽可能是工程 `completed`、数学 `unresolved`。普通 inspect 不调度任何工作。

## 可执行中断恢复样例

```sh
npm run build
node scripts/demo-recovery.mjs
```

样例使用真实 Pi Agent、明确标记的脚本化角色和实际 SymPy worker。子进程在工具结果已提交但 Solver 尚未提交候选时遭到真实 SIGKILL，父进程显式 resume；输出真实目录及 `recovery-comparison.json`。断言恢复前后的求解 worker 执行数不变、原产物摘要仍在、候选只有一份；后续审查与验证有各自的新消耗。这不是收费模型测试。测试故障点只有同时设置 `NODE_ENV=test` 与 `MATH_MACHINE_TEST_FAULT` 才启用，生产勿设置。

## 控制与恢复规则

- API 的 `RunControl.request("pause"|"cancel")` 向 run→branch→task→attempt 传播 abort；CLI 的 SIGINT 请求可恢复暂停，显式取消产生终态。
- 外部控制使用 `math-machine inspect <运行目录> --control pause|cancel --json`。活动写者接收有界信号并持久化；无活动写者时控制者先拿同一独占锁。不会启动模型或隐式恢复。
- `resume` 必须显式调用；等待澄清时还须给出结构化 `answers.domains`，不能覆盖已经明确的域。回答创建不可变解释版本。
- 先验证 SQLite／事件链、schema、身份、工具版本、配置摘要与产物，再取得并复查写锁。版本不兼容需显式迁移或新运行；摘要损坏／缺失文件需恢复原文件，不能绕过验证。
- 只回收已经确认退出的本机进程锁；跨主机或身份不明的锁要求人工检查。不要删除仍活动的 `writer.lock`。
- 当前有效的已完成任务直接复用；纯数学操作按不可变输入、问题／分支、工具版本、资源权限和 seed 命中已持久结果，不重复启动 worker。旧证据不能复活。
- 未知模型请求保留原 attempt 和预留，重试建立新身份；不承诺远程网络恰好一次。未知 `replay=never` 副作用拒绝自动恢复，必须人工对账，不能把“未收到结果”当“没有执行”。
- 不恢复中断网络流或私有 thinking。每个重排任务创建新 Pi Agent，以原问题、公开任务与当前证据重新 prompt，不在 assistant 尾部误用 continue。
- 恢复不重置预算；active time 暂停不累计，绝对 deadline 仍可过期。中断时尚未完成的时间段保守累计至恢复检查，不声称知道崩溃的精确时刻。
- SQLite 是真源；导出中断可单独重建 result／report／manifest 等视图，不能将过期报告当作当前结论。重建不执行模型和数学工具。

集成测试 `recovery`、`crash-matrix`、`control-channel`、`worker-limits` 分别验证幂等、六类真实崩溃边界、双进程控制和实际子进程清理；它们不能证明真实服务商已响应 abort 或不再计费。
