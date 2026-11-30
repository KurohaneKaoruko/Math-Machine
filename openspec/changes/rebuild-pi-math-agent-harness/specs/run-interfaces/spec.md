# Spec Delta

## Purpose

向调用者提供一致的可编程接口、命令行行为和可审计运行产物，既能启动求解与研究，也能恢复、检查和评估运行。报告必须让使用者分清原始目标、条件性结果、验证范围、资源消耗和未完成事项，而不依赖阅读内部日志猜测状态。

## ADDED Requirements

### Requirement: API and CLI expose equivalent core operations
系统 SHALL 提供可编程 API 及 `solve`、`research`、`resume`、`inspect`、`evaluate` CLI，支持结构化配置、运行 ID、机器可读输出和非零错误退出；API 还 MUST 暴露暂停／取消控制与澄清输入。

#### Scenario: A caller inspects an existing run
- **WHEN** 用户通过 API 或 `inspect <run-id>` 查看已有运行
- **THEN** 两者读取同一版本化状态与结论，不调用模型、重新执行工具或隐式恢复运行

### Requirement: Interactive and unattended input are explicit
系统 SHALL 允许交互式澄清、无人值守策略与结构化澄清回答；CLI MUST 让这些选择可脚本化，并能请求暂停或取消，不只依赖交互终端。

#### Scenario: A paused ambiguity receives a scripted answer
- **WHEN** 用户对等待澄清的运行使用 `resume` 提交明确的定义域回答
- **THEN** 系统校验并保存回答来源和问题新版本，再恢复关联任务，不跳过原问题的验证要求

### Requirement: Every run produces a coherent artifact set
系统 SHALL 为每次已创建运行输出机器可读结果、人类可读报告、事件日志、恢复所需状态以及工具产物清单；失败、预算耗尽和取消运行也 MUST 输出可用的部分报告。

#### Scenario: A run exhausts its budget
- **WHEN** 求解在审查完成前耗尽额度
- **THEN** 产物包括原问题、条件、部分候选、已做检查、证明缺口、终止原因和剩余工作，并明确数学目标未解决

### Requirement: Reports expose reproducibility and epistemic limits
系统 SHALL 在报告中包含原问题、显式假设、当前结论、验证范围、来源与依赖、证据、证明缺口、后续步骤、配置／版本／种子、复现命令和资源消耗；估计、实测、未知费用及 Mock 来源 MUST 可区分。

#### Scenario: A research report mixes several result types
- **WHEN** 运行产生一个精确有限结论、一个实验观察和一个开放猜想
- **THEN** 报告分区展示各自条件与验证范围，不用单一成功标签掩盖差异，也不把未知费用写成零

### Requirement: Artifact paths and exports are safe and consistent
系统 SHALL 将产物限定在配置的运行目录，校验相对路径与内容摘要，所有导出标识相同的已提交状态版本；敏感信息 MUST 不出现在结果、报告、事件或命令行参数回显中。

#### Scenario: Export is interrupted between database commit and report generation
- **WHEN** 新状态已提交但结果文件尚未导出时进程中断
- **THEN** 检查接口报告导出版本落后并可从已提交状态重建，不把旧报告展示为最新验证结果
