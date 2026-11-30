import { Button, Combobox, Dialog, focusRing, Icon, iconNames, Menu, Spinner, ThemeScope } from '@bangent/ui'
import { border, breakpoint, color, size, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useState, type ReactNode } from 'react'
import type { Theme } from '../appearance'
import { BrandMark } from '../brand-mark'
import { DiffView } from '../chat/diff-view'
import { MessageList } from '../chat/message-list'
import { specimenCopy, specimenDiff, specimenFiles, specimenView, type SpecimenCopy, type SpecimenFile } from '../theme/specimen'
import { page } from '../page-styles'

export const Route = createFileRoute('/theme')({
  head: () => ({ meta: [{ title: 'Theme · bangent' }] }),
  component: ThemePage,
})

const swatches = ['ink', 'paper', 'iris', 'ember'] as const

const styles = stylex.create({
  main: {
    paddingTop: `calc(${space.x2l} + env(safe-area-inset-top))`,
    paddingBottom: 'env(safe-area-inset-bottom)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    gap: { default: space.lg, [breakpoint.compact]: space.sm },
    flexWrap: 'wrap',
    paddingInline: { default: space.x3l, [breakpoint.stack]: space.lg },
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
    maxWidth: size.readingMax,
    marginInline: 'auto',
    paddingInline: { default: space.x3l, [breakpoint.stack]: space.lg },
    paddingTop: space.x2l,
    paddingBottom: space.x4l,
  },
  paneTitle: {
    margin: 0,
    marginBottom: space.xl,
    fontSize: type.displaySize,
    lineHeight: type.displayLineHeight,
    fontWeight: type.displayWeight,
    letterSpacing: type.displayTracking,
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.md,
    paddingTop: space.x2l,
  },
  sectionHeading: {
    margin: 0,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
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
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    gap: space.sm,
  },
  swatch: {
    display: 'block',
    height: space.lg,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
  },
  swatchName: {
    display: 'block',
    paddingTop: space.sm,
  },
  typeRow: {
    display: 'grid',
    gridTemplateColumns: '1fr auto',
    alignItems: 'baseline',
    gap: space.md,
    paddingBlock: space.sm,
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
    gap: space.sm,
  },
  statusItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.sm,
  },
  pre: {
    margin: 0,
    whiteSpace: 'pre',
    overflowX: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
  term: {
    overflowX: 'auto',
    colorScheme: 'dark',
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
  iconName: { overflowWrap: 'anywhere' },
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
})

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} {...stylex.props(styles.section)}>
      <h3 id={`${testId}-heading`} {...stylex.props(styles.sectionHeading)}>
        {title}
      </h3>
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

