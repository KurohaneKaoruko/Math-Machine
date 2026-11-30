# Spec Delta

## Purpose

为求解与研究提供明确的数学语义和可迭代路线，防止在定义域、量词、目标或隐含条件未确定时生成貌似确定的答案。使不同解释、计算实验和证明尝试都保留适用范围，并以可检查标准而非角色共识决定是否完成。

## ADDED Requirements

### Requirement: Problem semantics are explicit and immutable by default
系统 SHALL 保存原始问题及其结构化解释，包含变量、定义域、量词、假设、退化情形、目标和验证标准；解释修订 MUST 产生新版本，并使受影响的计划与验证失效。

#### Scenario: The input distinguishes one solution from all solutions
- **WHEN** 用户分别要求一个解、全部解、存在性或唯一性
- **THEN** 结构化目标分别保存，验证只按对应覆盖要求判定，单个见证不自动满足全部解或唯一性目标

### Requirement: Material ambiguity is clarified or branched
系统 SHALL 在影响结果的歧义未解决时发出澄清请求；无人值守运行 MUST 建立带显式假设的有界解释分支，不能静默选取定义域或把条件性答案汇总为无条件答案。

#### Scenario: Interactive domain ambiguity requires an answer
- **WHEN** 用户要求求解 x²+1=0 但没有说明实数域还是复数域，且未配置允许的解释
- **THEN** 运行进入等待澄清状态，不假定无解或复数解；回答澄清后保留问题版本与来源再继续

#### Scenario: Unattended ambiguity creates conditional branches
- **WHEN** 相同问题以无人值守模式运行且分支预算允许两个解释
- **THEN** 分别建立实数域和复数域假设分支，报告各自结论；超过解释上限的部分明确记为未覆盖

### Requirement: Solve mode supports bounded mathematical routes
系统 SHALL 为方程、符号等价、证明、反例、有限穷举与构造提供可调度路线，并按实际工具和证明能力限制结论；不支持的目标 MUST 返回明确缺口而非虚假通用求解成功。

#### Scenario: An exact equation needs complete roots and exclusions
- **WHEN** 目标是在实数域求 (x²−1)/(x−1)=0 的全部解
- **THEN** 报告包含 x=−1、排除 x=1 的原始定义域条件及解集完整性检查，不仅检查代回已约简式

#### Scenario: General proof exceeds implemented checks
- **WHEN** Solver 给出尚无可执行证书覆盖的一般性证明草稿
- **THEN** 系统保留草稿、人工／模型审查范围和未完成义务，不将它标为已机器建立或形式化验证

### Requirement: Research mode preserves epistemic categories
系统 SHALL 在研究模式下组织等价改写、边界探索、辅助猜想、计算实验和后续方向，并分别输出已建立结果、实验观察、猜想、开放问题和失败路线。

#### Scenario: Experiments suggest but do not prove a conjecture
- **WHEN** 某个无限域命题通过有限样本实验但没有一般性证明
- **THEN** 报告将其列为实验观察或猜想，标注样本范围、未覆盖域和下一步验证，不宣称原命题成立

### Requirement: Routes iterate and terminate with an explanation
系统 SHALL 支持解析、目标确认、规划、并行探索、候选提交、审查、修复或换路的闭环；成功、反证、停滞、能力边界和预算不足都 MUST 产生可追踪终止原因。

#### Scenario: Review identifies a repairable missing case
- **WHEN** 审查发现遗漏零参数退化情形且仍有预算
- **THEN** 新建明确依赖原候选的修复任务并重新审查；若预算耗尽则输出该缺口及部分结果而非继续无界迭代
