import { modelKey } from '@bangent/sdk'
import { Button, Combobox, focusRing, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { signOut } from '../auth/auth-client'
import { page } from '../page-styles'
import { getSettings, removeProvider, saveKey, saveModel, type SettingsView } from './settings-client'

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
    flexGrow: 1,
    minWidth: 0,
  },
  field: {
    paddingTop: space.lg,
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

export function SettingsPage() {
  const [view, setView] = useState<SettingsView | undefined>(undefined)
  const [provider, setProvider] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    getSettings()
      .then((current) => live && setView(current))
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

  const save = async () => {
    if (await apply(() => saveKey(provider, apiKey))) {
      setProvider('')
      setApiKey('')
    }
  }

  const options = view?.models.map(modelKey).map((value) => ({ value, label: value })) ?? []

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
                  <span {...stylex.props(styles.rowName, styles.mono)}>{entry.id}</span>
                  <Button variant="quiet" disabled={busy} onClick={() => void apply(() => removeProvider(entry.id))}>
                    Remove
                  </Button>
                </div>
              ))}
            </div>
            <div {...stylex.props(styles.field)}>
              <TextInput label="Provider" testId="settings-provider-id" autoComplete="off" placeholder="anthropic" value={provider} maxLength={64} onChange={(event) => setProvider(event.target.value.trim())} />
            </div>
            <div {...stylex.props(styles.field)}>
              <TextInput type="password" label="API key" testId="settings-secret" autoComplete="off" value={apiKey} maxLength={4096} onChange={(event) => setApiKey(event.target.value.trim())} />
            </div>
            <div {...stylex.props(styles.actions)}>
              <Button variant="fill" data-testid="settings-save" disabled={busy || provider === '' || apiKey === ''} onClick={() => void save()}>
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
