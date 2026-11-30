# Spec Delta

## Purpose

确保每一个数学角色都由真实 Pi Agent 完成模型交互与原生工具续跑，使上层只负责数学协作和运行管理。对外提供可追溯的执行身份、隔离的角色上下文和真实 Provider 接入，避免用规则、模拟响应或自研循环冒充模型能力。

## ADDED Requirements

### Requirement: Pi owns every agent interaction loop
系统 SHALL 让全部角色的模型请求、模型工具调用分派及工具结果后的自动续跑经过真实 Pi Agent，并在运行记录中标明 Pi、Provider、模型和角色实例身份；确定性数学检查无需伪装成 Agent。

#### Scenario: A solver requests a calculation and consumes its result
- **WHEN** Solver 请求数学工具并继续生成候选
- **THEN** 审计记录能关联真实 Pi 生命周期、模型请求、原生工具调用、执行结果与后续响应，而非宿主手写 JSON 动作循环

### Requirement: A real provider is configured explicitly
系统 SHALL 接通至少一个真实模型 Provider，显式配置模型与凭据来源，并区分真实模型、脚本化响应和不可用状态；缺少凭据或配置无效时 MUST 明确失败，不自动回退离线答案。

#### Scenario: A live run has no credential
- **WHEN** 用户请求真实模型运行但没有配置所选 Provider 的凭据
- **THEN** 运行在首个模型请求前报告配置阻塞，记录零次实际模型调用，且不输出伪造的模型求解成功

#### Scenario: A live provider completes a tool cycle
- **WHEN** 凭据和模型可用并执行可选真实模型验收
- **THEN** 记录至少一次真实模型响应及一次实际数学工具调用，并保留各自来源，不将本地模拟协议测试计为该验收

### Requirement: Role contexts are isolated
系统 SHALL 为各角色任务创建独立 Agent 上下文，只通过经校验的任务、候选、证据引用和审查反馈共享信息；Verifier MUST 重新获得不可变原问题及验证目标，不继承 Solver 私有对话。

#### Scenario: A verifier reviews a solver candidate
- **WHEN** Solver 提交带有私有探索历史的候选
- **THEN** Verifier 的输入包含原问题、候选条件、可检查推导与必要证据，而不包含 Solver 的完整私有 transcript 或其他分支未授权信息

### Requirement: Runtime errors and cancellation remain explicit
系统 SHALL 传播取消信号并区分错误、取消、截断和完整响应；不完整或错误响应 MUST NOT 被当作有效结构化候选，结束事件也不等价于数学任务成功。

#### Scenario: A provider stream is truncated
- **WHEN** Provider 输出在候选 JSON 完成之前断开或以长度限制结束
- **THEN** 该尝试记录失败／不完整并保留预算消耗，候选不进入可接受结果集

#### Scenario: A run is cancelled during a request
- **WHEN** 用户在模型请求执行中取消运行
- **THEN** 信号传递到 Pi 和 Provider，请求在配置期限内退出，记录取消而非正常完成

### Requirement: Agent outputs cross a validated boundary
系统 SHALL 对计划、候选和审查输出执行版本化结构校验及引用／权限检查；模型不能直接设置最终验证等级、修改不可变原问题或写入可信执行记录。

#### Scenario: A model fabricates a verified result
- **WHEN** Agent 提交不存在的证据 ID、其他分支结论或自称 formal 验证成功
- **THEN** 系统拒绝越权字段或无效引用，记录具体错误并在剩余预算内请求修复，不提升验证等级
