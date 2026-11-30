# Design

## Context

动机与范围见 `proposal.md`；可观察契约见本变更的八个 delta spec。本文件是待实现设计，不表示以下模块、CLI 或验收已经交付。

### 已观察的仓库与环境

- 重构开始时的目录包含 `src/math_harness/` Python 包、`pi-runtime/src/` Node sidecar、Python／TypeScript 测试、TOML 配置及多批历史运行产物。这些内容仅用于核实退役归属，不沿用其模型、调度算法、协议、技术分层或通过率。
- `package.json` 和已安装包均锁定 `@earendil-works/pi-agent-core`、`pi-ai`、`pi-schema` 1.7.0。依赖身份来自包的 `package.json`，其 repository 为 `earendil-works/pi`。
- `openspec list --specs --json` 返回空列表，没有需要兼容或修改的已有能力规范。
- 当前可执行环境为 Node v26.8.1，已有 Python 虚拟环境的 Python 3.14.6／SymPy 1.14.0。`docker`、`bwrap`、`prlimit` 存在于 PATH，但未验证守护进程、命名空间或容器权限；不能据此声称具备隔离环境。未发现 `lean`、`sage` 可执行文件。
- 仅检查了 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`OPENROUTER_API_KEY` 是否非空，均未配置；没有读取或记录其值，也不排除其他未检查的认证方式。未调用收费模型。
- 对现有源文件、测试、配置、文档和构建入口等 42 个文件计算的规划前 SHA-256 汇总为 `38f6f35e0c7a69641636f5f52d36825001bd1e8ba0523d203a955204500bfd2b`，用于结束时确认本工作流没有实现性改动，不作为未来产品版本身份。

### 已核实的 Pi 接口，而不是假设能力

以下路径均相对项目根目录；以本地 1.7.0 类型与执行探针为准，上游 README 仅作交叉核对，不假定 main 分支与安装包永远相同。

| 依据 | 已核实内容 | 设计用途 |
| --- | --- | --- |
| `node_modules/@earendil-works/pi-agent-core/dist/agent.d.ts:7-34,72-126` | `Agent` 接受 `streamFn`、`initialState`、请求／工具／回合 hooks；提供 `prompt`、`continue`、`abort`、`waitForIdle` | 直接嵌入真实 Agent，不用 sidecar 或替代对话循环 |
| 同包 `dist/types.d.ts:17,44-107,119-155,418-445` | StreamFn 的错误必须通过流表达；工具参数／结果、`isError`、`replay`、执行模式及校验后 hooks 有明确类型 | 薄请求计量边界、工具权限、结构化交接 |
| 同包 `dist/agent.d.ts:74-83` 与 `dist/agent-loop.js:265-346` | 订阅者被等待；规范化模型响应与工具循环由 Pi 处理；截断工具调用不可执行 | 订阅持久化边界，复用 SDK 的协议和错误处理 |
| 同包 `README.md:124-200,304-304,456-567` | `prepareRequest` 覆盖首轮，`finishTurn` 可结束；系统提示及工具声明在 transcript 内；低层流不保证异步订阅屏障 | 选择 `Agent` 类，不直接用低层 agentLoop；不依赖过时 `context.tools/systemPrompt` 传输格式 |
| `node_modules/@earendil-works/pi-ai/README.md:243-263,1568-1653` | `createModels`／Provider factory 和脚本化 `fauxProvider` 存在 | 注册真实 Provider；每个并发测试 Agent 使用独立 faux handle |
| `node_modules/@earendil-works/pi-ai/dist/providers/openai.d.ts` | `openaiProvider()` 为真实导出 | 首个真实模型接入，不自行实现 OpenAI HTTP／SSE |
| 同包 `dist/types.d.ts:47-107,247-257` | 请求支持 `signal`、`maxTokens`、`timeoutMs`、`maxRetries`、`fetch` 等；支持程度依赖具体适配器 | 初始只对已验证的 HTTP Provider 提供硬预算保证 |
| `pi-agent-core/dist/index.d.ts` 的公开导出 | 没有本项目所需的持久多 Agent 调度、领域证据图和事务预算 API | 这些是补充的业务运行管理，不声称为 Pi 内建持久运行能力 |

