# 验证与验收

当前发布版本为 0.1.0。验证结果应来自当前源码、锁定依赖和实际执行的命令；过期构建、其他版本的报告和未执行的步骤不能作为当前版本的通过依据。

## 常用检查

```sh
npm test
npm run test:package
```

`npm test` 包含单元、Mock／故障注入和数学工具集成测试。各层有部分重叠，不能相加为独立测试数。`test:package` 在临时消费者中安装打包产物，检查公共导入和 CLI。

## 本次 `build-math-research-agent-workbench` 当前离线验收（2026-12-02）

本记录只引用本次源码和锁定依赖的实际命令；未配置真实模型、文献 provider、Lean 环境或付费凭据。

最终执行源码摘要：`46e1155b21eb9d70f4976b378dcab3d50d933ac6c790d4c4eec4ad071d0cba05`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 完整离线回归 | `npm test`；最终 integration 重跑 `npm run test:integration` | 通过；unit 193/193、Mock 45/45、integration 174/174，fail=0；报告：`/tmp/opencode/mm-tests-ngUS7P`、`/tmp/opencode/mm-tests-abulWy`、`/tmp/opencode/mm-tests-IjgwJb` |
| 浏览器真实交互 | `node scripts/chat-browser-acceptance.mjs`；本机 Chromium | 通过；页面加载、模型配置、计划编辑/版本、用户审批、受限委派、汇总、文档保存及凭据不渲染；fixture 不发起 live 请求 |
| npm 包 | `node scripts/check-package.mjs` | 通过；431 个发布文件、隔离消费者公共 API、CLI、实际本地 SymPy worker 和类型检查通过；报告：`/tmp/opencode/mm-package-UL6mgg` |
| Compose 配置 | `docker compose config` | 通过；宿主机端口仅绑定 `127.0.0.1`，非 root、只读根、`/data` named volume 和健康检查保持 |
| Docker 镜像与健康 | `node scripts/docker-persistence-acceptance.mjs` | 通过；schema 2、健康/持久化/显式恢复、失败构建隔离、聊天重启后重新提供凭据、数据库与日志无凭据，模型请求 0 |

离线 fixture、Mock provider 和本地数学 worker 只证明工程接线、权限边界、持久化和确定性工具行为，不证明真实模型的数学推理质量。真实 Provider、文献网络和 Lean 能力仍保持未验证；缺少显式配置时返回不可用，不降级为伪造成功。

## 多提供商模型管理与界面修整（2026-12-02）

本轮在已有工作台上加入多提供商/多模型管理、显式模型目录发现和会话内切换；改进管理器为服务商列表/详情和独立添加流程，增加左下角菜单、设置弹窗与主题切换，并修复终态运行报告读取时的导出竞态。浏览器用例覆盖窄桌面并排布局、主题和菜单、默认模型移除、当前模型稳定、跨服务商切换及历史保留。源码验收摘要：`4127d985f15d68886aa908d36ddf1a8238c7144ed7083267ccea14ffeba0d327`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 全量离线回归 | `npm test` | 通过；unit 196/196、Mock 45/45、integration 179/179，fail=0；报告目录：`/tmp/opencode/mm-tests-XWSSzG`、`/tmp/opencode/mm-tests-83GiQF`、`/tmp/opencode/mm-tests-kL1MBk` |
| 多模型真实浏览器交互 | `npm run test:browser:chat`；本机 Chromium | 通过；左下角菜单、设置页主题切换、列表/详情模型管理、窄桌面并排布局、默认模型移除、当前模型稳定、跨服务商切换保留可见历史、计划审批/委派、文档保存及凭据不渲染 |
| npm 包检查 | `node scripts/check-package.mjs` | 通过；431 个发布文件、隔离消费者公共 API、CLI 和实际本地数学 worker；报告：`/tmp/opencode/mm-package-Ejmslb` |
| API 协议 fixture | `npm test` 中 `workbench-provider` / `chat-ui` 集成测试 | loopback fixture 验证 OpenAI Responses、Chat Completions、Anthropic Messages、Gemini、Mistral、免 Key 本地兼容服务、分页发现、模型切换和凭据脱敏；没有外部模型请求 |
| Compose 部署 | `docker compose up -d --build`；`GET /healthz`；容器检查 | 新镜像启动并健康；UID/GID `1000:1000`、只读根、端口仅绑定 `127.0.0.1:8787`，继续挂载原 named volume `math-machine_math-machine-data:/data` |
| 服务提供商状态 | `GET /api/chat/providers` | 空列表；未配置凭据，不发起推理或付费请求 |

真实 Provider 推理、真实文献 provider、Lean 环境及任何付费调用仍未验证。模型协议 fixture 只验证与本地 HTTP 服务的接线，不表示真实服务连接或模型数学能力已通过。

## 聊天首页移除旧控制台（2026-12-02）

从首页 DOM 中移除“研究运行与审计工具”、Problem / 配置 JSON 表单及 `/app.js` 加载，不是仅用 CSS 隐藏。研究运行后端 API 和原有数据保留；左下角仍提供模型管理、设置与主题切换。当前源码摘要：`5137efa97c85f061b48d5954e3853dc98a75ce7b970882e0fe61b1d032190af8`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 单元与 Mock 回归 | `npm test` 的前两层 | unit 196/196、Mock 45/45；报告：`/tmp/opencode/mm-tests-ArVZdU`、`/tmp/opencode/mm-tests-bpbSef` |
| 集成回归 | `TMPDIR=<工作区临时目录> node scripts/test-tier.mjs integration` | 178/179；唯一失败为墙钟脚本短自检，脚本固定使用 `/tmp/opencode`，剩余空间约 51 MiB，低于研究运行 64 MiB 安全阈值；报告：`/tmp/opencode/mm-tests-nDiu6n`。首次 `npm test` 的集成层超时，不能记为全量通过 |
| Web API 流程 | `TMPDIR=<工作区临时目录> node --test dist/tests/integration/web-ui.test.js` | 1/1；移除首页旧 UI 后，运行、历史、报告、审计及 SSE 接口仍正常 |
| 浏览器交互 | `TMPDIR=/dev/shm node scripts/chat-browser-acceptance.mjs` | 通过；断言旧表单和旧脚本缺失，同时覆盖桌面/手机布局、设置菜单、主题、模型切换、计划审批及文档保存 |
| 部署与实际页面 | `docker compose up -d --build --wait --wait-timeout 90`；`GET /healthz`；重新加载浏览器页面 | 容器健康；实际首页无旧控制台、无旧脚本加载，设置入口正常；未发起真实模型调用 |

