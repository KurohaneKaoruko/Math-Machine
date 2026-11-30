# 评估方法与边界

## 测试分层

`npm run test:unit`（领域／Pi／预算等小测试）、`test:mock`（Mock／故障矩阵）、`test:integration`（真实 worker、CLI、存储和进程）、`test:live`（显式 opt-in）。每层输出实际组件、替身、pass／fail／skipped、TAP 和 JSON 路径。Mock 与 integration 有意重叠，不能将各层相加称为不同测试数。没有 live 凭据或 opt-in 时只能说 skipped／blocked，不能说真实模型通过。

默认 `npm test` **只运行 unit、mock、integration**，不选择 endurance、live 或 30 分钟墙钟入口。`node scripts/test-tier.mjs <层名> --list` 仅列出编译后的测试文件，不执行工作。每层收据保存 Node、实际时长、源文件 SHA-256 清单与执行来源。集成层会短时自检可选墙钟脚本，但明确标记 `self_test_passed_not_endurance`。

| 显式入口 | 内容与证据边界 |
| --- | --- |
| `npm run test:endurance` | 至少 100 个真实 Pi 周期、99 个不同 worker 实验，第 100 周期注入完整候选后独立核验；另有至少 10000 条合成冷历史、1000 次后续账本变更的增长验收 |
| `npm run test:wallclock -- --run --minutes 30` | 至少 30 分钟真实墙钟；混合研究、注入冷却、暂停、同一身份恢复及最终取消，单独保存真实时长、资源、故障和周期；无参数只报告 not_run |
| `node scripts/research-wallclock.mjs --self-test` | 约 4 秒真实控制／报告自检，绝不算 30 分钟通过；`--minutes <30` 被拒绝 |
| `npm run test:live` | 原有 bounded 真实模型测试；无授权则 skipped |
| `npm run test:live:research` | 独立 continuous live 入口；要求双 opt-in、正的有限费用／调用／活动时间预算及可信价格；缺少条件零请求并 skipped |

百周期和增长收据分别保存周期边界／来源、应用读取记录行数、变更序列化字节、Pi 请求输入大小和 RSS。读取行数不是 SQLite 内部虚拟机步数；RSS 只作测量，不用机器相关阈值替代有界性断言。增长用合成历史和账本负载，不伪装为真实模型调用；增长后另有真实 Pi 请求验证。完整历史仍分页、全量审计，完整审计允许随历史增长。

离线延迟答案由脚本给出，证明编排能够持续并诚实记忆缺口，不证明模型自主数学发现。虚拟时钟的跨旧上限测试、百周期真实短运行、可选 30 分钟真实时长和在线模型分别列证，不能互相替代。

## 新固定测试集与独立 oracle

`evaluate --suite core` 使用 `src/evaluation/suite.ts` 中的 12 道全新固定结构化题目，版本 1.0.0，内容 SHA-256 随产物保存。包括实／复根、单解／全部解、空集、原有理式奇点、唯一性、参数退化、恒等式、有限枚举／构造、素数反例和暂不支持的一般文字证明。操作故障场景不混入数学题分母，见 `evaluation/scenario-map.json` 的全部规格场景映射。

参考答案由明确的手算因式分解、精确复有理算术、逐项整数检查和已知见证构成，代码在 `src/evaluation/oracle.ts`，不调用 SymPy worker 或 acceptance gate，也不以 Harness 的 established 标签为 oracle。恒等式／有限真命题使用固定人工数学参考；不是评估任意自然语言证明的自动内核。一般文字证明为 manual，若获接受也计入“待人工 oracle”，不自动算对。错误根、漏根、奇点和重复根按原目标判断。`x²+x+41` 在 x=40 的 1681=41² 是精确反例，有限样本不证明无限命题。

## 指标公式

每项率均给 `numerator`、`denominator`、`value`；分母为零时 value 为 null：

- 正确解决率：独立 oracle 确认完成原目标／反驳原命题的题数 ÷ 全部数学题数（保留不支持题目）。
- 范围内解决率：同上但分子分母只含事先标记 inScope 的 11 题，不能代替总体指标。
- 已接受答案正确率：oracle 已知正确的当前接受答案数 ÷ oracle 可判定的当前接受答案数；manual 接受单独统计。
- 错误接受率：被接受的已知错误候选数 ÷ 所有 oracle 已知错误候选数；另报“接受答案中的错误比例”。按候选版本计，修订不会抹除旧的错误尝试。
- 反例发现率：找到并独立核对已知反例的题数 ÷ 固定包含已知反例的题数。
- 未解决率：数学 outcome 既非 established 亦非 refuted 的题数 ÷ 全部题数。另报 oracle 未解决率，以显露 Harness 错误自信。
- 工程完成率：lifecycle 为 completed 的运行数 ÷ 全部运行数。预算终止也可能工程 completed，绝不能把该指标称为数学正确率。

