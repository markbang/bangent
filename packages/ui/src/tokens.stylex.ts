import * as stylex from '@stylexjs/stylex'

// Consts, not vars: an alias inlined per rule resolves against the nearest [data-theme], so nested panes switch.
export const color = stylex.defineConsts({
  ink: 'var(--bangent-color-ink)',
  ink2: 'var(--bangent-color-ink-2)',
  ink3: 'var(--bangent-color-ink-3)',
  paper: 'var(--bangent-color-paper)',
  surface: 'var(--bangent-color-surface)',
  surface2: 'var(--bangent-color-surface-2)',
  hairline: 'var(--bangent-color-hairline)',
  fieldEdge: 'var(--bangent-color-field-edge)',
  iris: 'var(--bangent-color-iris)',
  irisPressed: 'var(--bangent-color-iris-pressed)',
  irisWash: 'var(--bangent-color-iris-wash)',
  ember: 'var(--bangent-color-ember)',
  ok: 'var(--bangent-color-ok)',
  bad: 'var(--bangent-color-bad)',
  onIris: 'var(--bangent-color-on-iris)',
  scrim: 'var(--bangent-color-scrim)',
  termBg: 'var(--bangent-color-term-bg)',
  termInk: 'var(--bangent-color-term-ink)',
  termCaret: 'var(--bangent-color-term-caret)',
})

export const space = stylex.defineVars({
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  x2l: '32px',
  x3l: '48px',
  x4l: '64px',
})

export const radius = stylex.defineVars({
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  pill: '999px',
})

export const type = stylex.defineVars({
  font: 'system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif',
  monoFont: 'ui-monospace, "SF Mono", Menlo, Consolas, "Noto Sans Mono CJK SC", monospace',
  displaySize: '40px',
  displayLineHeight: '1.05',
  displayTracking: '-0.035em',
  displayWeight: '640',
  titleSize: '26px',
  titleLineHeight: '1.15',
  titleTracking: '-0.03em',
  titleWeight: '630',
  headingSize: '18px',
  headingLineHeight: '1.3',
  headingTracking: '-0.015em',
  headingWeight: '600',
  bodySize: '15px',
  bodyLineHeight: '1.6',
  captionSize: '13px',
  captionLineHeight: '1.5',
  monoSize: '13px',
  monoLineHeight: '1.6',
  terminalSize: '13px',
  terminalLineHeight: '1.75',
  controlSize: '14px',
  controlLineHeight: '1.2',
  controlWeight: '500',
})

export const shadow = stylex.defineVars({
  menu: 'none',
  dialog: 'none',
})

export const motion = stylex.defineVars({
  fast: '120ms',
  base: '180ms',
  ease: 'cubic-bezier(0.2, 0, 0, 1)',
})

export const focus = stylex.defineVars({
  width: '2px',
  offset: '2px',
})

export const border = stylex.defineVars({
  hairline: '1px',
  rule: '2px',
})

export const size = stylex.defineVars({
  control: '34px',
  mark: '34px',
  dot: '6px',
  splitHandle: '8px',
  paneMinHeight: '180px',
  menuMinWidth: '180px',
  dialogWidth: '420px',
  pageMax: '960px',
  readingMax: '768px',
  sessionRail: '256px',
  touchTarget: '44px',
  swatch: '64px',
  composerMax: '161px',
  composerSend: '36px',
  modelPicker: '288px',
  sheetWidth: '320px',
  icon: '16px',
  iconLarge: '20px',
  iconButton: '28px',
  iconGap: '6px',
  markSmall: '20px',
})

export const breakpoint = stylex.defineConsts({
  stack: '@media (max-width: 899px)',
  compact: '@media (max-width: 767px)',
})