已经实际执行、但不构成产品验收的只读探针：

1. 内存中创建真实 Pi `Agent`，注册独立 `fauxProvider`，执行“请求工具 → 实际纯函数工具 → 续跑完成”：2 次脚本化 Provider 响应、1 次工具执行、1 次前置 hook、2 次回合结束 hook，真实生命周期按序出现，等待完成后 `isStreaming=false`。这是 SDK 接口检查，不是真实模型或数学 Harness E2E。
2. 注册 `openaiProvider()` 并查询目录成功；没有发出真实 OpenAI 请求，不能推断认证、模型可用性或账单。
3. 用现有虚拟环境中的真实 SymPy 执行实数域 `x²−1=0`，得到 `{−1,1}`。未执行新 worker、安全限制或新验证器。
4. 当前 Node 的 `node:sqlite` 内存查询成功。未验证拟定最低支持 Node 版本或磁盘恢复行为，留给实现阶段集成测试。

## Goals / Non-Goals

**Goals:**

- 将 Pi 原生 Agent 置于每个角色的执行中心，领域层只决定“给哪个角色什么任务、采用什么证据、何时停止”。
- 以单机 Linux MVP 为明确参考平台：一个 TypeScript 运行宿主、一个按调用启动的受限数学 worker；无需常驻 Python 应用服务或宿主 RPC 协议。
- 提供从原问题到独立审查、持久结果、CLI/API 和复现报告的实际闭环；数学支持范围明确而不是声称通用自动证明。
- 以内容版本、事务边界和保守预算处理并发与中断；依赖证据和运行快照可审计。

**Non-Goals:**

- 不兼容旧 API、TOML 配置、Python CLI、旧运行恢复或旧性能指标；不迁移历史运行的数学可信度。
- 不开发通用 Agent SDK、模型 HTTP/SSE 解析器、任意 shell 自动化、分布式调度、Web UI 或多租户平台。
- MVP 不开放任意 Python 代码，不把固定数学 worker 称为敌意代码安全沙箱；容器化任意代码执行另行提案。
- 不承诺自动解决任意数学证明；一般文字证明可以探索和审查，但没有覆盖证书时保持未建立。
- 文献、Lean／其他证明助理保留扩展契约，不作为已接入或已形式化验证的交付承诺。

## Decisions

### D1. 新建 TypeScript 单宿主，直接使用 Pi Agent

选择 Node 24 或更高版本作为拟定支持范围，TypeScript ESM 作为唯一应用宿主；Pi 三个包初始精确锁定 1.7.0。Python 3.11+ 和 SymPy 1.14.0 仅承担固定数学操作 worker，安装时生成可复现的独立依赖锁。

依据是 Pi 的实际运行语言及公开生命周期 hooks，而非遗留目录。单宿主能够直接等待 Pi 的持久化订阅、共享一个预算账本和取消树，避免双端状态与协议失配。Node 24 的最低版本兼容性必须在新 CI 验证，不将当前 Node 26 的探针外推。

考虑但不选：继续 Python 主程序加 Pi RPC（重复跨运行时控制面）、直接调用 pi-ai 手写工具循环（使 Pi Agent 退化为外围依赖）、引入另一 Agent 框架（重复 SDK 职责）。数学计算继续使用 Python 是基于 SymPy 的精确符号能力，不复用旧 worker 或 DSL 实现。

拟定模块边界：

