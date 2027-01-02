# Cloudflare 上的 Pi 资源与扩展

[English](pi-resources.md) · [部署](cloudflare.zh-CN.md) · [执行设备](node.zh-CN.md)

全局 Pi 配置固定使用云端项目 **`Home`**，无需选择或绑定。升级时沿用已有的 `Home`，缺失时自动创建；不能删除或改绑。旧版若曾选用其他项目，其文件不会移动，设备挂载会关闭。请核对 `Home` 中的资源，按需将原项目中可信的配置复制过来。这里的 Home 不是设备账号的主目录。

Home 文件不分大小，默认写入实例已有的私有 R2 桶（`OBJECTS`），无需另配桶或密钥。R2 写入失败时不会提交更改。Computer FS 保留不超过 256 KiB 的小文件副本，读取时校验内容。升级后，原有云端小文件自动分批补存到 R2。手动移到 S3 或设备卷的文件保留原位置，迁回 Cloudflare 时再写入 R2。清理时会删除不再被引用的 R2 对象。

## 使用文件

在 Home 项目的私聊里让 Pi 写入这些项目相对路径，或在该项目终端里复制文件。不要复制整个本地 `.pi`：项目文件、命令输出、备份和模型请求都不是存放密钥的地方。

| 资源 | Home 内的全局路径 | 单个项目内的路径 |
| --- | --- | --- |
| 指令 | `.pi/agent/AGENTS.md` | `AGENTS.md` |
| 技能 | `.pi/agent/skills/review/SKILL.md` 或 `.agents/skills/review/SKILL.md` | `.pi/skills/review/SKILL.md` 或 `.agents/skills/review/SKILL.md` |
| 提示词 | `.pi/agent/prompts/check.md` | `.pi/prompts/check.md` |
| 系统补充 | `.pi/agent/SYSTEM.md`、`.pi/agent/APPEND_SYSTEM.md` | `.pi/SYSTEM.md`、`.pi/APPEND_SYSTEM.md` |
| 开关和扩展入口 | `.pi/agent/settings.json`、`.pi/agent/extensions/` | `.pi/settings.json`、`.pi/extensions/` |

- 项目根指令自动加载。先审查仓库，然后在对应作用范围勾选**信任本项目的 Pi 资源**，才会加载项目技能、模板、系统补充和扩展选择。私聊的下一个空闲请求重新读取文件；正在运行和恢复的轮次保留原来的配置。资源不是操作授权。共享、归档对话不会加载这些资源；已发送的内容无法撤回。
- 指令依次选 `AGENTS.override.md`、`AGENTS.md`、`CLAUDE.md` 中首个非空文件。全局在前，项目在后。项目 `SYSTEM.md` 覆盖全局同名文件，不替换 Bangent 自身的系统规则；`APPEND_SYSTEM.md` 两级均追加。工作区没有宿主父目录遍历。
- 同名技能与模板使用项目版本。技能只把名称、描述、路径交给模型，需要时用 `read` 读取全文。也可发送 `/skill:review 检查本次改动`。在 YAML 头设置 `disable-model-invocation: true` 可不列入自动选择。模板例子：把 `检查 $1，关注 ${2:-回归}` 写入 `check.md`，发送 `/check src`。模板支持位置参数、`$@`、`$ARGUMENTS`、默认值和切片。只展开一遍，不作为 Shell 执行。
- 每层最多 128 个 UTF-8 文件、总计 512 KiB，单文件 64 KiB；超限或不可读会显示在设置里。指令最多 12,000 字符/层，技能清单最多 14,000 字符。给 Home 单独备份；还原到新项目后，核对文件并将所需配置复制回 Home。

最小 `SKILL.md`：

```md
---
name: review
description: 审查代码改动的回归风险
---
先列出行为变化，再逐条检查测试覆盖，引用文件和行号。
```

