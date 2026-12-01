import { create } from '@stylexjs/stylex'
import type { StyleXStyles } from '@stylexjs/stylex'
import { resizable } from '@ui-sdk/core/resizable'
import { createParts } from '@ui-sdk/react/primitive'
import type { ReactNode } from 'react'
import { cx, focusRing } from './styles'
import { border, color, size, space } from './tokens.stylex'

export interface SplitPaneProps {
  start: ReactNode
  end: ReactNode
  handleLabel: string
  onLayoutChange?: (layout: Array<number>) => void
  handleTestId?: string
}

const {
  Root: SplitView,
  Panel: SplitViewPane,
  Handle: SplitViewDivider,
} = createParts(resizable, { root: 'div', panel: 'div', handle: 'div' })

const styles = create({
  root: {
    display: 'flex',
    width: '100%',
    minHeight: size.paneMinHeight,
  },
  panel: {
    padding: space.lg,
    overflow: 'auto',
  },
  handle: {
    flexShrink: 0,
    width: size.splitHandle,
    borderInlineStartWidth: border.hairline,
    borderInlineStartStyle: 'solid',
    borderInlineStartColor: color.hairline,
    cursor: 'col-resize',
  },
  handleActive: {
    borderInlineStartColor: color.iris,
  },
})

export { SplitView as PaneGroup, SplitViewPane as Pane }

export function PaneDivider({ label, style }: { label: string; style?: StyleXStyles }) {
  return <SplitViewDivider aria-label={label} className={(state) => cx(styles.handle, style, focusRing.ring, (state.hovering || state.dragging) && styles.handleActive)} />
}

export function SplitPane({ start, end, handleLabel, onLayoutChange, handleTestId }: SplitPaneProps) {
  return (
    <SplitView orientation="horizontal" onLayoutChange={onLayoutChange} className={cx(styles.root)}>
      <SplitViewPane defaultSize={50} minSize={20} className={cx(styles.panel)}>
        {start}
      </SplitViewPane>
      <SplitViewDivider
        aria-label={handleLabel}
        data-testid={handleTestId}
        className={(state) =>
          cx(styles.handle, focusRing.ring, (state.hovering || state.dragging) && styles.handleActive)
        }
      />
      <SplitViewPane defaultSize={50} minSize={20} className={cx(styles.panel)}>
        {end}
      </SplitViewPane>
    </SplitView>
  )
}