## 首页交互与空状态细化（2026-12-03）

窄桌面欢迎区改用平衡的两列建议卡片；空模型选择器在没有服务商时显示清晰指引，已有服务商但还没有模型时显示相应空状态。当前源码摘要：`af73476f2a59963c048af93d3113cb53d94e87d4658d258eab325d718a247826`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| Web 静态与单元回归 | `node --test dist/tests/unit/web-assets.test.js dist/tests/unit/web.test.js` | 6/6 通过 |
| Web API 集成 | `TMPDIR=/dev/shm node --test dist/tests/integration/web-ui.test.js` | 1/1 通过 |
| 浏览器交互 | `TMPDIR=/dev/shm node scripts/chat-browser-acceptance.mjs` | 通过；包括 912px 两列欢迎卡片、空模型指引、手机布局和已有聊天/设置流程 |
| 全部 integration tier | `TMPDIR=<工作区临时目录> node scripts/test-tier.mjs integration` | 178/179；单个 30 分钟墙钟自检因脚本固定写 `/tmp/opencode`、临时盘不足 64 MiB 失败。归因于磁盘空间而非产品行为；其余完整层未重跑 |

## 对话历史搜索与标题（2026-12-03）

左侧历史会话新增搜索框；会话标题使用首条真实用户问题，审批等后续操作消息不会覆盖标题，同时保留最近用户消息用于搜索匹配。新增空结果提示和清空搜索恢复。当前源码摘要：`375f4fe4219393bb616c7600606472551e480e90e08068054488a736986af5a1`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 构建与聊天集成 | `npm run build`；`node --test dist/tests/unit/web-assets.test.js dist/tests/integration/chat-ui.test.js` | 9/9 通过 |
| 浏览器交互 | `TMPDIR=/dev/shm node scripts/chat-browser-acceptance.mjs` | 通过；两条会话、首条问题标题、关键字过滤、无匹配提示和清空恢复均通过 |
| 格式与脚本检查 | `node --check src/web/public/chat.js scripts/chat-browser-acceptance.mjs`；`git diff --check` | 通过 |

## 对话体验与 Agent 连续研究增强（2026-12-04）

本轮完成会话草稿、生成中继续输入、回答复制、输入法发送保护、阅读位置保留和断流未完成提示；计划编辑改为表单，显示真实任务进度和累计时间（含运行中预留）。Agent 新增只读工作区状态工具，依赖子任务接收同一计划修订的直接上游结果、来源和截断标记；独立任务不获得全工作区读取权限。

