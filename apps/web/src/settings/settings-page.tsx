import { modelKey } from '@bangent/sdk'
import { Button, ChoiceList, Combobox, focusRing, Textarea, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { signOut } from '../auth/auth-client'
import { isLocalePreference, useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { cachedSettings, getSettings, removeProvider, saveModel, saveModelOverrides, saveProvider } from './settings-client';
import type { SettingsView } from './settings-client';

const styles = create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    paddingTop: space.x2l,
  },
  heading: {
    margin: 0,
    paddingBottom: space.sm,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    fontSize: type.headingSize,
    lineHeight: type.headingLineHeight,
    fontWeight: type.headingWeight,
    color: color.ink,
  },
  status: {
    display: 'flex',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    gap: space.md,
    margin: 0,
    paddingBlock: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  statusLabel: {
    flexShrink: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  statusValue: {
    minWidth: 0,
    overflowWrap: 'anywhere',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
  },
  mono: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    color: color.ink2,
    overflowWrap: 'anywhere',
  },
  attention: {
    color: color.bad,
  },
  error: {
    margin: 0,
    paddingBlock: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.bad,
    overflowWrap: 'anywhere',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: space.lg,
    paddingBlock: space.sm,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  rowName: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    flexGrow: 1,
    minWidth: 0,
  },
  rowMeta: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  field: {
    paddingTop: space.lg,
  },
  label: {
    display: 'flex',
    flexDirection: 'column',
    gap: space.xs,
    minWidth: 0,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.xl,
    paddingTop: space.lg,
  },
  path: {
    margin: 0,
    paddingInlineStart: 0,
    listStyle: 'none',
    paddingTop: space.x2l,
    fontFamily: type.monoFont,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
    overflowWrap: 'anywhere',
  },
  notice: {
    margin: 0,
    paddingTop: space.md,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.bad,
  },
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

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Status({ view }: { view: SettingsView }) {
  const { t } = useI18n()
  const value = view.model ?? (view.provider === 'fake' ? t('common.fake') : view.status === 'unavailable' ? t('common.unavailable') : t('common.noModel'))
  const attention = view.model === null && view.provider !== 'fake'
  return (
    <p {...props(styles.status)}>
      <span {...props(styles.statusLabel)}>{t('settings.currentModel')}</span>
      <span {...props(styles.statusValue, attention && styles.attention)}>{value}</span>
    </p>
  )
}

function isSettingsObject(value: unknown): value is Parameters<typeof saveModelOverrides>[0] {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

type ProviderEntry = SettingsView['providers'][number]

const providerExample = `{
  "baseUrl": "https://…/v1",
  "api": "openai-completions",
  "models": [
    { "id": "my-model", "name": "My Model", "contextWindow": 128000, "maxTokens": 16384,
      "cost": { "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0 } }
  ]
}`

export function SettingsPage() {
  const { t, preference, setPreference } = useI18n()
  const [view, setView] = useState<SettingsView | undefined>(cachedSettings)
  const [editing, setEditing] = useState<string | null>(null)
  const [provider, setProvider] = useState('')
  const [configJson, setConfigJson] = useState('{}')
  const [overridesJson, setOverridesJson] = useState(() => JSON.stringify(cachedSettings()?.modelOverrides ?? {}, null, 2))
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    getSettings()
      .then((current) => {
        if (!live) {return}
        setView(current)
        setOverridesJson(JSON.stringify(current.modelOverrides, null, 2))
      })
      .catch((error: unknown) => live && setNotice(message(error)))
    return () => {
      live = false
    }
  }, [])

  const apply = async (change: () => Promise<SettingsView>) => {
    setBusy(true)
    setNotice(undefined)
    try {
      setView(await change())
      return true
    } catch (error) {
      setNotice(message(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  const edit = (entry?: ProviderEntry) => {
    setEditing(entry?.id ?? null)
    setProvider(entry?.id ?? '')
    setConfigJson(JSON.stringify(entry?.config ?? {}, null, 2))
    setApiKey('')
    setNotice(undefined)
  }

  const save = async () => {
    const id = provider.trim()
    if (id === '') {return}
    let parsed: unknown
    try {
      parsed = JSON.parse(configJson)
    } catch (error) {
      setNotice(t('settings.providerJsonInvalid', { error: message(error) }))
      return
    }
    if (!isSettingsObject(parsed)) {
      setNotice(t('settings.providerJsonObject'))
      return
    }
    if (Object.hasOwn(parsed, 'apiKey')) {
      setNotice(t('settings.keyInJson'))
      return
    }
    const config = parsed
    const saved = await apply(() =>
      saveProvider(id, {
        config,
        ...(apiKey.trim() !== '' && { apiKey: apiKey.trim() }),
      }),
    )
    if (saved) {edit()}
  }

  const remove = async (id: string) => {
    if (await apply(() => removeProvider(id)) && editing === id) {edit()}
  }

  const saveOverrides = async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(overridesJson)
    } catch (error) {
      setNotice(t('settings.overridesInvalid', { error: message(error) }))
      return
    }
    if (!isSettingsObject(parsed)) {
      setNotice(t('settings.overridesObject'))
      return
    }
    const overrides = parsed
    await apply(() => saveModelOverrides(overrides))
  }

  const options = view?.models.map(modelKey).map((value) => ({ value, label: value })) ?? []
  const current = view?.providers.find((entry) => entry.id === editing)
  const languageOptions = [
    { value: 'system', label: t('language.system') },
    { value: 'en', label: t('language.english') },
    { value: 'zh', label: t('language.chinese') },
  ]

  return (
    <main data-testid="settings-page" aria-busy={view === undefined} {...props(page.column, page.document)}>
      <header {...props(page.header)}>
        <h1 {...props(page.title)}>{t('common.settings')}</h1>
        <Link to="/" {...props(page.link, focusRing.ring)}>
          {t('common.backToChat')}
        </Link>
        <Button variant="quiet" data-testid="sign-out" onClick={() => void signOut()}>
          {t('common.signOut')}
        </Button>
      </header>

      {view === undefined ? null : (
        <>
          <div data-testid="settings-status">
            <Status view={view} />
            {view.error === undefined ? null : (
              <p data-testid="settings-error" {...props(styles.error)}>
                {view.error}
              </p>
            )}
          </div>

          {view.models.length === 0 ? null : (
            <div {...props(styles.field)}>
              <Combobox
                key={view.model ?? ''}
                label={t('settings.model')}
                placeholder=""
                emptyText={t('common.noModel')}
                inputTestId="settings-model"
                options={options}
                defaultValue={options.find((option) => option.value === view.model)}
                onValueChange={(option) => {
                  const model = view.models.find((candidate) => modelKey(candidate) === option?.value)
                  if (model) {void apply(() => saveModel(model))}
                }}
              />
            </div>
          )}

          <Section id="settings-language" title={t('common.language')}>
            <ChoiceList
              labelledBy="settings-language"
              options={languageOptions}
              value={preference}
              onChange={(value) => { if (isLocalePreference(value)) {setPreference(value)} }}
              testId="settings-language"
            />
          </Section>

          <Section id="settings-providers" title={t('settings.providers')}>
            <div data-testid="settings-providers">
              {view.providers.map((entry) => (
                <div key={entry.id} data-testid="settings-provider" {...props(styles.row)}>
                  <div {...props(styles.rowName)}>
                    <span {...props(styles.mono)}>{entry.id}</span>
                    {typeof entry.config.baseUrl === 'string' ? (
                      <span title={entry.config.baseUrl} {...props(styles.rowMeta)}>
                        {entry.config.baseUrl}
                      </span>
                    ) : null}
                    {Array.isArray(entry.config.models) && entry.config.models.length > 0 ? (
                      <span {...props(styles.rowMeta)}>
                        {entry.config.models.length === 1
                          ? t('settings.modelOne', { count: entry.config.models.length })
                          : t('settings.modelMany', { count: entry.config.models.length })}
                      </span>
                    ) : null}
                  </div>
                  <Button variant="quiet" disabled={busy} onClick={() => edit(entry)}>
                    {t('common.edit')}
                  </Button>
                  <Button variant="quiet" disabled={busy} onClick={() => void remove(entry.id)}>
                    {t('common.remove')}
                  </Button>
                </div>
              ))}
            </div>

            <div {...props(styles.field)}>
              <TextInput
                label={t('settings.provider')}
                testId="settings-provider-id"
                autoComplete="off"
                placeholder="anthropic"
                value={provider}
                disabled={editing !== null}
                maxLength={64}
                onChange={(event) => setProvider(event.target.value.trim())}
              />
            </div>
            <div {...props(styles.field)}>
              <label {...props(styles.label)}>
                {t('settings.providerJson')}
                <Textarea
                  aria-label={t('settings.providerJson')}
                  testId="settings-provider-json"
                  rows={10}
                  mono
                  roomy
                  value={configJson}
                  placeholder={providerExample}
                  onChange={(event) => setConfigJson(event.target.value)}
                />
              </label>
            </div>
            <div {...props(styles.field)}>
              <TextInput
                type="password"
                label={t('settings.apiKey')}
                testId="settings-secret"
                autoComplete="off"
                placeholder={current?.key === true ? t('settings.storedKey') : ''}
                value={apiKey}
                maxLength={4096}
                onChange={(event) => setApiKey(event.target.value.trim())}
              />
            </div>
            <div {...props(styles.actions)}>
              <Button variant="fill" data-testid="settings-save" disabled={busy || provider.trim() === ''} onClick={() => void save()}>
                {t('common.save')}
              </Button>
              {editing === null ? null : (
                <Button variant="quiet" disabled={busy} onClick={() => edit()}>
                  {t('settings.newProvider')}
                </Button>
              )}
            </div>
          </Section>

          <Section id="settings-overrides" title={t('settings.overrides')}>
            <div {...props(styles.field)}>
              <label {...props(styles.label)}>
                {t('settings.overridesJson')}
                <Textarea
                  aria-label={t('settings.overridesJson')}
                  testId="settings-overrides-json"
                  rows={8}
                  mono
                  roomy
                  value={overridesJson}
                  placeholder='{ "model-id": { "contextWindow": 200000 } }'
                  onChange={(event) => setOverridesJson(event.target.value)}
                />
              </label>
            </div>
            <div {...props(styles.actions)}>
              <Button variant="fill" data-testid="settings-overrides-save" disabled={busy} onClick={() => void saveOverrides()}>
                {t('common.save')}
              </Button>
            </div>
          </Section>

          <ul role="list" aria-label={t('settings.configFiles')} {...props(styles.path)}>
            <li>{view.agentDir}/models.json</li>
            <li>{view.agentDir}/settings.json</li>
          </ul>
        </>
      )}
      {notice === undefined ? null : (
        <p role="alert" {...props(styles.notice)}>
          {notice}
        </p>
      )}
    </main>
  )
}
