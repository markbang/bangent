import { Button, Combobox, SegmentedControl, Spinner, TextInput, focusRing } from '@bangent/ui'
import type { DiagnosticsReport, PiExtension, SettingsView } from '@bangent/protocol'
import { useContext, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../api'
import { border, breakpoint, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { ViewerContext } from '../auth/auth-client'
import { useSignOut } from '../auth/sign-out'
import { isThemePreference } from '../appearance'
import { isLocalePreference, useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { useTheme } from '../theme/use-theme'
import { diagnosticsRows, formatCheckedAt } from './diagnostics'
import type { DiagnosticsTone } from './diagnostics'

const styles = create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.sm,
    paddingBlock: space.xl,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  heading: {
    margin: 0,
    paddingBottom: space.sm,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    fontWeight: type.headingWeight,
    color: color.ink,
  },
  /** A three-way choice reads as one control, not as a row that spans the page. */
  control: {
    maxWidth: size.modelPicker,
  },
  row: {
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1fr) max-content', [breakpoint.compact]: 'minmax(0, 1fr)' },
    alignItems: 'end',
    gap: space.sm,
    maxWidth: '42rem',
  },
  install: { justifySelf: 'start' },
  field: { display: 'flex', flexDirection: 'column', gap: space.xs, maxWidth: size.modelPicker },
  list: { display: 'flex', flexDirection: 'column', gap: space.xs, maxWidth: '42rem', listStyle: 'none', margin: 0, padding: 0 },
  extension: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: size.control },
  name: { color: color.ink, fontSize: type.bodySize, overflowWrap: 'anywhere' },
  detail: { color: color.ink2, fontSize: type.captionSize },
  help: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  diagnosticsActions: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: space.md,
  },
  checkedAt: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontVariantNumeric: 'tabular-nums',
    color: color.ink2,
  },
  diagnosticsList: {
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0,
    maxWidth: '42rem',
  },
  diagnosticsRow: {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: space.sm,
    paddingBlock: space.sm,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  diagnosticsLabel: {
    color: color.ink,
    fontSize: type.bodySize,
    lineHeight: type.bodyLineHeight,
  },
  diagnosticsValue: {
    display: 'flex',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: space.sm,
    margin: 0,
    minWidth: 0,
  },
  diagnosticsStatus: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: space.xs,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.controlWeight,
  },
  diagnosticsDot: {
    width: size.dot,
    height: size.dot,
    borderRadius: radius.pill,
    flexShrink: 0,
  },
  diagnosticsDetail: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontVariantNumeric: 'tabular-nums',
    color: color.ink2,
    overflowWrap: 'anywhere',
  },
  toneOk: { color: color.ok },
  toneWarn: { color: color.ember },
  toneBad: { color: color.bad },
  toneMuted: { color: color.ink2 },
  dotOk: { backgroundColor: color.ok },
  dotWarn: { backgroundColor: color.ember },
  dotBad: { backgroundColor: color.bad },
  dotMuted: { backgroundColor: color.ink3 },
})

const toneTextStyle = (tone: DiagnosticsTone) =>
  tone === 'ok' ? styles.toneOk : tone === 'warn' ? styles.toneWarn : tone === 'bad' ? styles.toneBad : styles.toneMuted

const toneDotStyle = (tone: DiagnosticsTone) =>
  tone === 'ok' ? styles.dotOk : tone === 'warn' ? styles.dotWarn : tone === 'bad' ? styles.dotBad : styles.dotMuted

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} {...props(styles.section)}>
      <h2 id={id} {...props(styles.heading)}>
        {title}
      </h2>
      {children}
    </section>
  )
}

