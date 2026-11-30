# 验证与验收

当前发布版本为 0.1.0。验证结果应来自当前源码、锁定依赖和实际执行的命令；过期构建、其他版本的报告和未执行的步骤不能作为当前版本的通过依据。

## 常用检查

```sh
npm test
npm run test:package
```

`npm test` 包含单元、Mock／故障注入和数学工具集成测试。各层有部分重叠，不能相加为独立测试数。`test:package` 在临时消费者中安装打包产物，检查公共导入和 CLI。

持续研究还需显式运行 `npm run test:endurance`。它不属于默认 npm test，覆盖百周期晚期答案和万条历史增长；每层保存当前执行源码摘要及来源。`npm run test:wallclock -- --run --minutes 30` 才执行可选真实墙钟耐久；集成测试中的约 4 秒 self-test 只核对控制和报告，不作为 30 分钟证据。`test:live` 与 `test:live:research` 分开授权，没有任何在线授权时应输出 skipped／blocked 且零请求。

## 完整验收入口

- `scripts/run-final-tests.mjs`：在当前 Node 和显式指定的 Node 24.0.0 上构建并执行各层测试，保存命令、退出状态和 TAP。最低版本解释器通过 `MATH_MACHINE_NODE24` 指定。
- `scripts/check-package.mjs --full`：在空消费者中安装 npm 包，建立全新、依赖摘要锁定的 Python 数学环境，执行五类 CLI、澄清恢复、导出重建和外部 API 求解。
- `scripts/demo-delivery.mjs`：生成 solve、research、反例和实际 SIGKILL 恢复样例，并审计 SQLite、事件链、manifest 和证据图。
- `scripts/demo-evaluation.mjs`：执行固定 12 题的独立 oracle 评估和同预算单 Agent 对照，保留未解决题目与资源实耗。
- `scripts/live-acceptance.mjs`：检查显式在线配置；条件不足时记录阻塞原因，不以 Mock 替代在线执行。
- `scripts/live-research-acceptance.mjs`：独立 continuous 在线授权和来源记录；不从凭据或 bounded opt-in 推断允许持续收费。
- `scripts/research-wallclock.mjs --run --minutes 30`：可选的真实墙钟混合研究／冷却／控制／恢复，不用虚拟时间或短自检冒充。
- `scripts/final-acceptance.mjs`：读取上述结果，重新核对各运行、规格场景、当前发布身份、退役路径缺失检查和严格 OpenSpec 校验。它不依赖旧应用快照或旧版文件保护清单。
- `scripts/continuous-acceptance.mjs <双Node测试目录> <干净包验收目录> <新输出目录>`：核对当前执行源码摘要，汇总本次六份持续规格、47 个场景、八个实际 SIGKILL 边界、双格式审计及两种 Node 的百周期／历史增长指标；在线与完整墙钟未运行时明确分开标注。

生成的运行与报告位于各命令返回的目录。不要覆盖其他运行，也不要将报告中的版本或源码摘要手工改成当前值。

## 本次持续研究执行记录（2026-11-30）

状态为 **离线工程验收通过，真实模型研究与完整 30 分钟墙钟未执行**，不是所有数学能力已验证。执行源码 SHA-256：`4e6ffb4f697036f43fef3a81ab00daed70b7841cb912e61261aba0297abbc2a0`；该摘要覆盖源码、测试、脚本、配置、schema 与锁文件，文档和任务勾选单独审查。

| 环境 | unit | Mock 故障 | integration | 确定性 endurance | bounded live | continuous live |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Linux／Node 26.8.1 | 139 pass | 44 pass | 157 pass | 2 pass | 1 skipped | 1 skipped |
| Linux／Node 24.0.0 | 139 pass | 44 pass | 157 pass | 2 pass | 1 skipped | 1 skipped |

所有已执行测试 fail 为 0；Mock 故障层是 integration 的重叠子集，不能相加计数。两种 Node 均实际执行原始 `npm test` 和 `npm run test:endurance`，未设置任何在线收费授权。最初完整回归发现并修正了 WAL 初始化先于 busy timeout 的并发启动竞争；失败记录保留，以上为修复后同源码的完整重跑结果。

