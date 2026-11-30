# Spec Delta

## Purpose

让所有数学结论以原问题、条件、来源、依赖和可检查证据为基础，而不是由模型自报可信度决定。对计算成功、有限范围验证、独立审查和形式化检查作出可审计区分，并在上游结论或解释失效后阻止过期结果继续被使用。

## ADDED Requirements

### Requirement: Claims retain conditions provenance and dependencies
系统 SHALL 为每个结论保存内容、类型、适用条件、原问题版本、作者任务、证据引用、依赖结论及修订历史；引用 MUST 解析到本次运行中允许访问且内容完整的真实记录。

#### Scenario: A candidate cites a nonexistent calculation
- **WHEN** 候选引用不存在或摘要哈希不匹配的工具产物
- **THEN** 系统拒绝该证据关联并记录验证缺口，不根据文本描述补造调用记录

### Requirement: Execution outcome and verification are independent
系统 SHALL 分别记录工程执行状态、任务数学结果、结论性质、审查状态与验证等级；模型审查、实验观察、精确有限检查及形式化验证 MUST 使用不同标记及覆盖范围。

#### Scenario: A tool succeeds but the problem remains unresolved
- **WHEN** 数学工具正常退出并返回若干数值样本
- **THEN** 执行可标为成功，但一般性数学结论仍为观察／未建立，且不据此将整个运行标记为已解决

### Requirement: Acceptance checks the original goal and full coverage
系统 SHALL 针对不可变原问题检查答案有效性、条件、全部解完整性、存在性／唯一性要求和证明义务覆盖；辅助引理与局部检查 MUST NOT 自动完成原始目标。

#### Scenario: A witness does not establish uniqueness
- **WHEN** 唯一性任务只提交一个合法见证而没有排除其他见证的证据
- **THEN** 系统只记录存在性已得到支持，唯一性义务仍未完成

#### Scenario: A finite exhaustive check has a bounded domain
- **WHEN** 工具穷举了问题声明的有限域并逐项完成精确检查
- **THEN** 结论只在该有限域内获得完整检查标记，不推广为无限域命题的证明

### Requirement: Formal verification requires an executed proof checker
系统 MUST 只有在实际证明助理／内核对匹配原命题与假设的产物执行成功，并保存版本、输入、结果和范围时，才能标记形式化验证；未安装扩展时 MUST 明确为不可用。

#### Scenario: A model claims Lean would accept a proof
- **WHEN** 仅有模型生成的 Lean 文本或声称成功，没有实际检查记录
- **THEN** 该结论不带形式化验证标记，报告未执行的检查义务与工具不可用原因

### Requirement: Invalid dependencies propagate and trigger rechecking
系统 SHALL 在问题解释、假设、证据或上游结论被撤回／修订时，传递失效状态到全部依赖结论及接受决定，并调度受影响部分重新验证；无依赖的有效结论保持不变。

#### Scenario: A shared lemma is refuted
- **WHEN** 已共享引理被有效反例推翻
- **THEN** 所有传递依赖该引理的结论从当前有效集合移除并标记待重验，历史接受记录仍保留以供审计

### Requirement: Counterexamples are checked against original assumptions
系统 SHALL 对反例重新检查原始定义域、前提和命题否定，区分有效反证、超域样本、数值误差和未找到反例；未找到反例 MUST NOT 作为一般性证明。

#### Scenario: A proposed counterexample violates the domain
- **WHEN** Skeptic 为正整数命题提交零或负数样本
- **THEN** 系统拒绝其作为有效反例并记录拒绝理由，不撤回已经在原定义域内成立的检查结果
