# Bangent · Design guide

[Page rules](#page-rules) · [Acceptance](#acceptance) · [Reference notes](docs/design/references.md) · [Product evidence](docs/design/evidence.md) · [Model picker study](docs/design/model-picker-study.md)

Bangent is a phone-first window on Pi, the coding agent, running on the owner's server. Design for three jobs: continue a conversation, inspect what ran, and answer what Pi asks. It needs a workbench, not a homepage that introduces AI.

**Visual system: [Vercel Geist](https://vercel.com/geist/introduction).** Colors, type, materials and shared controls follow Geist. The [reference notes](docs/design/references.md) inform workflows, not a competing skin. Keep Bangent's mark, session layout and comfortable reading in English and Chinese.

<a id="page-rules"></a>
## Page rules

### Geist foundations

Use Vercel’s [Colors](https://vercel.com/geist/colors), [Typography](https://vercel.com/geist/typography), [Materials](https://vercel.com/geist/materials) and [Button](https://vercel.com/geist/button) as the visual source of truth. [Beautiful UI’s Prompt Bar](https://www.beautifului.dev/#prompt-bar) and the [model picker study](docs/design/model-picker-study.md) are interaction references. Do not copy Vercel's brand marks or marketing pages; Base UI owns standard widgets, the UI SDK adds behavior and StyleX owns appearance. `/theme` renders the [production widgets](packages/ui/src), not copies.

- **Colour.** `surface` and `paper` map to Geist Background 1 and 2 (white / near-white in light mode, near-black / black in dark mode). Use Gray 100/200 for hover/press, Gray 400 for separators and Gray 1000 for ink. Ink is the primary button fill and the surface colour is its label, so their polarity reverses in dark mode. Blue is for links, checks and focus; amber for attention, red/green for errors and diffs. Keep `fieldEdge` and readable low-emphasis text; do not turn a decorative separator into a form boundary.
- **Type.** Geist Sans for UI, human prompts and assistant prose; Geist Mono for code, paths, tool output and numeric columns. At a 16 px browser root: 32/40 display, 24/32 page titles, 16/24 headings, 14/20 buttons. Body is Bangent’s 15/24 and small text stays at least 13. Rem sizes respect reader preferences; PingFang, YaHei and Noto cover Chinese. Two unmodified variable WOFF2 files from [Geist Font v1.9.2](https://github.com/vercel/geist-font/tree/v1.9.2/fonts) are [served locally with their OFL notice](apps/web/public/assets/geist-1.9.2/OFL.txt); no font CDN.
- **Materials.** One 6 px corner for standard controls; 12 px for a menu or dialog. The default primary button is inverted and solid, the secondary is outlined, and hover and press use different greys. Bangent keeps a single hairline and no shadow for floating layers, and 44 px touch targets on coarse pointers even when the glyph is smaller. Use [Combobox](https://vercel.com/geist/combobox) for a searchable catalog; use a short choice list for a few fixed options.
- **Maintenance.** Change the shared [manifest](docs/design/tokens.json) and [StyleX bindings](packages/ui/src/tokens.stylex.ts); run `bun run theme:colors` for palette changes and `bun run contrast`. No page-local palettes or second theme provider. The document follows the OS without JavaScript, a manual override is browser-local, and `ThemeScope` keeps specimen portals in their originating theme.

| Surface | Decision |
| --- | --- |
| All pages | Neutral surfaces and a single inverted primary action. Use `bad` for readable error text. Let space separate tasks. Draw a boundary once around a compound control. Do not use cards or rules as the page skeleton; express state with words or symbols too. |
| Type | UI, prompts and assistant prose: sans, 15 px body. Code, paths and tool output are mono. Preserve whitespace in prompts and code; code scrolls locally. **13 px floor.** Keep the human's words exactly as written; lay out replies by content, without a row of role or time labels. |
| Spacing | Use 4–8 px inside small controls, 12–16 px within a task, 24–32 px between tasks. Put more space between jobs than between a label and its field. Desktop reading gutter 24 px; phone 16 px. Keep labels close to their fields; only a change of task earns more distance. |
| `/`, `/s/:sessionId` | 256 px session rail on desktop; one reading column capped at 768 px **including gutters**, centred in the remaining pane. Below 900 px, the sidebar icon before the title opens sessions and search from the same edge. Navigation sits left of the title; the “…” on the right holds the session's own actions only (rename, delete); do not put a text Sessions button beside it. Settings and the theme belong to no session: they sit at the foot of the rail, below the scrolling list, and at the foot of the sessions sheet on a phone. The title row carries no global control. |
| First prompt | Put the session title beside the first editable task, not alone in the middle of an empty canvas. Keep the same composer when the first reply arrives. On phones keep it within thumb reach. Do not add example messages, repeat the title, or take focus from the mobile keyboard. |
| Composer | One editing surface and tab order: write, attach, choose a model and thinking level, dictate when available, send or stop. The empty editor is one line when space allows; a draft, attachments or large text get a full writing row. Keep send reachable as the draft grows; while Pi works, a message steers it and Stop stays. Do not draw a toolbar rule in the composer, and do not lose action names or state as it narrows. |
| Running thread | A soft, content-width tint identifies the original prompt. Leave the reply open on the page; one small Bangent mark starts the turn. Tools expand in place without rules before and after each call; a collapsed failed run still shows the failure count. A diff keeps its signs. Pi's questions (extension dialogs, project trust) sit inline above the composer, one at a time; Stop only while Pi works. Primary and secondary depend on position, glyph and paragraph spacing, not repeated headings. |
| `/setup`, `/login` | One narrow column: mark, one title, labelled fields, one submit action, inline error. Keep labels visible after input. Sign-up and sign-in are isomorphic; do not compress type or hit areas on phones. |
| `/settings` | Same reading measure as chat. Put active configuration first, then provider rows with one inline editor for the provider's JSON and key, then the model overrides JSON, then the filesystem path in mono. No settings cards; do not show a saved key. Keep the save button under its fields; do not set the path out as a subtitle. |
| `/theme` | This is a specimen, not a product home: show both themes using the **actual** tokens and controls; stack the two at narrow widths. The specimen checks the rules; it does not invent another skin. |

<a id="acceptance"></a>
## Acceptance

- Open an empty session and a populated one at 1440, 768 and 390 px. Sending the first message must not lose the draft before submission or duplicate the composer. On a phone, an existing session and an empty search result must both be recoverable.
- Inspect a long path, a multi-line prompt and mixed English and Chinese. Keep horizontal scrolling inside code. Expanded changes must leave their actions and the message field reachable. Tool output must not push the page sideways.
- Tab to the composer, send, expand a tool, open/close a sheet or menu and return to its trigger. Frequent touch actions should offer at least **44 × 44 px** on compact screens; a small glyph does not require a small hit target.
- Check light and dark in the rendered product. `bun run contrast` checks token pairs; `bun run typecheck`, `bun run build` and the chat browser tests check the running implementation. Screenshots are review evidence, not snapshot tests. Screenshots use test data only and never contain a key.
