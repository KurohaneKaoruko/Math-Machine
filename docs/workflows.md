# 求解与研究支持矩阵

输入是版本化 JSON 数学语义，不用自然语言正则替代数学解释。`original` 原文及摘要不可覆盖；解释／澄清追加版本，量词域必须与变量域一致。`solve`、有界研究与持续控制器复用数学验证门禁，但不共用“有限任务做完即结束”的生命周期。

| 目标 | 自动建立的必要范围 | 超出范围的结果 |
| --- | --- | --- |
| one／exists | 原式、原域中的实际合法见证 | 未找到不等于不存在 |
| all | 精确完整根集与原式排除点；零多项式显式 all_except | 只验若干根不算完整 |
| unique | 合法见证且完整根集恰有一根 | 单见证只支持存在性 |
| prove | 支持的代数恒等式，或原声明有限域的精确穷举 | 一般证明保留公开草稿与缺口 |
| disprove | 实际复核的原域、原前提内反例 | 超域、未定义样本或搜索失败不反证 |
| construct | 显式有限搜索或可核查原式见证 | 不编造构造证书 |
| explore | 计算实验、等价改写提议、边界、辅助猜想、开放问题和下一步 | 不提升为无限域证明 |

自由文字假设没有自动检查器时阻止完整接受；可执行前提用 `premises` 中白名单谓词表达。有限域使用 `variables.x={kind:"finite",values:["-1","0","1"]}` 的精确整数字符串；`searchRange` 只是搜索／实验范围，不改变原无限域。参数用 `parameters` 声明；自动枚举零／非零条件并显示覆盖。当前参数证书仅支持有理系数线性、常量根的参数族；更复杂退化保持能力缺口。

## 交互与无人值守

在现有有界交互路径中，`variables.x={kind:"unspecified"}` 会进入 `awaiting_input`，零次模型／工具调用。API `resume({directory,driverFactory,answers:{domains:{x:{kind:"complex"}}}})` 追加澄清版本后执行。未解决的实质歧义不能跳过。

`solve({...options,unattended:true,maxBranches:2})` 为未知域默认建立实数与复数两种**条件性解释**，而不是无声选择实域。`maxBranches:1` 时另一解释保留为未覆盖，整体不宣称无条件完成；可用 `domainChoices` 明确提供其它有界解释选项。不能枚举的自由文字歧义明确未覆盖。

## 持续控制器与全局门禁

**接通状态**：公共 `research`／`startResearch` 已接通持续控制器，持续恢复、显式资源授权、CLI 观察控制及 schema 2 导出均有独立外部消费者测试。下述流程连接议程、四角色 DAG、公开记忆、周期额度和全局门禁；百周期离线验收另行记录，不能由公共接通推断真实墙钟或在线模型研究质量。

```mermaid
flowchart TD
  A[原问题、持久化策略及累计授权] --> B[提交必要语义覆盖清单]
  B --> C[已有独立证书是否覆盖全部原目标]
  C -->|是| Z[completed：established 或 refuted]
  C -->|否| D[同一事务选择议程并打开单调 epoch]
  D -->|有就绪路线| E[Planner：来源诊断与有界 DAG]
  E --> F[Solver：公开候选或引理]
  F --> G[Skeptic 与 Verifier：独立 Pi 实例]
  G --> H[原目标数学门禁与依赖有效性]
  H --> I[进展差异、公开摘要、幂等检查点与关闭]
  I --> C
  D -->|没有就绪路线| J{有已核实的外部阻塞吗}
  J -->|没有| K[waiting_retry：可取消的节流等待]
  K --> L[新 Planner 只刷新议程，不重放旧 Solver]
  L --> D
  J -->|有| W[awaiting_input / resource / capability]
  E -->|仅局部轮次或请求额度结束| I
  F -->|截断或无有效提交| I
  G -->|仅局部额度结束| I
  A -. 用户控制 .-> P[pausing / cancelling 后有限清理]
  P --> Q[paused 可显式恢复；cancelled 不可恢复]
```

周期不是新运行：runId、不可变原问题和累计账本保持不变，任务身份包含 epoch、路线、计划修订和节点；打开、检查点、关闭的已提交游标可幂等重入。已提交角色产物及计算不会因为 epoch 结束被清空。局部额度结束或 Agent 回答结束只关闭本周期；下一周期仍须重新核对累计授权，不能借刷新局部余额突破总限额。

