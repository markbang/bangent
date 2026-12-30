import { viewText } from '@bangent/protocol'
import type { ViewEffect, ViewField, ViewNode, ViewValue, ViewValues } from '@bangent/protocol'
import { Button, Disclosure, Icon, IconButton, TabGroup } from '@bangent/ui'
import { border, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { useI18n } from '../i18n/locale'
import { AnswerMarkdown, Snippet } from './answer-markdown'
import { AnswerMedia } from './answer-media'

const styles = create({
  stack: { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.md, alignContent: 'start', minWidth: 0 },
  page: { gap: space.lg },
  tight: { gap: space.xs },
  row: { gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 13rem), 1fr))', alignItems: 'start' },
  pair: { gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, max(13rem, (100% - ${space.md}) / 2)), 1fr))` },
  triple: { gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, max(12rem, (100% - 2 * ${space.md}) / 3)), 1fr))` },
  four: { gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, max(10rem, (100% - 3 * ${space.md}) / 4)), 1fr))` },
  card: { backgroundColor: color.surface2, borderRadius: radius.x2l, padding: space.md },
  actions: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: space.sm, minWidth: 0 },
  action: { justifySelf: 'start', minWidth: 0, maxWidth: '100%' },
  button: { whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: '100%' },
  press: { color: color.iris, justifyContent: 'flex-start', textAlign: 'start', borderColor: 'transparent' },
  copy: { width: size.touchTarget, height: size.touchTarget },
  title: {
    margin: 0, fontWeight: type.headingWeight, fontSize: type.headingSize,
    lineHeight: type.headingLineHeight, letterSpacing: type.headingTracking, textWrap: 'balance',
  },
  text: { margin: 0, whiteSpace: 'pre-wrap', fontVariantNumeric: 'tabular-nums' },
  badge: {
    justifySelf: 'start', paddingBlock: space.xs, paddingInline: space.sm, borderRadius: radius.sm,
    fontSize: type.captionSize, fontWeight: type.controlWeight, lineHeight: type.captionLineHeight,
    backgroundColor: color.irisWash, color: color.iris,
  },
  callout: {
    borderInlineStartWidth: border.rule, borderInlineStartStyle: 'solid', borderInlineStartColor: color.iris,
    paddingInline: space.md, paddingBlock: space.sm, backgroundColor: color.irisWash,
  },
  quote: {
    borderInlineStartWidth: border.rule, borderInlineStartStyle: 'solid', borderInlineStartColor: color.hairline,
    paddingInlineStart: space.md, color: color.ink2,
  },
  divider: { margin: 0, width: '100%', borderWidth: 0, height: border.hairline, backgroundColor: color.hairline },
  meta: { fontSize: type.captionSize, lineHeight: type.captionLineHeight, color: color.ink3 },
  error: { color: color.bad },
  detail: { paddingBlockStart: space.sm },
  list: { margin: 0, padding: 0, listStyle: 'none', minWidth: 0 },
  item: {
    display: 'grid', gridTemplateColumns: 'auto minmax(0, 1fr)', gap: space.md, alignItems: 'stretch',
    paddingBlockEnd: { default: space.lg, ':last-child': 0 },
  },
  step: {
    display: 'grid', placeItems: 'center', alignSelf: 'start', minWidth: space.xl, height: space.xl, borderRadius: radius.pill,
    backgroundColor: color.irisWash, color: color.iris, fontSize: type.captionSize, fontFamily: type.monoFont,
  },
  bullet: { width: size.dot, height: size.dot, marginBlockStart: '0.6em', borderRadius: radius.pill, backgroundColor: color.ink2 },
  rail: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: space.xs },
  point: { backgroundColor: color.iris },
  line: { width: border.hairline, flexGrow: 1, marginBlockEnd: `calc(-1 * ${space.lg})`, backgroundColor: color.fieldEdge },
})

type Change = (name: string, value: ViewValue) => void

function LocalAction({ kind, label, action, change }: {
  kind: 'Button' | 'IconButton' | 'Pressable'; label: string; action: ViewEffect | 'empty' | null; change: Change
}) {
  const { t } = useI18n()
  const attempt = useRef(0)
  const [result, setResult] = useState<{ text: string; ok: boolean }>()
  const effect = action === 'empty' ? null : action
  const copy = action === 'empty' || effect?.kind === 'copy'
  const feedback = effect?.kind === 'copy' && result?.text === effect.text ? result : undefined
  const apply = async () => {
    if (!effect) {return}
    if (effect.kind === 'change') {change(effect.name, effect.value); return}
    const id = ++attempt.current
    setResult(undefined)
    try {
      await navigator.clipboard.writeText(effect.text)
      if (attempt.current === id) {setResult({ text: effect.text, ok: true })}
    } catch {
      if (attempt.current === id) {setResult({ text: effect.text, ok: false })}
    }
  }
  return <div {...props(styles.action, styles.actions)}>
    {kind === 'IconButton' && copy
      ? <IconButton label={label} name={feedback?.ok ? 'check' : 'copy'} style={styles.copy} disabled={!effect} onClick={() => void apply()} />
      : <Button variant={kind === 'Button' ? 'line' : 'quiet'} style={[styles.button, kind !== 'Button' && styles.press]}
        disabled={!effect} onClick={() => void apply()}>
        {copy ? <Icon name="copy" tone="inherit" /> : kind === 'IconButton' && <Icon name="sliders" tone="inherit" />}
        {label}
      </Button>}
    {action === null && <span {...props(styles.meta)}>{t('answer.check')}</span>}
    {feedback && <span role="status" {...props(styles.meta, !feedback.ok && styles.error)}>
      {feedback.ok ? t('files.copied') : <><span {...props(styles.text)}>{feedback.text}</span> · {t('transcript.copyFailed')}</>}
    </span>}
  </div>
}

function Fold({ label, children }: { label: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return <Disclosure keepMounted open={open} onOpenChange={setOpen}
    trigger={<><Icon name={open ? 'arrow-up' : 'chevron-down'} />{label}</>}>
    <div {...props(styles.stack, styles.detail)}>{children}</div>
  </Disclosure>
}

function group(node: ViewNode) {
  switch (node.kind) {
    case 'Input': case 'DatePicker': case 'Select': return 'fields'
    case 'Button': case 'IconButton': case 'Pressable': return 'actions'
    case 'Checkbox': case 'Accordion': case 'Text': return node.kind
    default: return null
  }
}

function invalid(node: ViewNode, values: ViewValues): boolean {
  if ('name' in node) {return values.get(node.name) === null}
  return 'children' in node && node.children.some(child => invalid(child, values))
}

export function RichAnswer({ root, values, field, change }: {
  root: ViewNode; values: ViewValues; field: (node: ViewField) => ReactNode; change: Change
}) {
  const { t } = useI18n()
  const label = (node: ViewNode & { label: string }) => invalid(node, values)
    ? <span>{node.label} <span {...props(styles.meta, styles.error)}>{t('answer.check')}</span></span> : node.label

  function column(children: Array<ViewNode>, inset: boolean) {
    const blocks = []
    for (let i = 0; i < children.length;) {
      const first = children[i]
      const mode = group(first)
      const start = i++
      while (mode && i < children.length && group(children[i]) === mode) {i++}
      if (i === start + 1) {blocks.push(render(first, inset)); continue}
      blocks.push(<div key={first.id} {...props(mode === 'actions' ? styles.actions : [styles.stack, mode === 'fields' ? styles.pair : styles.tight])}>
        {children.slice(start, i).map(child => render(child, inset))}
      </div>)
    }
    return blocks
  }

  function render(node: ViewNode, inset: boolean): ReactNode {
    const { id, kind } = node
    if ('name' in node) {return field(node)}
    switch (node.kind) {
      case 'Col': case 'Card': return <div key={id} {...props(styles.stack, node === root && styles.page, kind === 'Card' && !inset && styles.card)}>
        {column(node.children, inset || kind === 'Card')}
      </div>
      case 'Grid': case 'Row': {
        const columns = node.kind === 'Grid' ? node.columns : 0
        const actions = node.kind === 'Row' && node.children.every(child => group(child) === 'actions' || child.kind === 'Badge')
        return <div key={id} {...props(actions ? styles.actions : [styles.stack, columns === 0 && styles.row,
          columns === 2 && styles.pair, columns === 3 && styles.triple, columns === 4 && styles.four])}>
          {node.children.map(child => render(child, inset))}
        </div>
      }
      case 'Tabs': return <TabGroup key={id} label={t('answer.tabs')} items={node.children.flatMap(item => item.kind === 'TabItem' ? [{
        id: item.id, label: label(item), content: <div {...props(styles.stack)}>{column(item.children, inset)}</div>,
      }] : [])} />
      case 'Accordion': return <Fold key={id} label={label(node)}>{column(node.children, inset)}</Fold>
      case 'List': {
        const List = node.type === 'plain' ? 'ul' : 'ol'
        return <List key={id} role="list" {...props(styles.list)}>
          {node.children.map((item, index) => item.kind === 'ListItem' && <li key={item.id} {...props(styles.item)}>
            {node.type === 'steps' ? <span aria-hidden="true" {...props(styles.step)}>{index + 1}</span>
              : <span aria-hidden="true" {...props(styles.rail)}>
                <span {...props(styles.bullet, node.type === 'timeline' && styles.point)} />
                {node.type === 'timeline' && index + 1 < node.children.length && <span {...props(styles.line)} />}
              </span>}
            <div {...props(styles.stack, styles.tight)}><strong>{item.label}</strong>{column(item.children, inset)}</div>
          </li>)}
        </List>
      }
      case 'ListItem': case 'TabItem': return null
      case 'Divider': return <hr key={id} {...props(styles.divider)} />
      case 'Title': case 'Text': case 'Badge': case 'Quote': case 'Callout': {
        const text = viewText(node, values, '')
        const content = text || t('answer.check')
        if (kind === 'Title') {return <h3 key={id} {...props(styles.title, !text && styles.meta)}>{content}</h3>}
        const Tag = kind === 'Quote' ? 'blockquote' : kind === 'Badge' ? 'span' : 'p'
        return <Tag key={id} {...props(styles.text, kind === 'Quote' && styles.quote, kind === 'Badge' && styles.badge,
          kind === 'Callout' && styles.callout, !text && styles.meta)}>{content}</Tag>
      }
      case 'Markdown': return <AnswerMarkdown key={id} text={node.text} />
      case 'Code': return <Snippet key={id} text={node.text} />
      case 'Table': case 'Chart': case 'Svg': return <AnswerMedia key={id} node={node} values={values} />
      case 'Button': case 'IconButton': case 'Pressable': {
        const action = (node.resolve ?? node.act)(values)
        return <LocalAction key={action === 'empty' ? `${id}:empty` : id} kind={node.kind} label={node.label} action={action} change={change} />
      }
    }
  }
  return render(root, false)
}
