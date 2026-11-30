import { modelKey } from '@bangent/sdk'
import { Button, Combobox, focusRing, Textarea, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { signOut } from '../auth/auth-client'
import { page } from '../page-styles'
import { getSettings, removeProvider, saveModel, saveModelOverrides, saveProvider, type SettingsView } from './settings-client'

const styles = stylex.create({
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
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <h2 id={id} {...stylex.props(styles.heading)}>
        {title}
      </h2>
      {children}
    </section>
  )
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

function Status({ view }: { view: SettingsView }) {
  const value = view.model ?? (view.provider === 'fake' ? 'Fake' : view.status === 'unavailable' ? 'Unavailable' : 'No model')
  const attention = view.model === null && view.provider !== 'fake'
  return (
    <p {...stylex.props(styles.status)}>
      <span {...stylex.props(styles.statusLabel)}>Current model</span>
      <span {...stylex.props(styles.statusValue, attention && styles.attention)}>{value}</span>
    </p>
  )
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
  const [view, setView] = useState<SettingsView | undefined>(undefined)
  const [editing, setEditing] = useState<string | null>(null)
  const [provider, setProvider] = useState('')
  const [configJson, setConfigJson] = useState('{}')
  const [overridesJson, setOverridesJson] = useState('{}')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    getSettings()
      .then((current) => {
        if (!live) return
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
    if (id === '') return
    let parsed: unknown
    try {
      parsed = JSON.parse(configJson)
    } catch (error) {
      setNotice(`Provider JSON is not valid JSON: ${message(error)}`)
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setNotice('Provider JSON must be an object.')
      return
    }
    if (Object.hasOwn(parsed, 'apiKey')) {
      setNotice('Set the key in the API key field, not inside the provider JSON.')
      return
    }
    const config = parsed as Record<string, unknown>
    const saved = await apply(() =>
      saveProvider(id, {
        config,
        ...(apiKey.trim() !== '' && { apiKey: apiKey.trim() }),
      }),
    )
    if (saved) edit()
  }

  const remove = async (id: string) => {
    if (await apply(() => removeProvider(id)) && editing === id) edit()
  }

  const saveOverrides = async () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(overridesJson)
    } catch (error) {
      setNotice(`Model overrides are not valid JSON: ${message(error)}`)
      return
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      setNotice('Model overrides must be an object.')
      return
    }
    await apply(() => saveModelOverrides(parsed as Record<string, unknown>))
  }

  const options = view?.models.map(modelKey).map((value) => ({ value, label: value })) ?? []
  const current = view?.providers.find((entry) => entry.id === editing)

  return (
    <main data-testid="settings-page" aria-busy={view === undefined} {...stylex.props(page.column, page.document)}>
      <header {...stylex.props(page.header)}>
        <h1 {...stylex.props(page.title)}>Settings</h1>
        <Link to="/" {...stylex.props(page.link, focusRing.ring)}>
          Back to chat
        </Link>
        <Button variant="quiet" data-testid="sign-out" onClick={() => void signOut()}>
          Sign out
        </Button>
      </header>

      {view === undefined ? null : (
        <>
          <div data-testid="settings-status">
            <Status view={view} />
            {view.error === undefined ? null : (
              <p data-testid="settings-error" {...stylex.props(styles.error)}>
                {view.error}
              </p>
            )}
          </div>

          {view.models.length === 0 ? null : (
            <div {...stylex.props(styles.field)}>
              <Combobox
                key={view.model ?? ''}
                label="Model"
                placeholder=""
                emptyText="No model"
                inputTestId="settings-model"
                options={options}
                defaultValue={options.find((option) => option.value === view.model)}
                onValueChange={(option) => {
                  const model = view.models.find((candidate) => modelKey(candidate) === option?.value)
                  if (model) void apply(() => saveModel(model))
                }}
              />
            </div>
          )}

          <Section id="settings-providers" title="Providers">
            <div data-testid="settings-providers">
              {view.providers.map((entry) => (
                <div key={entry.id} data-testid="settings-provider" {...stylex.props(styles.row)}>
                  <div {...stylex.props(styles.rowName)}>
                    <span {...stylex.props(styles.mono)}>{entry.id}</span>
                    {typeof entry.config.baseUrl === 'string' ? (
                      <span title={entry.config.baseUrl} {...stylex.props(styles.rowMeta)}>
                        {entry.config.baseUrl}
                      </span>
                    ) : null}
                    {Array.isArray(entry.config.models) && entry.config.models.length > 0 ? (
                      <span {...stylex.props(styles.rowMeta)}>
                        {entry.config.models.length} {entry.config.models.length === 1 ? 'model' : 'models'}
                      </span>
                    ) : null}
                  </div>
                  <Button variant="quiet" disabled={busy} onClick={() => edit(entry)}>
                    Edit
                  </Button>
                  <Button variant="quiet" disabled={busy} onClick={() => void remove(entry.id)}>
                    Remove
                  </Button>
                </div>
              ))}
            </div>

            <div {...stylex.props(styles.field)}>
              <TextInput
                label="Provider"
                testId="settings-provider-id"
                autoComplete="off"
                placeholder="anthropic"
                value={provider}
                disabled={editing !== null}
                maxLength={64}
                onChange={(event) => setProvider(event.target.value.trim())}
              />
            </div>
            <div {...stylex.props(styles.field)}>
              <label {...stylex.props(styles.label)}>
                Provider JSON
                <Textarea
                  aria-label="Provider JSON"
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
            <div {...stylex.props(styles.field)}>
              <TextInput
                type="password"
                label="API key"
                testId="settings-secret"
                autoComplete="off"
                placeholder={current?.key === true ? 'Stored; leave blank to keep' : ''}
                value={apiKey}
                maxLength={4096}
                onChange={(event) => setApiKey(event.target.value.trim())}
              />
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button variant="fill" data-testid="settings-save" disabled={busy || provider.trim() === ''} onClick={() => void save()}>
                Save
              </Button>
              {editing === null ? null : (
                <Button variant="quiet" disabled={busy} onClick={() => edit()}>
                  New provider
                </Button>
              )}
            </div>
          </Section>

          <Section id="settings-overrides" title="Model overrides">
            <div {...stylex.props(styles.field)}>
              <label {...stylex.props(styles.label)}>
                Model overrides JSON
                <Textarea
                  aria-label="Model overrides JSON"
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
            <div {...stylex.props(styles.actions)}>
              <Button variant="fill" data-testid="settings-overrides-save" disabled={busy} onClick={() => void saveOverrides()}>
                Save
              </Button>
            </div>
          </Section>

          <ul role="list" aria-label="Configuration files" {...stylex.props(styles.path)}>
            <li>{view.agentDir}/models.json</li>
            <li>{view.agentDir}/settings.json</li>
          </ul>
        </>
      )}
      {notice === undefined ? null : (
        <p role="alert" {...stylex.props(styles.notice)}>
          {notice}
        </p>
      )}
    </main>
  )
}
