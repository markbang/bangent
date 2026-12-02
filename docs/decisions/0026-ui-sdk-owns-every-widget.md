# 0026 — UI SDK owns every widget

Date: 2026-12-02
Status: accepted
Amends: 0001 (stack) — its "Base UI for every standard widget" and "UI SDK only for behavior Base UI does not ship" items.

## Context

0001 split widgets between two runtimes: Base UI for standard widgets, UI SDK for the behavior Base UI lacks. By the time the sheet and the resizable panes were on UI SDK, the split meant two positioning engines, two focus models and two portal schemes in `packages/ui`. Every popup needed a `PortalHost` or `SheetHost` so Base UI's portal would land inside the theme scope and above the sheet's top layer. UI SDK ships every widget we use — dialog, popover, menu, combobox, radio, collapsible, input — and its popups render in place in the top layer, so they inherit their surroundings without a portal.

## Decision

- **UI SDK is the only widget runtime.** `packages/ui` wraps `@ui-sdk/react` once; `@base-ui/react` is removed. `apps/web` still imports neither (`apps/web/test/page-imports.test.ts`).
- **No portals.** Popups open where they are rendered, so a `ThemeScope` or `Sheet` colours them by inheritance; `PortalHost` and `SheetHost` are gone.
- **Our styles own appearance.** UI SDK's own CSS (`web.css`) is not imported; StyleX positions and paints every part, including centering the dialog.
- **The model picker keeps its semantics.** Its search popup stays a `dialog` holding a combobox and a listbox, so the trigger keeps `aria-haspopup="dialog"`; it filters with the same `fuzzyScore` ranking through the combobox's `filter`.

## Measured

`bun run typecheck`, `bun run lint` clean; `bun test` 210 pass; `bun run test:e2e` 43 pass.

## Consequences

- One beta dependency now owns all interaction; upgrades of `@ui-sdk/react` and `@ui-sdk/core` move together and are checked with the e2e suite.
- A modal dialog makes the page inert after the next paint, not synchronously; a test that clicks a control inside a dialog scopes its locator to the dialog.
