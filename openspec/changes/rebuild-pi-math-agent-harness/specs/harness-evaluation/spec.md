# Spec Delta

## Purpose

建立能够区分领域逻辑、真实工具行为和真实模型能力的验收证据，防止将 Mock 回归通过率当作数学推理成绩。提供可复现的评估与同预算对照，覆盖错误接受、反例发现、资源使用和中断恢复，同时如实暴露环境阻塞与未完成项。

## ADDED Requirements

### Requirement: Test tiers declare what they actually validate
系统 SHALL 提供离线测试、Mock／故障注入、真实数学工具集成及可选真实模型端到端测试，并在结果中声明各层使用的实际组件、替身组件及不能推断的性质。

#### Scenario: No live model credential is present
- **WHEN** 运行离线和真实工具验收但没有显式启用真实模型测试所需的凭据和模型 ID
- **THEN** 真实模型测试显示 skipped／blocked 及原因，不被统计为真实模型通过，其他可执行层仍独立给出结果

### Requirement: Acceptance covers mathematical and operational failures
系统 SHALL 覆盖正确解、错误命题与反例、定义域／边界、歧义、结论冲突、证明缺口、预算耗尽、工具超时、模型失败及中断恢复；数学否定结果与工程故障 MUST 有不同断言。

#### Scenario: Samples all pass but the universal claim is false
- **WHEN** 用 n=0…39 的实验检查“n²+n+41 总为素数”，随后加入 n=40
- **THEN** 前者只产生有限观察，后者保存经重新检查的反例；任何角色共识都不能使该无限域命题获接受

### Requirement: Evaluation metrics have explicit denominators
系统 SHALL 输出正确率、错误接受率、反例发现率、未解决比例和资源消耗，声明测试集版本、分母、排除项、验证 oracle 与未知值；验收场景通过率 MUST 与数学任务解决率分开。

#### Scenario: Unsupported tasks are part of the benchmark
- **WHEN** 固定数学测试集中含有超出当前工具能力的题目
- **THEN** 总体数学解决率保留这些题目的分母，并另外报告范围内指标，不能只从成功题目计算正确率

### Requirement: Single agent comparison uses a shared budget envelope
系统 SHALL 提供同一问题集、Provider／模型、工具权限、验证门禁和总预算下的单 Agent 对照，报告两种模式的实际消耗与差额；没有真实模型数据时 MUST 不宣称多 Agent 质量或成本优势。

#### Scenario: Compare a multi agent run with its baseline
- **WHEN** `evaluate` 请求单 Agent 对照
- **THEN** 两组使用独立运行与相同资源上限，基线不能读取多 Agent 答案，结果标明预算上限相同不代表实际消耗相等，并区分 Mock 与真实模型统计

### Requirement: Delivery is runnable and evidence-backed
系统 SHALL 交付新实现的安装、配置、API／CLI 使用、测试评估入口及至少一次实际离线加真实计算的完整运行样例和产物；旧实现成绩 MUST NOT 作为新实现验收证据。

#### Scenario: A clean checkout follows the documented quickstart
- **WHEN** 用户按锁定依赖和安装文档建立环境并执行离线演示
- **THEN** 可以运行新的五类命令、实际数学计算与恢复示例，获得可检查产物；尚未执行的真实模型步骤单独标记

### Requirement: Obsolete implementation and outputs are removed
系统 SHALL 在切换到新入口后移除已确认废弃的旧代码、配置、环境、缓存、示例、运行产物与迁移专用资料，最终项目不保留一套可恢复的旧实现。清理 SHALL 依据已核实的归属逐项执行；凭据、当前实现的数据、OpenSpec、`.opencode/` 和未确认归属的用户文件 MUST 不被误删。

#### Scenario: Cleanup removes retired implementation and stale outputs
- **WHEN** 新实现验收后执行遗留清理
- **THEN** 移除确认属于旧实现的代码、独占环境、缓存、示例、运行记录和回滚归档，删除过期版本的构建与验收产物；当前版本从干净构建重新验证，且不再依赖旧版快照或保留清单
