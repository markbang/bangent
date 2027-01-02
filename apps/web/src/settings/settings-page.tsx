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
import { forget, remember } from '../request-cache'
import { PiSettings } from './pi-settings'
import { ComputerSettings } from './computer-settings'
import { EnvironmentSettings } from './environment-settings'
import { ModelSettings } from './model-settings'
import { ProviderSettings } from './provider-settings'
import { diagnosticsRows, formatCheckedAt } from './diagnostics'

const styles = create({
  header: { paddingBottom: 0 },
  section: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.md,
    marginBlockStart: { default: space.x2l, [breakpoint.compact]: space.xl },
  },
  preference: {
    gridTemplateColumns: { default: `minmax(0, 1fr) ${size.modelPicker}`, [breakpoint.compact]: 'minmax(0, 1fr)' },
    alignItems: 'center',
    gap: space.sm,
  },
  secondary: { paddingInline: space.md, flexShrink: 0 },
  /** A three-way choice reads as one control, not as a row that spans the page. */
  control: {
    maxWidth: size.modelPicker,
  },
  row: {
    display: 'grid',
    gridTemplateColumns: { default: 'minmax(0, 1fr) max-content', [breakpoint.compact]: 'minmax(0, 1fr)' },
    alignItems: 'end',
    gap: space.md,
  },
  install: { paddingBlock: space.sm },
  field: { display: 'flex', flexDirection: 'column', gap: space.sm, maxWidth: size.modelPicker },
  loading: { minHeight: size.touchTarget },
  list: { listStyle: 'none', margin: 0, padding: 0 },
  listRow: {
    paddingBlock: space.sm,
    borderBottomWidth: { default: border.hairline, ':last-child': 0 },
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  extension: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.md },
  package: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: space.sm, overflowWrap: 'anywhere', minWidth: 0 },
  version: { color: color.ink2 },
  help: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0, overflowWrap: 'anywhere' },
  diagnosticsActions: {
    display: 'flex',
    alignItems: 'center',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: space.sm,
  },
  checkedAt: {
    fontVariantNumeric: 'tabular-nums',
    color: color.ink2,
  },
  diagnosticsRow: {
    display: 'grid',
    gridTemplateColumns: 'minmax(7rem, 1fr) minmax(0, 3fr)',
    alignItems: 'baseline',
    gap: space.sm,
  },
  diagnosticsValue: {
    display: 'flex',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    columnGap: space.sm,
    rowGap: space.xs,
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
    fontVariantNumeric: 'tabular-nums',
    color: color.ink2,
    overflowWrap: 'anywhere',
  },
  ok: { backgroundColor: color.ok },
  warn: { backgroundColor: color.ember },
  bad: { backgroundColor: color.bad },
  muted: { backgroundColor: color.ink2 },
})

