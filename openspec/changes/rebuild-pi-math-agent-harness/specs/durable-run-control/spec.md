# Spec Delta

## Purpose

使单机多 Agent 运行在可预测的资源上限内推进，面对取消、模型故障、计算超时和进程中断仍能留下可靠状态。通过持久化边界、原子预算预留及恢复规则，避免重复执行已完成任务、隐形超支和把部分完成误报为全局成功。

## ADDED Requirements

### Requirement: Run and task lifecycles are durable and distinct
系统 SHALL 分别持久化运行、分支、任务和调用状态，区分等待澄清、执行、暂停、取消、完成和失败；任务完成或进程退出成功 MUST NOT 自动表示数学目标已解决。

#### Scenario: A run finishes without resolving its theorem
- **WHEN** 所有允许路线均终止但仍有证明缺口
- **THEN** 运行记录执行已结束、数学目标未解决及终止原因，并保留可复查的部分结果

### Requirement: Global and branch budgets are reserved atomically
系统 SHALL 在实际执行前原子预留全局和分支的轮次、模型调用、工具调用、时间及费用额度，防止并发任务分别越过同一剩余额度；失败与重试的真实尝试 MUST 计入预算。

#### Scenario: Two branches compete for the last tool call
- **WHEN** 两个分支同时请求全局剩余唯一工具额度
- **THEN** 只有一个请求获准执行，另一个记录预算阻塞，合计实际执行次数不超过上限

#### Scenario: Model cost cannot be bounded
- **WHEN** 配置了硬费用上限却缺少可信价格或单次请求消耗上界
- **THEN** 系统在发起模型请求前报告无法保证费用预算；已有请求的未知 usage 保留预留并标记未知，不按零费用结算

### Requirement: Concurrency and retries are bounded
系统 SHALL 限制活跃角色、模型请求和数学 worker 的并发，按明确错误类别进行有限重试和退避；配置错误、权限拒绝及数学否定结果 MUST NOT 当作瞬态故障无限重试。

#### Scenario: A provider repeatedly returns a transient failure
- **WHEN** Provider 持续发生可重试错误
- **THEN** 每个尝试单独计费／计数，达到次数、时间或费用上限后结束该路线并记录原因

### Requirement: Pause and cancellation have explicit control semantics
系统 SHALL 提供暂停和取消控制，向正在执行的 Agent、请求和 worker 传递信号，并在有限清理期限内保存状态；暂停可恢复，取消为终态，等待或清理不能偷偷启动新工作。

#### Scenario: A pause interrupts active work
- **WHEN** 运行收到暂停命令或可处理的用户中断
- **THEN** 系统阻止新调度，清理活动操作并持久化暂停状态，之后恢复使用已有消耗及已完成结果

### Requirement: Recovery respects durable completion boundaries
系统 SHALL 在恢复时加独占写锁，校验数据版本与内容完整性，复用有效已完成任务和结果，只重排未完成工作；外部调用结果不确定时 MUST 保留消耗和不确定性，不承诺网络调用恰好执行一次。

#### Scenario: A process dies after a tool result is committed
- **WHEN** 工具结果已持久化而任务完成记录尚未写入时进程终止
- **THEN** 恢复后通过该结果完成对账，不重复启动相同纯计算，也不重复扣算已结算费用

#### Scenario: A process dies with an unresolved model request
- **WHEN** 模型调用意图已持久化但没有持久响应时进程终止
- **THEN** 原调用记录保持结果未知及资源预留；新的有限重试作为新尝试记录，不伪造原请求结果

### Requirement: Integrity and incompatible versions fail closed
系统 SHALL 检测损坏检查点、冲突写入、缺失产物和不兼容 schema／工具版本，并给出可操作诊断；不得静默读取遗留格式并宣称支持恢复。

#### Scenario: Two processes attempt to resume one run
- **WHEN** 第二个写进程请求恢复正在由其他进程持锁的运行
- **THEN** 第二个请求报告锁冲突且不修改任何状态；只读检查仍可读取一致的已提交快照
