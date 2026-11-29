# 输入框与模型选择器 / Composer and model picker

2026-11-29 · 专项调研，不是已发布的设计。研究问题：**发送下一条消息前，用户能不能看清、改变将要使用的模型和思考档位，并分清上下文容量与已用量？**

![Codex 的思考菜单、VS Code 的模型选择器与上下文控件、Zed 的输入框。均来自官方界面或官方演示。](references/model-picker/comparison.webp)

## 看到了什么 / What the products actually do

| 产品与证据 | 输入框和模型选择 | 思考、上下文、作用范围 |
| --- | --- | --- |
| **OpenAI Codex / ChatGPT Work** · [官方可操作演示](https://learn.chatgpt.com/docs/models?surface=app) | 模型和强度在输入框下方。文档演示先给 Power 滑杆；点 `Advanced` 后分开列 Model、Effort、Speed。 | 在 Chromium 实际打开 `Advanced → Effort`，从 `Light` 选 `High`，收起的按钮随即变为 `6.2 Sol High`。是演示，不是一次模型调用。CLI 的[官方选择器输出](https://github.com/openai/codex/blob/8b2a4a40a9fd10b7371ceaaf4d9b3d2cdcdef4df/codex-rs/tui/src/chatwidget/snapshots/codex_tui__chatwidget__tests__model_reasoning_selection_popup.snap)还把 `(default)` 和 `(current)` 分开标记。 |
| **VS Code Copilot** · [选模型与配置](https://code.visualstudio.com/docs/agent-customization/language-models#_configure-thinking-effort-and-context-size) · [会话占用](https://code.visualstudio.com/docs/agents/run/sessions/manage-sessions#_keep-long-conversations-focused) | 输入框里有模型入口；官方截图中，当前行右侧是 `Extra High · 1M ›`，打开后 Effort Level 和 Context Size 是两组不同选项。非推理模型没有 effort 选项。 | **容量 ≠ 占用。** 另一张截图中输入框角落只显示 `8%`；展开是 `81.8K / 1M tokens`，还区分预留回复空间。不是每个模型都让用户切 1M，不能照搬这两个数。 |
| **OpenCode** · [输入工具栏源码](https://github.com/anomalyco/opencode/blob/1564bd56ea7e733e98f5a017aa9eb63d92e9f472/packages/app/src/composer/editor/editor.tsx#L512-L529) · [官方 Variants 文档](https://opencode.ai/docs/models/#variants) | 模型和 variant 是相邻的独立控件；variant 的选项数大于 1 才渲染。桌面用对话框，手机用抽屉；搜索框在手机上不自动抢焦点。[搜索与抽屉](https://github.com/anomalyco/opencode/blob/1564bd56ea7e733e98f5a017aa9eb63d92e9f472/packages/app/src/providers/models/select-dialog.tsx#L241-L315) | 档位来自所选模型的目录，不是所有模型共享一排 `Low / High / Max`。[模型详情](https://github.com/anomalyco/opencode/blob/1564bd56ea7e733e98f5a017aa9eb63d92e9f472/packages/app/src/providers/models/details.tsx#L48-L73)把 provider 与精确 context 上限作为属性展示。这一项核对的是源码，不是客户端实测。 |
| **Zed Agent Panel** · [Changing Models](https://zed.dev/docs/ai/agent-panel#changing-models) · [Token Usage](https://zed.dev/docs/ai/agent-panel#token-usage) | 在消息编辑器里换模型。同一模型可以来自不同 provider，选择器保留来源标记。[选择器源码](https://github.com/zed-industries/zed/blob/9fa23a0cf0d173f29afc19998b029855ba298326/crates/agent_ui/src/model_selector.rs#L247-L272)可按输入搜索。 | 活跃线程的 token 用量显示在编辑器内、靠近 profile 选择器。Zed 区分“保存为默认”与“仅当前线程”；后者通过修饰键进入。不建议在手机里照搬这个快捷键。 |
| **Cursor** · [切换模型](https://cursor.com/help/models-and-usage/available-models#how-do-i-switch-models) · [模型规格示例](https://cursor.com/docs/models/claude-sonnet-5-5) | 在聊天或 agent 面板选择；帮助文档明确说明选择可延续到之后的对话，和 Bangent 的“在输入框只改当前会话”不是同一种默认行为。 | 官方 Sonnet 5.5 规格页把 `Context window 200k` 和 `Max context 1M` 分列。[Max Mode 文档](https://cursor.com/help/ai-features/max-mode)限定为旧请求计费方案。**当前有效窗口、模型理论上限、思考强度不是同一个开关。** |
| **Claude Code CLI** · [Set the effort level](https://code.claude.com/docs/en/model-config#set-the-effort-level) · [命令表](https://code.claude.com/docs/en/commands) | `/model` 内用左右键调 effort，也能用 `/effort` 直接改，不必先换模型。 | 文档区分本次会话与保存默认值。`/context` 看的是这段对话的占用构成，而不是模型规格。这里参考键盘流程，不把终端命令当作手机的唯一入口。 |

## 组件参考：Beautiful UI 与 UI SDK / Component references

[Beautiful UI · Prompt Bar](https://www.beautifului.dev/#prompt-bar) 是输入框的视觉参考。实测 Rounded 样式：空闲时只有一行；写入多行文字后，文字在上、工具在下，仍共用一个边界。打开 `Choose model`，从 `Vanilla 1` 切到 `Sprinkles 5` 再切回，模型名立即更新，草稿保留。它只有三个演示模型；可搜索、无结果时有反馈的控件是另一个 [Search 示例](https://www.beautifului.dev/#search)。[Thinking](https://www.beautifului.dev/#thinking-state) 展开的是示例执行过程，不是设置要发送的思考档位。[官网实拍](references/model-picker/beautiful-ui-prompt.webp) · [Shane Levine / Turbo，许可](https://www.beautifului.dev/license)。未复制组件源码或样式。

**已落地的一步（UI worktree，未部署）**：模型选择器有独立搜索框。只接一个 provider 时在搜索栏标一次；有多个时在结果右侧区分来源。输入 `g62a` 能找到 `gpt-6.2-astra`；加粗的字是匹配，勾才是当前选择。`/model` 和按钮打开同一个选择器。中文和英文提示随浏览器语言变化。

The picker uses [UI SDK text matching](https://ui-sdk.dev/docs/react/components/command#highlight-matches) (`@ui-sdk/core/text-match`, pinned `0.1.0-beta.17`) for fuzzy ranking and highlighted ranges. [Base UI Combobox](https://base-ui.com/react/components/combobox#input-inside-popup) owns the popup, focus and selection; the SDK does not add a second combobox, drawer or theme. This does not change Pi’s model capabilities.

[纸白 / Paper](evidence/model-search-zh.webp) · [石墨 / Graphite](evidence/model-search-dark.webp)。来自本地生产构建、模拟的 16 个 CPA 目录项和测试草稿，不是线上会话。Chromium 390 × 844 触摸模拟：打开后焦点在面板，不会先聚焦搜索框；另验 320 / 768 / 1440 宽度，无横向溢出。浏览器测试覆盖 `/model`、缩写搜索、IME Enter、无匹配不发送、Esc 和草稿选区；未将桌面模拟当作手机软键盘实测。

## 对 Bangent 的取舍 / Proposed design

1. **输入框只回答“下一条怎么发”。** 两个相邻的文字入口：可读模型名，以及可调时的当前思考档位。常调强度不用重选模型。保持原来的附件和发送位置，不加第三排参数按钮。
2. **模型列表用于比较。** 顶部搜索名称、ID 或 provider；同一来源只标一次，同名跨来源仍须能区分。模型名左对齐；若有可信容量，右侧用一列 `272K` / `1M` 简写并标明是上下文。点进详情能看精确 token 数、最大输出和原始 ID；不靠 hover 才能读到。在手机上用可滚动抽屉，不让键盘先遮掉一半模型。
3. **配置与作用范围说清楚。** 新会话从平台默认模型开始；会话的模型归 Pi（ADR 0013），切换后会话留在所选模型上，和 CLI 的 `/model` 一样，不另设“跟随默认”。仅列当前模型和传输协议确实接受的档位，只改当前会话，从下一条消息开始生效。高亮不是已选中；退出时保留草稿。
4. **窗口、输出、占用分开。** `contextWindow` 是当前配置的容量，`maxTokens` 是输出上限，都以 token 为单位。第三个数是本次会话实际用了多少：有可靠计数才显示，不用字符数估算或画一个假的 `0%`。网关没给规格时，标明“运行时配置 / 未报告”，不要把回退值写成厂商承诺。

**English summary.** Use two adjacent composer controls: model and, when adjustable, effort. Search and compare model capacity in the picker; show exact effective limits in details. Keep measured session usage separate. Borrow OpenCode’s conditional variant control, Codex’s visible applied choice, and VS Code’s distinction between capacity and consumption. These are recommendations, not claims that Bangent already implements them.

## 当前部署与设计的差距 / Runtime cross-check

以 `rn-vv` 上正在运行的 `a42fa16` 为准：只读检查 Bangent 的 CPA 目录及网关的 `GET /v1/models`，再让同一容器里的 Pi 用 `--offline --no-session --no-tools --no-context-files` 执行 `get_state` 和 `get_available_thinking_levels`；没有发送推理请求、打开用户对话或写入配置。

| `cpa/gpt-6.2-astra` | 上下文 | 最大输出 | 思考 |
| --- | ---: | ---: | --- |
| 这次实际探测的 Pi 会话 | 128,000 | 16,384 | `off`，可选列表只有 `off` |
| [部署对应的 CPA v8.0.77 静态目录条目](https://github.com/router-for-me/CLIProxyAPI/blob/a5e8f69e56309e1ef6d6872e667da81fdfbce2ce/internal/registry/models/models.json#L3096-L3123) | 272,000 | 128,000 | `low`, `medium`, `high`, `xhigh`, `max` |

原因：已配置的 16 个 CPA 模型都没有显式填写 `contextWindow` 或启用 `reasoning`；这次网关列表中默认模型的返回字段只有 `id / object / owned_by / created`。Pi 使用自己的[自定义模型默认值](https://github.com/earendil-works/pi/blob/ef4a1cfcca62b77ad3558337ff3e1c7f6beeadfe/packages/coding-agent/docs/models-configuration.md#models)。**读到静态目录不等于线上路由已接受该配置。** 接入时要按精确模型 ID 核对来源和传输协议，保留显式的用户配置，并验证切换后实际请求携带的档位。不能只凭名称推断能力，也不能把官方产品图里的 1M 填给 CPA。

## 图片出处 / Visual evidence

- **Codex**：[Power](references/model-picker/codex-power.webp) → [Advanced / Effort](references/model-picker/codex-effort.webp) → [选择 High 后的按钮](references/model-picker/codex-trigger.webp)。取自上方 OpenAI 官方交互演示，Chromium 156、1440 × 900 CSS px、2×；没有模拟客户端登录。另附[IDE 输入框局部](references/model-picker/codex-composer.webp)，裁自[官方 IDE 图](https://learn.chatgpt.com/images/codex/ide-review.webp)，不是同一版 UI。
- **VS Code**：[选模型](references/model-picker/vscode-picker.webp)、[调参数](references/model-picker/vscode-effort.webp)、[看用量](references/model-picker/vscode-context.webp)。原图：[picker](https://code.visualstudio.com/assets/docs/agent-customization/language-models/model-dropdown-change-model.png) · [effort](https://code.visualstudio.com/assets/docs/agent-customization/language-models/thinking-effort-submenu.png) · [context](https://code.visualstudio.com/assets/docs/chat/copilot-chat/chat-context-window-control.png)。这是微软发布的客户端截图，不是本地账号实测。
- **Zed**：[输入框局部](references/model-picker/zed-composer.webp)，裁自[官方产品页](https://zed.dev/ai)的[演示画面](https://zed.dev/img/agentic/posters/explore-poster.webp)。图中是较早的 Claude 3.7 Sonnet；图片只证明布局，当前交互以表中 Agent Panel 文档为准。

检索入口为 Bing，证据取自上面直接打开的官方文档、公开演示和固定版本源码。对照图是原界面的节选与并排排版，不是生成的概念稿。未测试竞品的付费账号、所有平台或手机真机；图片仅供设计评议。
