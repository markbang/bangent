# 在自己的 Cloudflare 账号部署 Bangent

[English](cloudflare.md) · [架构](architecture.zh-CN.md) · [Pi 运行时](runtime.zh-CN.md) · [节点安装](node.zh-CN.md)
**[Home、全局技能和 Pi 扩展](pi-resources.zh-CN.md)**：全局配置固定在 `Home`，在「设置 → Pi 扩展」启用云端适配器。


每个实例只有一位使用者。Cloudflare 保存对话和项目，并接入你的设备。不需要官方账号、公共中继、常开主机或入站端口。没有在线设备也能聊天、搜索和编辑云端文件。**执行命令**需要一台在线的已配对设备。在本机授权后可直接使用主机，也可选用 Docker 隔离。原有 Compose 可以独立保留，无需就地升级。

## 首次部署

1. 使用自己的 Cloudflare 账号，开通 Workers Paid、R2 和 workers.dev 子域名。机器上安装 Git、Bun 1.5.0+、Node.js 24.22.3（至少 22.19）。部署 Worker 不需要 Docker 或模型密钥。
2. 在仓库根目录运行以下命令。第一次部署前检查 [wrangler.jsonc](../wrangler.jsonc) 中的 Worker 名 `bangent` 和私有桶 `bangent-files`。如果名字已被其他应用使用，请改成独立名称，并同步修改建桶命令；不要覆盖旧应用，不要开启 R2 的公开访问。

```sh
bun install --frozen-lockfile
bun run cloud:test
bun x --no-install wrangler login
bun x --no-install wrangler whoami
bun x --no-install wrangler r2 bucket create bangent-files
bun run cloud:deploy
```

3. 首次发布会创建四个 SQLite Durable Object 类并上传 Web 静态资源。没有使用者或初始化凭证时，站点返回 503，不开放注册。**仅新实例**：用密码管理器生成并保存一段随机初始化凭证（推荐 64 位随机十六进制字符），在以下命令的交互提示里输入。不要把凭证放进命令参数、网址、工作区或对话。

```sh
bun x --no-install wrangler secret put BANGENT_SETUP_TOKEN
```

4. 打开发布输出中的 HTTPS 地址，进入 `/setup`。输入邮箱、独立的强密码（至少 16 个字符）和初始化凭证。创建成功后自动登录，初始化入口永久关闭。此时可执行 `bun x --no-install wrangler secret delete BANGENT_SETUP_TOKEN`。`/api/health` 在初始化前返回 503，之后返回 `{"ok":true}`，不代表模型或设备可用。

**升级已有实例：** 保留原有 `BANGENT_OWNER_EMAIL` 和 `BANGENT_OWNER_PASSWORD`，无需初始化凭证。有效的这对 Worker Secrets 始终优先，并会替换网页创建的账号；删除它们不会恢复旧账号或重新开放初始化。忘记网页密码时可由部署者设置这对密钥接管登录。轮换登录信息会使原有登录失效，设备凭据须单独撤销。

## 在网页配置模型

首次登录没有可用模型时，会直接进入「设置 → 模型供应商」。此后添加、测试、编辑或删除供应商都不需要重新部署。

1. 填写名称、API 协议、供应商给出的 HTTPS Base URL 和 API Key。OpenAI Responses 和 Chat Completions 通常使用 `https://api.openai.com/v1`，Anthropic Messages 使用 `https://api.anthropic.com/v1`，Gemini 使用 `https://generativelanguage.googleapis.com/v1beta`。使用中转服务时填写它自己的地址，保留版本前缀，不要附加 `/responses`、`/chat/completions`、查询参数或密钥。可添加自定义请求头，例如 `X-Tenant`；认证头由系统设置。
2. 点击「获取模型」并选择要使用的模型，或每行手动填写一个模型 ID。每个实例最多 32 个自定义供应商，每个最多 256 个模型和 12 个自定义请求头。「测试连接」仅向第一个模型发送简短请求，可能计费；获取和测试不会保存配置。
3. 保存后开始对话。在「默认模型」中可切换新对话使用的模型。编辑时密钥和请求头的值留空表示保留；更换地址或协议后必须重新填写。修改地址会影响该供应商下现有对话的后续请求，若只想用于新对话，请另加供应商。删除供应商保留历史，旧对话需手动选择其他模型才能继续。

