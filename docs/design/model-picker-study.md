# Composer and model picker / 输入框与模型选择器

In Bangent, the model and thinking level in the composer apply to this session. Switching models must preserve the draft. Model capacity is a property of the model; usage is a measurement of this conversation. An unknown value is not zero.

输入框里的模型和思考档位只作用于当前会话，切换时应保留草稿。模型的上下文容量和本次会话的实际占用要分开显示；没有用量数据时不要显示成零。

| Reference / 参考 | Interaction / 交互 |
| --- | --- |
| [OpenCode variants](https://opencode.ai/docs/models/#variants) | Only offer options the selected model supports. 只显示当前模型支持的档位。 |
| [VS Code models](https://code.visualstudio.com/docs/agent-customization/language-models) | Distinguish model, thinking effort and context size. 区分模型、思考档位与上下文容量。 |
| [Claude Code effort](https://code.claude.com/docs/en/model-config#set-the-effort-level) | Change effort without choosing the model again. 调整档位不必重新选择模型。 |
| [Beautiful UI Prompt Bar](https://www.beautifului.dev/#prompt-bar) | Text and tools share one boundary as a draft grows. 多行草稿和工具栏仍在同一个输入框内。 |

Bangent uses [UI SDK Combobox](https://ui-sdk.dev/docs/react/components/combobox#input-in-the-popup) for focus and selection and [UI SDK text matching](https://ui-sdk.dev/docs/react/components/command#highlight-matches) for search. See the picker with test data: [简体中文，浅色](evidence/model-search-zh.webp) · [English, dark](evidence/model-search-dark.webp).
