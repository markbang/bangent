import { Button, SegmentedControl, TextInput, focusRing } from '@bangent/ui'
import type { PiExtension, SettingsView } from '@bangent/protocol'
import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { api } from '../api'
import { border, color, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import type { ReactNode } from 'react'
import { signOut } from '../auth/auth-client'
import { isThemePreference } from '../appearance'
import { isLocalePreference, useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { useTheme } from '../theme/use-theme'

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
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: space.sm },
  field: { display: 'flex', flexDirection: 'column', gap: space.xs, maxWidth: size.modelPicker },
  label: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink2 },
  select: { minHeight: size.control, paddingInline: space.sm, borderWidth: border.hairline, borderStyle: 'solid', borderColor: color.fieldEdge, borderRadius: 6, backgroundColor: color.surface, color: color.ink, fontFamily: type.font, fontSize: type.controlSize },
  list: { display: 'flex', flexDirection: 'column', gap: space.xs, maxWidth: '42rem', listStyle: 'none', margin: 0, padding: 0 },
  extension: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: space.md, minHeight: size.control },
  name: { color: color.ink, fontSize: type.bodySize, overflowWrap: 'anywhere' },
  detail: { color: color.ink2, fontSize: type.captionSize },
  help: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
  error: { color: color.bad, fontSize: type.captionSize, lineHeight: type.captionLineHeight, margin: 0 },
})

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
  const { t, preference: locale, setPreference: setLocale } = useI18n()
  const { preference: theme, setPreference: setTheme } = useTheme()
  const [settings, setSettings] = useState<SettingsView>()
  const [extensions, setExtensions] = useState<Array<PiExtension>>([])
  const [packageName, setPackageName] = useState('')
  const [busy, setBusy] = useState(false)
  const [modelBusy, setModelBusy] = useState(false)
  const [extensionError, setExtensionError] = useState<string>()
  const [modelError, setModelError] = useState<string>()
  const [loadError, setLoadError] = useState<string>()

  useEffect(() => {
    void Promise.all([api.settings.get(), api.settings.extensions()]).then(([view, list]) => {
      setSettings(view)
      setExtensions(list.extensions)
    }).catch((error: unknown) => setLoadError(error instanceof Error ? error.message : String(error)))
  }, [])

  async function addExtension(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setExtensionError(undefined)
    try {
      const result = await api.settings.addExtension(packageName)
      setExtensions(result.extensions)
      setPackageName('')
    } catch (error) {setExtensionError(error instanceof Error ? error.message : String(error))} finally {setBusy(false)}
  }

  async function removeExtension(extension: PiExtension) {
    setBusy(true)
    setExtensionError(undefined)
    try {setExtensions((await api.settings.removeExtension(extension.name)).extensions)}
    catch (error) {setExtensionError(error instanceof Error ? error.message : String(error))} finally {setBusy(false)}
  }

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
    <main data-testid="settings-page" {...props(page.column, page.document)}>
      <header {...props(page.header)}>
        <h1 {...props(page.title)}>{t('common.settings')}</h1>
        <Link to="/" {...props(page.link, focusRing.ring)}>
          {t('common.backToChat')}
        </Link>
        <Button variant="quiet" data-testid="sign-out" onClick={() => void signOut()}>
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
        {loadError && <p role="alert" {...props(styles.error)}>{loadError}</p>}
        {!settings && !loadError && <p {...props(styles.help)}>{t('common.loading')}</p>}
        {settings && <div {...props(styles.field)}>
          <label htmlFor="settings-model" {...props(styles.label)}>{t('settings.defaultModel')}</label>
          <select id="settings-model" value={settings.model ?? ''} disabled={modelBusy || settings.models.length === 0} {...props(styles.select)} onChange={(event) => {
            const [provider, ...id] = event.target.value.split('/')
            if (provider && id.length) {
              setModelBusy(true)
              setModelError(undefined)
              void api.settings.saveModel({ provider, id: id.join('/') }).then(setSettings).catch((error: unknown) => setModelError(error instanceof Error ? error.message : String(error))).finally(() => setModelBusy(false))
            }
          }}>
            {!settings.model && <option value="">{t('settings.noModels')}</option>}
            {settings.models.map((model) => <option key={`${model.provider}/${model.id}`} value={`${model.provider}/${model.id}`}>{model.name ?? model.id} · {model.provider}</option>)}
          </select>
          <p {...props(styles.help)}>{t('settings.defaultModelHint')}</p>
          {modelError && <p role="alert" {...props(styles.error)}>{modelError}</p>}
        </div>}
      </Section>

      <Section id="settings-extensions" title={t('settings.extensions')}>
        <p {...props(styles.help)}>{t('settings.extensionsHint')}</p>
        <ul {...props(styles.list)}>
          {extensions.map((extension) => <li key={extension.name} {...props(styles.extension)}>
            <span><span {...props(styles.name)}>{extension.name}</span> <span {...props(styles.detail)}>{extension.version}</span></span>
            <Button variant="quiet" disabled={busy} onClick={() => void removeExtension(extension)}>{t('common.remove')}</Button>
          </li>)}
        </ul>
        <form onSubmit={(event) => void addExtension(event)} {...props(styles.row)}>
          <TextInput label={t('settings.extensionPackage')} value={packageName} onChange={(event) => setPackageName(event.target.value)} placeholder="@scope/pi-extension" style={styles.select} />
          <Button type="submit" variant="fill" disabled={busy || packageName.trim() === ''}>{busy ? t('common.loading') : t('settings.addExtension')}</Button>
        </form>
        {extensionError && <p role="alert" {...props(styles.error)}>{extensionError}</p>}
      </Section>

    </main>
  )
}
