# Spec Delta

## Purpose

提供真实执行且可复现的数学计算能力，同时控制模型能够请求的操作和资源。通过可扩展工具能力描述、受限输入、执行审计与安全默认值，使计算结果能作为有来源的证据使用，而不是让模型文本或历史样例冒充实际工具产物。

## ADDED Requirements

### Requirement: At least one real mathematical execution backend is available
系统 SHALL 接通实际数学计算或代码执行后端，支持精确方程／符号检查以及有限搜索或构造中的至少一种；每项能力 MUST 明确支持域、精确性和能力边界，不能用预录答案替代执行。

#### Scenario: A polynomial equation is computed exactly
- **WHEN** 工具收到有理系数一元多项式及明确实数域
- **THEN** 实际后端返回精确根、原始输入关联及可复核信息；不支持的表达式返回能力错误而非猜测解集

### Requirement: Tool extensions advertise truthful capabilities
系统 SHALL 支持注册数学、符号计算、文献检索及证明助理扩展，声明输入输出、权限、版本、验证范围和恢复策略；未配置或不可用的扩展 MUST 返回明确不可用，不能假装执行成功。

#### Scenario: A run requests an unavailable literature tool
- **WHEN** 角色请求未启用的文献检索或证明助理
- **THEN** 请求被拒绝或返回结构化不可用信息，并在报告中保留限制，不生成伪造引用或形式化证据

### Requirement: Execution permissions are least privilege
系统 SHALL 由可信配置决定工具允许列表、文件范围和网络权限，校验所有模型输入；默认数学执行 MUST 不接受任意 shell、导入、文件访问或网络操作，也不把超时当作安全沙箱。

#### Scenario: An agent submits executable syntax instead of mathematics
- **WHEN** 输入包含属性访问、导入、路径遍历或试图读取凭据的表达式
- **THEN** 请求在执行前被拒绝，审计中仅保留脱敏错误，不运行任意解释器代码

### Requirement: Each execution is resource bounded and cancellable
系统 SHALL 对实际 worker 应用配置的墙钟超时、CPU、内存、进程和输出限制，并在超时或取消时清理子进程；无法施加所请求的强制限制时 MUST 拒绝执行或要求明确选择较弱配置。

#### Scenario: A calculation exceeds its wall time
- **WHEN** 实际计算 worker 超过配置期限
- **THEN** 终止相关进程并记录超时、已用资源和有限输出，不将残留输出标为完整计算结果

### Requirement: Tool evidence records actual inputs outputs and environment
系统 SHALL 记录工具调用的实际参数、标准输出／错误、退出状态、版本、耗时、随机种子、资源配置、产物路径及内容摘要；截断和失败 MUST 明示，敏感值 MUST 在持久化和展示前脱敏。

#### Scenario: An execution fails with a sensitive error
- **WHEN** 后端错误包含已配置秘密值且输出超过限制
- **THEN** 日志、事件、报告和产物清单均不泄露秘密，记录错误类型与截断标记，并且不接受该产物为成功证据

### Requirement: Reuse requires matching immutable execution inputs
系统 SHALL 只复用输入、问题／分支条件、工具版本、权限配置与随机种子匹配且完整持久化的已完成调用；未知结果的有副作用操作 MUST NOT 自动重放。

#### Scenario: Resume encounters a completed pure calculation
- **WHEN** 恢复后的任务再次请求同一有效输入与工具版本的纯计算
- **THEN** 返回原持久结果引用并标记复用，不启动第二次 worker；版本或条件变更则不复用
