# Proposal

## Why

Math Machine 需要面向数学求解与研究的、可运行且可审计的多 Agent MVP，而不是继续修补首次尝试的遗留实现。以已经核实的 Pi Agent 原生模型／工具循环为执行核心重新建立领域契约、协作、验证与运行管理，能够清晰地区分数学结论、计算证据和工程执行成功。

## What Changes

- **BREAKING**：整体替换现有 Python 主程序、Node sidecar 协议、旧配置、API／CLI 契约和旧测试组织；不兼容旧运行格式，不以遗留架构或测试结果作为新实现依据。确认属于旧实现的产物一并移除，当前实现的数据与未知用户文件不受影响。
- 所有 Planner、Solver、Skeptic、Verifier 的模型交互及工具续跑由真实 Pi `Agent` 实例驱动；只新增数学领域协作与运行控制，不另建模型／工具循环。
- 建立求解与研究两种闭环，结构化表达定义域、量词、假设、目标、验证标准与歧义；交互式澄清，无人值守时建立有界显式假设分支。
- 通过独立角色上下文、任务依赖图、候选提交、反例搜索和审查反馈，实现并行探索、修复、换路及有依据的终止。
- 建立结论与证据依赖图，分离执行状态、数学结果和验证等级；审查范围、证明缺口和依赖失效可追踪，不将共识、数值样例或工具成功当作证明。
- 接通 Pi 内置真实模型 Provider 与实际数学工具，提供受限执行权限、资源与费用预算、并发控制、有界重试、暂停／取消、持久化和断点恢复。
- 提供可编程 API 和 `solve`、`research`、`resume`、`inspect`、`evaluate` CLI；输出机器结果、报告、事件日志、检查点及工具产物。
- 用分层测试、真实计算集成、可选真实模型验收和同预算单 Agent 对照交付完整 MVP；如环境阻塞真实模型验证，交付配置和可运行入口并明确标记阻塞，不虚构结果。

## Capabilities

### New Capabilities

- `pi-agent-runtime`：Pi 原生 Agent 生命周期、Provider 接入、工具循环与独立会话边界。
- `mathematical-workflows`：数学问题语义、歧义处理、求解目标与研究分支闭环。
- `multi-agent-coordination`：四类角色的结构化任务调度、候选交接、独立审查和修复反馈。
- `evidence-verification`：条件化结论、证据来源、验证覆盖、形式化标记与依赖失效传播。
- `controlled-math-tools`：真实精确数学计算、可扩展工具注册、执行权限和可复现调用记录。
- `durable-run-control`：状态机、全局／分支预算、并发约束、重试、中断与幂等恢复。
- `run-interfaces`：编程接口、五类 CLI 操作和一致、可审计的运行产物。
- `harness-evaluation`：分层验收、数学质量指标、同预算基线及可复现交付证据。

### Modified Capabilities

无。已查询当前 `openspec/specs/`，尚无已建立的能力规格；本提案不把遗留文档直接转为规范。

## Impact

- 实现阶段拟重建根目录 `package.json`、锁文件及 `src/`，采用直接嵌入 Pi SDK 的 TypeScript 单宿主；Python 仅作为 SymPy 固定操作 worker 的运行依赖，不继承旧双宿主组织。
- 替换目标包括 `src/math_harness/`、`pi-runtime/`、`pyproject.toml` 的旧入口、`tests/`、`configs/`、`docs/` 及 `examples/` 中失效的使用说明。按最终交付要求，同时移除确认属于旧实现的环境、缓存、样例、运行记录和回滚归档，以及过期发布版本的构建与验收产物；保留当前实现的数据、凭据、OpenSpec、`.opencode/` 和未知用户文件。
- 使用已安装并核实接口的 `@earendil-works/pi-agent-core`、`pi-ai`、`pi-schema` 1.7.0 作为初始锁定基线；引入本地事务存储与版本化领域 schema，不在提案阶段升级依赖。
- 真实模型初始接入选择 Pi 内置 OpenAI Provider，模型 ID 由配置明确指定；其他 Provider、文献检索和证明助理保留扩展接口但不宣称已接通。
- 本变更阶段只新增本目录内的规划产物。新产品实现、代码清理、测试和运行样例生成均须在用户显式启动 apply 后进行；真实模型效果、费用优势及形式化证明均不属于本次已验证事实。
