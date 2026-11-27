import { Button, focusRing, Icon, iconLabels, iconNames, Spinner, TextInput } from '@bangent/ui'
import { border, breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { createFileRoute, Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'

export const Route = createFileRoute('/theme')({ component: ThemePage })

type Theme = 'light' | 'dark'

const swatches = [
  ['ink', 'ink'],
  ['paper', 'paper'],
  ['iris', 'iris'],
  ['ember', 'ember'],
  ['surface', 'surface'],
  ['surface2', 'surface-2'],
  ['hairline', 'hairline'],
  ['irisWash', 'iris-wash'],
] as const

const styles = stylex.create({
  main: {
    paddingTop: space.x2l,
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: space.xl,
    paddingInline: { default: space.x3l, [breakpoint.stack]: space.xl },
    paddingBottom: space.x2l,
  },
  panes: {
    display: 'grid',
    gridTemplateColumns: { default: '1fr 1fr', [breakpoint.stack]: '1fr' },
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  pane: {
    minWidth: 0,
    paddingInline: { default: space.x3l, [breakpoint.stack]: space.xl },
    paddingBottom: space.x4l,
    backgroundColor: color.paper,
    color: color.ink,
  },
  paneAfter: {
    borderInlineStartWidth: { default: border.hairline, [breakpoint.stack]: 0 },
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: color.hairline,
    borderTopWidth: { default: 0, [breakpoint.stack]: border.hairline },
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
    paddingTop: space.x2l,
  },
  sectionHeading: {
    margin: 0,
    paddingBottom: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  caption: {
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  swatches: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(4, 1fr)', [breakpoint.stack]: 'repeat(2, 1fr)' },
    rowGap: space.md,
  },
  swatch: {
    display: 'block',
    height: size.swatch,
  },
  swatchName: {
    display: 'block',
    paddingTop: space.sm,
  },
  typeRow: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    alignItems: 'baseline',
    gap: space.xl,
    paddingBlock: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  display: {
    fontSize: type.displaySize,
    lineHeight: type.displayLineHeight,
    letterSpacing: type.displayTracking,
    fontWeight: type.displayWeight,
  },
  title: {
    fontSize: type.titleSize,
    lineHeight: type.titleLineHeight,
    letterSpacing: type.titleTracking,
    fontWeight: type.titleWeight,
  },
  heading: {
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    letterSpacing: type.headingTracking,
    fontWeight: type.headingWeight,
  },
  body: {
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  mono: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
  row: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.xl,
  },
  status: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.xl,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink2,
  },
  statusItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.sm,
  },
  dot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
  },
  list: {
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  listRow: {
    display: 'flex',
    justifyContent: 'space-between',
    paddingBlock: space.sm,
    paddingInlineStart: space.sm,
    fontSize: type.controlSize,
    lineHeight: type.controlLineHeight,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    borderInlineStartWidth: border.rule,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: 'transparent',
  },
  listRowActive: {
    borderInlineStartColor: color.iris,
  },
  danger: {
    color: color.bad,
  },
  kbd: {
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    color: color.ink3,
  },
  chat: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.lg,
  },
  me: {
    margin: 0,
    alignSelf: 'flex-end',
    maxWidth: '80%',
    textAlign: 'end',
    color: color.ink2,
  },
  ai: {
    margin: 0,
    maxWidth: '88%',
  },
  tool: {
    paddingTop: space.sm,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  toolHeader: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.lg,
    color: color.ink3,
  },
  pre: {
    margin: 0,
    whiteSpace: 'pre',
    overflowX: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
  toolPre: {
    paddingTop: space.xs,
  },
  add: {
    color: color.ok,
  },
  del: {
    color: color.bad,
  },
  mut: {
    color: color.ink3,
  },
  term: {
    margin: 0,
    paddingBlock: space.md,
    paddingInline: space.lg,
    backgroundColor: color.termBg,
    color: color.termInk,
    fontFamily: type.monoFont,
    fontSize: type.terminalSize,
    lineHeight: type.terminalLineHeight,
  },
  icons: {
    display: 'grid',
    gridTemplateColumns: `repeat(auto-fill, minmax(${size.swatch}, 1fr))`,
    gap: space.lg,
    margin: 0,
    padding: 0,
    listStyle: 'none',
  },
  iconCell: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    minWidth: 0,
  },
  iconPair: {
    display: 'flex',
    alignItems: 'center',
    gap: space.md,
    color: color.ink,
  },
  caret: {
    display: 'inline-block',
    width: size.dot,
    height: type.captionSize,
    verticalAlign: 'text-bottom',
    backgroundColor: color.termCaret,
  },
})

const fill = stylex.create({
  ink: { backgroundColor: color.ink },
  paper: { backgroundColor: color.paper },
  iris: { backgroundColor: color.iris },
  ember: { backgroundColor: color.ember },
  surface: { backgroundColor: color.surface },
  surface2: { backgroundColor: color.surface2 },
  hairline: { backgroundColor: color.hairline },
  irisWash: { backgroundColor: color.irisWash },
  ok: { backgroundColor: color.ok },
})

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} {...stylex.props(styles.section)}>
      <h2 id={`${testId}-heading`} {...stylex.props(styles.sectionHeading)}>
        {title}
      </h2>
      {children}
    </section>
  )
}

function TypeRow({ sample, label, children }: { sample: stylex.StyleXStyles; label: string; children: string }) {
  return (
    <div {...stylex.props(styles.typeRow)}>
      <span {...stylex.props(sample)}>{children}</span>
      <span {...stylex.props(styles.caption)}>{label}</span>
    </div>
  )
}

