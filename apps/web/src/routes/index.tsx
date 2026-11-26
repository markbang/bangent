import { Button, Combobox, type ComboboxOption, Dialog, focusRing, Menu, SplitPane, TextInput } from '@bangent/ui'
import * as stylex from '@stylexjs/stylex'
import { createFileRoute, Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { BrandMark } from '../brand-mark'
import { page } from '../page-styles'

export const Route = createFileRoute('/')({ component: Home })

const actions = ['New chat', 'Rename', 'Archive'] as const

const fruits: readonly ComboboxOption[] = [
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana' },
  { value: 'cherry', label: 'Cherry' },
  { value: 'mango', label: 'Mango' },
  { value: 'pear', label: 'Pear' },
]

type Theme = 'light' | 'dark'

function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>('light')
  useEffect(() => {
    if (document.documentElement.dataset.theme === 'dark') setTheme('dark')
  }, [])
  const next: Theme = theme === 'light' ? 'dark' : 'light'
  return (
    <Button
      variant="quiet"
      data-testid="theme-toggle"
      aria-label={`Switch to ${next} theme`}
      onClick={() => {
        document.documentElement.dataset.theme = next
        setTheme(next)
      }}
    >
      {next === 'dark' ? 'Dark' : 'Light'}
    </Button>
  )
}

function Home() {
  const [menuOutcome, setMenuOutcome] = useState('none')
  const [fruit, setFruit] = useState<string>('none')
  const [layout, setLayout] = useState<number[]>([50, 50])

  return (
    <main {...stylex.props(page.main)}>
      <header {...stylex.props(page.header)}>
        <BrandMark />
        <h1 {...stylex.props(page.title)}>bangent</h1>
        <Link to="/theme" {...stylex.props(page.link, focusRing.ring)}>
          Theme
        </Link>
        <ThemeToggle />
      </header>

      <section {...stylex.props(page.section)}>
        <h2 {...stylex.props(page.heading)}>Menu</h2>
        <Menu label="Actions" items={actions} onSelect={setMenuOutcome} triggerTestId="menu-trigger" />
        <output data-testid="menu-outcome" {...stylex.props(page.mono)}>
          {menuOutcome}
        </output>
      </section>

      <section {...stylex.props(page.section)}>
        <h2 {...stylex.props(page.heading)}>Combobox</h2>
        <Combobox
          label="Fruit"
          placeholder="Pick a fruit"
          options={fruits}
          emptyText="No fruit found."
          onValueChange={(option) => setFruit(option?.value ?? 'none')}
          inputTestId="combobox-input"
        />
        <output data-testid="combobox-outcome" {...stylex.props(page.mono)}>
          {fruit}
        </output>
      </section>

      <section {...stylex.props(page.section)}>
        <h2 {...stylex.props(page.heading)}>Dialog</h2>
        <Dialog
          triggerLabel="Open dialog"
          title="Rename conversation"
          closeLabel="Close"
          testIds={{ trigger: 'dialog-trigger', popup: 'dialog-popup', close: 'dialog-close' }}
        >
          <TextInput label="Name" placeholder="Untitled" testId="dialog-input" />
        </Dialog>
      </section>

      <section {...stylex.props(page.section)}>
        <h2 {...stylex.props(page.heading)}>Split pane</h2>
        <SplitPane
          start="Conversation"
          end="Files"
          handleLabel="Resize panes"
          handleTestId="resizable-handle"
          onLayoutChange={setLayout}
        />
        <output data-testid="resizable-outcome" {...stylex.props(page.mono)}>
          {layout.map((size) => `${Math.round(size)}%`).join(' / ')}
        </output>
      </section>
    </main>
  )
}
