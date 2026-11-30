# 查看一次完整求解

```sh
npm run build
node scripts/demo.mjs
```

演示求解实数域中的 `x² − 1 = 0`，在 `artifacts/new-harness-demos/solve-<时间戳>/` 新建运行。Planner、Solver、Skeptic、Verifier 使用独立的 Pi Agent；模型回复由 `fauxProvider` 脚本提供，数学计算由本地 SymPy worker 执行，验证规则独立检查原式、定义域与完整根集。

查看目录中的 `result.json`、`report.md`、`events.jsonl`、`checkpoint.json`、`manifest.json`、`run.sqlite` 和 `objects/`。`roleSessions` 显示不同角色及 Pi 实例 ID；claims 的 `evidenceIds` 关联真实 Evidence，后者关联数学执行 attempt 和 manifest 内容摘要。报告中工程完成、数学建立、精确检查与非形式化边界分别展示。

这是一个离线示例，用于查看协作过程和结果格式，不用于衡量在线模型的数学能力。任务规划与修正见 [角色协作](coordination.md)，支持的问题范围见 [求解与研究](workflows.md)，运行控制见 [暂停与恢复](recovery.md)。

```sh
node --test dist/tests/integration/solve.test.js dist/tests/integration/solve-failures.test.js dist/tests/integration/gate.test.js
```

故障测试覆盖伪造证据、数学工具失败、非法输出以及只发生 `agent_end` 但没有领域提交的情况：均保留部分产物，不把工程失败当数学反证。