当前执行源码摘要：`d88da118bbfb0fa263e7519e958e21fd330dfacec889fce38b178631910fc828`。摘要脚本本轮补入 Web 的 `.js`、`.css`、`.html` 资源，因此该摘要同时覆盖界面资源；历史记录中的旧摘要不回写、不冒充采用同一覆盖范围。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 完整离线回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/ux-agent-20261204/regression npm test` | 全部通过；unit 202/202、Mock 45/45、integration 179/179，fail=0、skipped=0。Mock 与 integration 有重叠，不相加为独立用例数；三份报告源码摘要一致 |
| 新增 Agent／历史边界 | `workbench-context`、`research-delegation`、`workbench-store`、`chat-agent` 和聊天审批 HTTP 用例 | 覆盖只读/会话隔离、当前修订过滤、累计时间、近期索引与截断、无原始正文、上游结果交接/脱敏、禁止子 Agent 读取全工作区、首末问题重启摘要、切换模型后状态恢复、不可用工具不冒充成功证据 |
| Chromium 真实交互 | `TMPDIR=/dev/shm MATH_MACHINE_BROWSER_ARTIFACTS=$PWD/artifacts/ux-agent-20261204/browser node scripts/chat-browser-acceptance.mjs` | 32 项检查通过；包含草稿刷新/会话隔离、迟到导航响应丢弃、中文输入法、表单编辑/版本、明确审批、实际运行/完成进度、复制、深色对比、窄桌面/手机布局、断流内容保留、下一条草稿保护、不自动重试和回到最新回复 |
| 断流／复制夹具 | 浏览器用例内显式注入截断 SSE 和隔离剪贴板 | 不调用真实模型，不写系统剪贴板；4 次主 Agent fixture 响应、1 次子 Agent fixture 响应，live 请求为 0。断流场景不作为真实 Provider 网络验收 |
| 临时盘限制 | 墙钟与浏览器脚本尊重显式 `TMPDIR`；本轮指定 `/dev/shm` | 过去的墙钟短自检空间阻塞消除，integration 全绿；未删除其他临时文件、未降低存储安全阈值，默认 `/tmp` 空间不足问题不宣称已物理清理 |
| 脚本与格式 | 对 `chat.js`、浏览器脚本和墙钟脚本分别执行 `node --check`；`git diff --check` | 通过 |
| 部署 | `docker compose up -d --build --wait --wait-timeout 90`；实际服务和容器只读检查 | 新镜像健康；`GET /healthz` 为 200；保留 `math-machine_math-machine-data:/data`，UID/GID `1000:1000`、只读根和仅绑定 `127.0.0.1:8787` 不变 |
| 部署版本核对 | `artifacts/ux-agent-20261204/deployment.json` 与实际 Chromium 首页截图 | 首页、聊天脚本、样式及四个关键后端构建文件 SHA-256 与已验收源码/构建一致；部署前无活动会话、无配置凭据，未触发模型请求 |

收据和截图在 `artifacts/ux-agent-20261204/`；使用方法见 `docs/math-agent-workbench.md`。未执行真实模型质量、真实文献网络、真实 Lean、完整 30 分钟墙钟耐久或本轮独立 npm 消费者包验收；约 4 秒墙钟 self-test 不是长期稳定性证明。原有未提交工作保留，本轮未提交或推送。

## 研究结果追溯、文档修订与 Agent 复查（2026-12-06）

本轮加入任务结论/失败原因详情、证据输入摘要与版本追溯、记录间返回、结果预览与未完成项、保存带来源的研究草稿、当前正文修订和历史正文查看。文档草稿在当前标签页恢复，并发版本冲突不覆盖新版；整篇修订清除旧分节验证标记、保留来源。主 Agent 新增工作区内只读任务/证据复查，子 Agent 不得借此扩大上下文。

同时修复汇总读取会修改计划、空计划误判完成、失败任务数量被当作预算耗尽、长文档响应被通用摘要截短，以及清除分节后 Markdown 导出漏掉正文的问题。汇总仅比较完整显式 claim 的不同非空结论，预览与来源截断均明确标注；任务执行完成仍不等于数学证明。

当前源码摘要：`a29f8e1f2270c469f7d1bf9b4befdd9a5e1879c5af5fa059d4619182637890ac`。本轮收据与截图目录为 `artifacts/results-agent-20261206/`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 完整离线回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/results-agent-20261206/regression npm test` | unit 206/206、Mock 45/45、integration 181/181 全部通过；fail=0、skipped=0，三层源码摘要与浏览器收据一致。Mock 与 integration 重叠，不相加为独立用例数 |
| 结果与版本边界 | `workbench-inspection`、`research-aggregation`、`research-delegation`、`chat-research-records` | 覆盖 UTF-8 字节截断/脱敏、工作区隔离、旧修订标记、读取不改审计链、不把读取成功当作证明、禁止子 Agent 扩权、有界预览/显式冲突、长正文无静默截断、版本冲突、分节来源保留和 Markdown 正文导出 |
| Chromium 真实交互 | `TMPDIR=/dev/shm MATH_MACHINE_BROWSER_ARTIFACTS=$PWD/artifacts/results-agent-20261206/browser node scripts/chat-browser-acceptance.mjs` | 45 项检查通过，未捕获 JavaScript 异常为 0；桌面、手机和深色文档可用。覆盖只读空汇总、任务→证据→返回、来源草稿、正文修订、草稿刷新恢复、历史只读、并发冲突、旧草稿阻止覆盖及明确放弃 |
| 浏览器执行边界 | `browser/browser-acceptance.json` | 4 次主 Agent fixture 响应、1 个子 Agent 的 2 次 fixture 响应，以及一次实际本地 SymPy 计算；真实付费模型、文献网络和 Lean 请求均为 0。复制与断流仍使用隔离夹具 |
| 脚本与格式 | `node --check` 分别检查 `chat.js`、`research-details.js`、浏览器脚本；`git diff --check` | 通过 |
| 部署与数据保护 | `docker compose up -d --build --wait --wait-timeout 90`；`pre-deploy.json`、`deployment.json` | 新容器健康；部署前无活动会话/运行或配置凭据。保留原数据卷 `math-machine_math-machine-data:/data`，UID/GID `1000:1000`、只读根及仅绑定 `127.0.0.1:8787` 不变 |
| 部署版本核对 | 实际 HTTP 资源与容器内构建文件 SHA-256；实际浏览器首页 | 首页、聊天、样式、新详情模块及 9 个关键后端文件与本轮已验收源码/构建一致；实际页面加载详情模块、保留未配置草稿入口，无旧控制台，无模型请求 |

收据与截图位于 `artifacts/results-agent-20261206/`；使用方法见 `docs/math-agent-workbench.md`。真实模型数学能力、真实文献网络、真实 Lean、完整 30 分钟墙钟耐久与独立 npm 消费者包不属于本轮验证范围。原有未提交工作保留，本轮未提交或推送。

## 隐藏滚动条与滚动交互细化（2026-12-06）

在既有黑白灰界面上统一隐藏页面、聊天、研究侧栏、历史、模型设置、结果详情及文本输入区的滚动条，保留原生滚动，不用 `overflow: hidden` 裁掉可滚动内容。桌面两侧面板保持独立，输入区锚定底部；长弹窗的标题和关闭按钮固定在可见区域。对话、研究、服务商详情及只读结果补充可聚焦滚动区域与焦点边框，不需要依赖拖拽滚动条。