function Pane({ theme, copy }: { theme: Theme; copy: SpecimenCopy }) {
  const name = copy[theme]
  const [file, setFile] = useState<SpecimenFile | undefined>(specimenFiles[0])
  const [applied, setApplied] = useState(false)
  const [terminal, setTerminal] = useState(false)
  return (
    <section aria-label={name} data-testid={`theme-${theme}`} {...stylex.props(styles.pane)}>
      <h2 {...stylex.props(styles.paneTitle)}>{name}</h2>
      <div {...stylex.props(styles.swatches)}>
        {swatches.map((token) => (
          <div key={token}>
            <span {...stylex.props(styles.swatch, fill[token])} />
            <span {...stylex.props(styles.swatchName, styles.caption)}>{copy[token]}</span>
          </div>
        ))}
      </div>

      <Section title={copy.controls} testId={`theme-${theme}-controls`}>
        <Combobox
          label={copy.file} placeholder={copy.fileHint} emptyText={copy.noFiles} clearLabel={copy.clear} showOptionsLabel={copy.show}
          options={specimenFiles} defaultValue={specimenFiles[0]}
          onValueChange={(picked) => {
            setFile(specimenFiles.find((entry) => entry.value === picked?.value))
            setApplied(false)
          }}
        />
        <div {...stylex.props(styles.row)}>
          <Button variant="fill" disabled={!file || applied} onClick={() => setApplied(true)}>
            {applied && <Icon name="check" tone="inherit" />}{applied ? copy.applied : copy.apply}
          </Button>
          {file ? (
            <Dialog triggerLabel={copy.review} title={file.value} closeLabel={copy.close}>
              <DiffView title={file.value} diff={specimenDiff(file)} />
            </Dialog>
          ) : <Button disabled>{copy.review}</Button>}
          {applied && <Button variant="quiet" onClick={() => setApplied(false)}>{copy.undo}</Button>}
        </div>
      </Section>

      <Section title={copy.conversation} testId={`theme-${theme}-conversation`}>
        <MessageList view={specimenView(copy)} />
      </Section>

      {file && (
        <section aria-label={file.value} {...stylex.props(styles.section)}>
          <div {...stylex.props(styles.row)}>
            <Menu
              trigger={<Button variant="line">{terminal ? copy.terminal : copy.diff}<Icon name="chevron-down" /></Button>}
              items={[copy.diff, copy.terminal]} onSelect={(item) => setTerminal(item === copy.terminal)}
            />
            <span {...stylex.props(styles.mono)}>{file.value}</span>
          </div>
          {terminal ? (
            <pre {...stylex.props(styles.term)}>{`$ cat ${file.value}\n${applied ? file.after : file.before}\n$ `}<span {...stylex.props(styles.caret)} /></pre>
          ) : applied ? <pre {...stylex.props(styles.pre)}>{file.after}</pre> : <DiffView title={file.value} diff={specimenDiff(file)} />}
        </section>
      )}

      <Section title={copy.type} testId={`theme-${theme}-type`}>
        <div>
          <TypeRow sample={styles.title} label={copy.typeRoles.title}>{copy.session}</TypeRow>
          <TypeRow sample={styles.heading} label={copy.typeRoles.heading}>{copy.title}</TypeRow>
          <TypeRow sample={styles.body} label={copy.typeRoles.body}>{copy.reply}</TypeRow>
          <TypeRow sample={styles.caption} label={copy.typeRoles.label}>{copy.ready}</TypeRow>
          <TypeRow sample={styles.mono} label="Geist Mono">bun run build</TypeRow>
        </div>
      </Section>

      <Section title={copy.icon} testId={`theme-${theme}-icons`}>
        <ul {...stylex.props(styles.icons)}>
          {iconNames.map((name) => (
            <li key={name} data-icon={name} {...stylex.props(styles.iconCell)}>
              <span {...stylex.props(styles.iconPair)}>
                <Icon name={name} tone="inherit" />
                <Icon name={name} size={20} tone="inherit" />
              </span>
              <code {...stylex.props(styles.mono, styles.iconName)}>{name}</code>
            </li>
          ))}
        </ul>
        <span {...stylex.props(styles.statusItem, styles.caption)}>
          <Spinner label={copy.running} />
          {copy.running}
        </span>
      </Section>
    </section>
  )
}

function ThemePage() {
  const [language, setLanguage] = useState<keyof typeof specimenCopy>('en')
  const copy = specimenCopy[language]
  return (
    <main lang={language === 'zh' ? 'zh-CN' : 'en'} data-testid="theme-page" {...stylex.props(styles.main)}>
      <header {...stylex.props(styles.header)}>
        <BrandMark />
        <h1 {...stylex.props(page.title)}>{copy.theme}</h1>
        <Button variant="quiet" lang={language === 'en' ? 'zh-CN' : 'en'} onClick={() => setLanguage(language === 'en' ? 'zh' : 'en')}>
          {language === 'en' ? '中文' : 'English'}
        </Button>
        <Link to="/" {...stylex.props(page.link, focusRing.ring)}>{copy.back}</Link>
      </header>
      <div {...stylex.props(styles.panes)}>
        {(['light', 'dark'] as const).map((mode) => (
          <ThemeScope key={mode} mode={mode}><Pane theme={mode} copy={copy} /></ThemeScope>
        ))}
      </div>
    </main>
  )
}
