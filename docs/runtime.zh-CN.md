# 在 Cloudflare Workers 上运行 Pi

[English](runtime.md) · 简体中文

单所有者部署中，每个对话对应一个 `RuntimeDO`。它运行 Pi Durable，在自己的 SQLite 数据库中保存 Pi 对话、待执行任务和 Bangent 状态。浏览器只订阅运行进度，关闭页面不会取消提示词或命令。[Compose 版 Agent](architecture.zh-CN.md) 仍使用原来的会话文件。

## 接入网关

从 Worker 入口重新导出 [`packages/agent/cloud/index.ts`](../packages/agent/cloud/index.ts) 的 `RuntimeDO`。通过 `new_sqlite_classes` 迁移注册该类，启用 `nodejs_compat`，并使用支持 `fetch_redirect_error` 的兼容日期或显式启用该标志。修改绑定前请核对[接口定义](../packages/agent/cloud/contracts.ts)。

| 绑定 | 对象名称 | 职责 |
| --- | --- | --- |
| `RUNTIMES` | 原始会话 ID | Pi、历史、草稿、提交回执、对话框、定时任务和闹钟 |
| `COMPUTER` | `owner` | 会话和项目元数据、私有上下文、附件读取、用量和日报来源 |
| `WORKSPACES` | 项目 ID | 按项目相对路径读写、编辑和搜索文件 |
| `RELAY` | `owner` | 在执行节点上启动、查询和停止任务 |

网关负责所有者认证、写请求的 CSRF 校验和可信读取头。不要将对象或 RPC 方法直接暴露给客户端。转发请求到 `RUNTIMES.getByName(id).fetch(request)` 时保留原始 `/api/sessions/:id` 路径。对已授权公开的分享链接，只使用 `shared()`。分享或归档状态变化后调用 `refresh()`，停止正在执行的任务并暂停定时提醒；对话恢复为未归档私聊后再重新调度。

