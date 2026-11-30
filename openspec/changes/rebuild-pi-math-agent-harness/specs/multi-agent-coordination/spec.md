# Spec Delta

## Purpose

建立实际运行的多角色协作，而不是让单次回答按标题模拟不同身份。通过结构化任务依赖、条件化候选和独立审查反馈，实现按需并发、冲突处理与有限重规划，保证规划权、执行权和结论接受权之间存在明确边界。

## ADDED Requirements

### Requirement: Four roles have distinct responsibilities
系统 SHALL 提供 Orchestrator／Planner、Solver、Skeptic、Verifier 四类真实执行角色，分别负责路线决策、推导、反例与隐藏假设搜索、对照原问题的独立审查；一次回答模拟多个角色 MUST NOT 计作多 Agent 执行。

#### Scenario: A candidate passes through independent review
- **WHEN** 一次标准求解闭环产生候选
- **THEN** 审计记录至少能区分 Planner、Solver、Skeptic 和 Verifier 的任务身份及独立执行，其中角色共享底层模型不影响身份隔离要求

### Requirement: Structured task dependencies govern dispatch
系统 SHALL 保存任务目标、角色、分支、前置依赖、可用证据、预算、输入版本和预期输出，只调度前置条件有效的任务；计划更新 MUST 校验无循环和权限边界。

#### Scenario: A plan introduces a cyclic dependency
- **WHEN** Planner 返回 A 依赖 B 且 B 又依赖 A 的计划
- **THEN** 系统拒绝该计划版本并报告循环，不启动相关任务或以重试绕过校验

### Requirement: Parallel exploration is bounded and provenance-aware
系统 SHALL 在并发和预算允许时并行执行独立路线，按需共享通过校验的结论引用；不兼容假设分支的结论 MUST NOT 被无条件合并。

#### Scenario: Two routes use incompatible assumptions
- **WHEN** 一个分支假定参数非零，另一个分支处理参数为零
- **THEN** 两分支保持独立条件，汇总覆盖其并集时明确分段结论，不把任一分支结论推广到全部参数

### Requirement: Reviews produce actionable structured feedback
系统 SHALL 让 Skeptic 与 Verifier 输出针对候选的反例、条件遗漏、证明义务、覆盖缺口和修复建议，并保留审查对象版本；批准意见不能代替证据检查。

#### Scenario: A skeptic finds a concrete counterexample
- **WHEN** Skeptic 提交满足原始假设的反例
- **THEN** 系统重新执行反例检查，确认后阻止冲突候选被接受，并向 Planner 返回具体失败义务和证据引用

### Requirement: Conflicts trigger checking rather than voting
系统 SHALL 按原问题、适用条件和证据检查处理冲突结论，记录冲突及未决状态；多数模型意见 MUST NOT 自动压过有效反例或补足缺失证明。

#### Scenario: All roles agree on an unsupported proof
- **WHEN** 多个角色一致声称证明成功但缺失关键量词或完整性证据
- **THEN** 结论仍保持未建立，报告遗漏项；如有预算则创建修复任务，否则以未解决结束

### Requirement: Replanning is explicit and finite
系统 SHALL 记录修复、换路、剪枝、接受与终止的理由和计划版本，并受轮次、分支、停滞及总预算限制；候选内容不变的重复协作 MUST 可被识别和停止。

#### Scenario: A route repeats without new evidence
- **WHEN** 同一路线连续达到配置的无新增证据阈值
- **THEN** 系统记录停滞、剪枝或请求新路线，不无限重复相同工具操作和审查