function Section({ id, title, hint, preference, children }: { id: string; title: string; hint?: string; preference?: boolean; children: ReactNode }) {
  return (
    <section aria-labelledby={id} {...props(styles.section, preference && styles.preference)}>
      <div>
        <h2 id={id} {...props(page.heading)}>{title}</h2>
        {hint && <p {...props(styles.help)}>{hint}</p>}
      </div>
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
  const [mountHome, setMountHome] = useState(false)
  const [homeUnsupported, setHomeUnsupported] = useState(false)
  const modelOptions = (settings?.models ?? []).map((model) => ({ value: `${model.provider}/${model.id}`, label: model.name ?? model.id, detail: model.providerName ?? model.provider }))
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

  function settingsChanged(view: SettingsView) {
    setSettings(view)
    setModelError(undefined)
    setDiagnostics(undefined)
    remember('settings', view)
    if (view.computer) {forget('session:')}
  }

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
    <main data-testid="settings-page" inert={!ready} {...props(page.column, page.document)}>
      <header {...props(page.header, styles.header)}>
        <h1 {...props(page.title)}>{t('common.settings')}</h1>
        <Link to="/" {...props(page.link, focusRing.ring)}>
          {t('common.backToChat')}
        </Link>
        <Button style={styles.secondary} data-testid="sign-out" disabled={!signOut} onClick={signOut}>
          {t('common.signOut')}
        </Button>
      </header>

      <Section preference id="settings-appearance" title={t('appearance.title')}>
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

      <Section preference id="settings-language" title={t('common.language')}>
        <SegmentedControl
          labelledBy="settings-language"
          options={languageOptions}
          value={locale}
          onChange={(value) => { if (isLocalePreference(value)) {setLocale(value)} }}
          testId="settings-language"
          style={styles.control}
        />
      </Section>

      {settings?.computer && (
        <Section id="settings-providers" title={t('provider.title')} hint={!settings.models.length ? t('provider.first') : undefined}>
          <ProviderSettings settings={settings} onChange={settingsChanged} />
        </Section>
      )}

      {(!settings?.computer || settings.models.length > 0) && <Section preference id="settings-default-model" title={t('settings.defaultModel')} hint={t('settings.defaultModelHint')}>
        <div aria-busy={!settings && !loadError} {...props(styles.field)}>
          {settings || loadError ? (
            <Combobox
              key={settings?.computer ? settings.model : undefined}
              label={t('settings.defaultModel')}
              hideLabel
              clearLabel={t('settings.clearModel')}
              showOptionsLabel={t('settings.showModels')}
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
                void api.settings.saveModel({ provider, id: id.join('/') }).then(settingsChanged).catch((error: unknown) => setModelError(error instanceof Error ? error.message : String(error))).finally(() => setModelBusy(false))
              }}
            />
          ) : (
            <p data-testid="settings-loading" {...props(page.loading, styles.loading)}>
              <span aria-hidden="true"><Spinner pattern="pulse" /></span>
              {t('model.loading')}
            </p>
          )}
          {(loadError ?? modelError) && <p role="alert" {...props(styles.error)}>{loadError ?? modelError}</p>}
        </div>
      </Section>}

      {settings?.computer && settings.models.length > 0 && (
        <ModelSettings key={settings.model} settings={settings} onChange={settingsChanged} />
      )}

      {settings?.computer && (
        <>
          <Section id="settings-extensions" title={t('settings.extensions')} hint={t('pi.hint')}>
            <PiSettings onMountChange={setMountHome} homeUnsupported={homeUnsupported} />
          </Section>
          <Section id="settings-environment" title={t('environment.title')} hint={t('environment.hint')}>
            <EnvironmentSettings variables={settings.environment ?? []} onChange={settingsChanged} />
          </Section>
          <Section id="settings-computer" title={t('computer.title')}>
            <ComputerSettings needsEnvironment={!!settings.environment?.length} needsHome={mountHome} onHomeUnsupported={setHomeUnsupported} />
          </Section>
        </>
      )}

      <section aria-labelledby="settings-diagnostics" {...props(styles.section)}>
        <div {...props(styles.diagnosticsActions)}>
          <div>
            <h2 id="settings-diagnostics" {...props(page.heading)}>{t('diagnostics.title')}</h2>
            {diagnostics ? (
              <span role="status" data-testid="diagnostics-checked-at" {...props(page.mono, styles.checkedAt)}>
                {t('diagnostics.checkedAt', { time: formatCheckedAt(diagnostics.checkedAt, resolvedLocale) })}
              </span>
            ) : null}
          </div>
          <Button
            style={styles.secondary}
            data-testid="diagnostics-run"
            aria-busy={diagnosticsBusy}
            aria-disabled={diagnosticsBusy}
            onClick={() => { if (!diagnosticsBusy) {void runDiagnostics()} }}
          >
            {diagnosticsBusy ? (
              <>
                <span aria-hidden="true"><Spinner pattern="pulse" /></span>
                {t('diagnostics.running')}
              </>
            ) : diagnostics ? t('diagnostics.rerun') : t('diagnostics.run')}
          </Button>
        </div>
        {diagnosticsFailed ? (
          <p role="alert" data-testid="diagnostics-error" {...props(styles.error)}>
            {t('diagnostics.failed')}
          </p>
        ) : null}
        {diagnostics ? (
          <dl data-testid="diagnostics-list" {...props(styles.list)}>
            {diagnosticsRows(diagnostics, t).map((row) => (
              <div
                key={row.id}
                data-testid={`diagnostics-item-${row.id}`}
                data-status={row.rawStatus}
                {...props(styles.listRow, styles.diagnosticsRow)}
              >
                <dt>{row.label}</dt>
                <dd {...props(styles.diagnosticsValue)}>
                  <span data-testid={`diagnostics-status-${row.id}`} {...props(styles.diagnosticsStatus)}>
                    <span aria-hidden="true" {...props(styles.diagnosticsDot, styles[row.tone])} />
                    {row.status}
                  </span>
                  <span data-testid={`diagnostics-detail-${row.id}`} {...props(page.mono, styles.diagnosticsDetail)}>
                    {row.detail}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </section>

      {settings && !settings.computer && <Section id="settings-extensions" title={t('settings.extensions')}>
        <p id="extensions-hint" {...props(styles.help)}>{t('settings.extensionsHint')}</p>
        <form aria-labelledby="settings-extensions" aria-describedby="extensions-hint" onSubmit={(event) => void addExtension(event)} aria-busy={busy !== undefined} {...props(styles.row)}>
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
          {extensions.map((extension) => <li key={extension.name} {...props(styles.listRow, styles.extension)}>
            <span {...props(styles.package)}>
              <span>{extension.name}</span>
              <span {...props(page.mono, styles.version)}>{extension.version}</span>
            </span>
            <Button style={styles.secondary} aria-label={`${t('common.remove')} ${extension.name}`} disabled={busy !== undefined} onClick={() => void removeExtension(extension)}>{t('common.remove')}</Button>
          </li>)}
        </ul>}
      </Section>}

    </main>
  )
}