```text
src/
  domain/       问题、任务、结论、审查与版本化 JSON Schema
  agents/       Pi Agent 创建、四类角色提示、角色工具、上下文投影
  workflow/     计划 DAG、调度、分支、反馈与领域终止策略
  verification/ 原问题义务、证书检查、证据图与失效传播
  tools/        工具注册、策略、worker 调用与证据封装
  runtime/      Provider 接线、预算、取消树、并发与恢复协调
  storage/      SQLite 事务、锁、事件、产物与导出
  api/          公共编程接口
  cli/          五类 CLI 操作
  evaluation/   测试集、oracle、单 Agent 对照与指标
workers/math/   新建固定操作 worker 和依赖锁
tests/          新实现的单元、故障、集成、CLI、live 分层测试
```

目录是模块目标而非先搭空壳验收；实现按下述垂直切片推进，每个切片有可运行入口和断言。

### D2. 复用 Pi 的模型与工具循环，只做请求治理和领域调度

每个角色任务获得新 `Agent`。通过 `createModels()` 注册 `openaiProvider()`，由配置选择已在 Pi 目录中存在的模型 ID；MVP 不硬编码“最新模型”，不隐式支持任意 endpoint／协议。扩展 Provider 需实现预算、错误与取消契约测试。

`streamFn` 是委托给 `models.streamSimple` 的薄治理边界：预留本次请求额度、设置明确请求选项、记录脱敏响应与 usage，保持 Pi 事件／错误流契约；不得手写 Provider wire 协议，不在宿主解析 JSON 工具意图。若治理拒绝，返回 SDK 契约的错误流或取消当前 Agent，而不是从 StreamFn 抛出未经处理异常。请求包装不做会话自动续跑。

- `prepareRequest`：校验问题／证据版本，安装有限、规范的本任务上下文。
- `beforeToolCall`：在 Pi 参数校验之后进行权限与引用检查；实际执行边界再做原子额度／意图登记，不能仅因出现 `tool_execution_start` 就记为成功执行。
- `AgentTool.execute`：执行一个可信领域动作或数学计算，返回结构化内容；真实失败抛出错误或设置 `isError=true`，不返回“失败了”的成功文本。
- `afterToolCall` 和被等待的 `subscribe`：保留错误语义，提交执行证据、最终消息和生命周期摘要。关键证据先落盘再可见。
- `finishTurn`：处理本任务完成和有限回合上限；不依赖 `terminate` 单工具提示强停混合工具批次，也不无条件返回 continue。
- `abort`／`waitForIdle`：连接全局、分支、任务取消信号；先取消再等待有限清理，禁止在 Agent 未静止时复用它。

Provider 请求固定 `maxRetries=0`，由运行管理对瞬态失败建立新的显式尝试，每次重新预留与记录；绝不以应用重试叠加 SDK 隐形重试。结构化输出修复和数学路线修复使用不同计数，不回退规则求解器。

离线模式使用 Pi 官方 `fauxProvider` 脚本化角色消息与原生工具调用。其输出必须标注 `mock`，仅验证工作流接线。各并发任务使用独立 faux handle，避免共享响应队列导致测试串线。

### D3. 以任务图驱动真实角色协作，宿主不代替数学规划

Planner 是真实 Pi Agent，通过受限领域工具提交 `PlanRevision`；宿主只校验 DAG、权限、预算和路线版本并调度。计划可新增 Solver 路线、辅助引理、Skeptic 搜索和 Verifier 审查。宿主不要求固定“所有角色每轮各说一次”，但标准候选闭环包含四类角色，基线评估除外。

角色动作使用 Pi 原生工具，如提交计划、候选、反例、审查与请求重规划。模型提议不能直接修改可信存储表或接受状态；写入由宿主验证工具完成。角色工具和数学工具使用不同权限集合，Verifier 可以重新执行独立检查，但不能替候选补造证据。

候选提交后，按预算并行启动独立 Skeptic 和 Verifier；如发现可核实反例立即标记冲突、阻止接受，已在执行的审查可以取消或记录对旧版本的意见但不得覆盖新状态。反馈给 Planner 的是结构化问题与证据引用，不是全量对话广播。

