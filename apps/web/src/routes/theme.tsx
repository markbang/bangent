import { Button, Combobox, CommandPalette, Dialog, focusRing, Icon, iconNames, Menu, Spinner, ThemeScope } from '@bangent/ui'
import { border, breakpoint, color, radius, shadow, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useContext, useState } from 'react'
import type { ReactNode } from 'react';
import type { Theme } from '../appearance'
import { ViewerContext } from '../auth/auth-client'
import { BrandMark } from '../brand-mark'
import { DiffView } from '../chat/diff-view'
import { MessageList } from '../chat/message-list'
import { PrintRun } from '../theme/print-run'
import { specimenCopy, specimenDiff, specimenFiles, specimenView } from '../theme/specimen';
import type { SpecimenCopy, SpecimenFile } from '../theme/specimen';
import { page } from '../page-styles'

export const Route = createFileRoute('/theme')({
  head: () => ({ meta: [{ title: 'Theme · bangent' }] }),
  component: ThemePage,
})

const surfaces = ['paper', 'surface', 'surface2', 'surfacePressed'] as const
const inks = ['ink', 'ink2', 'ink3'] as const
const signals = ['iris', 'ember', 'ok', 'bad'] as const

const styles = create({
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
    gridTemplateColumns: { default: 'repeat(2, minmax(0, 1fr))', [breakpoint.stack]: 'minmax(0, 1fr)' },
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
    overflowWrap: 'anywhere',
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
  palette: {
    display: 'grid',
    gap: space.md,
  },
  swatches: {
    display: 'grid',
    gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.lg,
    overflow: 'hidden',
  },
  swatch: {
    display: 'grid',
    placeItems: 'center',
    minHeight: size.swatch,
    paddingInline: space.xs,
    color: color.ink2,
  },
  signal: { borderRadius: radius.sm, paddingInline: space.sm, paddingBlock: space.xs },
  heat: { display: 'inline-flex', gap: size.heatGap },
  day: { width: size.heatCell, height: size.heatCell },
  work: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.md,
    padding: space.lg,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    borderRadius: radius.x3l,
    backgroundColor: color.surface,
    boxShadow: shadow.lift,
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
  applySlot: { display: 'inline-grid' },
  apply: { gridArea: '1 / 1' },
  hidden: { visibility: 'hidden' },
  diffSlot: {
    fontSize: type.monoSize,
    minBlockSize: `calc(5 * ${type.monoLineHeight} * 1em)`,
  },
  statusItem: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.sm,
  },
  loaders: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: space.lg,
    margin: 0,
    marginTop: space.md,
    padding: 0,
    listStyle: 'none',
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

const fill = create({
  ink: { color: color.ink },
  ink2: { color: color.ink2 },
  ink3: { color: color.ink3 },
  paper: { backgroundColor: color.paper },
  surface: { backgroundColor: color.surface },
  surface2: { backgroundColor: color.surface2 },
  surfacePressed: { backgroundColor: color.surfacePressed },
  iris: { color: color.iris, backgroundColor: color.irisWash },
  ember: { color: color.ember, backgroundColor: color.emberWash },
  ok: { color: color.ok, backgroundColor: color.okWash },
  bad: { color: color.bad, backgroundColor: color.badWash },
  heat1: { backgroundColor: color.heat1 },
  heat2: { backgroundColor: color.heat2 },
  heat3: { backgroundColor: color.heat3 },
  heat4: { backgroundColor: color.heat4 },
})

function Section({ title, testId, children }: { title: string; testId: string; children: ReactNode }) {
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} {...props(styles.section)}>
      <h3 id={`${testId}-heading`} {...props(styles.sectionHeading)}>
        {title}
      </h3>
      {children}
    </section>
  )
}

function TypeRow({ sample, label, children }: { sample: StyleXStyles; label: string; children: string }) {
  return (
    <div {...props(styles.typeRow)}>
      <span {...props(sample)}>{children}</span>
      <span {...props(styles.caption)}>{label}</span>
    </div>
  )
}