必要语义覆盖由原问题和受信配置生成，包含未知域的显式条件解释及参数零／非零情形，不由路线标题或模型自报“完成”决定。总情形超出分支容量时保留 uncovered 并报告资源等待，不把剩余条件丢弃。分支一已接受而分支二未覆盖时，数学结果为 partial，研究继续；方法路线不增加或减少必要语义覆盖。

全局完成只读取当前独立接受收据、原目标义务、审查版本和必要证明闭包，复用已核验 worker 证据，不额外调用模型或 worker。收据绑定候选正文、问题、证据及审查摘要。一个已建立引理、一次无限域有限实验、遗漏根的候选反例或额外假设下的否定均不能结束原问题。只有完整必要覆盖才得到 established；原完整前提和原域内决定性反例才可得到 refuted。撤回依赖先提交世代屏障，旧接受集不能在失效处理中被使用。

开放探索没有“观察足够多”阈值。没有新想法时只运行 Planner 专用刷新，禁止借刷新直接重放已冷却 DAG；新路线仍需结构化变化、版本化来源和权限校验。刷新至少间隔一秒，连续三次没有新的可用路线后至少等待 60 秒，指数增加至 15 分钟；等待不增加 active time，绝对期限仍有效。

能力等待不是“模型不会做”。内部分类要求已有实际门禁的具体证书缺口、独立角色审查、没有就绪子目标，并核对当前输入及工具能力。仍有结构化谓词／表达式可做有限实验，或已有可推进的子目标路线时，不以缺通用证明后端为由结束研究。尚无可执行证书的一般文字草稿可以保留，但不得提升为证明。

| 情况 | lifecycle | mathematicalOutcome | 原因字段 |
| --- | --- | --- | --- |
| 周期内或跨周期执行 | running | unresolved／partial | 两个原因均为空 |
| 自动议程刷新冷却 | waiting_retry | unresolved／partial | suspensionReason 与 nextWakeAt；不是结果承诺的结束 |
| 必须用户补充输入、累计资源或明确能力 | awaiting_input／awaiting_resource／awaiting_capability | unresolved／partial | suspensionReason；terminationReason 为空 |
| 用户暂停 | paused | unresolved／partial | suspensionReason=user_paused |
| 用户取消 | cancelled | unresolved／partial | terminationReason=user_cancelled |
| 完整原目标证书／决定性原命题反证 | completed | established／refuted | terminationReason 指明原目标完成依据 |
| 不能安全继续的工程故障 | failed | unresolved／partial | terminationReason=unsafe_continuation，报告最后可靠提交 |

持续性不等于自动拉起进程：只在当前进程存活时自动跨周期或唤醒。进程退出／被杀后，按[恢复契约](recovery.md)显式 resume，先取得独占写锁并审计，再继续可靠游标；终态不复活。真实 SIGKILL、双进程竞争与公共恢复分别由 research-crash、research-race、research-resume 测试覆盖，内部重入不能替代进程故障验收。

## 可执行 fixture

```sh
npm run build
node --test dist/tests/integration/clarification.test.js dist/tests/integration/branches.test.js dist/tests/integration/routes.test.js dist/tests/integration/research.test.js dist/tests/integration/prose.test.js
```

这些测试运行真实 Pi 与新数学 worker，模型响应是标注的 Mock。分别验证 x²+1 的澄清／实复域、参数 a*x=0、有限穷举／构造、n²+n+41 的实验与反例、一般证明缺口。研究报告按 established、observation、conjecture、open_question、candidate 分区，并记录公开推导、失败路线和下一步。空的 established 分区是正常且诚实的结果。

持续控制器的内部工程验收：

```sh
node --test dist/tests/unit/research-controller.test.js dist/tests/integration/research-engine.test.js dist/tests/integration/research-gate.test.js dist/tests/integration/research-idle.test.js dist/tests/integration/research-lifecycle.test.js
```

`research-engine` 的跨旧默认时长测试使用虚拟控制器时钟；实际 Pi 工具循环和 worker 是真实执行，模型响应仍为脚本。没有把虚拟十二分钟、四个周期或脚本安排的晚期答案写成真实在线长期研究。