- 六份规格共 **37 项需求、47 个场景**：46 项离线工程证据，1 项“无在线凭据”的零请求门禁和明确 skipped 记录；逐项名称、测试文件及环境见综合 JSON，不把 skipped 当作在线成功。
- 两种 Node 均完成 **100 个真实 Pi 周期、99 个不同 SymPy 有限实验**；第 100 周期才由脚本允许提交完整候选，仍须独立审查及确定性数学门禁。实际时长分别约 **135 秒／149 秒**，各记录 906 次 Mock 模型请求；最大完整 Pi 请求输入 **65375 字节**。它们不是 30 分钟长时运行，也不是模型自主发现证据。
- 增长验收各保留 **11035 条当前记录、15066 个历史修订**，在 10000 条合成冷历史后执行 1000 次后续账本变更。预留／结算／普通检查／上下文构造最多读取 **81／48／39／48 条应用记录**；预留／结算最多序列化 **2927／1832 字节**，快照最多 **3492 字节**，投影输入 **3967 字节**。增长后另有两个实际 Pi Mock 请求，均小于 22000 字节。全部修订可分页与完整审计。
- 增长阶段 RSS 最大值约 **145／151 MB**，全量审计与导出后约 **182／265 MB**；百周期 RSS 最大值约 **184／278 MB**。RSS 只是本机观测，不是跨机器保证；读取行数不是 SQLite 内部执行步数，显式完整审计允许随历史增长。
- 八个真实 SIGKILL 边界：epoch 打开、epoch 关闭、模型意图、工具意图、工具结果提交、笔记提交、有效性世代提交及授权提交。两种 Node 均通过账本、原身份、未知预留、幂等和恢复核对；网络恰好一次与远端取消未被保证。
- 独立包在新 Python 数学环境执行 **20 条命令、365 个打包文件**检查，覆盖五个 CLI 命令、schema 1 求解／澄清恢复、schema 2 启动／检查／暂停／追加授权／恢复，以及外部 API 和类型编译。发布路径与疑似凭据扫描零匹配，不把模式扫描当成全面安全审计。综合验收另行重审四个 schema 1／2 运行。

本机详细收据（临时目录可能被系统清理，需长期保存时自行复制）：

```text
双 Node 命令／TAP／源码清单：/tmp/opencode/mm-continuous-final-di8w2lnr/tests/test-acceptance.json
干净安装包／命令日志：/tmp/opencode/mm-package-NYXfO9/acceptance.json
六份规格／故障矩阵／增长指标：/tmp/opencode/mm-continuous-final-di8w2lnr/acceptance/acceptance.json
人工可读汇总：/tmp/opencode/mm-continuous-final-di8w2lnr/acceptance/acceptance.md
```

真实 30 分钟脚本仅完成约 4 秒的控制／报告自检；实际完整长时运行需显式执行。两个 live 入口已通过关闭授权时的零请求检查，**没有真实 Provider 请求**。Mock 与合成负载、实际 Pi／数学 worker、真实进程故障、真实短时墙钟及未运行的在线／长时能力必须保持分层。

## 结果解释

- 离线测试验证工程行为和声明范围内的数学工具行为，不证明模型能解决任意数学问题。
- Pi Agent 实际运行不等于调用了在线模型；脚本化 `fauxProvider` 与本地 HTTP 模拟需要单独标识。
- 在线测试必须显式启用，并提供账户模型、凭据及必要的价格与硬预算。缺少条件时只能记为 skipped／blocked，见 [评估文档](evaluation.md) 与 [预算文档](budgets.md)。
- SymPy 精确检查不是形式化证明内核。未执行可信证明后端时，不标记为形式化证明；一般文字证明保留未完成的验证义务。
- 固定操作、权限和 Linux 资源限制不等同于敌意代码隔离。费用或 usage 未知时保持未知，不按零处理。
- schema 1／2、真实强杀、合成故障、确定性耐久、真实墙钟及 live 必须逐项列明来源。未执行的完整 30 分钟或真实模型验收不能写成通过；可选入口实现并不等于它已运行。