稳定任务键由问题解释版本、分支、计划节点和输入摘要构成。状态依赖失效会增加输入版本，而非覆盖已完成历史。重复动作与连续无新证据轮次达到配置阈值时剪枝或终止，所有决策有理由、父计划版本和资源快照。

考虑但不选：固定串行四角色模板（缺乏按需协作）、一次模型回复四个角色标题（非真实协作）、多数投票接受（不能解决数学正确性）。

### D4. 用版本化领域契约表达数学语义与条件分支

使用 pi-schema 的 JSON Schema 构建及校验能力，导出 API／落盘 schema；运行元数据均带 `schemaVersion`。核心记录：

| 记录 | 关键字段 |
| --- | --- |
| ProblemRevision | 原文／摘要、变量、域、量词、假设、目标类型、表达式 AST、歧义、来源、父版本 |
| Branch | 假设集合、解释父节点、兼容条件、资源配额、覆盖状态 |
| Task / PlanRevision | 角色、目标、依赖、输入版本／摘要、允许工具、预期输出、尝试和预算 |
| ClaimRevision | 公开推导、条件、性质、原目标／引理范围、作者、依赖、证据、验证与审查引用 |
| Review | 审查对象版本、检查的义务、反例、缺口、结论、建议 |
| ExecutionAttempt | 意图、实际尝试身份、状态、参数摘要、版本、时长、资源与错误 |
| Evidence | 实际输入／输出、工具身份、产物摘要、覆盖域、证书类型及检查结果 |

交互式歧义进入 `awaiting_input`，通过 `resume --answers <file>` 或 API 提交结构化回答并形成新问题版本；无人值守用 `branch` 策略枚举有限解释，分支配额不足时明确未覆盖，不默认选实数域。默认最大解释分支为 4，具体数值可配置但进入运行快照。

MVP 执行支持域：整数／有理数精确算术、有理系数一元多项式／有理式在显式实／复域内的解与检查、代数恒等式证书、显式有限域穷举、有限整数范围内见证与反例构造。无限域反例搜索只建立找到的有效反例，搜不到不证明。参数退化通过显式条件分支检查；超出已实现证书类型的目标仍可研究，但不能自动提升为已建立结果。

### D5. 验证门禁独立于模型，覆盖范围不是一个分数

分开存储：

- `executionStatus`：待处理、执行中、成功、失败、超时、取消、结果未知。
- `taskOutcome`：候选已提交、目标已建立、原命题已反驳、部分进展、未解决、不可执行。
- `claimKind`：候选结果、实验观察、猜想、开放问题、已建立结果。
- `verificationMethod`：none、empirical、exact-check、formal；另带 `coverage` 和原问题义务列表，不将这些标记当成任意结论共享的线性置信分。
- `reviewStatus`：未审查、独立审查通过、拒绝、有缺口；和 `validityStatus`（当前、失效、撤回）分开。

“已建立”需要当前有效证据覆盖对应全部义务，标准多角色流程还需独立审查；模型批准不能替代证书。MVP 的 exact-check 证书只涵盖声明的代数／有限域性质；一般文字证明即使模型审查通过也保留为公开推导草稿和缺口，不能宣称机器证明。

检查顺序：原问题版本／条件 → 证据完整性与来源 → 见证或反例的原域合法性 → 目标义务 → 覆盖范围／完整性 → 独立审查 → 接受决定。全部解需覆盖剩余根和原式排除点；唯一性需存在见证且证明无其他解；引理只满足其自身义务。

Verifier 的模型上下文独立；确定性检查器也从原 ProblemRevision 构建检查输入，不信任候选自带的简化问题。证据图拒绝循环和跨不兼容假设依赖。撤回／修订触发事务内传递失效，先阻止报告继续列为当前结果，再排队重验。旧审查结论保留但不能自动适用于新候选。

形式化扩展输出需关联规范化命题／假设、实际运行的内核版本、证明产物摘要、退出状态和覆盖映射。MVP 无此后端，formal 入口始终不可用；不设“模型自报正式证明”的快捷通道。