function Pane({ theme }: { theme: Theme }) {
  const name = theme === 'light' ? 'Light theme' : 'Dark theme'
  return (
    <section
      data-theme={theme}
      aria-label={name}
      data-testid={`theme-${theme}`}
      {...stylex.props(styles.pane, theme === 'dark' && styles.paneAfter)}
    >
      <Section title="Color" testId={`theme-${theme}-color`}>
        <div {...stylex.props(styles.swatches)}>
          {swatches.map(([token, label]) => (
            <div key={token}>
              <span {...stylex.props(styles.swatch, fill[token])} />
              <span {...stylex.props(styles.swatchName, styles.caption)}>{label}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Type" testId={`theme-${theme}-type`}>
        <div>
          <TypeRow sample={styles.display} label="40">
            Session is a sandbox
          </TypeRow>
          <TypeRow sample={styles.title} label="26">
            Tool calls read as evidence
          </TypeRow>
          <TypeRow sample={styles.heading} label="18">
            Diff, terminal, files
          </TypeRow>
          <TypeRow sample={styles.body} label="15">
            Body text at 15 for phone-first reading.
          </TypeRow>
          <TypeRow sample={styles.caption} label="13">
            Metadata sits one step back.
          </TypeRow>
          <TypeRow sample={styles.mono} label="mono">
            bun run build → 262.82 kB
          </TypeRow>
        </div>
      </Section>

      <Section title="Controls" testId={`theme-${theme}-controls`}>
        <div {...stylex.props(styles.row)}>
          <Button variant="fill">Dispatch</Button>
          <Button variant="line">Review diff</Button>
          <Button variant="quiet">Cancel</Button>
          <Button variant="iris">Pause</Button>
        </div>
        <TextInput label="Prompt" placeholder="Ask bangent, or type a command" hideLabel />
        <div {...stylex.props(styles.status)}>
          <span {...stylex.props(styles.statusItem)}>
            <span {...stylex.props(styles.dot, fill.iris)} />
            sandbox awake
          </span>
          <span {...stylex.props(styles.statusItem)}>
            <span {...stylex.props(styles.dot, fill.ember)} />
            needs input
          </span>
          <span {...stylex.props(styles.statusItem)}>
            <span {...stylex.props(styles.dot, fill.ok)} />
            tests green
          </span>
        </div>
      </Section>

      <Section title="Icons" testId={`theme-${theme}-icons`}>
        <ul {...stylex.props(styles.icons)}>
          {iconNames.map((name) => (
            <li key={name} data-icon={name} {...stylex.props(styles.iconCell)}>
              <span {...stylex.props(styles.iconPair)}>
                <Icon name={name} tone="inherit" />
                <Icon name={name} size={20} tone="inherit" />
              </span>
              <span {...stylex.props(styles.caption)}>{iconLabels[name]}</span>
            </li>
          ))}
        </ul>
        <span {...stylex.props(styles.statusItem, styles.caption)}>
          <Spinner />
          Running
        </span>
      </Section>

      <Section title="Menu" testId={`theme-${theme}-menu`}>
        <ul {...stylex.props(styles.list)}>
          <li aria-current="true" {...stylex.props(styles.listRow, styles.listRowActive)}>
            Rename session <kbd {...stylex.props(styles.kbd)}>R</kbd>
          </li>
          <li {...stylex.props(styles.listRow)}>
            Duplicate <kbd {...stylex.props(styles.kbd)}>D</kbd>
          </li>
          <li {...stylex.props(styles.listRow)}>
            Pause sandbox <kbd {...stylex.props(styles.kbd)}>P</kbd>
          </li>
          <li {...stylex.props(styles.listRow, styles.danger)}>Delete session</li>
        </ul>
      </Section>

      <Section title="Conversation" testId={`theme-${theme}-conversation`}>
        <div {...stylex.props(styles.chat)}>
          <p {...stylex.props(styles.me)}>Restyle the spike page with the theme.</p>
          <p {...stylex.props(styles.ai)}>Porting the tokens into packages/ui, then repainting the page.</p>
          <div {...stylex.props(styles.tool, styles.mono)}>
            <div {...stylex.props(styles.toolHeader)}>
              <span>edit</span>
              <span>packages/ui/src/tokens.stylex.ts</span>
              <span>+18 −4</span>
            </div>
            <pre {...stylex.props(styles.pre, styles.toolPre)}>
              {'  iris: color.iris,\n'}
              <span {...stylex.props(styles.add)}>{'+ ember: color.ember,'}</span>
            </pre>
          </div>
        </div>
      </Section>

      <Section title="Diff" testId={`theme-${theme}-diff`}>
        <pre {...stylex.props(styles.pre)}>
          <span {...stylex.props(styles.mut)}>{'@@ -3,4 +3,4 @@\n'}</span>
          {"   ink: 'var(--bangent-color-ink)',\n"}
          <span {...stylex.props(styles.del)}>{"-  iris: 'var(--iris)',\n"}</span>
          <span {...stylex.props(styles.add)}>{"+  iris: 'var(--bangent-color-iris)',\n"}</span>
          {"   ember: 'var(--bangent-color-ember)',"}
        </pre>
      </Section>

      <Section title="Terminal" testId={`theme-${theme}-terminal`}>
        <pre {...stylex.props(styles.term)}>
          {'$ bun run build\n✓ built in 1.42s '}
          <span {...stylex.props(styles.caret)} />
        </pre>
      </Section>
    </section>
  )
}

function ThemePage() {
  return (
    <main data-testid="theme-page" {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <BrandMark />
        <h1 {...stylex.props(page.title)}>bangent</h1>
        <Link to="/" {...stylex.props(page.link, focusRing.ring)}>
          Components
        </Link>
      </header>
      <div {...stylex.props(styles.panes)}>
        <Pane theme="light" />
        <Pane theme="dark" />
      </div>
    </main>
  )
}
