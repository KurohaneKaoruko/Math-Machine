# 求解与研究支持矩阵

输入是版本化 JSON 数学语义，不用自然语言正则替代数学解释。`original` 原文及摘要不可覆盖；解释／澄清追加版本，量词域必须与变量域一致。调用 `solve` 或 `research` 使用相同运行管理与验证门禁。

| 目标 | 自动建立的必要范围 | 超出范围的结果 |
| --- | --- | --- |
| one／exists | 原式、原域中的实际合法见证 | 未找到不等于不存在 |
| all | 精确完整根集与原式排除点；零多项式显式 all_except | 只验若干根不算完整 |
| unique | 合法见证且完整根集恰有一根 | 单见证只支持存在性 |
| prove | 支持的代数恒等式，或原声明有限域的精确穷举 | 一般证明保留公开草稿与缺口 |
| disprove | 实际复核的原域、原前提内反例 | 超域、未定义样本或搜索失败不反证 |
| construct | 显式有限搜索或可核查原式见证 | 不编造构造证书 |
| explore | 计算实验、等价改写提议、边界、辅助猜想、开放问题和下一步 | 不提升为无限域证明 |

自由文字假设没有自动检查器时阻止完整接受；可执行前提用 `premises` 中白名单谓词表达。有限域使用 `variables.x={kind:"finite",values:["-1","0","1"]}` 的精确整数字符串；`searchRange` 只是搜索／实验范围，不改变原无限域。参数用 `parameters` 声明；自动枚举零／非零条件并显示覆盖。当前参数证书仅支持有理系数线性、常量根的参数族；更复杂退化保持能力缺口。

## 交互与无人值守

`variables.x={kind:"unspecified"}` 会进入 `awaiting_input`，零次模型／工具调用。API `resume({directory,driverFactory,answers:{domains:{x:{kind:"complex"}}}})` 追加澄清版本后执行。未解决的实质歧义不能跳过。

`solve({...options,unattended:true,maxBranches:2})` 为未知域默认建立实数与复数两种**条件性解释**，而不是无声选择实域。`maxBranches:1` 时另一解释保留为未覆盖，整体不宣称无条件完成；可用 `domainChoices` 明确提供其它有界解释选项。不能枚举的自由文字歧义明确未覆盖。

## 可执行 fixture

```sh
npm run build
node --test dist/tests/integration/clarification.test.js dist/tests/integration/branches.test.js dist/tests/integration/routes.test.js dist/tests/integration/research.test.js dist/tests/integration/prose.test.js
```

这些测试运行真实 Pi 与新数学 worker，模型响应是标注的 Mock。分别验证 x²+1 的澄清／实复域、参数 a*x=0、有限穷举／构造、n²+n+41 的实验与反例、一般证明缺口。研究报告按 established、observation、conjecture、open_question、candidate 分区，并记录公开推导、失败路线和下一步。空的 established 分区是正常且诚实的结果。