已有 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY` 仍可使用，在网页上只读。自定义密钥和请求头值加密保存，不随项目备份导出；请保留私有 R2 对象 `private/provider-key-v1`，不要对它配置过期规则。Android 使用同一 HTTPS 根地址和登录信息，供应商、设备和存储通过网页版管理。

多账号时请在建桶、发布和设置密钥前设置同一个 `CLOUDFLARE_ACCOUNT_ID`。本地调试可在未跟踪的 `.dev.vars` 设置测试邮箱、随机密码和 `BANGENT_PROVIDER=fake` 后运行 `bun run cloud:dev`。模拟模型能调用真实工具，只能用于隔离测试，不能用于公网实例。不要把生产设备配对到测试实例。

### 按模型调整思考与上下文

在「设置 → 默认模型」下展开「模型参数」。选择要配置的模型，不必把它设为默认模型。按供应商实际支持的范围填写上下文窗口（4,096–10,000,000 个 Token）和最大输出，勾选可用思考等级并从中选择默认值。点击「保存」。参数按供应商和模型 ID 分开保存，也可单独恢复默认值。新对话使用默认等级，已有对话保留仍然可用的选择；运行中的任务不会中途切换。窗口会影响自动压缩，调大数字不能突破上游限制。详见[运行时说明](runtime.zh-CN.md)。

## 跨项目和设备使用环境变量

1. 在每台可信计算设备上将 `bangent-node` 升级到 0.3.0 或更高版本并重启，保留原配对。配置变量后，自动调度会跳过旧节点；指定旧节点时会拒绝执行，不会静默换机或丢掉变量。
2. 打开「设置 → 全局环境变量 → 添加变量」。例如要用 GitHub CLI，输入变量名 `GH_TOKEN`，在值栏中粘贴权限最小的专用令牌。不要放进聊天或命令文本。每台设备的实际执行环境都需要安装 `gh` 并能访问 GitHub；默认 Docker 镜像不含 `gh`，默认网络关闭。
3. 切换项目或设备，在终端运行 `gh api user --jq .login` 核对账号，不要打印令牌。变量值只能替换或移除，从下一条新命令生效，不会撤回已发送的值。

**所有项目执行的命令、子进程和接单设备都能读取明文。** 只接入可信设备和代码。完整值的输出遮盖不能阻止文件写入或主动外发。变量最多 32 个，值为 1–4,096 字节的单行文本，部分系统名称保留。它们加密保存在 Computer 中，不随项目备份导出；请保留私有 R2 对象 `private/command-key-v1`。Worker 的 `GITHUB_TOKEN` 只用于跟踪 CI，不会自动下发给节点。详见[节点指南](node.zh-CN.md)。

## 用两台设备验收

Pi 工作时，普通发送会引导当前任务（`steer`）；Web 的 Alt+Enter 或 Android 的时钟按钮会等当前任务完成后再发送（`followUp`）。

1. 不启动节点。让 Pi 创建 `notes/hello.md`，改一行，在手机上预览。新开同项目私聊，再读这份文件。
2. 在「设置 → 设备与存储」生成一次性配对码（10 分钟有效），按[安装指南](node.zh-CN.md)在第一台机器启动节点。选择项目和该节点，保存。让 Pi 在终端运行 `cat notes/hello.md > result.txt; sleep 5; echo done`，关闭页面再进入。检查输出和提交后的 `result.txt`。
3. 关掉第一台设备，确认仍可预览云端文件。配对另一台设备、切换项目选择、运行 `cat result.txt`。再用 `sleep 90` 测试停止。切换只影响新任务，不能搬迁运行中的进程。状态不确定时先检查原容器和副作用，不要直接重试。
4. 在两个私聊中测试项目偏好、简报、查看或忘记记忆来源、附件与提醒。分享链接仅展示允许公开的文本。旧版 CLI 插件、宿主机 `.pi` 配置、持久 root 沙箱不在 Worker 上执行；可用工具、定时任务和恢复规则见[运行时说明](runtime.zh-CN.md)。

## 存储与容量

- Pi 和客户端按相同项目 ID 读取已提交的文件清单。一个项目同时只有一个可续期写租约。命令结束后节点按差异提交内容、删除和可执行位；非零退出也可能产生文件。目录挂载和卷不属于同一提交。版本列表记录最近 20 次变更统计，不是历史内容快照；要恢复内容请使用备份。
- **Home 默认使用现有私有 R2 桶（`OBJECTS`）**，小文件也会写入。路径和版本仍由工作区 Durable Object 管理。升级后，原有云端小文件会在后台自动补存。不要为 `workspaces/` 设置过期规则。R2 是在线存储，不代替备份。
- 其他项目默认由工作区 Durable Object 按内容哈希将不超过 256 KiB 的文件存入 SQLite，已有 Computer FS 文件原地读取。较大文件和附件存入 R2。工作区单文件及单条会话归档上限 16 MiB；附件上传上限 10 MiB，模型单次输入最多 20 个附件、合计 8,000,000 字节。云端 grep 只在不超过 256 KiB 的文本中做字面匹配，最多返回 100 条；大型检索请用节点。依赖缓存、`.git`、链接与路径规则见[节点指南](node.zh-CN.md)。
- 在项目设置里移动文件到在线节点的贡献卷、S3 或迁回云端。先复制、读回并校验 SHA-256，再切换位置。同项目同内容的文件共享位置；修改后的新内容默认写回云端。移动不是复制备份。仅存于离线卷的内容不能从云端读取，也可能阻止另一台节点检出。**撤销设备、改卷名或更换 S3 前先迁回并备份。** 设备仅通过配额贡献容量，不会自动接管其他项目。页面分别显示在线和总配额，不代表物理剩余空间。
- 主机命令使用本机账号的文件、凭据和网络权限，选中的已有目录直接指向原文件。Docker 模式对已有目录只读挂载，默认禁用网络。私有卷按项目划分，可放在宿主已挂载的 NAS 上。已有目录、卷、Node 状态和缓存不属于项目归档，需独立备份。

## 可选连接与成本

通过 `bun x --no-install wrangler secret put 名称` 添加需要的配置；模型密钥、令牌和存储凭据不要传给节点。

| 名称 | 用途 |
| --- | --- |
| `GITHUB_TOKEN` | 仅给目标仓库的只读访问，用于 PR、检查、状态及规则查询。无法验证必跑检查时停止，不会误报通过。 |
| `BANGENT_NTFY_URL`、可选 `BANGENT_NTFY_TOKEN` | 私有 `https://host/topic`，未读结果约 15 秒后发送通用通知，不含对话正文。 |
| `BANGENT_NOTIFY_URL` | HTTPS Webhook，发送会话 ID、事件和去重 ID，不保证送达。 |
| `BANGENT_S3_URL`、`BANGENT_S3_REGION`、`BANGENT_S3_KEY`、`BANGENT_S3_SECRET` | HTTPS 桶根地址（不带凭据、查询或重定向）和 SigV4 凭据。只授予该桶 `bangent/` 前缀的读、写、删除权限。 |
| `BANGENT_MEMORY_SUMMARIES` | 设置为 `off` 可关闭新的模型记忆摘要；不会清除已存记忆，也不关闭近期摘录。默认空闲约 90 秒后生成，每项目每天最多 12 次尝试（UTC）。 |