本轮源码摘要：`93c79b164be0ed5e1e3172bd1ac4192e7f4dbbfbde58241e2b0ab3b545f31463`；收据与截图在 `artifacts/scroll-ux-20261206/`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 浏览器全流程与滚动验收 | `TMPDIR=/dev/shm MATH_MACHINE_BROWSER_ARTIFACTS=$PWD/artifacts/scroll-ux-20261206/browser node scripts/chat-browser-acceptance.mjs` | 56 项检查通过，JavaScript 未捕获异常为 0；原有 45 项聊天/研究/文档流程保持通过 |
| 完整离线回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/scroll-ux-20261206/regression npm test` | unit 207/207、Mock 45/45、integration 181/181 全部通过，fail=0、skipped=0；三层与浏览器源码摘要一致。Mock 与 integration 有重叠，不相加为独立测试数 |
| 隐藏但可滚动 | Chromium CDP 原生滚轮、PageDown、触控事件；`browser/browser-acceptance.json` | 核对 8 类区域的 scrollbar 样式；验证聊天、研究、模型详情、长输入、只读结果和手机长正文可滚动，桌面输入区底部不漂移，弹窗关闭按钮可见可点，手机页面触控和历史横向滚动保留 |
| 部署与实际页面 | `docker compose up -d --build --wait --wait-timeout 90`；`deployment.json`、`deployed-home.png` | 容器健康、HTTP 健康检查 200；4 项前端资源、6 项关键后端构建文件与验收版本哈希一致。实际浏览器核对隐藏滚动条样式与键盘聚焦入口，原数据卷、非 root、只读根与仅回环端口保持不变 |
| 变更范围与格式 | `change-scope.json`；`node --check`；`git diff --check` | 相对上一轮仅 3 项界面文件、1 项浏览器脚本、1 项单元测试执行文件有变化，说明文档另行更新；脚本及格式检查通过 |
| 验证边界 | 本地 Chromium、fixture Pi 响应、实际本地 SymPy worker | 4 次主 Agent fixture、1 个子 Agent 的 2 次 fixture；真实模型调用为 0。长正文/横向历史使用不持久化 DOM 滚动夹具；触控为 Chromium 设备模拟，不冒充真实手机、Firefox 或 Safari 验收 |

部署前确认无活动会话/研究运行及已配置凭据，记录在 `pre-deploy.json`。仅调整界面与验证，不变更研究 API、数学推理、凭据策略或已有用户数据；原有未提交工作保留，本轮未提交或推送。

## 消息输入区重复焦点描边修复（2026-12-06）

针对截图中的输入区内层直角黑框，复现并定位到通用 `textarea:focus-visible` 覆盖输入区原有描边设置。只在 `.composer` 范围移除内部文本框的重复描边，将焦点提示收敛到现有圆角边界内，不改变尺寸、文案、布局、滚动或发送逻辑；按钮与其他控件的焦点样式保持不变。

本轮源码摘要：`ee39e37996b3b75d5eb827f1aa7741a05ffff091e807f6a53ec805eaa036c2ea`；收据与截图在 `artifacts/composer-focus-20261206/`。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 资源单元测试 | `npm run build`；`TMPDIR=/dev/shm node --test dist/tests/unit/web-assets.test.js` | 4/4 通过，新增作用域内焦点修复与其他控件焦点保留检查 |
| 完整离线回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/composer-focus-20261206/regression npm test` | unit 208/208、Mock 45/45、integration 181/181 全部通过，fail=0、skipped=0；与浏览器、部署源码摘要一致。Mock 与 integration 有重叠，不相加为独立用例数 |
| 浏览器完整流程 | `TMPDIR=/dev/shm MATH_MACHINE_BROWSER_ARTIFACTS=$PWD/artifacts/composer-focus-20261206/browser node scripts/chat-browser-acceptance.mjs` | 60 项检查通过，未捕获 JavaScript 异常为 0，原有 56 项聊天、研究、文档及隐藏滚动条流程保持通过 |
| 焦点交互 | `browser/browser-acceptance.json` 的 `composerFocusChecks`；5 张 `*-composer-focus.png` | 桌面浅/深色原生鼠标点击、手机浅/深色模拟触摸、原生 Tab/Shift+Tab 及强制颜色模式通过；内部无描边，外部只有贴合边界的圆角提示，聚焦不改变尺寸，失焦清除提示，发送按钮仍有键盘焦点且导航不触发提交 |
| 部署与实际页面 | `docker compose build`；`docker compose up -d --no-build --wait --wait-timeout 90`；`deployment.json`、`deployed-home.png` | 容器健康、HTTP 健康检查 200；4 项前端资源、6 项关键后端文件与验收构建哈希一致。实际浏览器原生 Tab 聚焦验证内部无框、外部圆角提示保留、滚动条仍隐藏 |
| 数据与范围保护 | `pre-deploy.json`、`deployment.json`、`change-scope.json`；`node --check`；`git diff --check` | 部署前无活动会话/研究及配置凭据；原数据卷、会话/服务商/运行索引、非 root、只读根与仅回环端口保留。界面仅新增 3 行 CSS，其余样式与上一部署逐字节一致；脚本与格式检查通过 |
| 验证边界 | 本地 Chromium、fixture Pi 响应、实际本地 SymPy worker | 4 次主 Agent fixture、1 个子 Agent 的 2 次 fixture；真实付费模型请求为 0。手机与强制颜色使用 Chromium 模拟，不代表真机软键盘、Firefox、Safari 或真实系统高对比度验收 |

相对上一轮仅修改 1 个界面样式文件、1 个浏览器脚本和 1 个资源单元测试，另更新使用说明与交付记录；保留原有未提交工作，本轮未提交或推送。

## 模型配置交互与 Agent 执行反馈（2026-12-07）

模型配置取消多行模型文本框，改为“选择连接预设或自定义 → 保存连接 → 逐个添加模型”，保留逐项默认/移除。获取模型目录改为只读预览，可搜索、勾选并明确添加；取消不保存、搜索不丢失勾选，已有模型不可重复添加。新建服务商会打开自己的详情并将模型输入框带入可见区域；连接保存不夹带旧目录，目录保存时防止同页重复写入。手机端长协议标签不再挤掉服务商名称。

助手回复新增默认折叠的工具记录，以调用 ID 对应开始/结束，区分执行中、完成、失败、不可用和中断；已保存回复与记录可刷新恢复，旧记录不伪造。停止请求显示等待确认，失败后明确保留运行状态并允许重试；结束后保留部分回复和下一条草稿，复制不混入停止标签。主 Agent 和受同一运行时约束的子 Agent 对相同工具/参数的两次执行失败、不可用或 hook 抛错作有界保护，第三次不再执行，仍可修正参数或显式开始新一轮；原有权限、审批和预算不放宽。

