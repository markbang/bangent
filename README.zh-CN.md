# bangent

[English](README.md) · 简体中文

Bangent 是一台由你自己托管、供 [Pi](https://pi.dev) 使用的个人电脑。从 Web 或 Android 发起任务，把项目文件和会话留在自己的实例里，按需使用自己的设备执行命令。每个实例只有一位使用者。项目仍处于早期开发阶段。

- **[部署到自己的 Cloudflare 账号](docs/cloudflare.zh-CN.md)**：设备全部关机也能聊天、处理云端文件。需要终端、GPU 或扩容时再[配对设备](docs/node.zh-CN.md)。本机确认后即可直接运行命令，也可选用 Docker 隔离。不需要官方账号或公共中继。
- **[单机 Docker Compose](#部署)**：保留持久 Linux 沙箱、本地 Pi 会话文件与 CLI 扩展。这是独立的部署方式。要[迁移已有项目](docs/cloudflare.zh-CN.md#从-compose-迁移)，请先备份。

下文运维示例针对 Compose。Worker 的配置、工具兼容性与限制见 Cloudflare 部署指南。

## 回来就知道哪条对话需要你

离开页面后，Pi 会继续工作。再打开 Web 或 Android，对话列表会标出待确认的请求、新回复和失败的任务。看到最新结果后，其他设备上的标记也会消失。主动停止不算失败，新一轮会替代上一轮的标记。这里的提醒只在应用内显示，不需要系统通知权限。

想在锁屏时也收到提醒，可选用 [ntfy](https://ntfy.sh/)，默认关闭。在手机的 ntfy 客户端订阅一个有访问控制的私有主题，在 `deploy/.env` 中设置 `BANGENT_NTFY_URL=https://你的服务器/主题名`（主题名用英文字母、数字、下划线或短横线）和 `BANGENT_NTFY_TOKEN`（仅发布权限），执行 `docker compose up -d --wait agent`。请勿将令牌写进网址。

仅当管理员的未分享、未归档对话有新回复或失败且 15 秒后仍未读时，agent 才会尝试发送。ntfy 服务可见提醒时间和结果类型，不会收到项目名、标题、正文或对话链接。已读、分享、归档、删除或启动新一轮都会取消尚未发出的提醒。临时错误每分钟重试一次，结果产生 10 分钟后过期。网络中断可能导致漏发或重复，手机通知不等于已读。

## 在网页里修改回答

试试问「周六想去湖边玩一天，出发时间还没定，怎么安排好？」看模型的回答，你可能会收到一段文字，也可能看到能调整的行程。

如果出发时间能改，可以先试试 10:30。试改只在当前页面生效，不会请求 Pi，也不会随消息草稿同步。点**将修改带入消息**，核对或移除修改，再决定是否发送。只有发送成功，带入的修改才会记入对话并更新当前行程。如果行程已变，请重新核对后再发。

问「下雨怎么办？」不代表同意改行程。如果 Pi 提议把下午散步换成参观博物馆，先核对要改的项目和新值，再点**应用修改**。**撤销修改**可用时，只恢复这一项的原值，不会改回出发时间。这两个按钮都不会请求模型。

只有带**将修改带入消息**按钮的回答能发送修改；发送或应用过修改后，同一对话里的新任务只能本地试改或查看文字，想单独提交新任务的修改时，可以另开对话。

bangent 支持 [Open Intelligent UI](https://github.com/thesysdev/open-intelligent-ui) 的一个子集：短文本和数字输入、勾选、单选和本地计算。控件不能运行代码、打开链接或请求外部数据。旧版客户端以文字显示新回答。中途停止或控件无法显示时，保留已有正文；没有正文时提示重试。明确索取的代码仍按代码显示。

## 在对话里安排提醒

在未分享的对话里说「20 分钟后提醒我检查发布结果」「每天早上 9 点给我看这个项目的进展」或「markbang/bangent#58 的 CI 跑完告诉我」。确认时间或目标后生效。在原对话问「这里有哪些安排？」或说「取消日报」即可。Web 和 Android 会发送设备时区，日报沿用确认时的时区。

agent 保存安排，到点后等原对话空闲再留一条消息，不会自动发起模型请求。停机错过的日报只补一次。分享、归档或删除目标对话会取消其中的安排。日报检查同账号、同项目最近最多三个其他私有空闲对话，首次看过去 24 小时，之后只**摘录复制**有更新的最新回复，没有变化就不发。在 Web 点标题可回到来源对话。删除来源无法撤回已送达的摘录。在原对话说「把日报改到上午 10 点」，改时间不会重复发送旧摘录。

「CI 跑完告诉我」只报一次。要在失败后继续跟踪，可以说「帮我盯这个 PR 到必跑检查全绿，别合并」。每个提交的失败只报一次，消息会列出未通过的必跑项，有可用的详情链接时可直接点开。只有当前提交的所有必跑状态检查都明确成功才算完成，跳过和中性结果不算成功。同一应用报出多次同名必跑检查时，会继续等待明确结果。PR 关闭或已合并、目标分支没有必跑检查或无法核实要求时，会停止跟踪并说明原因。

在原私聊里说「暂停日报」或「恢复跟进 PR #58」。在 Web 端也可以打开**… → 持续跟进**，查看哪些正在运行、哪些已暂停，选中对应项后确认「暂停」「恢复」或「取消跟进」。暂停时保留安排，停止检查和投递。恢复后只看最新提交，不重复提醒已报过的失败；日报按原时区从下一个约定时间继续，不补发。暂停不延长 24 小时上限，超时后恢复只发一次到期说明，随即结束跟进。取消则直接移除这项安排。

CI 跟踪仅限拥有者。请先在远程沙箱内安装较新的 [GitHub CLI](https://cli.github.com/)，再从 Compose 目录执行 `docker compose exec sandbox gh auth login`。每两分钟只读检查一次，最长 24 小时。单次跟踪用 `gh pr checks`，持续跟踪用 `gh api` 读取 PR、检查、分支保护和生效规则。两者都不会合并、重跑检查或部署。普通提醒和日报无需连接 GitHub。

## 换个对话，接着做

同项目新开未分享的对话，直接问「上次做到哪了？」即可，不用记命令。为了马上接上进度，Pi 会参考同账号、同项目最多三个近期未分享对话的已完成回复摘录（每个约 1,000 字符，取自对话末尾 128 KiB），跳过归档、删除和运行中的对话。

还可以问「当时在哪个对话里说的？给我原文链接。」近期回复和匹配的记忆摘录会带上来源对话链接，方便回去核对。只有汇总时，不一定能定位到某一条对话。链接不会开启分享，也不会改变访问权限。复制对话或从中创建分支后，仍能在新对话里读到继承的历史，但只有新增的消息才会作为这个对话的近期回复或用于提取新的长期记忆。

长期记忆由 agent 内的 [pi-codex-memory](https://github.com/buYoung/pi-packages/tree/main/apps/pi-codex-memory) 自动整理。默认在成功回复、空闲 90 秒后，将最近的用户和助手文本发给该对话的模型，不直接提取工具结果或思考内容；整合时还会发送已有项目记忆。**会消耗模型额度**，每个账号的每个项目每天（UTC）最多调用 12 次。设 `BANGENT_MEMORY_IDLE_MS=0` 并重启 agent 可关闭长期记忆的生成和召回，不删除已有记忆，也不影响即时接续。

未分享的对话会自动参考项目摘要和相关摘录，不会多出聊天消息。SQLite 和 Markdown 副本保存在 agent 数据库旁的 `project-memory/`。分享、归档或删除来源对话会移除它的自动记忆并使汇总失效；通过 Bangent 删除项目会清空项目记忆。已发给模型或被其他对话引用的内容无法撤回。

想亲自确认交接内容时，可选用 `/handoff` 起草，或用 `/brief` 手写、修改和清空。人工交接优先于自动记忆，会随项目内的每次请求发送给模型，包括已分享的对话。删除对话保留交接，删除项目会清除它。聊天和交接中都请勿写入敏感信息。

## 让项目沿用你的习惯

说「以后周报先写风险」，核对项目和措辞后确认。换一个私有对话，也可以问「这个项目记住了哪些偏好？」、说「以后改成先写进度」或「取消周报的格式偏好」。临时说「这次先写结论」会覆盖本次默认值。偏好不代表操作授权。

每个账号在每个项目最多确认十条偏好，每条最多 200 字符。关闭自动记忆后仍生效，删除原对话会保留偏好，删除项目会一并清除。移除偏好意味着不再默认沿用，不会抹去原来的对话、交接或记忆摘录。

## 找回其他对话里做过的文件

新开私有对话，说「接着改上次那份周报」。Pi 可以按需查找最近修改的文件，拿到相对路径和来源对话链接，再读取当前文件。查找本身不返回文件内容或对话标题。

在网页端选好项目后，发送首条消息前就能打开**文件**，浏览、搜索或预览项目文件。草稿会保留，浏览不会创建对话或启动 Pi。

在对话里打开**文件 → 最近修改**，点文件名预览，或点旁边的图标回到修改它的对话。打开的是项目里现在的文件，不是历史版本。

这里最多显示四个不同路径，来自同账号、同项目最近八个私有空闲对话末尾各 128 KiB 中成功执行的 Pi `write` 和 `edit` 操作。已分享、归档或删除的对话不参与，Shell 命令和上传也不计入。不额外保存文件或对话副本。

## 部署

需要 Linux/amd64、Docker Engine 28+（[回环端口的隔离说明](https://docs.docker.com/engine/network/port-publishing/)）和 Compose v2。以**已正式发布的 [Web Release](https://github.com/markbang/bangent/releases/latest)**（`vX.Y.Z`）为准，不要凭 Git 标签或单个镜像安装。`v0.14.0` 已中止。GHCR 的 `:latest` 冻结在 `v0.13.2`，不会跟随 GitHub Latest 更新。不需要编译源码、域名或反向代理。

1. 从**同一个正式版**下载 `docker-compose.yml` 和 `env.example` 到新建的 `deploy/` 目录，对照发布页核对附件的 SHA-256。

   ```sh
   cd deploy
   unset BANGENT_VERSION
   cp -n env.example .env && chmod 600 .env
   ```

   运行两次 `openssl rand -hex 32`，将两个不同的结果分别填入 `.env` 的 `BANGENT_AGENT_TOKEN` 和 `BANGENT_SANDBOX_TOKEN`。模型密钥也填在这里，例如 `ANTHROPIC_API_KEY`；不使用密钥试用时设 `BANGENT_PROVIDER=fake`。

   **安装 v0.13.2** 时，把旧附件生成的 `.env` 中的版本行改为 `BANGENT_VERSION=v0.13.2`（仓库模板已锁定此版本）。带 `images.json` 的正式版保留 `BANGENT_VERSION=` 空值，使用已验证的三个清单摘要。显式版本会同时覆盖三个镜像。

2. 用 `docker compose config --images` 确认只有 `bangent-server`、`bangent-agent` 和 `bangent-sandbox`，且三个摘要或所选正式版本完全匹配。不符就停止。确认后运行：

   ```sh
   docker compose pull && docker compose up -d --wait --pull never
   ```

3. 打开 <http://127.0.0.1:3000/setup> 创建管理员。**第一个访问者可以注册为唯一管理员。** 远程服务器请先用 `ssh -L 3000:127.0.0.1:3000 user@your-server` 建立隧道。默认只有网页端口绑定在宿主机回环地址上，可通过 `PORT` 更改。注册完成后，再按需接入自己的 HTTPS 反代，覆盖客户端传入的转发头、关闭流式响应缓冲。不要对外开放 `agent` 或 `sandbox`。

`server` 负责网页鉴权，`agent` 运行 Pi，`sandbox` 执行可以联网和使用 `sudo` 的工具命令。沙箱可读写 `/workspace`，包括 `platform/` 及其会话，但不挂载 `/data`，也不继承模型密钥。不要把密钥贴进聊天或写进项目文件。详见[模型配置](docs/local-auth.md)。

## 备份与升级

在 `deploy/` 运行 `docker compose stop`，将 `.env` 和所有项目卷备份到**仓库外的私有位置**后，再运行 `docker compose start`。`bangent_data` 保存账号、附件和会话索引，`bangent_workspace` 保存项目和 Pi 会话，`bangent_sandbox-*` 保存已安装的软件和登录信息。除非要删除这些数据，否则不要运行 `down -v`。

升级前先读目标 Web 正式版的说明。停写并按上文备份（包括旧 Compose 文件），保持服务停止。保留已有 `.env`、卷名和反代配置。换用正式版的 Compose 附件，合并新增配置；使用摘要锁定的附件时，**把旧的 `BANGENT_VERSION=latest` 改成 `BANGENT_VERSION=` 空值**，若沿用兼容的旧模板则写入确切的正式版本号。清除 shell 中的版本覆盖，重复第 2 步，一起切换三个服务。

**无法确认所有持续跟踪都已结束，就不要直接降级。** 先在新版各原对话取消跟踪或等其结束。若已误退，先升回新版处理，在旧版等待不会清除。回退前先检查敏感分享、停写并备份。恢复上一正式版的 Compose 文件和配置（用确切版本号替代 `latest`）；若数据变更不兼容，恢复配套的卷备份，再重复第 2 步。

`bangent_sandbox-*` 持久化卷（`/usr`、`/etc`、`/var`、`/opt`、`/home`、`/root`）用于在升级期间保留沙箱内自行安装的软件与登录态。由于 Docker 只会在命名卷首次为空时从镜像填充内容，新版 `bangent-sandbox` 镜像中的系统级更新（例如 Node.js、`ca-certificates`、`ripgrep`、`fd` 或 `/etc/sudoers.d/bun`）**不会**自动覆盖已有的沙箱系统卷，常规升级仅更新 `/app`。如需在不影响 `bangent_data` 与 `bangent_workspace` 的前提下从新镜像重置沙箱系统卷（会清空沙箱内手动安装的软件与登录态），请在 `deploy/` 目录执行：

```sh
docker compose stop sandbox
docker compose rm -f sandbox
docker volume rm bangent_sandbox-usr bangent_sandbox-etc bangent_sandbox-var bangent_sandbox-opt bangent_sandbox-home bangent_sandbox-root
docker compose up -d --wait
```

## Android

`apps/android` 是使用 Kotlin 和 Material 3 编写的原生客户端，连接同一套 API：填写实例地址、登录，然后浏览会话并对话。构建方法见 [Android 说明](apps/android/README.md)；推送 `android-v*` 标签后，带签名的安装包会发布到 Releases 页面。

## 本地开发

安装 Bun 1.5.0 和 Node.js 24.22.3（CI 与容器镜像基线；最低要求 22.19+）后，运行：

```sh
bun install --frozen-lockfile
bun lint
bun dev
```

打开 <http://localhost:3000>。开发模式默认使用离线模型；工具仍然真实执行，未设置 `BANGENT_SANDBOX_URL` 时会**直接在宿主机运行**。要使用真实模型，请通过进程环境提供模型密钥，并以 `BANGENT_PROVIDER=pi bun dev` 启动。

[贡献指南](CONTRIBUTING.md) · [架构](docs/architecture.zh-CN.md) · [平台客户端](docs/platform-client.md) · [安全报告](SECURITY.md) · [MIT 许可证](LICENSE)。内置 Geist 字体保留自己的 [SIL Open Font License](apps/web/public/assets/geist-1.9.2/OFL.txt)。