### D6. 数学 worker 接受受限 AST，不接受任意解释器代码

每次计算通过 Pi `AgentTool` 进入新建固定 Python worker，stdin/stdout 传递有界 JSON 请求／响应，不用 shell。由可信 worker 从白名单 JSON AST 直接构造 SymPy 对象；禁止对模型文本使用 `eval`、`exec`、`sympify`／`parse_expr` 等可执行解析入口。AST 限制运算、节点数、深度、整数位数、符号集合和搜索范围。

初始操作覆盖：精确表达式检查、一元多项式／有理式求解与原域复核、代数恒等式规范化、有限穷举与有限见证／反例搜索。每个操作声明适用域、证书、最大工作量和纯函数恢复策略。求根与验根是不同操作；仅验根不赋予完整解集证书。worker 返回的是证书候选，宿主与独立验证路线仍检查问题身份和覆盖。

默认 Linux worker 先配置 `resource` CPU／地址空间／文件大小／文件描述符限制，再加载数学依赖；宿主另外限制墙钟时间、总 worker 数、输入输出字节和产物数，进程以独立进程组启动，超时或取消后 TERM→有界等待→KILL。初始建议值为墙钟 8 秒、CPU 6 秒、地址空间 512 MiB、输出 1 MiB、同时 2 个 worker；这些是待性能测试确认的默认配置，不是本次已测试的限制效果。

固定程序不提供派生进程、文件或网络操作；仅传入白名单环境，不传 Provider 密钥。进程数量通过单调用固定 worker 加全局并发控制保证，不把 `RLIMIT_NPROC` 的 UID 语义误报为跨用户隔离。Linux 限制不可用时严格配置拒绝启动计算；其它平台只有通过相同限制测试才声明支持。

不强制引入容器作为此固定操作 MVP 的前提；也不基于 PATH 中有 docker/bwrap 就自动提升安全声明。未来开放任意代码前必须另行验证无网络、文件隔离、权限和硬资源的 sandbox 后端。

工具注册契约包含 ID、版本、输入输出 schema、能力域、权限、资源配置、验证方法、`replay: safe|never`。Pi 的 replay 字段只是策略声明，不假定 SDK 已实现本项目持久重放。文献和证明助理扩展默认禁用，必须通过实际适配器集成与来源测试后启用。

### D7. SQLite 是唯一状态真源，产物导出是可重建视图

选择 Node `node:sqlite` 本地 SQLite，逐运行目录保存 `run.sqlite`，使用短事务、单写者、版本迁移和 WAL。使用短时间 `BEGIN IMMEDIATE` 事务更新 domain state、事件、调用意图及预算预留；禁止持有事务等待模型或 worker。

再以运行写锁阻止两个宿主同时恢复同一运行；锁记录 PID、主机和随机 owner token，释放时验证身份。只在确认原进程已退出时回收本机陈旧锁；不能证明时失败并给出诊断，不以 TTL 到期静默抢占活跃运行。只读 inspect 读取已提交快照。

大输出先写运行目录内临时文件，fsync 后原子重命名为内容寻址产物，再在数据库事务中提交引用；崩溃后孤立产物可清理，已提交引用缺失／损坏则阻止验证和恢复。所有产物路径须 realpath／范围检查，拒绝符号链接逃逸。

事件采用单调 sequence、前项摘要、规范化内容摘要与提交版本。哈希链用于检测意外损坏，不声称抵御能同时改写数据库与文件的本机攻击者。`result.json`、`report.md`、`events.jsonl`、`manifest.json` 和 `checkpoint.json` 带 `stateVersion`，是同一已提交快照的原子导出；SQLite 仍是恢复依据，checkpoint 是便于检查的视图而非第二状态真源。

敏感值在写入数据库、产物和回显之前统一脱敏；保存配置中的环境变量名称而非值，错误限制长度。模型公开数学推导与可复现工具参数应保留；不记录私有 thinking/token 流、授权头和凭据。若输入自身包含秘密，仅保留脱敏文本及原文摘要并提示无法从公开产物还原秘密内容，不声称原文可完整复现。