通过[网页设置](cloudflare.zh-CN.md#在网页配置模型)添加兼容 OpenAI Responses、Chat Completions、Anthropic Messages 或 Gemini 的供应商，也可以继续使用 `OPENAI_API_KEY`、`ANTHROPIC_API_KEY`、`GEMINI_API_KEY`。自定义密钥仅在 HTTPS 请求头中注入，禁止重定向。

### 模型设置

网关从 `catalog(env, custom, overrides)` 选择新对话的模型和思考等级。`Computer.context(id)` 返回 `model`、`thinking` 和 `providerRevision`，不含凭据。供应商或模型设置变化时都要更新版本。运行时在冷启动或版本变化时通过私有 `Computer.customProviders()` RPC 读取 `{ revision, providers, overrides? }`。正在运行的工具轮次沿用原配置，空闲后再切换。已移除的模型不会被静默替换，后续提交返回 `409 model-unavailable`，需要手动选模型。

每项设置按 `provider/id` 精确匹配，内置模型也适用。例如 `{"lab/new/model":{"thinkingLevels":["off","low","high"],"thinkingLevel":"low","contextWindow":4096,"maxTokens":128}}` 只调整 `lab` 供应商的 `new/model`。

- `thinkingLevels` 替换支持的等级集合。可从 `off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` 中选一项或多项；`["off"]` 表示关闭思考。保留 Pi 原生请求映射。Gemini 没有原生 `max` 映射时，显式启用的 `max` 会映射到 `xhigh`。
- `thinkingLevel` 可以单独设置。Pi 会把默认值（未设置时为 `medium`）调整到支持的等级。新对话和切换模型时，未指定有效等级就用该默认值。已有和恢复的对话保留仍然有效的独立选择，不再支持的等级回退到当前默认值。
- `contextWindow` 控制 Pi Durable 自动压缩和 `/stats` 的 `contextUsage`（当前上下文，不是累计用量）。小窗口按比例降低压缩阈值和请求预留量，最低支持 4,096 tokens。`maxTokens` 限制输出，也受可用空间和供应商约束；OpenAI Responses 要求输出预算至少为 16 tokens。

`BANGENT_PROVIDER=fake` 仅供测试，选择 `fake/fake`。它可以调用真实工具，不要在对外部署中启用。不要将模型密钥或 `GITHUB_TOKEN` 放入工作区或执行节点环境。

## 运行与重连

- `/prompt` 和 `/bash` 应携带稳定的 `requestId`，重试同一次提交时复用该 ID。Pi 在同一事务里记录输入和回执，不会因重试而重复执行。`/bash` 先返回 `202`，命令结束后会出现 `bashExecution` 消息。
- 先读取快照与游标，再通过 `Last-Event-ID` 或 `cursor` 订阅 `/events`。回放记录有容量上限，仅在当前实例有效。收到 `bangent_reset` 后重新读取快照，不要反复使用旧游标。停止任务用 `/abort`。等待用户回答的问题即使经历冷启动，也可以通过 `/ui/:id` 继续。
- 闹钟用持久化的会话名称重新打开 Pi。Relay 的 `start` 必须按 `jobId` 幂等，`status` 需保留最新输出，`stop` 应允许重复调用。找不到远端任务不代表命令没有产生副作用，重试前请先核对执行结果。
- 读取附件时同时核对附件 ID 和会话 ID。每条输入最多 20 个文件、合计 8,000,000 字节，支持 UTF-8 文本及 PNG、JPEG、GIF、WebP 图片。

私有项目上下文只在模型请求时注入，不作为日报来源。只有空对话中首次被接受且启动运行的普通 `/prompt` 才可能返回内部响应头 `x-bangent-first-context`。网关消费该引用，负责记忆流和 `/memory-check`。重放、编辑、排队输入和 `/answer` 不触发采集。被隐藏的清单原文只能由所有者通过 `/original-reply` 读取，且仅限当前分支。

## 定时任务

任务由对话的闹钟驱动，不依赖客户端计时。通知和下一次调度状态在同一事务中保存。`workbench()` 返回待处理对话框和持续任务。暂停、恢复、取消时使用当前 ID 和版本；遇到 `409` 先重新读取。

- **日报：** `Computer.digest(sessionId, since)` 的 `since` 是不含端点的 Unix 毫秒时间戳。按时间从新到旧返回最多三条 `{ id, title, excerpt, at }`。来源仅限同项目的**其他私聊**，每个对话只取最新一条成功的助手回复。Computer 必须排除已分享、已归档和已删除的对话，不得传入记忆提示词、项目偏好或简报。首次读取过去 24 小时，之后从已保存的游标开始。空结果只推进游标，不发送通知；读取失败则保留游标。未实现该 RPC 时不使用其他内容替代。每日执行时间按指定的 IANA 时区计算。
- **GitHub：** 为目标仓库配置只读的 Worker 密钥 `GITHUB_TOKEN`。`ci` 只通知一次结果；`ci_until_green` 通过 GitHub GraphQL 和必要时的只读分支查询，复用 [Compose 的必跑检查判定](../packages/agent/src/follow-ups/required-checks.ts)。可选检查失败不影响已确认的通过结果。必跑检查被跳过或结果为中性不算通过；每个失败的头提交仅通知一次，随后继续跟踪。权限不足、规则不完整、没有必跑检查、PR 关闭或已合并、超过时限，均明确停止且不报成功。每两分钟轮询一次，暂停不延长原有的 24 小时上限。不合并，也不重跑检查。
- **通知：** 可选的 `BANGENT_NOTIFY_URL` 必须使用 HTTPS。系统尝试发送 POST，内容为 `{ sessionId, event, id }`，请求头为 `Idempotency-Key: <id>`，不包含消息正文。以对话内的记录为准，不保证 Webhook 送达。

## 备份与验证

在对话空闲时调用 `backup()`，对已注册的新私聊调用 `restore(data)`。备份包含历史、草稿、提交回执和定时任务，应按私有数据保管。`branch(entryId?)` 不复制定时任务和回执；指定条目 ID 时，选中的用户消息成为新草稿。迁移 Compose 对话时传入 `{ jsonl, draft }`，其中 `jsonl` 是 Pi 文件**内容**；只有草稿的对话可传空字符串。导入沿当前分支读取，不重新执行提示词。`purge()` 永久清除运行时存储和闹钟。

安装工作区依赖后，使用 Bun 1.5+ 和 Node 22.19+ 在仓库根目录执行：

```sh
bun run --cwd packages/agent check:cloud
bun run --cwd packages/agent test:cloud
bun test --timeout=120000 packages/agent packages/protocol
bun lint packages/agent/cloud
```

云端测试在 Miniflare/workerd 中运行真实 Pi Durable、SQLite、闹钟和实例重启。模型输出、相邻服务和 GitHub HTTP 使用测试替身，无需真实密钥或执行节点。部署时还需单独核验网关集成、模型凭据、GitHub 仓库权限及 Relay。
