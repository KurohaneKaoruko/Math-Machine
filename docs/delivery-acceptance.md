# 验证与验收

当前发布版本为 0.1.0。验证结果应来自当前源码、锁定依赖和实际执行的命令；过期构建、其他版本的报告和未执行的步骤不能作为当前版本的通过依据。

## 常用检查

```sh
npm test
npm run test:package
```

`npm test` 包含单元、Mock／故障注入和数学工具集成测试。各层有部分重叠，不能相加为独立测试数。`test:package` 在临时消费者中安装打包产物，检查公共导入和 CLI。

## 完整验收入口

- `scripts/run-final-tests.mjs`：在当前 Node 和显式指定的 Node 24.0.0 上构建并执行各层测试，保存命令、退出状态和 TAP。最低版本解释器通过 `MATH_MACHINE_NODE24` 指定。
- `scripts/check-package.mjs --full`：在空消费者中安装 npm 包，建立全新、依赖摘要锁定的 Python 数学环境，执行五类 CLI、澄清恢复、导出重建和外部 API 求解。
- `scripts/demo-delivery.mjs`：生成 solve、research、反例和实际 SIGKILL 恢复样例，并审计 SQLite、事件链、manifest 和证据图。
- `scripts/demo-evaluation.mjs`：执行固定 12 题的独立 oracle 评估和同预算单 Agent 对照，保留未解决题目与资源实耗。
- `scripts/live-acceptance.mjs`：检查显式在线配置；条件不足时记录阻塞原因，不以 Mock 替代在线执行。
- `scripts/final-acceptance.mjs`：读取上述结果，重新核对各运行、规格场景、当前发布身份、退役路径缺失检查和严格 OpenSpec 校验。它不依赖旧应用快照或旧版文件保护清单。

生成的运行与报告位于各命令返回的目录。不要覆盖其他运行，也不要将报告中的版本或源码摘要手工改成当前值。

## 结果解释

- 离线测试验证工程行为和声明范围内的数学工具行为，不证明模型能解决任意数学问题。
- Pi Agent 实际运行不等于调用了在线模型；脚本化 `fauxProvider` 与本地 HTTP 模拟需要单独标识。
- 在线测试必须显式启用，并提供账户模型、凭据及必要的价格与硬预算。缺少条件时只能记为 skipped／blocked，见 [评估文档](evaluation.md) 与 [预算文档](budgets.md)。
- SymPy 精确检查不是形式化证明内核。未执行可信证明后端时，不标记为形式化证明；一般文字证明保留未完成的验证义务。
- 固定操作、权限和 Linux 资源限制不等同于敌意代码隔离。费用或 usage 未知时保持未知，不按零处理。