考虑但不选：多个可变 JSON 文件作状态真源（跨文件原子性差）、引入远程数据库／消息队列（超出单机 MVP）。同步 SQLite 操作保持短小，重计算在 worker 内，不阻塞事件循环做长事务。

### D8. 预算预留、取消和恢复遵守真实执行边界

预算包括总运行与分支的规划轮次、实际模型请求、实际工具执行、token 上界、活跃时间、绝对截止时间（可选）与费用。Planner、审查、输出修复、失败重试全部消耗同一账本；解释分支也计入全局上限。计划轮次、Pi turn、模型调用和领域工具调用分别统计，不互相冒充。

执行前事务同时检查两级限额并写入预留与 attempt。模型请求的输入上界按支持适配器的完整序列化负载（包括工具、上下文、协议余量）保守估计，输出用显式 maxTokens；费用按可信、覆盖缓存与推理计费项的上界费率预留。初始 Provider 仅开启经过契约测试的 HTTP 路径；无法保证消耗上界时拒绝硬费用预算，而不是给出假保证。

usage 完整时按实际 token／可信计费信息结算，并保留估计／Provider 报告／未知来源；不能把 SDK 的零价格占位视为真实零账单。usage 缺失、请求结果未知时保留保守预留，费用为 unknown 并同时显示 reserved upper bound。价目和上界不足时，允许用户明确不启用费用硬上限，但报告必须展示该限制。费用硬限只保证配置与已验证请求契约下的保守上界，不承诺服务商错误计费可控。

并发 semaphore 分别限制活跃角色、模型请求和 worker；预算预留不能在等待队列中重复消耗。取消树沿 run→branch→task→attempt 传播；活跃时间跨恢复累加，暂停期间不消耗 active time，但配置的绝对 deadline 仍有效。

运行状态选择 `created → running → awaiting_input|pausing|completed|failed`，`pausing → paused`，`paused|awaiting_input → running`；从非终态可进入 `cancelling → cancelled`。completed 的数学结果可为 established、refuted、partial、unresolved，不能用同一枚举表达工程成功和数学成功。已 completed／cancelled 默认只读，不允许 resume 偷偷扩展任务；新探索新建派生运行。

恢复规则：

1. 获取写锁，校验 schema、运行身份、配置与工具版本、数据库／事件／产物完整性；对不兼容版本要求显式迁移或新运行。
2. 重建领域 DAG、证据当前性、计费账本和未结 attempt。已完成且输入版本有效的任务直接复用。
3. 已持久化纯计算按问题／分支版本、参数、工具与资源策略摘要、seed 命中复用；命中只增加 cache-hit 事件，不再次登记实际执行和费用。
4. intent 已写但结果未知的纯工具允许新的有界尝试；replay=never 的外部副作用要求人工确认。模型结果未知保留原预留，新请求是新 attempt，不保证恰好一次。
5. 从原问题、当前有效证据和公开任务状态创建新 Pi Agent，不尝试恢复中途网络流、私有 thinking 或 Provider 缓存；必要时通过显式用户消息继续任务，不对 assistant 尾部误用 `continue()`。
6. 已完成领域提交工具通过稳定 action ID 和输入摘要实现幂等；角色修复请求不重复接受旧候选或重复写计划。写入后的任何新预算额度都需用户显式配置变更记录，不在 resume 自动重置。

### D9. API、CLI 与报告共享同一用例层

公共 TypeScript API 提供 `solve`、`research`、`resume`、`inspect`、`evaluate`，返回可等待的运行 handle 或只读快照，handle 提供事件订阅、`pause`、`cancel`；澄清通过 resume 的结构化 answers 提交。CLI 只调用 API 用例，不建立第二调度入口。

拟定命令契约：