**设备挂载可选。** 不使用设备也能加载资源。在全局作用范围开启「在执行设备上挂载」前，将所有候选设备升级到 `bangent-node` 0.5.0+ 并重启客户端。所有项目的新命令会收到 `$BANGENT_HOME`，可用 `ls "$BANGENT_HOME/.pi/agent/skills"` 验证。只镜像技能目录（含脚本）、提示词和全局指令，不镜像模型、认证、扩展代码或 settings.json。最多 256 个文件，含路径共 1 MiB；超限、源文件不可用或无兼容设备时不启动任务。Docker 只读，主机为一次性副本，不写回；不会覆盖真实 `$HOME`。只给可信项目和设备开启。**在 Home 项目本身运行命令仍然检出整个项目。**

## 内置平台工具

Cloudflare 私聊默认提供 [`bangent`](platform-client.md)，不需要安装扩展、配置 API Key 或连接执行设备。可以直接说「在当前项目新建一个对话，让它检查测试覆盖，给我链接」。`session.start` 默认沿用当前项目，`session.send` 可追问，`session.read` 查看进度和回复。共享、归档对话不能发起平台调用。提供商配置和密钥仍由用户在设置中管理。

## 三个内置兼容适配器

在**设置 → Pi 扩展**中搜索、勾选。默认全局生效，也可为可信项目单独设置；取消项目覆盖可恢复跟随全局。开关写入对应 `settings.json` 的 `bangentExtensions`，例如 `{"bangentExtensions":{"pi-web-access":true,"pi-background-tasks":false}}`。也识别 `packages` 中的 `npm:包名`（包括带版本的字符串），以及 `extensions/包名.ts`、`extensions/包名/index.js` 或 `extensions/包名/package.json`。只有下列三个名字会选中内置实现；显式开关优先，`null` 跟随全局。**不会执行文件中的代码、安装 npm、运行上游代理，也不保证完整的 CLI、TUI 或插件 API 兼容性。** 目录中的其他文件只列出路径。

- [pi-web-access](https://github.com/nicobailon/pi-web-access)：`web_search`、`fetch_content`、`get_search_content`、`source_check`。查询会发给外部服务。默认 Exa MCP，可在 Home `.pi/agent/web-search.json` 设置 `{"provider":"brave"}` 或 `tavily`，对应 Worker Secrets `BRAVE_SEARCH_API_KEY`、`TAVILY_API_KEY`。只读公开 HTTPS 文本，不携带用户 Cookie，直接请求不跟随重定向，每次最多 1 MiB；最近 8 组结果按会话缓存。可选 `mode: browser` 需配置 `BANGENT_BROWSER_ACCOUNT` 和 `BANGENT_BROWSER_TOKEN`（Cloudflare Browser Rendering），调用前确认费用。`read_media` 使用在线设备上的 `pdftotext`（前 20 页）或 `ffmpeg`（指定秒数的单帧，需视觉模型），只处理可信项目文件，不提供登录浏览器或整段视频分析。
- [pi-background-tasks](https://github.com/ismailsaleekh/pi-background-tasks)：`bg_run` 释放对话，不释放设备和项目写租约；完成时留消息。用 `bg_status`、`bg_logs`、`bg_result`、`bg_kill` 管理，或在设备设置停止命令。每个会话最多一个后台 Shell、一个模型审查，保留最近 16 个任务；分享、归档或删除会请求停止。`bg_delegate` 是一次只读模型审查，不启动本地子进程；`fusion` 将任务发给 2–3 个模型，再由第一个模型比较、汇总。只发送确认的任务和最多 4 个小文本文件；额外调用先确认并计入用量。模型任务中断不重放，不支持上游认证子进程。命令可能有不可逆副作用，勿盲目重试。
- [billion-context](https://github.com/ranxianglei/billion-context)：`acp_status` 给出轮次和折叠 ID，模型用 `compress` 以摘要替换完整旧轮次对模型的贡献，用 `decompress` 恢复活动窗口中的原文。`search_context` 可搜历史对话和折叠摘要。使用 Pi Durable 原生上下文编辑，不改显示历史，不另起自动压缩器。已移出 Pi 原生压缩窗口的轮次只能搜索，不能直接展开。不承诺上游的压缩率或窗口长度。

以上为独立的 Worker 适配实现，没有捆绑上游包。新适配器需要代码审查和部署，切换已有适配器无需部署。