本轮执行源码摘要：`41751bd519a66454913299c34bfd687b9fae5bd1ad8a5d6ade8a7503d488d9b3`；收据、失败首轮记录与截图保存于 `artifacts/agent-ux-20261207/`。

浏览器收据包含 76 项检查、0 个未捕获 JavaScript 异常；使用 4 次主 Agent fixture、1 个子 Agent 的 2 次 fixture、一次实际本地 SymPy 计算和 3 次回环模型目录请求。停止失败/确认、截断 SSE、剪贴板和超长工具记录使用明确的离线 UI 夹具，不是对真实 Provider 的网络或推理验收。手机触控和强制颜色均为 Chromium 模拟，不代表真机软键盘、Firefox、Safari 或真实系统高对比度验收。

首轮全量回归在并发浏览器运行期间出现 2 项 Web 终态失败，单独复跑 2/2 通过；该并发期间的一次浏览器运行也发生 CDP 超时，随后串行浏览器复跑通过。资源竞争仅是怀疑，不能据此断言根因；首轮失败记录不作为通过依据，发布前必须以同一源码的完整串行回归为准。

同一源码的最终完整串行回归已通过：

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 完整离线回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/agent-ux-20261207/regression npm test` | unit 217/217、Mock 45/45、integration 182/182；各层 fail=0、skipped=0，Mock 与 integration 有重叠，不相加 |
| Chromium 交互 | `TMPDIR=/dev/shm MATH_MACHINE_BROWSER_ARTIFACTS=$PWD/artifacts/agent-ux-20261207/browser node scripts/chat-browser-acceptance.mjs` | 76 项检查、0 个未捕获 JavaScript 异常、0 次真实模型请求 |
| 静态与 Compose | `static-checks.json`、`change-scope.json` | 已改 JS/MJS 语法、已改文件尾空格和 Compose 配置检查通过；工作目录不含 Git 仓库，没有运行 `git diff --check`、提交或推送 |

新增测试覆盖目录预览不写 SQLite/审计、旧发现兼容与连接变更拒绝；相同参数键顺序、失败/不可用/hook 抛错保护、成功清零、新轮次重置与原 hooks 保留；回复全量流式文本、带调用 ID 的执行记录、模型切换/服务重启恢复，以及工具执行期间停止后的片段与未完成标记。报告和浏览器收据的执行源码摘要均与本轮一致。真实 Provider 推理质量、真实文献网络、Lean、完整 30 分钟墙钟耐久、独立 npm 消费者包，以及真机软键盘、Firefox、Safari 未在本轮验证。

同一源码已完成 Docker 构建与部署（`docker compose up -d --no-build --wait --wait-timeout 90 math-machine`）。部署前确认活动会话、活动研究和内存凭据均为 0；新镜像为 `sha256:df009d71684305002df105de74807b3b681891270c79af85bc093251aa0b0c0b`。容器健康、`/healthz` 返回 200，6 项前端资源和 9 项后端模块摘要与本地已验收构建一致。原 `math-machine_math-machine-data` 数据卷、UID/GID `1000:1000`、只读根和 `127.0.0.1:8787` 绑定保持不变；部署前后会话、服务商和研究运行索引数量及 ID 摘要一致。在线浏览器只复核空配置页、预设选择入口和“保存并配置模型”表单，没有保存虚构配置或发起推理。证据见 `docker-build.log`、`pre-deploy.json`、`deployment.json` 与 `deployed-browser-smoke.json`；未提交、未推送代码。

## 慢网络下的会话与审批边界（2026-12-09）

本轮只修改 3 项前端资源、2 项浏览器验收脚本和 1 项资源单元测试；保留此前未提交工作，不修改后端协议、工具权限、研究预算或已有数据格式。执行源码 SHA-256：`dee57aa4e48fbb009f4e13f24534eb60d5ce0019724a7efc964476e824638351`，证据目录：`artifacts/conversation-safety-20261209/`。

- 示例问题只填入草稿，不自动发送或弹设置；已有草稿追加保留，超限不改动。
- 历史读取期间保留可编辑草稿，发送/模型与旧计划改动暂禁用；成功切换前保存原草稿，忽略旧请求。启动时较晚返回的提供商请求不能撤销用户已新建的对话。
- 会话恢复失败保留原 ID 和草稿，明确提供重试读取，读取前不向未知上下文发送；列表失败保留原列表和搜索入口，可重试，旧列表响应不覆盖较新读取。
- 等待审批确认时锁定会话/模型切换、重复审批、计划改动与并发发送，确认后只向原会话开始执行。失败不自动执行；服务器已批准而回执丢失时，读取保存状态并展示“开始已批准计划”，需再次明确点击，不重复审批。客户端超时不撤销服务器提交。

同源码 Chromium 127 项检查通过，0 个未捕获异常、0 次页面外部 HTTP(S) 请求、0 次真实模型调用；新增 31 项会话/示例/审批断言，保留原 96 项排版、模型配置、研究、停止、草稿、桌面与手机检查。测试使用 4 次主 Agent fixture、1 个子 Agent 的 2 次 fixture、实际本地 SymPy 与 3 次回环目录请求。审批失败、回执丢失、慢历史和启动恢复失败由浏览器 fetch 夹具注入；读取与页面审批的 15 秒客户端超时已设置，但不以夹具声称真实弱网或完整超时墙钟验收。只读历史恢复核对研究审计未变。

同源码完整串行回归通过：unit 230/230、Mock 45/45、integration 183/183，各层 fail=0、skipped=0；Mock 与 integration 重叠，不相加。独立 npm 消费者通过 16 条命令、506 个打包文件的 API/CLI/类型和实际数学 worker 检查，使用既有 Python venv，未执行 `--full` 的全新 Python 环境或完整评估。静态检查通过 3 项 JS/MJS 语法、10 项已改文件尾空格、Git diff 与 Compose 校验；依赖和锁文件未改，生产依赖 audit 0 项已知漏洞，本地 65 项 vendor 资源（含 60 个字体）核对一致。包内发布路径与疑似凭据模式扫描为 0 匹配，不等于全面安全审计。

首次镜像构建在下载 SymPy wheel 期间触及 300 秒命令超时，保留 `docker-build-first-timeout.log`；当时应用编译已完成但尚未替换旧容器，旧服务健康、数据未变。随后同源码重试构建成功并部署：`docker compose up -d --no-build --wait --wait-timeout 90 math-machine`。新镜像为 `sha256:35a41a6153068d0ed2a1f001a255ff8105d0fd0df5f91d5476a3a4e5ccbe57cd`；部署前活动会话、活动研究与内存凭据均为 0，在无网络临时容器中核对 81 项文件；部署后容器健康、`/healthz` 为 200，72 项前端资源与 9 项后端模块摘要一致。原 `math-machine_math-machine-data` 卷、UID/GID `1000:1000`、只读根和回环端口保持；部署前后 sessions=0、providers=0、runs=1 的数量及 ID 摘要一致。线上只读浏览器验证示例只填入、草稿保留、恢复控件和离线排版夹具，0 个未捕获异常、0 次配置/会话写入、0 次外部页面请求、0 次真实模型调用；夹具未持久化。证据见 `docker-build.log`、`pre-deploy.json`、`deployment.json`、`deployed-browser-smoke.json` 及相关脚本、截图，不将首次超时当作通过依据。

真实 Provider 推理质量、真实文献网络、Lean、完整 30 分钟墙钟、真机软键盘、Firefox 与 Safari 不在本轮验收范围；不进行未授权付费调用，不提交或推送。

## 回答排版与阅读体验（2026-12-08）

助手回答支持 Markdown 标题、列表、强调、引用、表格和代码块，以及 `\(...\)`、`\[...\]`、`$...$`、`$$...$$` 公式。代码块独立复制；整条回复、历史恢复及保存对话继续使用原始 Markdown/TeX，不混入按钮文字或重复 MathML，不改变已有数据格式。公式展示不改变研究结论的验证状态。

流式排版按约 80 毫秒合并更新，保留代码局部滚动和键盘焦点；选中文字时暂缓重排，释放选择后继续。手机端长代码、表格和块级公式局部横向滚动，不撑宽聊天区域。原始 HTML 只显示为文本，图片不自动加载，链接只允许无凭据的绝对 HTTP(S)；TeX 采用非信任模式、独立宏环境和有界展开。长回复、无效公式、公式数量与渲染复杂度超限时回退完整原文，不截断、不执行模型输出中的代码或指令。

本轮执行源码 SHA-256：`99720a3651cff2bd1bde9b36a06edcc2df22bb5f0d35c77894a3b4e0631a11ab`；证据目录为 `artifacts/reply-rendering-20261208/`。新增 Marked 17.0.1、KaTeX 0.19.1，库、字体和许可证随本地构建提供，不使用 CDN。初选 KaTeX 0.16.27 时生产依赖 audit 发现低风险信任检查公告，升级后官方 npm registry audit 为 0 项已知漏洞；默认镜像 registry 的 audit 不受支持响应与修复前报告保留，未更改全局 registry。该结果不是全面安全审计。

升级后的 Chromium 96 项检查通过，未捕获 JavaScript 异常、页面外部 HTTP(S) 请求、真实模型请求均为 0。覆盖 Markdown/公式、原始回复与代码复制、历史重排版、保存原文、分段公式、选区与焦点保留、流式合并、恶意 HTML/URL/TeX、宏隔离与超限回退、手机深色和原生横向滚动。浏览器使用 4 次主 Agent fixture、1 个子 Agent 的 2 次 fixture、实际本地 SymPy 和 3 次回环目录请求；这些不是实际 Provider 质量或真实文献网络验收。

升级后的同源码验收已完成：

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| 完整串行回归 | `TMPDIR=/dev/shm MATH_MACHINE_TEST_REPORT_ROOT=$PWD/artifacts/reply-rendering-20261208/regression npm test` | unit 229/229、Mock 45/45、integration 183/183；各层 fail=0、skipped=0，Mock 与 integration 重叠，不相加 |
| Chromium 交互 | `browser/browser-acceptance.json` | 96 项通过、0 个未捕获异常、0 次真实模型请求、0 次页面外部 HTTP(S) 请求 |
| 独立 npm 消费者 | `node scripts/check-package.mjs`；`package/acceptance.json` | 16 条命令、506 个打包文件；公共 API/CLI/类型及实际数学 worker 通过，包内含本地排版资源与许可证，受限发布路径/疑似凭据模式扫描 0 匹配 |
| 生产依赖 | `dependency-audit-npm.json`、`vendor-assets.json` | audit 0 项已知漏洞；65 项 vendor 资源（含 60 个字体文件）与锁定依赖一致，无残留旧字体 |
| 静态与 Compose | `static-checks.json`、`change-scope.json` | 6 个已改 JS/MJS 语法、18 个已改文件尾空格、Git diff、Compose 配置及锁文件一致性检查通过 |

包验收使用独立 npm 安装目录与既有本机 Python venv，没有运行 `--full` 的全新 Python 环境、完整评估或导出重建。升级前的完整串行回归及浏览器通过记录保留于 `regression-pre-dependency-fix/`、`browser-pre-dependency-fix/`，只作过程证据，不代替最终版本验收。真机软键盘、Firefox、Safari、Lean、真实 Provider/文献和完整 30 分钟墙钟耐久不在本轮验证范围内。

同一源码已完成 Docker 构建与部署：`docker compose up -d --no-build --wait --wait-timeout 90 math-machine`。部署前检查活动会话、活动研究和内存凭据均为 0，并在无网络的临时容器中核对 81 项镜像文件。新镜像为 `sha256:c2e63ac11a300b089ff69f1015c7d363ca392148233753562b6318d70a95945e`；容器健康、`/healthz` 为 200，部署后 72 项前端资源（含本地库、字体和许可证）及 9 项后端模块与已验收构建摘要一致。原 `math-machine_math-machine-data` 卷、UID/GID `1000:1000`、只读根和 `127.0.0.1:8787` 绑定不变；部署前后 sessions=0、providers=0、runs=1，数量与 ID 摘要一致。线上浏览器只在 DOM 临时插入标明“离线排版自检”的夹具，确认公式、MathML、代码、表格与原文正常，随后移除；无配置/会话写入、无外部页面请求、无真实模型调用。证据见 `pre-deploy.json`、`deployment.json`、`deployed-browser-smoke.json` 和相关日志、截图。

本轮保留原有未提交工作；实际检测到 Git 仓库但所有权与执行用户不一致，仅在相关 Git 命令中设置 `-c safe.directory=...`，不更改全局配置。未提交、未推送。

## 本次 `add-docker-web-console` 离线交付记录（2026-12-01）

本次变更的当前源码摘要为 `c1b34bef35228ba61574a64b109de25ef7313024fb12c70f8c7240965407c56e`。以下命令均在 Linux 工作区执行；Docker 验收使用临时镜像、容器和 named volume，结束后已清理，不影响现有用户数据。

| 验收 | 命令／证据 | 结果 |
| --- | --- | --- |
| Web 构建与单元资源 | `npm run build`；`node --test dist/tests/unit/web.test.js dist/tests/unit/web-assets.test.js` | 5/5 通过 |
| Web API、SSE、控制、恢复、UI 流程 | `node --test dist/tests/integration/web-api.test.js dist/tests/integration/web-cli.test.js dist/tests/integration/web-control.test.js dist/tests/integration/web-restart.test.js dist/tests/integration/web-ui.test.js` | 已通过；覆盖 schema 1/2、Mock continuous、暂停/取消/显式恢复、ResourceGrant 错误版本、重连与重启发现 |
| Docker 配置与镜像 | `docker compose config`；`docker build --tag math-machine:0.1.0 .` | 已通过；Node 24、Python 3.11 venv、哈希锁定 SymPy worker 均进入镜像 |
| Docker 健康与身份 | Compose 启动后 `curl -fsS http://127.0.0.1:8787/healthz`；`docker exec <container> id` | `200`；应用 UID/GID 为 `1000:1000`；端口仅发布到 `127.0.0.1` |
| Docker 卷重挂载 | `node scripts/docker-persistence-acceptance.mjs` | `schemaVersion=2` 运行在容器替换后只被发现、不自动恢复；报告、历史、审计和 SQLite schema 保留；显式 resume 使用原 runId 完成；故意失败构建未影响 volume |
| 包兼容性 | `npm run test:package` | 373 个打包文件、公共 API/CLI/类型和实际数学 worker 验收通过；Web 静态资源在包内 |
| 既有回归 | `npm test` | unit 144、Mock 故障 45、integration 162，fail=0 |
| 确定性耐久 | `npm run test:endurance` | 2/2 通过；这不是 30 分钟墙钟验收 |
| 敏感信息扫描 | 受限路径扫描私钥/API key 模式 | 0 个匹配 |

