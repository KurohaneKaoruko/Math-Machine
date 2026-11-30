# Pi 运行与领域契约

应用直接导入 `@earendil-works/pi-agent-core` 1.7.0；`pi-ai` 和 `pi-schema` 同版本，身份来自安装包而非模型自报。`src/agents/runner.ts` 在多角色模式为每项任务创建独立 Agent；单角色对照仅在同一运行中复用一个 Solver Agent，不跨运行或加入其他角色。Pi 负责模型流、参数校验、原生工具分派和工具后的续跑；宿主负责领域任务、结构输出边界、请求治理和生命周期。

最小离线原生循环示例与断言：

```sh
npm ci
npm run build
node --test dist/tests/unit/pi-agent.test.js
```

该测试用官方 `fauxProvider` 的两个脚本响应驱动真实 Pi，一次调用内存工具，等待异步订阅完成，并验证并发角色历史隔离。它不是模型推理质量测试，也不是真实 OpenAI 服务验收。

`liveDriver` 显式注册 `pi-ai/providers/openai` 的 `openaiProvider()`，只接受 SDK 目录中的模型和指定的密钥环境变量。请求由 SDK 传输，固定 `maxRetries=0`；缺认证或未知模型立即报错，不回退 faux。适配器模拟传输测试仍属 Mock，不能证明账户、服务或计费可用。不要在命令行或 JSON 中填写秘密值。

截断、错误、取消、pending 等非完整停止原因不产生候选。结构化输出仅做有界修复；每次修复仍通过 Pi。取消调用 `abort()`，清理等待 `waitForIdle()`。领域工具和可信接受门禁在不同层，模型不能设置可信验证状态。

## 版本化记录

`src/domain/schemas.ts` 定义八种记录及互相独立的执行、数学结果、性质、审查、验证方法与当前性状态。`npm run build` 将 JSON Schema Draft 2020-12 导出到 `schemas/`；未知字段、未知版本、非 JSON 数据和越界 ID 被拒绝。引用校验检查运行、分支与问题版本；更深的依赖、语义与验证门禁在领域层检查，单独通过 schema 不代表数学正确。

正式验证需实际证明内核记录；本版本尚无该后端，模型共识、SymPy 执行成功或有限样本均不能冒充一般性证明。