```text
math-machine solve --problem-file <file> --config <json> [--unattended] [--json]
math-machine research --problem-file <file> --config <json> [--unattended] [--json]
math-machine resume <run-id> [--answers <json-file>] [--json]
math-machine inspect <run-id> [--json] [--control pause|cancel]
math-machine evaluate --suite <suite> --config <json> [--compare-baseline] [--live] [--json]
```

普通 inspect 严格只读；带 `--control` 是显式发出控制请求，不隐式恢复。控制存入与状态真源分离的有界信号通道，由活动写者持久化执行结果；不存在活动写者时 pause/cancel 通过获取同一写锁后应用，不产生双写者。SIGINT 请求可恢复暂停，清理超时后仍通过已有事务恢复。

配置采用版本化 JSON 和导出的 JSON Schema，包括 Provider／模型 ID、密钥环境变量名、运行目录、角色／工具权限、分支与总预算、并发、重试和脱敏策略。新配置不兼容旧 TOML，错误必须清晰指出迁移到新示例，不静默解释旧字段。

退出码约定：0 表示所选工程操作成功，不保证数学命题被证明；2 表示输入／配置错误；3 表示需要澄清或已暂停；4 表示预算终止；5 表示执行故障；130 表示显式取消。JSON 始终带 lifecycle、mathematicalOutcome、terminationReason，自动化不得只看退出码判断证明成立。

每次运行导出原问题及版本、条件分支、当前结论、验证矩阵、证据／依赖、缺口、后续方向、复现命令、版本／配置摘要／seed、实际与未知资源；错误及预算终止同样有报告。结果中用 claim revision／evidence ID 跳转到 manifest 对应产物。导出失败记录诊断，可从数据库安全重建，旧 stateVersion 不冒充新结果。

### D10. 评估使用独立 oracle 和诚实的来源分层

测试从新领域契约出发重建，不把旧测试复制后换名字。新运行使用独立输出目录与 manifest，不能混用既有 `examples/`、`artifacts/`、`runs/` 的成绩。

| 层级 | 真实组件 | 替身或限制 |
| --- | --- | --- |
| 离线单元 | schema、DAG、状态机、证据、事务预算 | 不验证模型推理质量 |
| Mock／故障注入 | 真实 Pi Agent、控制层、指定真实工具 | fauxProvider 或 loopback Provider 代表脚本化响应，不代表真实服务 |
| 真实工具集成 | 实际 SymPy worker、进程限制、锁与恢复、CLI | 模型仍可以是 faux，需分别标注 |
| 可选 live E2E | Pi、真实配置的 Provider／模型、真实数学工具、报告链 | 需显式 opt-in、模型、凭据和资源额度；缺失则 blocked/skipped |

固定首批数学 fixture 覆盖：一个解／全部解、实复域差别、有理式排除点、参数退化、存在与唯一性区别、代数恒等式、有限穷举、有限构造、有效反例、无法建立的一般命题。操作故障 fixture 独立覆盖歧义交互／无人值守、冲突、伪造证据、缺口、并发抢额、真实超时、Provider 故障、取消、崩溃位置矩阵和损坏存储。具体期望由人工给定可检查证书和独立确定性 oracle 决定，不能用 Harness 自己的“成功”标签当 oracle。

数学指标同时报告：总体正确解决率（正确完成原目标／全部数学题）、已接受答案正确率（正确接受／可判定的已接受答案）、错误接受率（错误接受／已知错误候选）、反例发现率（有效反例／存在已知反例的任务）、未解决率、耗时／模型调用／工具调用／token／费用。空分母为 null；未决人工 oracle 数量、排除理由和测试集哈希必须列出。工程验收通过率单独展示。

单 Agent 基线仍使用一个真实 Pi Solver 和相同工具及确定性验证门禁，不模拟四角色，不读取多 Agent 候选。匹配题目、Provider／模型、seed、工具权限和全局预算上限，成本包含多 Agent 的规划／审查开销；同上限不等于同实际消耗，成对报告实际差额，不据小样本或离线规则宣称优势。