Workers Paid 的月费不是费用上限。分别查看应用「用量」中的模型用量估算、「设备与存储」中的项目和附件字节数、Cloudflare 控制台中的 Worker CPU、Durable Objects 请求/时长/SQLite 读写及 R2 容量和操作。为账号设置预算提醒；模型服务、外部 S3 和自有设备另计。[Workers](https://developers.cloudflare.com/workers/platform/pricing/) · [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/pricing/) · [R2](https://developers.cloudflare.com/r2/pricing/)

- **会话**：可见标签页保持实时连接。切到后台会断开会话和列表两条连接、暂停读取用量，不会停止任务。返回时按游标补齐事件，无法续接时重新读取视图。等待回答时不轮询。定时任务、通知和正在执行的工作仍可唤醒 Worker。
- **设备**：空闲连接使用 WebSocket 休眠。节点推送输出和完成状态。长命令执行期间，Runtime 每分钟核对一次回执，只有命令结束或回执消失才唤醒 Pi。升级 Worker 并使用 `bangent-node` 0.4.0 及以上版本后，同一项目的连续命令可仅传输文件清单的变动部分。旧节点、重连和大范围变更会使用完整清单。从 0.6.0 起，双方均支持时可批量传输小文件，每批最多 128 个文件、512 KiB。旧版本以及从 S3 或设备卷下载时仍逐文件传输，两种方式都校验文件内容。

`bun run cloud:test` 用一万条会话和一万个文件测量本地 SQLite 读写，并非线上账单。首次升级需建立索引和计数。冷启动加载会话、读取完整清单及搜索文件内容的成本仍取决于数据量。

## 备份与恢复

仅恢复自己生成并妥善保管的可信归档。使用私密的本地目录，放在仓库、项目和同步盘之外。归档含原文，未加密。确保项目空闲、没有待答对话框、冷存储在线，暂停会产生写入的定时任务。通过密码管理器把 `BANGENT_URL`（HTTPS 根地址）、`BANGENT_OWNER_EMAIL` 和 `BANGENT_OWNER_PASSWORD` 注入当前进程环境。以下示例中的目录必须尚不存在。

```sh
bun run cloud:archive list
bun run cloud:archive backup ~/project-backup PROJECT_ID
bun run cloud:archive verify ~/project-backup
```

在另一套空实例上设置好模型并切换上述环境变量，执行：

```sh
bun run cloud:archive restore ~/project-backup Restored
```

逐项目导出当前文件、对话、草稿、回执、附件、用量、简报、偏好、记忆和运行时定时任务。恢复保留会话 ID，使用新项目和云端存储，不恢复分享权限、设备、密钥、原有存储位置及旧文件版本。重名和 ID 冲突会拒绝覆盖。恢复不是跨对象事务；中断后按提示检查并删除**新建的不完整项目**，等待清理完成再重试。核对文件、附件和任务，避免新旧实例同时发送提醒。

## 从 Compose 迁移

先完整备份并暂停原实例。取同一时点的 `/data` 和 `/workspace` 副本（含 SQLite、附件及 Pi 会话目录）。将以下示例路径换成副本的实际位置；最后一个参数始终是旧数据库中的绝对路径。

```sh
BANGENT_DATA=/backup/data BANGENT_WORKSPACE_ROOT=/backup/workspace BANGENT_OLD_ROOT=/workspace \
  bun run cloud:archive legacy ~/legacy-project /workspace/my-project
bun run cloud:archive verify ~/legacy-project
bun run cloud:archive restore ~/legacy-project Migrated
```

只迁移活动会话分支、草稿、已完成附件、用量、项目简报、偏好与普通项目文件；不回放任务，不迁移旧定时任务、插件、登录和自动记忆。忽略 `.pi`、`.env*`、`.dev.vars*`、`.git`、链接和常见缓存。其他文件或对话仍可能含敏感数据，导出前自行检查。Pi 文件位于旧根目录之外、格式不支持、存在超限内容时请保留原部署。验收前不删除旧卷；回退时停用新实例的任务，重新启动原 Compose。两边不会自动同步。

## 升级与故障排查

**回滚边界**：写入首个新格式小文件后，Worker 必须能同时读取 `local_blobs` 和 Computer FS（提交 `1db35bb` 或后续版本）。降级前先等运行中的命令结束。更早的版本无法读取新写入的项目小文件；如需使用，请用兼容版本导出，再恢复到独立实例。

备份、暂停任务、保留上一版本（提交号和 Worker 版本），在同一账号用原名称和绑定重新运行 `bun install --frozen-lockfile`、`bun run cloud:test`、`bun run cloud:deploy`。不要重置迁移标签、重建桶或重命名 DO 类。节点用匹配版本重装，保留状态目录。Worker 版本回滚不会回滚数据；不兼容的数据变更需在独立实例恢复归档。遇到 503 先检查使用者密钥；登录冲突请刷新登录；设备不可用请检查出站 WSS、`bangent-node check` 的结果、挂载选择和配额。没有在线设备不影响普通聊天。
