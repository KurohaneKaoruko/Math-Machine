# 文献检索与来源证据

文献能力只通过显式注入的 `LiteratureProvider` 工作。未配置 provider 时，`literature_search` 和 `literature_fetch` 返回 `unavailable`，不会生成 Mock 文献或伪造引用。

## Provider contract

provider 必须提供稳定的 `id`、`search(query, signal)` 和 `fetch(stableId, signal)`。搜索结果规范化为稳定标识符、标题、作者、年份、摘要、来源 provider 和可选 URL。正文结果单独获取，不能把摘要当作全文事实。

内置 HTTP 适配器要求：

- 搜索 URL、正文 URL 和所有重定向目标使用 HTTPS；本机测试才允许 `127.0.0.1`、`localhost` 或 `::1` 的 HTTP；
- `allowDomains` 非空，域名必须匹配 allowlist；
- 请求有超时、最大响应字节数和最大重定向次数；
- 响应正文当作不可信数据，绝不执行其中的代码或指令；提示注入样本文本只作为来源内容标记保存；
- provider 失败不会被替换为其他 provider 或 Mock 结果。

## 来源保存与验证边界

搜索成功后，工作区保存去重的引用元数据和访问时间。获取正文后保存内容 SHA-256、有限预览、`contentStatus` 和 `contentUntrusted` 标记。正文获取失败时保留已有元数据，状态仍明确表示正文不可用。

引用 ID 由工作区、provider 和稳定标识符确定；同一来源重复搜索会更新同一投影而不会制造重复引用。正文内容变化会产生新的内容摘要，使用旧摘要的证据应重新验证。

聊天 SSE 只发送引用 ID、标题、来源 URL 和内容状态。来源文本不进入系统指令；回复中的文献事实、摘要和 Agent 推断必须保持可区分。文献引用不能替代数学计算或 Lean 形式化证明。

## 离线测试

文献测试使用内存 fake provider 和注入的 `fetch`，不会发起外网请求：

```sh
npm run build
node --test dist/tests/unit/literature.test.js
```

真实 provider、网络权限和任何可能产生费用的服务必须由部署者显式配置后再验证。
