# Pi resources on Cloudflare

[简体中文](pi-resources.zh-CN.md) · [Deployment](cloudflare.md) · [Node](node.md)

Global Pi resources always come from the **`Home`** cloud project. No binding or project selection is required. Upgrades reuse `Home` or create it if missing. It cannot be deleted or reassigned. If an older installation selected another project, its files stay there and device mirroring turns off. Review Home and copy over only trusted resources. Back up Home separately; restore to a new project and copy reviewed resources back to Home. This is not the device account’s home directory. Never copy credentials or an entire local `.pi` into a project.

Home writes file contents of all sizes to the instance’s private R2 bucket (`OBJECTS`) by default. No additional bucket or credentials are needed. If the R2 write fails, the change is not published. Computer FS keeps a copy of files up to 256 KiB and checks the digest on read. Upgrades copy existing small cloud files to R2 in batches. Files explicitly moved to S3 or a device volume stay there until you move them back to Cloudflare. Cleanup deletes unreferenced objects from R2.

| Resource | Path in Home | Path in a project |
| --- | --- | --- |
| Instructions | `.pi/agent/AGENTS.md` | `AGENTS.md` |
| Skills | `.pi/agent/skills/review/SKILL.md` or `.agents/skills/review/SKILL.md` | `.pi/skills/review/SKILL.md` or `.agents/skills/review/SKILL.md` |
| Templates | `.pi/agent/prompts/check.md` | `.pi/prompts/check.md` |
| System additions | `.pi/agent/{SYSTEM,APPEND_SYSTEM}.md` | `.pi/{SYSTEM,APPEND_SYSTEM}.md` |
| Extension selection | `.pi/agent/settings.json` and `.pi/agent/extensions/` | `.pi/settings.json` and `.pi/extensions/` |

Ask Pi in Home to edit these files, or copy them using its terminal. Root project instructions apply automatically. Review the repository before enabling **Trust this project’s Pi resources** for templates, skills, system additions and extension selection. Private idle prompts reload both scopes, not active runs or public views. Instructions do not grant authorization. The first nonempty `AGENTS.override.md`, `AGENTS.md` or `CLAUDE.md` in each scope applies, Home first. Project `SYSTEM.md` replaces the global addition, never the platform’s rules. Both `APPEND_SYSTEM.md` files apply. Project skills and templates win name collisions.

Use YAML `name` and `description` in `SKILL.md`. The model gets the catalog, then reads bodies on demand. Set `disable-model-invocation: true` for manual invocation only. Try `/skill:review check the patch` or `/check src` with `Check $1 for ${2:-regressions}` in `check.md`. Template expansion is single-pass, not shell execution. UTF-8 resource limits per scope: 128 files, 64 KiB each and 512 KiB total. Instructions: 12,000 characters per scope; skill catalog: 14,000 characters.

**Optional device mirror:** upgrade all eligible devices to `bangent-node` 0.5.0+ and restart the clients. Enable under the global scope only if all projects and devices are trusted. New commands receive instructions, skills including scripts, and templates in `$BANGENT_HOME`, not credentials or settings. Up to 256 files and 1 MiB including paths. Docker mounts read-only; host copies are disposable. Changes do not sync back; `$HOME` stays unchanged. An unavailable mirror or incompatible device prevents launch. Switching Home turns mirroring off. Commands in Home itself still check out that entire project.

## Built-in platform tool

Private Cloudflare Chats include [`bangent`](platform-client.md) without installing an extension, configuring an API key or connecting a device. Ask “Start a Chat in this project to review test coverage and give me its link.” `session.start` inherits the project by default; use `session.send` to continue and `session.read` to check progress and replies. Shared and archived Chats cannot initiate platform calls. Manage provider credentials in Settings.

## Built-in adapters

In **Settings → Pi extensions**, search by name and check to enable globally, or set and reset overrides for trusted projects. `settings.json` preserves other settings: `{"bangentExtensions":{"pi-web-access":true,"pi-background-tasks":false}}`. A known `npm:name` string in `packages` or `extensions/name.ts`, `extensions/name/index.js` or `extensions/name/package.json` selects the built-in adapter unless overridden (`null` inherits). Other extension files are listed only. **No npm install, code import, TUI or upstream proxy.** These are independent implementations, not bundled copies of the upstream packages.

- [pi-web-access](https://github.com/nicobailon/pi-web-access): `web_search`, `fetch_content`, `get_search_content`, `source_check`. Public queries go to Exa MCP by default. Set `{"provider":"brave"}` or `tavily` in `.pi/agent/web-search.json` and use Worker secrets `BRAVE_SEARCH_API_KEY` or `TAVILY_API_KEY`. Direct fetch is public HTTPS text only, no cookies or redirects, 1 MiB per response. Eight cached result sets per chat. Optional paid `mode: browser` requires confirmation and Cloudflare Browser Rendering secrets `BANGENT_BROWSER_ACCOUNT` and `BANGENT_BROWSER_TOKEN`. `read_media` requires an online device with `pdftotext` (first 20 pages) or `ffmpeg` (one frame at a specified second, requires a vision model). Trusted project files only, no authenticated browsing or full video analysis.
- [pi-background-tasks](https://github.com/ismailsaleekh/pi-background-tasks): `bg_run` frees the conversation but holds a node and the project write lease. Completion posts a notice. Use `bg_status`, `bg_logs`, `bg_result`, `bg_kill` or stop a command in device settings. One shell and one review per conversation; 16 recent receipts. Sharing, archiving or deleting requests cancellation. `bg_delegate` is a read-only model review; `fusion` asks 2–3 models and the first synthesizes a comparison. Only the confirmed task and up to four small text files are sent. Extra calls are confirmed and metered. Interrupted reviews are not retried. No attested local children.
- [billion-context](https://github.com/ranxianglei/billion-context): `acp_status`, `compress`, `decompress`, `search_context`. Reversible model-authored folds of complete old turns use Durable context edits. Display history stays intact. Pi’s native automatic compactor remains the only automatic one. Older turns beyond its head are searchable, not directly restorable. No upstream compression ratio or session size guarantee.
