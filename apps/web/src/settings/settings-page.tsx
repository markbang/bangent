import { Button, ChoiceList, focusRing, TextInput } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'
import { signOut } from '../auth/auth-client'
import { page } from '../page-styles'
import {
  type AuthFormId,
  getSettings,
  listProviders,
  type ProviderOption,
  removeCredential,
  saveSettings,
  type SettingsSave,
  type SettingsView,
} from './settings-client'

const styles = stylex.create({
  section: {
    display: 'flex',
    flexDirection: 'column',
    paddingTop: space.xl,
  },
  heading: {
    margin: 0,
    paddingBottom: space.sm,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    fontWeight: type.headingWeight,
    color: color.ink3,
  },
  status: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    gap: space.lg,
    paddingBlock: space.md,
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  model: {
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    color: color.ink2,
  },
  source: {
    marginInlineStart: 'auto',
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ink3,
  },
  attention: {
    color: color.ember,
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
    color: color.ember,
    overflowWrap: 'anywhere',
  },
  field: {
    paddingTop: space.md,
  },
  actions: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: space.xl,
    paddingTop: space.x2l,
  },
  notice: {
    margin: 0,
    paddingTop: space.md,
    fontSize: type.captionSize,
    lineHeight: type.captionLineHeight,
    color: color.ember,
  },
})

const sourceLabel: Record<SettingsView['source'], string> = { settings: 'Settings', environment: 'Environment', none: '' }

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

type Draft = { provider: string | undefined; model: string | undefined; auth: AuthFormId | undefined; credential: string }

/** The form for `provider`: the saved model and auth form when it is the saved provider, else the provider's first. */
function draftFor(provider: ProviderOption | undefined, view: SettingsView | undefined): Draft {
  if (!provider) return { provider: undefined, model: undefined, auth: undefined, credential: '' }
  const current = view?.provider === provider.id
  const model = current && view?.model ? view.model : provider.models[0]
  const auth = current && view?.auth && provider.auth.some((form) => form.id === view.auth) ? view.auth : provider.auth[0]?.id
  return { provider: provider.id, model, auth, credential: '' }
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function SettingsPage() {
  const [providers, setProviders] = useState<readonly ProviderOption[]>([])
  const [view, setView] = useState<SettingsView | undefined>(undefined)
  const [draft, setDraft] = useState<Draft>(draftFor(undefined, undefined))
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | undefined>(undefined)

  useEffect(() => {
    let live = true
    Promise.all([listProviders(), getSettings()])
      .then(([list, current]) => {
        if (!live) return
        setProviders(list)
        setView(current)
        setDraft(draftFor(list.find((p) => p.id === current.provider), current))
      })
      .catch((error: unknown) => live && setNotice(message(error)))
    return () => {
      live = false
    }
  }, [])

  const selected = providers.find((p) => p.id === draft.provider)
  const authForm = selected?.auth.find((form) => form.id === draft.auth)
  const savedHere = view !== undefined && view.provider === draft.provider && view.source === 'settings'
  const viewProvider = providers.find((p) => p.id === view?.provider)

  const apply = async (change: () => Promise<SettingsView>) => {
    setBusy(true)
    setNotice(undefined)
    try {
      const next = await change()
      setView(next)
      setDraft((current) => ({ ...current, credential: '' }))
    } catch (error) {
      setNotice(message(error))
    } finally {
      setBusy(false)
    }
  }

  const save = () => {
    if (!selected) return
    const body: SettingsSave = { provider: selected.id }
    if (draft.model !== undefined && selected.models.length > 0) body.model = draft.model
    if (draft.credential !== '' && draft.auth !== undefined) Object.assign(body, { auth: draft.auth, credential: draft.credential })
    void apply(() => saveSettings(body))
  }

  return (
    <main data-testid="settings-page" aria-busy={view === undefined} {...stylex.props(page.main)}>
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
        <div data-testid="settings-status">
          <p {...stylex.props(styles.status)}>
            <span>{viewProvider?.label ?? view.provider}</span>
            {view.model === null ? null : <span {...stylex.props(styles.model)}>{view.model}</span>}
            <span data-testid="settings-source" {...stylex.props(styles.source, !view.configured && styles.attention)}>
              {view.configured ? sourceLabel[view.source] : 'Not configured'}
            </span>
          </p>
          {view.error === undefined ? null : (
            <p data-testid="settings-error" {...stylex.props(styles.error)}>
              {view.error}
            </p>
          )}
        </div>
      )}

      <Section id="settings-provider" title="Provider">
        <ChoiceList
          labelledBy="settings-provider"
          testId="settings-providers"
          options={providers.map((p) => ({ value: p.id, label: p.label }))}
          value={draft.provider}
          onChange={(id) => setDraft(draftFor(providers.find((p) => p.id === id), view))}
        />
      </Section>

      {selected && selected.auth.length > 0 ? (
        <Section id="settings-credential" title="Credential">
          {selected.auth.length > 1 ? (
            <ChoiceList
              labelledBy="settings-credential"
              testId="settings-auth"
              options={selected.auth.map((form) => ({ value: form.id, label: form.label }))}
              value={draft.auth}
              onChange={(auth) => setDraft((current) => ({ ...current, auth: auth as AuthFormId }))}
            />
          ) : null}
          <div {...stylex.props(styles.field)}>
            <TextInput
              type="password"
              label={authForm?.label ?? 'Credential'}
              hideLabel={selected.auth.length > 1}
              testId="settings-secret"
              value={draft.credential}
              maxLength={4096}
              onChange={(event) => setDraft((current) => ({ ...current, credential: event.target.value.trim() }))}
            />
          </div>
        </Section>
      ) : null}

      {selected && selected.models.length > 0 ? (
        <Section id="settings-model" title="Model">
          <ChoiceList
            labelledBy="settings-model"
            testId="settings-models"
            mono
            options={selected.models.map((model) => ({ value: model, label: model }))}
            value={draft.model}
            onChange={(model) => setDraft((current) => ({ ...current, model }))}
          />
        </Section>
      ) : null}

      <div {...stylex.props(styles.actions)}>
        <Button variant="fill" data-testid="settings-save" disabled={busy || !selected} onClick={save}>
          Save
        </Button>
        {savedHere ? (
          <Button variant="quiet" data-testid="settings-remove" disabled={busy} onClick={() => void apply(removeCredential)}>
            Remove credential
          </Button>
        ) : null}
      </div>
      {notice === undefined ? null : (
        <p role="alert" {...stylex.props(styles.notice)}>
          {notice}
        </p>
      )}
    </main>
  )
}