export function SettingsPage() {
  const ready = useContext(ViewerContext)?.kind === 'owner'
  const signOut = useSignOut()
  const { locale: resolvedLocale, t, preference: locale, setPreference: setLocale } = useI18n()
  const { preference: theme, setPreference: setTheme } = useTheme()
  const [settings, setSettings] = useState<SettingsView>()
  const modelOptions = (settings?.models ?? []).map((model) => ({ value: `${model.provider}/${model.id}`, label: model.name ?? model.id, detail: model.provider }))
  const [extensions, setExtensions] = useState<Array<PiExtension>>([])
  const [packageName, setPackageName] = useState('')
  const [busy, setBusy] = useState<'install' | 'remove'>()
  const [modelBusy, setModelBusy] = useState(false)
  const [extensionError, setExtensionError] = useState<string>()
  const [modelError, setModelError] = useState<string>()
  const [loadError, setLoadError] = useState<string>()
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport>()
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false)
  const [diagnosticsFailed, setDiagnosticsFailed] = useState(false)
  const diagnosticsAbort = useRef<AbortController | undefined>(undefined)

  useEffect(() => {
    if (!ready) {return}
    void Promise.all([api.settings.get(), api.settings.extensions()]).then(([view, list]) => {
      setSettings(view)
      setExtensions(list.extensions)
    }).catch((error: unknown) => setLoadError(error instanceof Error ? error.message : String(error)))
  }, [ready])

  useEffect(() => () => {
    diagnosticsAbort.current?.abort()
  }, [])

  async function runDiagnostics() {
    diagnosticsAbort.current?.abort()
    const abort = new AbortController()
    diagnosticsAbort.current = abort
    setDiagnosticsBusy(true)
    setDiagnosticsFailed(false)
    try {
      const report = await api.settings.diagnostics({ signal: abort.signal })
      if (!abort.signal.aborted) {setDiagnostics(report)}
    } catch {
      if (!abort.signal.aborted) {setDiagnosticsFailed(true)}
    } finally {
      if (diagnosticsAbort.current === abort) {setDiagnosticsBusy(false)}
    }
  }

  async function addExtension(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy('install')
    setExtensionError(undefined)
    try {
      const result = await api.settings.addExtension(packageName)
      setExtensions(result.extensions)
      setPackageName('')
    } catch (error) {setExtensionError(error instanceof Error ? error.message : String(error))} finally {setBusy(undefined)}
  }

  async function removeExtension(extension: PiExtension) {
    setBusy('remove')
    setExtensionError(undefined)
    try {setExtensions((await api.settings.removeExtension(extension.name)).extensions)}
    catch (error) {setExtensionError(error instanceof Error ? error.message : String(error))} finally {setBusy(undefined)}
  }

  const busyLabel = busy === 'install' ? t('settings.installing') : busy === 'remove' ? t('settings.removing') : undefined

  const themeOptions = [
    { value: 'system', label: t('appearance.system') },
    { value: 'light', label: t('appearance.light') },
    { value: 'dark', label: t('appearance.dark') },
  ]
  const languageOptions = [
    { value: 'system', label: t('language.system') },
    { value: 'en', label: t('language.english') },
    { value: 'zh', label: t('language.chinese') },
  ]

  return (
    <main data-testid="settings-page" hidden={!ready} inert={!ready} {...props(page.column, page.document)}>
      <header {...props(page.header)}>
        <h1 {...props(page.title)}>{t('common.settings')}</h1>
        <Link to="/" {...props(page.link, focusRing.ring)}>
          {t('common.backToChat')}
        </Link>
        <Button variant="quiet" data-testid="sign-out" disabled={!signOut} onClick={signOut}>
          {t('common.signOut')}
        </Button>
      </header>

      <Section id="settings-appearance" title={t('appearance.title')}>
        <SegmentedControl
          labelledBy="settings-appearance"
          options={themeOptions}
          value={theme}
          onChange={(value) => {
            if (isThemePreference(value)) {setTheme(value)}
          }}
          testId="settings-theme"
          style={styles.control}
        />
      </Section>

      <Section id="settings-language" title={t('common.language')}>
        <SegmentedControl
          labelledBy="settings-language"
          options={languageOptions}
          value={locale}
          onChange={(value) => { if (isLocalePreference(value)) {setLocale(value)} }}
          testId="settings-language"
          style={styles.control}
        />
      </Section>

      <Section id="settings-default-model" title={t('settings.defaultModel')}>
        <div aria-busy={!settings && !loadError} {...props(styles.field)}>
          {settings || loadError ? (
            <Combobox
              label={t('settings.defaultModel')}
              hideLabel
              placeholder={t('settings.defaultModel')}
              emptyText={t('settings.noModels')}
              options={modelOptions}
              defaultValue={modelOptions.find((option) => option.value === settings?.model)}
              inputTestId="settings-model"
              onValueChange={(option) => {
                if (!option || modelBusy) {return}
                const [provider, ...id] = option.value.split('/')
                setModelBusy(true)
                setModelError(undefined)
                void api.settings.saveModel({ provider, id: id.join('/') }).then(setSettings).catch((error: unknown) => setModelError(error instanceof Error ? error.message : String(error))).finally(() => setModelBusy(false))
              }}
            />
          ) : (
            <p data-testid="settings-loading" {...props(page.loading)}>
              <span aria-hidden="true"><Spinner pattern="pulse" /></span>
              {t('model.loading')}
            </p>
          )}
          <p {...props(styles.help)}>{t('settings.defaultModelHint')}</p>
          {(loadError ?? modelError) && <p role="alert" {...props(styles.error)}>{loadError ?? modelError}</p>}
        </div>
      </Section>

      <Section id="settings-diagnostics" title={t('diagnostics.title')}>
        <div {...props(styles.diagnosticsActions)}>
          <Button
            variant="line"
            data-testid="diagnostics-run"
            aria-busy={diagnosticsBusy}
            disabled={diagnosticsBusy}
            onClick={() => void runDiagnostics()}
          >
            {diagnosticsBusy ? (
              <>
                <span aria-hidden="true"><Spinner pattern="pulse" /></span>
                {t('diagnostics.running')}
              </>
            ) : diagnostics ? t('diagnostics.rerun') : t('diagnostics.run')}
          </Button>
          {diagnostics ? (
            <span data-testid="diagnostics-checked-at" {...props(styles.checkedAt)}>
              {t('diagnostics.checkedAt', { time: formatCheckedAt(diagnostics.checkedAt, resolvedLocale) })}
            </span>
          ) : null}
        </div>
        {diagnosticsFailed ? (
          <p role="alert" data-testid="diagnostics-error" {...props(styles.error)}>
            {t('diagnostics.failed')}
          </p>
        ) : null}
        {diagnostics ? (
          <dl data-testid="diagnostics-list" {...props(styles.diagnosticsList)}>
            {diagnosticsRows(diagnostics, t).map((row) => (
              <div
                key={row.id}
                data-testid={`diagnostics-item-${row.id}`}
                data-status={row.rawStatus}
                {...props(styles.diagnosticsRow)}
              >
                <dt {...props(styles.diagnosticsLabel)}>{row.label}</dt>
                <dd {...props(styles.diagnosticsValue)}>
                  <span data-testid={`diagnostics-status-${row.id}`} {...props(styles.diagnosticsStatus, toneTextStyle(row.tone))}>
                    <span aria-hidden="true" {...props(styles.diagnosticsDot, toneDotStyle(row.tone))} />
                    {row.status}
                  </span>
                  <span data-testid={`diagnostics-detail-${row.id}`} {...props(styles.diagnosticsDetail)}>
                    {row.detail}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </Section>

      <Section id="settings-extensions" title={t('settings.extensions')}>
        <p {...props(styles.help)}>{t('settings.extensionsHint')}</p>
        <form onSubmit={(event) => void addExtension(event)} aria-busy={busy !== undefined} {...props(styles.row)}>
          <TextInput label={t('settings.extensionPackage')} value={packageName} onChange={(event) => setPackageName(event.target.value)} placeholder="@scope/pi-extension" />
          <Button type="submit" variant="fill" style={styles.install} disabled={busy !== undefined || !settings || packageName.trim() === ''}>{t('settings.addExtension')}</Button>
        </form>
        {busyLabel ? (
          <p data-testid="extensions-loading" {...props(page.loading)}>
            <span aria-hidden="true"><Spinner pattern="pulse" /></span>
            {busyLabel}
          </p>
        ) : null}
        {extensionError && <p role="alert" {...props(styles.error)}>{extensionError}</p>}
        {extensions.length > 0 && <ul {...props(styles.list)}>
          {extensions.map((extension) => <li key={extension.name} {...props(styles.extension)}>
            <span><span {...props(styles.name)}>{extension.name}</span> <span {...props(styles.detail)}>{extension.version}</span></span>
            <Button variant="quiet" disabled={busy !== undefined} onClick={() => void removeExtension(extension)}>{t('common.remove')}</Button>
          </li>)}
        </ul>}
      </Section>

    </main>
  )
}