function Pane({ theme, copy }: { theme: Theme; copy: SpecimenCopy }) {
  const name = copy[theme]
  const [file, setFile] = useState<SpecimenFile | undefined>(specimenFiles[0])
  const [applied, setApplied] = useState(false)
  const [terminal, setTerminal] = useState(false)
  const [commands, setCommands] = useState(false)
  return (
    <section aria-label={name} data-testid={`theme-${theme}`} {...props(styles.pane)}>
      <h2 {...props(styles.paneTitle)}>{name}</h2>
      <div {...props(styles.palette)}>
        <div {...props(styles.swatches)}>
          {surfaces.map(token => <span key={token} {...props(styles.caption, styles.swatch, fill[token])}>{copy[token]}</span>)}
        </div>
        <div {...props(styles.row, styles.body)}>
          {inks.map(token => <span key={token} {...props(fill[token])}>{copy[token]}</span>)}
        </div>
        <div {...props(styles.row)}>
          {signals.map(token => <span key={token} {...props(styles.caption, styles.signal, fill[token])}>{copy[token]}</span>)}
        </div>
        <div {...props(styles.row, styles.caption)}>
          <span>{copy.heat}</span><span>{copy.low}</span>
          <span aria-hidden="true" {...props(styles.heat)}>
            {(['surface2', 'heat1', 'heat2', 'heat3', 'heat4'] as const).map(token => <span key={token} {...props(styles.day, fill[token])} />)}
          </span>
          <span>{copy.high}</span>
        </div>
      </div>

      <Section title={copy.controls} testId={`theme-${theme}-controls`}>
        <div {...props(styles.work)}>
          <Combobox
            label={copy.file} placeholder={copy.fileHint} emptyText={copy.noFiles} clearLabel={copy.clear} showOptionsLabel={copy.show}
            options={specimenFiles} defaultValue={specimenFiles[0]}
            onValueChange={(picked) => {
              setFile(specimenFiles.find((entry) => entry.value === picked?.value))
              setApplied(false)
            }}
          />
          <div {...props(styles.row)}>
            <div {...props(styles.applySlot)}>
              <Button variant="fill" style={[styles.apply, applied && styles.hidden]} disabled={!file || applied} onClick={() => setApplied(true)}>{copy.apply}</Button>
              <Button variant="fill" style={[styles.apply, !applied && styles.hidden]} disabled>
                <Icon name="check" tone="inherit" />{copy.applied}
              </Button>
            </div>
            {file ? (
              <Dialog triggerLabel={copy.review} title={file.value} closeLabel={copy.close}>
                <DiffView title={file.value} diff={specimenDiff(file)} />
              </Dialog>
            ) : <Button disabled>{copy.review}</Button>}
            <Button variant="quiet" onClick={() => setCommands(true)}><Icon name="command" tone="inherit" />{copy.commands}</Button>
            <Button variant="quiet" style={!applied ? styles.hidden : undefined} disabled={!applied} onClick={() => setApplied(false)}>{copy.undo}</Button>
          </div>
        </div>
        <CommandPalette
          open={commands} onOpenChange={setCommands} title={copy.commands} placeholder={copy.commandHint} emptyText={copy.noFiles}
          groups={[
            { label: copy.controls, commands: [
              { value: 'apply', label: copy.apply, icon: 'check', shortcut: 'mod+enter' },
              { value: 'terminal', label: copy.terminal, shortcut: 't' },
            ] },
            { label: copy.file, commands: specimenFiles.map((entry) => ({ value: entry.value, label: entry.label, icon: 'folder' as const })) },
          ]}
          onRun={(value) => {
            if (value === 'apply') {setApplied(true)}
            else if (value === 'terminal') {setTerminal(true)}
            else {
              setFile(specimenFiles.find((entry) => entry.value === value))
              setApplied(false)
            }
          }}
        />
      </Section>

      <Section title={copy.conversation} testId={`theme-${theme}-conversation`}>
        <MessageList view={specimenView(copy)} />
      </Section>

      {file && (
        <section aria-label={file.value} {...props(styles.section)}>
          <div {...props(styles.row)}>
            <Menu
              trigger={<Button variant="line">{terminal ? copy.terminal : copy.diff}<Icon name="chevron-down" /></Button>}
              items={[copy.diff, copy.terminal]} onSelect={(item) => setTerminal(item === copy.terminal)}
            />
            <span {...props(styles.mono)}>{file.value}</span>
          </div>
          <div {...props(styles.diffSlot)}>
            {terminal ? (
              <pre {...props(styles.term)}>{`$ cat ${file.value}\n${applied ? file.after : file.before}\n$ `}<span {...props(styles.caret)} /></pre>
            ) : applied ? <pre {...props(styles.pre)}>{file.after}</pre> : <DiffView title={file.value} diff={specimenDiff(file)} />}
          </div>
        </section>
      )}

      <Section title={copy.worksheet} testId={`theme-${theme}-worksheet`}>
        <div {...props(styles.work)}><PrintRun copy={copy} /></div>
      </Section>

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
        <ul {...props(styles.icons)}>
          {iconNames.map((name) => (
            <li key={name} data-icon={name} {...props(styles.iconCell)}>
              <span {...props(styles.iconPair)}>
                <Icon name={name} tone="inherit" />
                <Icon name={name} size={20} tone="inherit" />
              </span>
              <code {...props(styles.mono, styles.iconName)}>{name}</code>
            </li>
          ))}
        </ul>
        <ul {...props(styles.loaders, styles.caption)}>
          {([['orbit', copy.running], ['pulse', copy.waiting], ['breathe', copy.thinking]] as const).map(([pattern, title]) => (
            <li key={pattern} {...props(styles.statusItem)}>
              <Spinner pattern={pattern} label={title} />
              {title}
            </li>
          ))}
        </ul>
      </Section>
    </section>
  )
}

function ThemePage() {
  const ready = useContext(ViewerContext)?.kind === 'owner'
  const [language, setLanguage] = useState<keyof typeof specimenCopy>('en')
  const copy = specimenCopy[language]
  return (
    <main lang={language === 'zh' ? 'zh-CN' : 'en'} data-testid="theme-page" inert={!ready} {...props(styles.main)}>
      <header {...props(styles.header)}>
        <BrandMark />
        <h1 {...props(page.title)}>{copy.theme}</h1>
        <Button variant="quiet" lang={language === 'en' ? 'zh-CN' : 'en'} onClick={() => setLanguage(language === 'en' ? 'zh' : 'en')}>
          {language === 'en' ? '中文' : 'English'}
        </Button>
        <Link to="/" {...props(page.link, focusRing.ring)}>{copy.back}</Link>
      </header>
      <div {...props(styles.panes)}>
        {(['light', 'dark'] as const).map((mode) => (
          <ThemeScope key={mode} mode={mode}><Pane theme={mode} copy={copy} /></ThemeScope>
        ))}
      </div>
    </main>
  )
}
