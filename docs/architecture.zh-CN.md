# 架构

[English](architecture.md) · 简体中文

本页描述 bangent 现在的工作方式。每节都链接了说明原因的决策记录，[决策索引](decisions/README.md)列出全部记录。每次改动都要遵守的规则见 [`AGENTS.md`](../AGENTS.md#invariants)。以英文版为准。

## Cloudflare 个人电脑

```text
Web / Android → Worker → ComputerDO（登录、索引、偏好、记忆）
                                ↕
                        每会话一个 RuntimeDO（Pi Durable）
                          │                     │
                 每项目一个 WorkspaceDO       RelayDO ← 出站 WSS ← Node → 主机 / Docker
                          │                     │                    │
                   Computer FS / R2 / S3        └──── 设备存储卷 ─────┘
```

项目 ID 不依赖宿主路径。Pi 和客户端查看同一个已提交版本。节点缓存项目副本，执行时独占可续期写租约，结束时只提交校验过的改动。一台设备提供存储，另一台设备也能执行。中继不持有会话历史，没有公共中心服务。[决策 0036](decisions/0036-personal-computer.md) · [本机授权](decisions/0037-node-execution-mode.md) · [部署与迁移](cloudflare.zh-CN.md) · [设备](node.zh-CN.md) · [术语](../GLOSSARY.md)。

本页后续内容描述独立的单机版本。

## 三个服务

```
浏览器 / Android ──► server ──► agent ──► sandbox
                     :3000      :3002     :49123
                     /data      /data     /workspace
                                /workspace
```

| 服务 | 代码 | 负责 |
| --- | --- | --- |
| `server` | `apps/web/server.ts`、`packages/server` | 唯一对外的端口（Compose 中只绑定回环地址）。负责页面、认证、`/api` 和 SSE。已登录的请求转发给 agent，附带服务凭证和 owner ID。 |
| `agent` | `packages/agent` | 通过 SDK 运行 Pi。负责会话、项目、设置、附件、用量和运行恢复。 |
| `sandbox` | `packages/sandbox` | Pi 的工具在这里执行：命令、文件、`grep`、`find`。可通过 `sudo` 获得 root。看不到 `/data`，也拿不到模型密钥。 |

重启 server 只会断开连接，客户端会自动重连。agent 停机时，聊天接口返回 503，但初始化、登录和健康检查仍可用（[0022](decisions/0022-agent-service.md)）。没有设置 `BANGENT_SANDBOX_URL` 时（`bun dev`、测试），工具在 agent 进程内执行，与 Pi CLI 相同（[0019](decisions/0019-tools-act-in-a-sandbox.md)）。

## agent 里的 Pi

每个打开的会话对应一个 Pi `AgentSessionRuntime`，构造方式与 `pi` CLI 相同。Pi 自带的工具、扩展、技能、提示模板、MCP 服务和设置，都按在该目录下运行 CLI 的方式加载（[0013](decisions/0013-pi-in-the-server.md)）。每个托管会话还会加载 `bangent` 扩展，它的工具通过公开 API 操作平台（[0021](decisions/0021-platform-client.md)，[用法](platform-client.md)）。

Pi 的工具定义保持不变，只有底层操作转到 sandbox 执行：`bash` 和 `!` 走 `/exec`，文件工具走 `/fs`，`grep` 和 `find` 走 `/tool`（[0019](decisions/0019-tools-act-in-a-sandbox.md)）。所有项目都走同一条路径，`platform` 也不例外（[0025](decisions/0025-the-platform-project-runs-commands.md)）。

## 会话与运行

- **会话**由一行数据库记录（owner、标题、草稿、项目、Pi 会话文件）和 Pi 的会话文件组成。会话文件就是对话本身，bangent 不另存消息（[0013](decisions/0013-pi-in-the-server.md)）。
- **删除会话**会立即隐藏它，但会话文件保留 30 秒，期间可以用 `restore` 恢复；之后由 agent 删除（[0035](decisions/0035-deleting-a-session-can-be-undone.md)）。
- **活跃会话**在打开或发送消息时创建；连续 10 分钟没人查看、也没有任务在运行时关闭。
- **运行**不管有没有客户端连着都会继续，只有点 Stop 才会结束。
  - agent 关闭时不打断正在进行的运行。每条 sandbox 命令都是一个独立任务，不随请求结束而结束。
  - agent 下次启动时，会找出仍标记为运行中的会话：重新接上对应的任务，给每个没有结果的工具调用补上结果，再让 Pi 继续（[0020](decisions/0020-runs-survive-a-deploy.md)）。
- **每次提交**（提示或 `!` 命令）都带请求 ID。Pi 接收的每次提交都记在会话文件里，因此即使会话闲置关闭或 agent 重启，重复的 ID 也只返回原结果、不会再执行。客户端在收到回应之前，可以用同一个 ID 一直重发（[0030](decisions/0030-a-prompt-is-idempotent.md)、[0031](decisions/0031-a-receipt-is-kept-in-the-session-file.md)）。

## 通信协议

`packages/protocol` 定义契约：路径、请求与响应类型、错误码、游标格式。其中的 `applyRecord` 是唯一一个把 Pi 记录合并成会话视图的 reducer，agent 和 Web 客户端都运行它（[0012](decisions/0012-packages.md)、[0013](decisions/0013-pi-in-the-server.md)）。

- `GET /api/sessions/:id` 返回会话视图和游标 `<epoch>:<seq>`。`GET /api/sessions/:id/events` 以 SSE 推送 `Last-Event-ID` 之后的记录。agent 为每个活跃会话保留最近 5,000 条记录；遇到无法续接的游标时发送 `bangent_reset`，客户端重新读取视图。
- Pi 的记录按 `pi --mode rpc` 的格式发出，bangent 另加自己的 `bangent_*` 记录。扩展弹窗沿用 RPC 的 `extension_ui_request`。
- 对话记录按页到达：快照只带最新的 32 KB，刷新页面时与登录检查同时读取（[0033](decisions/0033-the-first-screen-is-one-small-page.md)）；`GET /api/sessions/:id/history` 读游标之前（`?before=`）或从游标开始（`?after=`）的一页。两个客户端都只显示其中一个窗口，读者接近窗口任一端时自动读下一页（[0032](decisions/0032-the-transcript-is-one-window.md)、[0034](decisions/0034-android-pages-the-same-window.md)）。
- 会话列表按页读取，从新到旧，用行游标翻页。列表的推送流先发 `ready`，之后只发 `upsert` 和 `remove`（[0029](decisions/0029-session-list-pages.md)）。
- 只读接口带 `ETag`，可以重新验证（[0023](decisions/0023-read-revalidation.md)）。
- 附件按每块最多 1 MB 分块上传，中断后从服务端记录的偏移量继续（[0015](decisions/0015-resumable-attachments.md)）。

### 可修改的回答

**读取。** 每次快照、双向历史翻页和 SSE GET（含重连）都带一组 `compact=1&openui=2`（SDK：`{ compact: true, openUI: 2 }`），表示支持 v2 和旧版 v1；`openui=1`（`openUI: true`）只支持 v1。精简读取默认只给正文。参数缺失、重复或值未知都不启用 v2。`trace=summary` 优先，导出不带标记。这些参数只声明显示能力，不授予权限。只有已登录拥有者的 Cookie 会话能读取 v2 数据或修改回答，分享链接和 Bearer 密钥都不行。写入须通过同源和 CSRF 检查。

**最终回答。** agent 只在当前 RPC 请求发给模型的上下文副本中声明 `bangent_reply`。它不是 Pi 或沙箱可执行的工具。模型可用一次原生调用结束回答：`{kind: "view", text, program}` 提供本地视图和独立可读的文字备选，`{kind: "replace", text, program}` 提议修改，`{kind: "source", text}` 完整展示用户索要的源码。agent 核对实际发出的声明和本次回答中已完成的调用，不转发参数流。调用前的文字可能已按普通正文流出；它不授予任何权限，终态只保留最终回答。调用开始后再附正文、混入其他调用或结构错误，均不能激活视图，也不触发补救推理。Pi 在工具调度和持久化之前把调用换成回答。停止仍是中止；提供方报错或交付截断按错误结束，不记作成功回答。

仍兼容精确匹配本轮边界的旧交付。新回答流中，agent 把可能的开围栏和代码首行一起暂扣，也短暂保留可能是引导的首行（最多 64 个 UTF-16 单元）。单行短答可能到完结才显示，较长的回答则可能在识别到程序前已开始显示。遇到程序开头时，余下内容等到终态再判；停止时不放出暂扣的开围栏或程序。这些判断都不授予显示权限。

**按需查看原文。** 无授权的新文字回答若是独立且能完整解析的内联 `Collection` 程序，即使问题要求源码，也不能猜测意图。只认裸程序或单个完整围栏，允许前面有一行在上述 64 单元范围内的短引导。不从教程、字符串或多个代码块中摘取片段。正文只留「清单未显示，可直接逐行输入。」这不算成功交付清单。明确用 `source` 交付的源码和普通示例仍完整展示，不重新判定已有历史。

只有已登录拥有者的清单客户端能读到 `originalReplyId`。用户主动查看时才调用 `sessions.originalReply(sessionId, originalReplyId)`（`POST /api/sessions/:id/original-reply`，正文 `{ originalReplyId }`，同源且须通过 CSRF 检查，不缓存）。把返回的 `{ text }` 当纯文本逐字展示、复制，保留引导、围栏和空白；不要渲染 Markdown，也不作为新答复。Pi 用独立的私有非消息条目存放原文，仅限当前分支仍可见的对应回答取回；会话正文、分享、搜索、导出和后续模型输入均不带原文。

保留了对应回答和私有条目的主人私有克隆是独立副本，删除源会话不会撤销副本。分享访客只看到按自己 Web 语言显示的提示，拿不到标识或原文。普通回答不翻译。

**当前稿。** 已完成的助手消息可能带 `bangentView: { version: 2, program, id? }` 或 `bangentProposal`。只渲染[校验通过的视图](../packages/protocol/src/view-program.ts)，否则保留正文。旧版控件和没有 `id` 的视图只能本地试改。不要依据历史消息提交。以快照中 Pi 当前分支的 `view.currentAnswer` 为准；SSE `bangent_answer` 用 `currentAnswer` 替换当前稿，值为 `null` 时清除。稿中的 `values` 按字段 `name` 覆盖初值。`proposal` 只是提议，尚未生效。

**逐行填写。** 支持可勾选有序集合的客户端在每次 v2 读取时另带一个 `collections=1`（`createClient({ collections: true })`）。否则集合只读正文，SSE 清除原当前稿。若有 `interactiveUnavailable: true`，保留正文，并告知填写区不可用、可以直接回复文字。没有信号时不要猜测原本想展示什么。

`$items = []` 绑定 `Collection($items, "标签")`，从空集合开始。每个视图最多一个这样的字段，须有匹配的当前稿才可用。按顺序整项提交 `[{ text, checked }]`，最多 24 行。去掉纯空行和本地行标识；每行文字去首尾空格后按单行文本输入校验（1–160 个 UTF-16 单元），保留重复和布尔勾态。非空无效行不得静默丢弃。已提交的集合可发送 `[]` 明确清空，初始空值不算修改。集合视图只接受手改，不接受替换提议。核对、Pi 用户消息和后续当前事实都用同一组 `☐` / `☑` 逐行文本或明确的零项计数。

**防止串稿。** Pi 看回答是否明确给出整份视图，不判断话题是否改变。新视图可以替换未确认的稿。确认过修改后，另一份整稿只能本地试改；字段标签重叠或校验失败时只显示正文。此时旧稿脱离：拥有者保留已确认值和仍可用的撤销操作，待确认的提议失效。Pi 不再把旧值作为当前事实注入，也不再把提议绑定到旧稿，直到拥有者再次提交手改或执行撤销。纯文字回复和原样重放已确认的视图都不会让它脱离。

**发送手改。** 未发修改不进同步草稿。用户明确发送时，`POST /api/sessions/:id/prompt` 同时提交 `requestId`、`text`（只放普通输入，可为空）、可选的 `attachments`、`answerEdit: { id, revision, changes: [{ name, value }] }` 和 `behavior: 'answerEdit'`。SDK 的 `sessions.prompt` 自动设置此模式。不能带命令或排队。用 [`answerEditText`](../packages/protocol/src/current-answer.ts) 预览，结果为空则不提交。Pi 在输入后追加可读的修改内容，记入会话后返回 `{ disposition: 'started' }`。

**清理草稿。** 仅 `answerEdit` 模式可带 `draftBase`：发送方上次恢复或成功同步的普通草稿，按原样 UTF-8 文本（含空白和可见文件引用）计算 SHA-256 小写十六进制摘要。不确定时省略。预览和附件不参与。重试沿用原值。首次接纳时只清除匹配的草稿；省略摘要时沿用原有的同句检查。摘要不进入 Pi 消息。

**应用或撤销。** 用户确认后，`POST /api/sessions/:id/answer`（SDK：`sessions.changeAnswer`）提交 `id`、`revision`、`requestId`，另带 `action: 'accept'` 和 `proposalId`，或 `action: 'undo'` 和 `undoId`。只引用当前可用的操作，不回传替换值。两者都追加可读记录并返回 `{ currentAnswer }`，不请求模型。撤销只恢复该项原值；后来手改同一项并发送后，原撤销操作失效。

两种写入都用当前稿的 `id` 和 `revision`，每次操作新建 `requestId`，仅原样重试时复用。请求被拒或服务端不支持时，保留未发修改，不可改成只发正文。遇到 `409`（如忙碌或版本过期），重读当前稿再核对。

## 配置

- `BANGENT_PROVIDER` 取值为 `fake` 或 `pi`。不设置时为 `fake`；部署模板设为 `pi`。`fake` 让真实的 Pi 运行在本机的桩模型上，无需密钥也能测试工具、会话和扩展（[0004](decisions/0004-local-provider.md)、[0013](decisions/0013-pi-in-the-server.md)）。
- Pi 的 agent 目录是 `platform` 项目，即 `<workspace root>/platform`；如果设置了 `PI_CODING_AGENT_DIR`，则使用它指定的目录。其中 `settings.json` 指定默认模型，`models.json` 添加自定义服务商和模型。设置页修改的就是这两个文件，在该项目里的会话也可以修改它们（[0008](decisions/0008-pi-agent-config.md)、[0014](decisions/0014-platform-project.md)）。
- 密钥放在 agent 服务的环境变量里，Pi 读取它们，就像 CLI 读取 shell 环境一样。内置服务商只需设置它的标准变量；其他密钥在 `models.json` 里以 `$NAME` 引用。工作区里的任何文件，sandbox 命令都能看到（[0025](decisions/0025-the-platform-project-runs-commands.md)、[模型配置](local-auth.md)）。

## 账号与访问

- **只有一个 owner。** 还没有账号时，第一次访问 `/setup` 的人创建账号，之后注册关闭（[0007](decisions/0007-owner-account.md)、[0011](decisions/0011-first-visit-signup.md)）。
- **浏览器和 Android** 用 cookie 会话登录。每个写请求都检查同源，并携带 CSRF token。
- **Bearer 密钥。** `bangent` 扩展使用 owner 的 bearer 密钥；每条 sandbox 命令拿到的密钥只能访问它所在的聊天（[0021](decisions/0021-platform-client.md)、[0022](decisions/0022-agent-service.md)）。
- **共享会话。** 共享的会话无需登录即可通过 `/api/shared/sessions/:id` 读取。
- **项目文件。** 首次发送前，owner 可用 `GET /api/projects/:projectId/files`（`dir` 或 `q`）浏览和搜索，用 `GET /api/projects/:projectId/preview`（`path`）预览。agent 直接解析项目目录，不创建会话或启动 Pi。共享链接和会话专用密钥不授予访问权限。最近修改及其来源对话仍只在会话接口中返回。

## 存储

| 位置 | 内容 | 挂载方 |
| --- | --- | --- |
| `/data` | WAL 模式的 SQLite（账号、会话索引、上传、用量）和附件文件 | server、agent |
| `/workspace` | 每个顶层目录是一个项目；`platform` 存放 Pi 的配置和会话文件 | agent、sandbox |
| `sandbox-*` 卷 | sandbox 的 `/usr`、`/etc`、`/var`、`/opt`、`/home`、`/root`：agent 安装的软件和登录状态 | sandbox |

数据库迁移是只进不退的 SQL 文件，位于 `packages/internal/src/db/migrations`，用 `PRAGMA user_version` 记录进度。用量记录在会话删除后仍然保留（[0028](decisions/0028-usage-is-recorded.md)）。agent 使用一段时间后，sandbox 会和原始镜像不同；删除它的卷即可重置。镜像只包含产品运行必需的内容（[0018](decisions/0018-the-image-is-the-runtime.md)、[0020](decisions/0020-runs-survive-a-deploy.md)）。备份和升级见 [README](../README.zh-CN.md#备份与升级)。

## 代码

```
apps/web ──► packages/sdk ──► packages/protocol
apps/web/server.ts ──► packages/server ──► packages/internal, packages/protocol
packages/agent ──► packages/internal, packages/protocol, packages/sandbox (client),
                   packages/pi-extension-bangent
apps/android       使用同一套 HTTP 和 SSE API
```

- `packages/protocol` 和 `packages/sdk` 在运行时只互相导入，因此任何 JavaScript 运行时都能加载它们。
- 运行时代码优先使用 Bun 的 API，而不是 `node:` 内置模块。这两条规则都由 `scripts/check-server-boundary.ts` 检查（[0024](decisions/0024-bun-over-node-builtins.md)）。
- `packages/internal` 放 server 和 agent 共用的代码：数据库、HTTP 工具函数、agent 连接和平台密钥。
- 页面只通过 `packages/ui` 使用组件，它对 UI SDK 做了唯一一层封装（[0026](decisions/0026-ui-sdk-owns-every-widget.md)）。样式用 StyleX，基于共享 token；页面规则见 [DESIGN.md](../DESIGN.md#page-rules)。
- 两个客户端按同一套规则发送提交：用同一个请求 ID 重发，直到收到回应、被拒绝或看到回执。`packages/sdk/src/delivery.ts` 和 `apps/android/.../data/Delivery.kt` 分别实现这套规则，`packages/sdk/test/delivery-scenarios.json` 是两边测试共用的契约（[0031](decisions/0031-a-receipt-is-kept-in-the-session-file.md)）。
- 技术栈和它排除的层见 [0001](decisions/0001-stack.md)。