资源含每组模型请求、真实工具执行、active time、wall time、Provider token、费用估计和未知值。chargedOrReservedUpperBounds 是账本扣减／预留上界，不冒充实际用量；已知 usage 小计与未知部分分开；SDK 零占位不代表免费。尚无可信收费账单时 live billedCostUsd=null；Mock 的零只表示模拟无 Provider 计费。

若运行异常退出，评估器先只读取得已提交账本；账本也不可读时列入 unknownResourceFixtureIds，汇总用量与差额为 null，而非按零消耗计算。参数退化 oracle 必须同时覆盖零／非零两类，重复同一情形的多个答案不冒充完整覆盖。

## 可复现运行与对照

```sh
npm run build
node scripts/demo-evaluation.mjs
# 或：
node dist/src/cli/main.js evaluate --suite core --config configs/harness.mock.json --compare-baseline --json
```

输出 `evaluation.json`、`evaluation.md`、`suite.json`、进行中 `progress.json`，以及每题每模式完整 SQLite／result／report／manifest／events／工具产物。记录版本、种子、配置和共享预算包络摘要，题目不排除。演示另外保存真实命令、退出状态、stdout／stderr，而不是手写成功快照。

`evaluate` 和 single baseline 始终 bounded。即使请求配置选择 continuous，也持久化同预算的实际 bounded 配置，并额外保存 `requested-config.json`；不得把持续运行额外花费资源后的结果冒充同预算协作优势。

单 Agent 基线只有 Solver，跨同一道题的参数分支复用同一个实际 Pi Agent，没有暗中调用 Planner／Skeptic／Verifier。其自身的工具和提交仍由 Pi 循环管理。多 Agent 额外进行模型审查，单 Agent 没有这些意见；两者共享全部原问题、域、依赖、精确证书等**确定性**门禁。模型投票不能改变该门禁。两组独立存储，基线不能读取对照答案，题目／Provider／模型／种子／工具权限／每题预算上限一致；实际消耗各自计算，差额定义为 multi−single。按题交替先跑顺序以缓解热缓存偏差；不能消除服务端、固定绝对 deadline、硬件调度和模型随机性的影响。

Mock 对照只检查流程、记账和计量，不衡量真实模型质量／成本优势；单个小测试集、单次 seed 或验收通过率也不能推出多 Agent 的统计优势。历史实现的题分／通过率不进入本测试集或本报告。

## 显式真实模型

部署者准备 schemaVersion=1 的 live JSON，指定账户实际模型、环境凭据名、输出／时间限制、完整且未过期的部署者确认价格上界和硬 USD 预算（见 `budgets.md`）。不要将凭据写进命令／配置：

```sh
MATH_MACHINE_LIVE=1 MATH_MACHINE_LIVE_CONFIG=/absolute/path/live.json node scripts/live-acceptance.mjs
node dist/src/cli/main.js evaluate --suite core --config /absolute/path/live.json --live --compare-baseline --json
```

第一条要求真实响应、Solver 实际工具调用及证据／报告链。脚本保存 `live-acceptance.json`；缺少条件时为 blocked，并写操作指引，不静默切换 Mock。第二条会为每题分别花费预算（12 对运行），不是整个套件共用一个每题额度；运行前请计算总支出上限。显式中断会留下已有 progress 和每题状态，不将半套件包装成全套结果。

持续在线研究使用**独立授权**，不能从已有凭据或旧 live opt-in 推断费用同意：

```sh
MATH_MACHINE_LIVE=1 MATH_MACHINE_LIVE_RESEARCH=1 MATH_MACHINE_LIVE_CONFIG=/absolute/path/continuous-live.json node scripts/live-research-acceptance.mjs
```

它要求显式 continuous 配置，正的有限 `budget.global.costUsd`、`modelRequests` 和 `activeTimeLimitMs`、账户实际模型、有效价格上界及环境凭据；不会自动扩额或换源。受信 runtime 仍在每个完整真实 payload 派发前校验容量与费用。报告分别保存实际 Provider／model、成功请求、worker 执行、未知预留、数学结果及完整审计；未解决也照实列出。这个入口不承诺达到百周期或 30 分钟，也不把在线流程执行当成通用研究质量证明。
