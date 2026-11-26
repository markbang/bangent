import { Combobox, type ComboboxOption, Dialog, Menu, SplitPane, TextInput } from '@bangent/ui'
import * as stylex from '@stylexjs/stylex'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

export const Route = createFileRoute('/')({ component: Home })

const actions = ['New chat', 'Rename', 'Archive'] as const

const fruits: readonly ComboboxOption[] = [
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana' },
  { value: 'cherry', label: 'Cherry' },
  { value: 'mango', label: 'Mango' },
  { value: 'pear', label: 'Pear' },
]

const styles = stylex.create({
  page: {
    minHeight: '100vh',
    boxSizing: 'border-box',
    padding: 24,
    backgroundColor: '#f5efe6',
    display: 'flex',
    flexDirection: 'column',
    gap: 24,
    maxWidth: 840,
    marginInline: 'auto',
  },
  heading: {
    margin: 0,
    fontSize: 28,
    letterSpacing: '-0.01em',
  },
  section: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 8,
  },
  sectionTitle: {
    margin: 0,
    fontSize: 15,
    color: '#5c5247',
  },
  outcome: {
    fontFamily: 'ui-monospace, monospace',
    fontSize: 13,
  },
  stretch: {
    alignSelf: 'stretch',
  },
})

function Home() {
  const [menuOutcome, setMenuOutcome] = useState('none')
  const [fruit, setFruit] = useState<string>('none')
  const [layout, setLayout] = useState<number[]>([50, 50])

  return (
    <main {...stylex.props(styles.page)}>
      <h1 {...stylex.props(styles.heading)}>bangent UI foundation</h1>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.sectionTitle)}>Menu</h2>
        <Menu label="Actions" items={actions} onSelect={setMenuOutcome} triggerTestId="menu-trigger" />
        <output data-testid="menu-outcome" {...stylex.props(styles.outcome)}>
          {menuOutcome}
        </output>
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.sectionTitle)}>Combobox</h2>
        <Combobox
          label="Fruit"
          placeholder="Pick a fruit"
          options={fruits}
          emptyText="No fruit found."
          onValueChange={(option) => setFruit(option?.value ?? 'none')}
          inputTestId="combobox-input"
        />
        <output data-testid="combobox-outcome" {...stylex.props(styles.outcome)}>
          {fruit}
        </output>
      </section>

      <section {...stylex.props(styles.section)}>
        <h2 {...stylex.props(styles.sectionTitle)}>Dialog</h2>
        <Dialog
          triggerLabel="Open dialog"
          title="Rename conversation"
          description="Focus stays inside until you close it, then returns to the trigger."
          closeLabel="Close"
          testIds={{ trigger: 'dialog-trigger', popup: 'dialog-popup', close: 'dialog-close' }}
        >
          <TextInput label="Name" placeholder="Untitled" testId="dialog-input" />
        </Dialog>
      </section>

      <section {...stylex.props(styles.section, styles.stretch)}>
        <h2 {...stylex.props(styles.sectionTitle)}>Split pane</h2>
        <SplitPane
          start="Conversation"
          end="Files"
          handleLabel="Resize panes"
          handleTestId="resizable-handle"
          onLayoutChange={setLayout}
        />
        <output data-testid="resizable-outcome" {...stylex.props(styles.outcome)}>
          {layout.map((size) => `${Math.round(size)}%`).join(' / ')}
        </output>
      </section>
    </main>
  )
}
