import { create, props } from '@stylexjs/stylex'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@ui-sdk/react/tabs'
import type { ReactNode } from 'react'
import { buttonStyles } from './button'
import { cx, focusRing } from './styles'
import { border, color, radius, size, space } from './tokens.stylex'

const styles = create({
  root: { minWidth: 0 },
  list: {
    display: 'flex', gap: space.sm, overflowX: 'auto', paddingInline: space.xs, paddingBlockStart: space.xs,
    borderBlockEndWidth: border.hairline, borderBlockEndStyle: 'solid', borderBlockEndColor: color.hairline,
  },
  tab: {
    flexShrink: 0, minWidth: size.touchTarget, maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere',
    paddingInline: space.sm, borderStartStartRadius: radius.md, borderStartEndRadius: radius.md,
    borderEndStartRadius: 0, borderEndEndRadius: 0, borderBlockEndWidth: border.rule,
    outlineOffset: `calc(-1 * ${border.rule})`,
  },
  selected: {
    borderBlockEndColor: color.ink, color: color.ink,
    textDecorationLine: { default: 'none', '@media (forced-colors: active)': 'underline' },
  },
  body: { paddingBlockStart: space.lg },
})

export function TabGroup({ label, items }: {
  label: string
  items: ReadonlyArray<{ id: string; label: ReactNode; content: ReactNode }>
}) {
  return <Tabs defaultValue={items[0]?.id} activation="automatic" {...props(styles.root)}>
    <TabsList aria-label={label} {...props(styles.list)}>
      {items.map(item => <TabsTab key={item.id} value={item.id}
        className={({ selected }) => cx(buttonStyles.base, buttonStyles.quiet, focusRing.ring, styles.tab, selected && styles.selected)}>
        {item.label}
      </TabsTab>)}
    </TabsList>
    {items.map(item => <TabsPanel key={item.id} value={item.id} keepMounted {...props(focusRing.ring)}>
      <div {...props(styles.body)}>{item.content}</div>
    </TabsPanel>)}
  </Tabs>
}
