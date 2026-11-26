import * as stylex from '@stylexjs/stylex'
import { resizable } from '@ui-sdk/core/resizable'
import { createParts } from '@ui-sdk/react/primitive'
import type { ReactNode } from 'react'
import { cx } from './styles'

export interface SplitPaneProps {
  start: ReactNode
  end: ReactNode
  handleLabel: string
  onLayoutChange?: (layout: number[]) => void
  handleTestId?: string
}

const {
  Root: SplitView,
  Panel: SplitViewPane,
  Handle: SplitViewDivider,
} = createParts(resizable, { root: 'div', panel: 'div', handle: 'div' })

const styles = stylex.create({
  root: {
    display: 'flex',
    width: '100%',
    minHeight: 180,
    borderRadius: 10,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: '#d9cfc0',
    overflow: 'hidden',
    backgroundColor: '#fffdf9',
  },
  panel: {
    padding: 16,
    overflow: 'auto',
  },
  handle: {
    flexShrink: 0,
    width: 8,
    backgroundColor: {
      default: '#e6dccd',
      ':focus-visible': '#2b2621',
    },
    cursor: 'col-resize',
    outline: 'none',
  },
  handleActive: {
    backgroundColor: '#cfc4b4',
  },
})

export function SplitPane({ start, end, handleLabel, onLayoutChange, handleTestId }: SplitPaneProps) {
  return (
    <SplitView orientation="horizontal" onLayoutChange={onLayoutChange} className={cx(styles.root)}>
      <SplitViewPane defaultSize={50} minSize={20} className={cx(styles.panel)}>
        {start}
      </SplitViewPane>
      <SplitViewDivider
        aria-label={handleLabel}
        data-testid={handleTestId}
        className={(state) => cx(styles.handle, (state.hovering || state.dragging) && styles.handleActive)}
      />
      <SplitViewPane defaultSize={50} minSize={20} className={cx(styles.panel)}>
        {end}
      </SplitViewPane>
    </SplitView>
  )
}
