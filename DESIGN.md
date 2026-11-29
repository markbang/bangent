# Bangent · 界面设计指南 / Design guide

[页面规范 / Page rules](#page-rules) · [验收 / Acceptance](#acceptance) · [改版实测 / Product evidence](#product-evidence) · [输入框与模型选择器 / Model picker study](docs/design/model-picker-study.md)

Bangent 是在自己电脑上运行的编码助手。最常见的动作是续写一段对话、读懂一次工具调用、决定要不要接受改动。它需要一张好用的工作台，不需要一个介绍 AI 的首页。

Bangent is a phone-first window on Pi, the coding agent, running on the owner's server. Design for three jobs: continue a conversation, inspect what ran, and answer what Pi asks.

**视觉基准 / Visual system: [Vercel Geist](https://vercel.com/geist/introduction).** Colors, type, materials and shared controls follow Geist. The field notes below inform workflows, not a competing skin. 保留 Bangent 的标记、会话布局和中英文阅读体验。

## 10 个现场参考 / Field notes

2026-11-28 · Chromium 156 · 1440 × 900 CSS px · 1×. These are viewport captures of ten **first-party public pages**, not generated mockups. OpenCode and v0 show signed-out interfaces; Pi is a public session viewer. The other captures are explicitly identified as documentation or product demonstrations, not authenticated sessions. Each number links to the **full-size local image**; each product name links to the source. Sizes cited for the sites come from `getBoundingClientRect()` or `getComputedStyle()` in the captured viewport, not estimates from the thumbnails. Recommendations are ours.

截图均来自官网，在同一桌面视口实拍；有演示动画的页面只记录其中一帧。手机在 Happy 图中是官网的产品演示，不是我们的移动端实测。图片仅作设计评议，不用于应用内素材。

![十个页面的截图索引，按编号从左到右 / Ten captured pages, numbered in reading order](docs/design/reference-index.webp)

### [01 ↗](docs/design/references/01-opencode.webp) · [OpenCode](https://app.opencode.ai/) — 空工作区 / Empty workspace

左列是项目和设置，右列以搜索框为轴；空状态在搜索下面，而不是占满整页。白底、灰色工具、13 px Inter 提示，不用插画也能分清操作区域。**取其对齐，不取其小字号**：空状态应该指出下一处能操作的地方。

A short project list sits to the left of a much wider search line. The small dark title and grey sentence sit close together beneath search, with the generous space **after** the group. Borrow the proximity between an empty state and its action, not the outer frame.

### [02 ↗](docs/design/references/02-v0.webp) · [v0](https://v0.app/) — 第一条消息 / First prompt

32 px Geist 问句正下方就是可输入的白色编辑区；模型、语音和发送贴着输入区底边。黑白灰承载操作，模板图片隔了一大段留白才出现。**取标题和输入框的距离**，不要把推荐模板搬进私人工作区。

The title, insertion point and send arrow read as one unit. The small model control does not compete with the question; the big gap is **between jobs** (writing and browsing), not between the question and the field. Bangent should keep one real composer here, not a second field that redirects into chat.

### [03 ↗](docs/design/references/03-happy.webp) · [Happy](https://happy.engineering/) — 双设备演示 / Desktop and phone demo

同一组会话在桌面是左侧列表，在手机上就是主画面，而不是把桌面缩小。浅紫背景衬出两个深色屏幕；IBM Plex Sans 标题远大于工作区文字。两台设备之间窄，设备组与外部文字之间宽，读者自然会比较两种布局。

The phone retains one readable list rather than a miniature multi-pane desktop. Bright text and sparse coloured icons survive the dark background. Borrow the **one-region-at-a-time** phone layout; skip the device frames, ratings and download badges.

### [04 ↗](docs/design/references/04-cursor.webp) · [Cursor](https://cursor.com/) — 首页桌面与 CLI 演示 / Desktop & CLI demo

左侧是任务，中间是对话，右侧是预览；叠在右下方的 CLI 则用等宽字说明这是另一种输入。浅米灰面板之间只有很淡的分隔；组内行距紧，任务组之间留白大。短任务名无需卡片也能扫读。

A pinned task stays near its neighbours; a much wider pane carries the work. Proportional UI labels and the monospaced foreground command line distinguish navigation from execution. Borrow the narrow index and open working surface, not the layered windows or scenic background.

### [05 ↗](docs/design/references/05-amp.webp) · [Amp](https://ampcode.com/docs/threads) — Threads 文档 / Documentation

目录、正文、页内索引各归一列。中央正文实测 **704 px**，15 px 系统字体；线程 URL 变为等宽字。浅底仅用微弱的灰绿选中行，大留白放在列间，而不是每行都画框。适合借到对话阅读列。

The prose and embedded thread image share a left edge. A quieter right index does not push the paragraph out to the edge of a wide monitor. Use a bounded measure for the transcript **and** its reply field; a chat with two destinations does not need a third index.

### [06 ↗](docs/design/references/06-pi.webp) · [Pi](https://pi.dev/session/#0ea51497613daf7e1de28ee99950b074) — 公开会话 / Public session viewer

左侧树把 `user`、`read`、`bash` 密排在同一列，右侧留足行宽显示会话、系统提示与工具。等宽字让路径和字段对齐；黑底、灰白正文与少量橙色标题划分层次，段间空隙比树行之间大得多。

The tree is for locating an event; the wider pane is for reading its contents. Tool names and paths are more informative than decorative avatars. Borrow that distinction in a **collapsible trace**; don't copy the tiny tree text or open every machine record by default.

### [07 ↗](docs/design/references/07-cline.webp) · [Cline](https://cline.bot/) — “See Cline at work” 演示 / IDE demo

“Understand” 的标题和说明在左，真正的编辑器在右；编辑器内又把对话和代码并排。外部标题是圆润的无衬线字，文件是密排等宽字。淡紫色只把当前演示从页面里划出来，内部靠分栏和留白，而非一组彩色按钮。

The page devotes more area to evidence than to the explanation. The editor’s restrained colour and tighter line spacing distinguish source from UI copy. Borrow the adjacency of request and evidence: put a file path and its diff at the tool that produced them, not in a detached activity feed. Leave the pastel tabs on the marketing site.

### [08 ↗](docs/design/references/08-aider.webp) · [Aider](https://aider.chat/#getting-started) — Getting Started

单个深炭色命令区比标题更占地方。标题是无衬线，命令为 17.6 px 等宽字，灰色注释与浅色命令略有区分。命令顶格对齐，不同模型示例之间留整行，扫读时不必逐字判断哪里换了任务。

One uninterrupted code sample, not a tile per command. Blank lines carry the grouping; the syntax colours do not have to. Preserve spaces, newlines and signs in Bangent output. Let a long line scroll **inside** its output; do not recolour the entire conversation like a terminal.

### [09 ↗](docs/design/references/09-zed.webp) · [Zed](https://zed.dev/docs/ai/agent-panel#reviewing-changes) — 审阅改动文档 / Reviewing Changes docs

正文约 **690 px** 宽；20 px IBM Plex Serif 节标题、16 px Quattro 正文与 14 px Lilex 命令各有职责。暖白底、浅蓝选中项、轻灰快捷键让操作可定位。段内行距比章节间隔小，不用卡片也能读出从审阅到终端的转换。

The heading, explanatory paragraphs and inline command names occupy the same column. An outline stays at the edge rather than interrupting it. Borrow the **separation of type roles** and the spacing change at a section boundary, not a third font family.

### [10 ↗](docs/design/references/10-conductor.webp) · [Conductor](https://www.conductor.build/) — 工作区演示 / Workspace demo

左列定位工作区，中列读消息，右列逐行列出改动。中列的人类请求靠右，工具汇总很短；右列用最少的红绿和 `+` / `−` 标示文件变化。文件行紧凑，输入区与对话之间则有明显间隔。

The paths share a starting edge and change counts sit beside them, so review does not require reading another paragraph. Borrow the signed, aligned rows, **not** the permanent third pane: on a phone changes belong just above the composer, and only when there are changes.

<a id="page-rules"></a>
## 页面规范 / Page rules

### Geist foundations / 视觉基准

Use Vercel’s [Colors](https://vercel.com/geist/colors), [Typography](https://vercel.com/geist/typography), [Materials](https://vercel.com/geist/materials) and [Button](https://vercel.com/geist/button) as the visual source of truth. [Beautiful UI’s Prompt Bar](https://www.beautifului.dev/#prompt-bar) and the [model picker study](docs/design/model-picker-study.md) are interaction references. 不照搬 Vercel 品牌标记或营销页；Base UI 管标准控件，UI SDK 补行为，StyleX 管外观。`/theme` renders the [production widgets](packages/ui/src), not copies.

- **颜色 / Colour.** `surface` and `paper` map to Geist Background 1 and 2 (white / near-white in light mode, near-black / black in dark mode). Use Gray 100/200 for hover/press, Gray 400 for separators and Gray 1000 for ink. Ink is the primary button fill and the surface colour is its label, so their polarity reverses in dark mode. Blue is for links, checks and focus; amber for attention, red/green for errors and diffs. 保留 `fieldEdge` 和可读的低强调文字，不把装饰分隔线当表单边界。
- **字体 / Type.** Geist Sans for UI and human text; Geist Mono for model output, code, paths and numeric columns. At a 16 px browser root: 32/40 display, 24/32 page titles, 16/24 headings, 14/20 buttons. Body is Bangent’s 15/24 and small text stays at least 13. Rem sizes respect reader preferences; PingFang, YaHei and Noto cover Chinese. Two unmodified variable WOFF2 files from [Geist Font v1.9.2](https://github.com/vercel/geist-font/tree/v1.9.2/fonts) are [served locally with their OFL notice](apps/web/public/assets/geist-1.9.2/OFL.txt); no font CDN.
- **控件 / Materials.** One 6 px corner for standard controls; 12 px for a menu or dialog. 默认主按钮是反色实心，次按钮是描边，悬停和按下用不同灰阶。Bangent keeps a single hairline and no shadow for floating layers, and 44 px touch targets even when the glyph is smaller. Use [Combobox](https://vercel.com/geist/combobox) for a searchable catalog; use a short choice list for a few fixed options.
- **维护 / Maintenance.** Change the shared [manifest](docs/design/tokens.json) and [StyleX bindings](packages/ui/src/tokens.stylex.ts); run `bun run theme:colors` for palette changes and `bun run contrast`. No page-local palettes or second theme provider. The document follows the OS without JavaScript, a manual override is browser-local, and `ThemeScope` keeps specimen portals in their originating theme.

| 场景 / Surface | 规则 / Decision |
| --- | --- |
| 全局 / All pages | Neutral surfaces and a single inverted primary action. Use `bad` for readable error text. Let space separate tasks. Draw a boundary once around a compound control. 不以卡片或横线作页面骨架；状态也要用文字或符号表达。 |
| 字体 / Type | UI and human prompts: sans, 15 px body. Assistant text is mono with semantic headings, paragraphs and lists. Preserve whitespace in prompts and code; code scrolls locally. **13 px floor.** 人的原话原样保留，回复按内容排版，不加一排角色或时间标签。 |
| 间距 / Spacing | Use 4–8 px inside small controls, 12–16 px within a task, 24–32 px between tasks. Put more space between jobs than between a label and its field. Desktop reading gutter 24 px; phone 16 px. 标签贴近字段，换任务才拉开距离。 |
| `/`, `/s/:sessionId` | 256 px session rail on desktop; one reading column capped at 768 px **including gutters**, centred in the remaining pane. Below 900 px, the sidebar icon before the title opens sessions and search from the same edge. 标题左侧是导航，右侧的「…」只放操作；不再并排放一个 Sessions 文字按钮。 |
| 空会话 / First prompt | Put the session title beside the first editable task, not alone in the middle of an empty canvas. Keep the same composer when the first reply arrives. On phones keep it within thumb reach. 不加示例消息，不重复标题，不抢移动端键盘焦点。 |
| 输入区 / Composer | One editing surface and tab order: write, attach, choose a model and thinking level, dictate when available, send or stop. The empty editor is one line when space allows; a draft, attachments or large text get a full writing row. Keep send reachable as the draft grows; while Pi works, a message steers it and Stop stays. 输入区不画工具栏分隔线，缩窄时不丢失操作名称和状态。 |
| 进行中 / Running thread | A soft, content-width tint identifies the original prompt. Leave the reply open on the page; one small Bangent mark starts the turn. Tools expand in place without rules before and after each call; a collapsed failed run still shows the failure count. A diff keeps its signs. Pi's questions (extension dialogs, project trust) sit inline above the composer, one at a time; Stop only while Pi works. 主次靠位置、字形和段距，不靠重复标题。 |
| `/setup`, `/login` | One narrow column: mark, one title, labelled fields, one submit action, inline error. Keep labels visible after input. 注册与登录同构；手机上不压缩字号或点击区。 |
| `/settings` | Same reading measure as chat. Put active configuration first, then provider rows and editable fields, then the filesystem path in mono. No settings cards; do not show a saved key. 保存按钮留在对应字段下方，不把路径排成副标题。 |
| `/theme` | This is a specimen, not a product home: show both themes using the **actual** tokens and controls; stack the two at narrow widths. 样本页用于检查规则，不另造皮肤。 |

<a id="acceptance"></a>
## 验收 / Acceptance

- Open an empty session and a populated one at 1440, 768 and 390 px. Sending the first message must not lose the draft before submission or duplicate the composer. 手机能找回已有会话，也能从空搜索结果恢复。
- Inspect a long path, a multi-line prompt and mixed English/中文. Keep horizontal scrolling inside code. Expanded changes must leave their actions and the message field reachable. 工具输出不能挤出页面。
- Tab to the composer, send, expand a tool, open/close a sheet or menu and return to its trigger. Frequent touch actions should offer at least **44 × 44 px** on compact screens; a small glyph does not require a small hit target.
- Check light and dark in the rendered product. `bun run contrast` checks token pairs; `bun run typecheck`, `bun run build` and the chat browser tests check the running implementation. Screenshots are review evidence, not snapshot tests. 截图中只用测试数据，不能包含密钥。

<a id="product-evidence"></a>
## 改版实测 / Product evidence

**2026-11-29 · Geist.** [同一对话的浅色和深色 / Chat, light and dark](docs/design/evidence/geist-chat.webp) · [改前 → 改后 / Before → after](docs/design/evidence/geist-comparison.webp) · [桌面 / Desktop](docs/design/evidence/geist-desktop.webp) · [组件 / Shared controls](docs/design/evidence/geist-components.webp). Local production build, fixture account and model list, Chromium at 320/390/768/1440 CSS px. The official colour samples were read from resolved `--ds-*` CSS variables in both modes (sRGB); type and corners from `getComputedStyle` on the official specimen rows and default button. DevTools `CSS.getPlatformFontsForNode` on mixed-language chat confirmed Geist + Noto Sans CJK SC for the user prompt, and Geist Mono for fenced code. The blocked-font and double-size-text checks run in `apps/web/e2e`. 验证：`bun run test` 443 项、`bun run test:e2e` 41 项、`bun run contrast` 72/72；`bun run typecheck` 和生产构建通过。

**历史版本：纸白与石墨 / Previous theme: Paper and Graphite.** [交互组件 / Live component specimens](docs/design/evidence/theme-components.webp) · [手机对话 / Phone conversation](docs/design/evidence/theme-chat.webp) · [深色弹窗 / Scoped dialog](docs/design/evidence/theme-dialog.webp). Chromium captures of the production build with fixture data. `/theme` lets you select a file, review its diff, apply/undo in the preview and switch between English and Chinese. These controls never write a workspace file. `bun run contrast`: 62/62 gated token pairs, including field boundaries, highlighted options and accent text. `bun run typecheck` and the production build passed; Chromium passed all 34 e2e tests. `bun run test`: 442/442 in a separate run. An unchanged server settings test timed out at 5 s once while both suites were running concurrently; it passed three isolated repeats (2.69–2.88 s) without a timeout change.

**手机导航 / Phone navigation.** [顶栏 / Header](docs/design/evidence/session-header.webp) · [会话列表 / Sessions](docs/design/evidence/session-search.webp). Same 390 × 844 viewport with the sheet closed and open. 搜索、打开已有会话、按 Esc 返回入口均经过浏览器验证。

**2026-11-29 · 对话与输入 / Conversation and composer.** [同一段对话，改前 → 改后 / Before → after on phone](docs/design/evidence/composer-comparison.webp) · [桌面 / Desktop](docs/design/evidence/thread-desktop.webp) · [手机 / Phone](docs/design/evidence/thread-phone.webp) · [暗色 / Dark](docs/design/evidence/thread-dark.webp)

两张对比图使用同一条本地测试会话、同一份草稿、同一台 Chromium 的 390 × 844 视口；不是设计稿或生产数据。`e01f2f6` shows the previous renderer. In the revised build the browser and accessibility tree expose headings, lists and code in replies, one named composer form and its available actions. Drafts, message storage and the API contract are unchanged.

Checked via `bun run test` (441 passed), `bun run test:e2e` with system Chromium (31 passed), `bun run typecheck`, `bun run build` and `bun run contrast` (38/38). The phone browser test covers streaming then reopening a mixed-language Markdown reply, literal user input, long code lines and no embedded image request. No on-device keyboard claim.

**2026-11-28 · 阅读宽度与导航 / Reading width and navigation.** [空会话改前 / 改后 · First prompt](docs/design/evidence/first-prompt.webp) · [注册、登录与设置 / Account pages](docs/design/evidence/account.webp)

| 浏览器实测 / Rendered measurement | Before | After |
| --- | ---: | ---: |
| Desktop session rail at 1440 px | 360 px | 256 px |
| Desktop composer content at 1440 px | 912 px | 720 px |
| Idle status row above the composer | 34 px | 0 px |
| Send touch target at 390 px | 30 × 30 px | 44 × 44 px |

Measured in Chromium on the built app on 2026-11-28, via `getBoundingClientRect()` on the sidebar, composer, status row and Send button. Before: `481ec43`; after: `ecac5dc`, including the concurrent server/SDK refactor. The first pass used the fake provider and a temporary local account, not a live agent run. The document did not scroll sideways at 320, 390, 768 or 1440 px (`documentElement.scrollWidth === innerWidth`). 这些是浏览器视口实测，不是真机软键盘测试。

Validation at `ecac5dc`: `bun run test` (441 passed); `CHROMIUM_PATH=/usr/bin/chromium bun run test:e2e` (30 passed, including a delayed autosave followed by phone search and a 60-file conflict list); `bun run typecheck`, `bun run build` and `bun run contrast` (38/38 gated pairs) passed. The browser suite used a private `/tmp` and loopback so its test database could not touch another checkout’s fixtures.
