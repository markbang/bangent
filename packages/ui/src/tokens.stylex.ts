import { defineConsts, defineVars } from '@stylexjs/stylex'

// Consts, not vars: an alias inlined per rule resolves against the nearest [data-theme], so nested panes switch.
export const color = defineConsts({
  ink: 'var(--bangent-color-ink)',
  ink2: 'var(--bangent-color-ink-2)',
  ink3: 'var(--bangent-color-ink-3)',
  inkHover: 'var(--bangent-color-ink-hover)',
  paper: 'var(--bangent-color-paper)',
  surface: 'var(--bangent-color-surface)',
  surface2: 'var(--bangent-color-surface-2)',
  surfacePressed: 'var(--bangent-color-surface-pressed)',
  hairline: 'var(--bangent-color-hairline)',
  fieldEdge: 'var(--bangent-color-field-edge)',
  iris: 'var(--bangent-color-iris)',
  irisPressed: 'var(--bangent-color-iris-pressed)',
  irisWash: 'var(--bangent-color-iris-wash)',
  ember: 'var(--bangent-color-ember)',
  emberWash: 'var(--bangent-color-ember-wash)',
  ok: 'var(--bangent-color-ok)',
  okWash: 'var(--bangent-color-ok-wash)',
  bad: 'var(--bangent-color-bad)',
  badWash: 'var(--bangent-color-bad-wash)',
  chart1: 'var(--bangent-color-chart-1)',
  chart2: 'var(--bangent-color-chart-2)',
  chart3: 'var(--bangent-color-chart-3)',
  chart4: 'var(--bangent-color-chart-4)',
  chart5: 'var(--bangent-color-chart-5)',
  chart6: 'var(--bangent-color-chart-6)',
  onIris: 'var(--bangent-color-on-iris)',
  scrim: 'var(--bangent-color-scrim)',
  termBg: 'var(--bangent-color-term-bg)',
  termInk: 'var(--bangent-color-term-ink)',
  termCaret: 'var(--bangent-color-term-caret)',
  /** Usage heatmap steps, least to most; an empty day is `surface2`. Radix Green 6, 8, 11, 12 light and 5, 7, 9, 11 dark. */
  heat1: 'var(--bangent-color-heat-1)',
  heat2: 'var(--bangent-color-heat-2)',
  heat3: 'var(--bangent-color-heat-3)',
  heat4: 'var(--bangent-color-heat-4)',
})

export const space = defineVars({
  xs: '4px',
  sm: '8px',
  md: '12px',
  lg: '16px',
  xl: '24px',
  x2l: '32px',
  x3l: '48px',
  x4l: '64px',
})

export const radius = defineVars({
  sm: '6px',
  md: '8px',
  lg: '12px',
  xl: '16px',
  x2l: '20px',
  x3l: '24px',
  x4l: '32px',
  pill: '999px',
})

export const type = defineVars({
  font: 'Geist, "Geist Fallback", Arial, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", system-ui, sans-serif',
  monoFont: '"Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Noto Sans Mono CJK SC", monospace',
  displaySize: '2rem',
  displayLineHeight: '1.25',
  displayTracking: '-0.04em',
  displayWeight: '600',
  titleSize: '1.5rem',
  titleLineHeight: '1.3333',
  titleTracking: '-0.04em',
  titleWeight: '600',
  sectionSize: '1.125rem',
  sectionLineHeight: '1.5',
  sectionTracking: '-0.02em',
  sectionWeight: '650',
  headingSize: '1rem',
  headingLineHeight: '1.5',
  headingTracking: '-0.02em',
  headingWeight: '600',
  bodySize: '0.9375rem',
  bodyLineHeight: '1.6',
  captionSize: '0.8125rem',
  captionLineHeight: '1.5385',
  monoSize: '0.8125rem',
  monoLineHeight: '1.5385',
  terminalSize: '0.8125rem',
  terminalLineHeight: '1.5385',
  controlSize: '0.875rem',
  controlLineHeight: '1.4286',
  controlWeight: '500',
})

export const shadow = defineConsts({
  lift: 'var(--bangent-shadow-lift)',
  menu: 'var(--bangent-shadow-menu)',
  dialog: 'var(--bangent-shadow-dialog)',
})

export const motion = defineVars({
  fast: '120ms',
  base: '180ms',
  ease: 'cubic-bezier(0.2, 0, 0, 1)',
})

export const focus = defineVars({
  width: '2px',
  offset: '2px',
})

export const border = defineVars({
  hairline: '1px',
  rule: '2px',
})

// Consts, not vars: SplitViewPane parses px sizes in JS, so they must be literals.
export const size = defineConsts({
  control: '36px',
  mark: '34px',
  dot: '6px',
  /** The one design constant a 3×3 lattice needs: 3 × 4px + 2 × 2px = the 16px icon box. */
  dotGap: '2px',
  splitHandle: '8px',
  paneMinHeight: '180px',
  menuMinWidth: '180px',
  dialogWidth: '420px',
  pageMax: '960px',
  readingMax: '768px',
  sessionRail: '264px',
  railInset: '8px',
  projectBar: '34px',
  chatPaneMin: '320px',
  filesPane: '320px',
  filesPaneMin: '220px',
  touchTarget: '44px',
  swatch: '64px',
  composerMax: '161px',
  composerSend: '36px',
  modelPicker: '288px',
  sheetWidth: '320px',
  icon: '16px',
  iconLarge: '20px',
  iconButton: '28px',
  /** A day in the usage heatmap and the gap between days: 53 weeks fit the reading column. */
  heatCell: '10px',
  heatGap: '3px',
  iconGap: '6px',
  markSmall: '20px',
} as const)

export const breakpoint = defineConsts({
  stack: '@media (max-width: 899px)',
  compact: '@media (max-width: 767px)',
})

export const pointer = defineConsts({
  coarse: '@media (pointer: coarse)',
})