## Risks / Trade-offs

- [真实模型凭据当前缺失] → 实现 Provider 和可选 live 入口，完成离线／真实工具部分；live 的认证、质量、延迟和账单保持待验证，不能借 mock 通过替代。
- [数学检查范围有限] → 明确有限／代数证书支持域，研究模式保留猜想与缺口；一般文字证明不自动宣告成立。
- [Pi SDK 接口持续变化] → 锁定已核实 1.7.0，建立原生循环、hooks、取消和错误的契约测试；升级独立进行，不以在线 main 文档替代版本测试。
- [预算并发与未知费用] → 原子双层预留、零隐形重试、保守上界和未知值；不支持的计费模式拒绝硬预算保证。
- [进程限制不是敌意代码沙箱] → 不开放任意代码，使用固定 AST 操作、空秘密环境与 Linux 强制资源限制；不把 Node heap 或 PATH 可见性当硬隔离。
- [跨文件产物导出存在崩溃窗口] → 数据库单真源、先持久产物再提交引用、带 stateVersion 的可重建导出及故障注入。
- [独立上下文不等于统计独立] → 记录角色模型身份和共享来源，不把四次同模型同意当数学证据或独立概率保证。
- [整体重构易留下半成品与旧入口] → 先交付可运行垂直切片，再逐步扩展；最终进行新环境安装、完整 CLI、清理清单和样例产物验收，不以空目录或全部 task 勾选作为交付。

## Migration Plan

本节仅在用户显式启动 apply 后执行；本次不删除或覆盖任何旧实现。

1. 记录实现开始时文件状态，保护未知用户改动和历史数据；以本设计模块边界新建 TypeScript 用例层、数学 worker 与测试。必要时旧入口暂时并存但清晰标记，不从旧架构派生。
2. 先跑通最小“真实 Pi + 脚本化角色 + 实际精确计算 + 独立复核 + 持久报告”的垂直闭环，再加入四角色反馈、研究、预算与恢复，不先制造整个空脚手架。
3. 切换 `package.json` 的 bin／exports／scripts 和新 JSON 配置；在隔离临时目录执行安装、solve、research、resume、inspect、evaluate 验收。使用新数据版本，不读取旧运行恢复。
4. 新入口测试通过后按清单退役：`src/math_harness/` 的旧业务代码、`pi-runtime/` sidecar 源码及构建配置、旧 Python CLI entry points、旧 TOML 示例、依赖旧 API 的测试、误导性旧文档。新的 worker 使用独立依赖清单后，退役仅服务旧应用的 `pyproject.toml`，不顺手删除其他新用途配置。
5. 最终交付不保留旧实现：逐项核实并移除旧应用专属环境、缓存、样例、运行记录、构建产物和回滚归档；迁移期间的保护清单不再作为永久保留旧版的理由。过期发布版本的构建和验收产物删除后，以当前发布身份重新构建验证。不得借清理整树删除当前实现、凭据或未知用户文件；OpenSpec、`.opencode/` 与当前数学 worker 环境不在清理范围。
6. 更新安装、权限边界、真实 Provider、API、CLI、测试、评估与恢复文档；至少提交一组新离线角色＋真实数学计算的完整产物，live 证据仅在实际执行成功后添加。
7. 回滚通过恢复实现前明确保存的代码版本或补丁以及依赖锁完成，不恢复／覆盖用户运行数据；新旧运行目录分离，禁止把新 SQLite 格式交给旧入口。没有可靠版本备份时先建立备份，不使用破坏性 git reset 处理用户变更。

## Open Questions

没有影响本提案行为、方案或任务拆分的待决问题。部署时可在不改变规格的情况下选择账户可用的具体 OpenAI 模型、可信费用费率和资源额度；若无法提供，则真实模型验收保持明确阻塞。新增 Provider、任意代码沙箱或证明助理将以单独变更扩展，而不在实现阶段偷偷扩大 MVP。
