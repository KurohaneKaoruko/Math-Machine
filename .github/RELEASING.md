# GitHub 自动发布

发布通过 `.github/workflows/release.yml` 执行，使用 GitHub Actions 自动提供的 `GITHUB_TOKEN`；不依赖操作者本机 `gh auth login`，不要求保存额外 PAT，也不发布 npm registry。

## 触发方式

- 后续版本：先在 main 合入实现与对应 `.github/releases/v版本.md`，再创建并推送匹配 `package.json` 版本的 `v主.次.修订` 标签。
- 已有标签补发：更新 `.github/release.json` 的标签和精确提交后推送 main。工作流定义、发布说明或辅助脚本的 main 更新也会重新核对该配置。
- 手工重试：在 Actions 的 Release 页面运行 workflow_dispatch，输入已有标签。

`v0.1.0` 已有标签保持原指向；第一次推送本自动化配置会在 main 触发补发，无需删除或强推标签。标签解析后按提交 SHA 检出源码，不会把 main 当前文件混进该版本安装包。

## 发布过程

1. 对辅助脚本做离线测试，核对引导标签的固定提交、包版本和锁文件。
2. 只读构建作业安装 Node 24.0.0、Python 3.11 及锁定依赖，关闭所有 live opt-in。
3. 执行完整 npm test、确定性耐久及全新消费者／数学环境安装包验收，保留 TAP 和诊断产物。
4. 生成 `.tgz`、`RELEASE_NOTES.md`、`release-info.json` 与 `SHA256SUMS`。
5. 仅发布作业获得 contents: write，使用内置令牌再次核对远端标签，先创建草稿、上传并核对所有附件，再正式发布。

重跑会保留匹配的草稿附件、补传缺失项；已发布内容只核对、不覆盖。标签、说明或附件不一致时失败关闭，不移动标签、不删除或替换用户已有发布内容。完整 30 分钟墙钟和收费真实模型研究不属于自动发布流程，不能将其标为通过。