可复现实验入口还包括 `scripts/docker-persistence-acceptance.mjs`；该脚本会自行构建临时镜像、创建临时卷、执行重启/恢复/失败构建隔离检查并清理资源。容器验收中的真实结构化 worker 示例使用实际 SymPy，不等于真实模型质量验收。

真实 Provider 与持续 live 研究未执行：`npm run test:live` 和 `npm run test:live:research` 在未设置授权时分别为 1 skipped；`live-acceptance.mjs` 与 `live-research-acceptance.mjs` 分别记录 blocked、`actualProviderRequests: 0`。未执行付费模型调用，也未执行完整 30 分钟墙钟运行；这些限制不能被离线 Mock、脚本化响应或短时测试替代。

持续研究还需显式运行 `npm run test:endurance`。它不属于默认 npm test，覆盖百周期晚期答案和万条历史增长；每层保存当前执行源码摘要及来源。`npm run test:wallclock -- --run --minutes 30` 才执行可选真实墙钟耐久；集成测试中的约 4 秒 self-test 只核对控制和报告，不作为 30 分钟证据。`test:live` 与 `test:live:research` 分开授权，没有任何在线授权时应输出 skipped／blocked 且零请求。

## 完整验收入口

- `scripts/run-final-tests.mjs`：在当前 Node 和显式指定的 Node 24.0.0 上构建并执行各层测试，保存命令、退出状态和 TAP。最低版本解释器通过 `MATH_MACHINE_NODE24` 指定。
- `scripts/check-package.mjs --full`：在空消费者中安装 npm 包，建立全新、依赖摘要锁定的 Python 数学环境，执行五类 CLI、澄清恢复、导出重建和外部 API 求解。
- `scripts/demo-delivery.mjs`：生成 solve、research、反例和实际 SIGKILL 恢复样例，并审计 SQLite、事件链、manifest 和证据图。
- `scripts/demo-evaluation.mjs`：执行固定 12 题的独立 oracle 评估和同预算单 Agent 对照，保留未解决题目与资源实耗。
- `scripts/live-acceptance.mjs`：检查显式在线配置；条件不足时记录阻塞原因，不以 Mock 替代在线执行。
- `scripts/live-research-acceptance.mjs`：独立 continuous 在线授权和来源记录；不从凭据或 bounded opt-in 推断允许持续收费。
- `scripts/research-wallclock.mjs --run --minutes 30`：可选的真实墙钟混合研究／冷却／控制／恢复，不用虚拟时间或短自检冒充。
- `scripts/final-acceptance.mjs`：读取上述结果，重新核对各运行、规格场景、当前发布身份、退役路径缺失检查和严格 OpenSpec 校验。它不依赖旧应用快照或旧版文件保护清单。
- `scripts/continuous-acceptance.mjs <双Node测试目录> <干净包验收目录> <新输出目录>`：核对当前执行源码摘要，汇总本次六份持续规格、47 个场景、八个实际 SIGKILL 边界、双格式审计及两种 Node 的百周期／历史增长指标；在线与完整墙钟未运行时明确分开标注。

