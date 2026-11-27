import { Disclosure } from '@bangent/ui'
import { border, color, space, type } from '@bangent/ui/tokens.stylex'
import * as stylex from '@stylexjs/stylex'
import type { DynamicToolUIPart, ToolUIPart } from 'ai'
import { getToolOrDynamicToolName } from 'ai'
import { DiffView } from './diff-view'

export type ToolPart = DynamicToolUIPart | ToolUIPart

const styles = stylex.create({
  root: {
    minWidth: 0,
    borderWidth: border.hairline,
    borderStyle: 'solid',
    borderColor: color.hairline,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
  },
  header: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'baseline',
    columnGap: space.md,
    minWidth: 0,
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink,
    overflowWrap: 'anywhere',
  },
  name: { fontWeight: type.controlWeight },
  detail: { minWidth: 0, color: color.ink2 },
  added: { color: color.ok },
  removed: { color: color.bad },
  panel: {
    minWidth: 0,
    paddingBlock: space.sm,
    paddingInline: space.md,
    borderTopWidth: border.hairline,
    borderTopStyle: 'solid',
    borderTopColor: color.hairline,
  },
  text: {
    margin: 0,
    overflowX: 'auto',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    color: color.ink2,
  },
  error: { color: color.bad },
})

type ToolInput = { command?: unknown; path?: unknown; additions?: unknown; deletions?: unknown }

const asRecord = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const asString = (value: unknown) => (typeof value === 'string' ? value : undefined)
const asCount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

function outputText(output: unknown): string {
  if (typeof output === 'string') return output
  const content = asRecord(output).content
  if (Array.isArray(content)) {
    const text = content
      .flatMap((block) => (asRecord(block).type === 'text' && typeof asRecord(block).text === 'string' ? [asRecord(block).text as string] : []))
      .join('\n')
    if (text) return text
  }
  return output === undefined ? '' : JSON.stringify(output, null, 2)
}

function ToolOutput({ part, title }: { part: ToolPart; title: string }) {
  if (part.state === 'output-error') return <pre {...stylex.props(styles.text, styles.error)}>{part.errorText}</pre>
  if (part.state !== 'output-available') return null
  const diff = asString(asRecord(part.output).diff)
  if (diff !== undefined) return <DiffView diff={diff} title={title} />
  const text = outputText(part.output)
  return text ? <pre {...stylex.props(styles.text)}>{text}</pre> : null
}

export function ToolBlock({ part }: { part: ToolPart }) {
  const input = asRecord(part.input) as ToolInput
  const name = getToolOrDynamicToolName(part)
  const command = asString(input.command)
  const path = asString(input.path)
  const additions = asCount(input.additions)
  const deletions = asCount(input.deletions)
  return (
    <div data-testid="tool-block" {...stylex.props(styles.root)}>
      <Disclosure
        defaultOpen
        triggerTestId="tool-trigger"
        panelTestId="tool-panel"
        trigger={
          <span {...stylex.props(styles.header)}>
            <span {...stylex.props(styles.name)}>{name}</span>
            {command ? <span {...stylex.props(styles.detail)}>{command}</span> : null}
            {path ? <span {...stylex.props(styles.detail)}>{path}</span> : null}
            {additions !== undefined ? <span {...stylex.props(styles.added)}>+{additions}</span> : null}
            {deletions !== undefined ? <span {...stylex.props(styles.removed)}>−{deletions}</span> : null}
          </span>
        }
      >
        <div {...stylex.props(styles.panel)}>
          <ToolOutput part={part} title={path ?? name} />
        </div>
      </Disclosure>
    </div>
  )
}