生成的运行与报告位于各命令返回的目录。不要覆盖其他运行，也不要将报告中的版本或源码摘要手工改成当前值。

## 本次持续研究执行记录（2026-11-30）

状态为 **离线工程验收通过，真实模型研究与完整 30 分钟墙钟未执行**，不是所有数学能力已验证。执行源码 SHA-256：`4e6ffb4f697036f43fef3a81ab00daed70b7841cb912e61261aba0297abbc2a0`；该摘要覆盖源码、测试、脚本、配置、schema 与锁文件，文档和任务勾选单独审查。

| 环境 | unit | Mock 故障 | integration | 确定性 endurance | bounded live | continuous live |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Linux／Node 26.8.1 | 139 pass | 44 pass | 157 pass | 2 pass | 1 skipped | 1 skipped |
| Linux／Node 24.0.0 | 139 pass | 44 pass | 157 pass | 2 pass | 1 skipped | 1 skipped |

所有已执行测试 fail 为 0；Mock 故障层是 integration 的重叠子集，不能相加计数。两种 Node 均实际执行原始 `npm test` 和 `npm run test:endurance`，未设置任何在线收费授权。最初完整回归发现并修正了 WAL 初始化先于 busy timeout 的并发启动竞争；失败记录保留，以上为修复后同源码的完整重跑结果。

- 六份规格共 **37 项需求、47 个场景**：46 项离线工程证据，1 项“无在线凭据”的零请求门禁和明确 skipped 记录；逐项名称、测试文件及环境见综合 JSON，不把 skipped 当作在线成功。
- 两种 Node 均完成 **100 个真实 Pi 周期、99 个不同 SymPy 有限实验**；第 100 周期才由脚本允许提交完整候选，仍须独立审查及确定性数学门禁。实际时长分别约 **135 秒／149 秒**，各记录 906 次 Mock 模型请求；最大完整 Pi 请求输入 **65375 字节**。它们不是 30 分钟长时运行，也不是模型自主发现证据。
- 增长验收各保留 **11035 条当前记录、15066 个历史修订**，在 10000 条合成冷历史后执行 1000 次后续账本变更。预留／结算／普通检查／上下文构造最多读取 **81／48／39／48 条应用记录**；预留／结算最多序列化 **2927／1832 字节**，快照最多 **3492 字节**，投影输入 **3967 字节**。增长后另有两个实际 Pi Mock 请求，均小于 22000 字节。全部修订可分页与完整审计。
- 增长阶段 RSS 最大值约 **145／151 MB**，全量审计与导出后约 **182／265 MB**；百周期 RSS 最大值约 **184／278 MB**。RSS 只是本机观测，不是跨机器保证；读取行数不是 SQLite 内部执行步数，显式完整审计允许随历史增长。
- 八个真实 SIGKILL 边界：epoch 打开、epoch 关闭、模型意图、工具意图、工具结果提交、笔记提交、有效性世代提交及授权提交。两种 Node 均通过账本、原身份、未知预留、幂等和恢复核对；网络恰好一次与远端取消未被保证。
- 独立包在新 Python 数学环境执行 **20 条命令、365 个打包文件**检查，覆盖五个 CLI 命令、schema 1 求解／澄清恢复、schema 2 启动／检查／暂停／追加授权／恢复，以及外部 API 和类型编译。发布路径与疑似凭据扫描零匹配，不把模式扫描当成全面安全审计。综合验收另行重审四个 schema 1／2 运行。

本机详细收据（临时目录可能被系统清理，需长期保存时自行复制）：

```text
双 Node 命令／TAP／源码清单：/tmp/opencode/mm-continuous-final-di8w2lnr/tests/test-acceptance.json
干净安装包／命令日志：/tmp/opencode/mm-package-NYXfO9/acceptance.json
六份规格／故障矩阵／增长指标：/tmp/opencode/mm-continuous-final-di8w2lnr/acceptance/acceptance.json
人工可读汇总：/tmp/opencode/mm-continuous-final-di8w2lnr/acceptance/acceptance.md
```

真实 30 分钟脚本仅完成约 4 秒的控制／报告自检；实际完整长时运行需显式执行。两个 live 入口已通过关闭授权时的零请求检查，**没有真实 Provider 请求**。Mock 与合成负载、实际 Pi／数学 worker、真实进程故障、真实短时墙钟及未运行的在线／长时能力必须保持分层。

## 结果解释

- 离线测试验证工程行为和声明范围内的数学工具行为，不证明模型能解决任意数学问题。
- Pi Agent 实际运行不等于调用了在线模型；脚本化 `fauxProvider` 与本地 HTTP 模拟需要单独标识。
- 在线测试必须显式启用，并提供账户模型、凭据及必要的价格与硬预算。缺少条件时只能记为 skipped／blocked，见 [评估文档](evaluation.md) 与 [预算文档](budgets.md)。
- SymPy 精确检查不是形式化证明内核。未执行可信证明后端时，不标记为形式化证明；一般文字证明保留未完成的验证义务。
- 固定操作、权限和 Linux 资源限制不等同于敌意代码隔离。费用或 usage 未知时保持未知，不按零处理。
- schema 1／2、真实强杀、合成故障、确定性耐久、真实墙钟及 live 必须逐项列明来源。未执行的完整 30 分钟或真实模型验收不能写成通过；可选入口实现并不等于它已运行。
