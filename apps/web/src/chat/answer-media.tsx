import type { ViewNode, ViewRows, ViewScalar, ViewShape, ViewValues } from '@bangent/protocol'
import { focusRing } from '@bangent/ui'
import { border, color, radius, size, space, type } from '@bangent/ui/tokens.stylex'
import { create, props } from '@stylexjs/stylex'
import { useI18n } from '../i18n/locale'
import type { Translate } from '../i18n/translate'
import { chartSeries, sector } from './answer-chart'

type TableNode = Extract<ViewNode, { kind: 'Table' }>
type ChartNode = Extract<ViewNode, { kind: 'Chart' }>
type DiagramNode = Extract<ViewNode, { kind: 'Svg' }>

const styles = create({
  frame: { margin: 0, minWidth: 0, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: space.sm },
  caption: { fontWeight: type.headingWeight, fontSize: type.controlSize, lineHeight: type.controlLineHeight },
  note: { margin: 0, color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  scroll: { maxWidth: '100%', maxHeight: '55vh', overflow: 'auto' },
  table: { borderSpacing: 0, width: '100%', fontSize: type.controlSize, lineHeight: type.controlLineHeight },
  header: { position: 'sticky', insetBlockStart: 0, zIndex: 1, backgroundColor: color.surface2 },
  cell: {
    paddingInline: space.sm, paddingBlock: space.sm, textAlign: 'start', verticalAlign: 'top',
    minWidth: '7ch', maxWidth: '36ch', whiteSpace: 'pre-wrap', fontWeight: 'normal',
    borderBlockEndWidth: border.hairline, borderBlockEndStyle: 'solid', borderBlockEndColor: color.hairline,
  },
  column: { fontWeight: type.controlWeight, color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  sticky: { position: 'sticky', insetInlineStart: 0, backgroundColor: color.surface, maxWidth: 'min(22ch, 36cqi)' },
  corner: { backgroundColor: color.surface2 },
  number: { fontVariantNumeric: 'tabular-nums', fontFamily: type.monoFont, fontSize: type.monoSize },
  right: { textAlign: 'end', whiteSpace: 'nowrap' },
  media: { minWidth: 0, containerType: 'inline-size' },
  graphic: { display: 'block', width: '100%', height: 'auto', maxHeight: '22rem', color: color.iris },
  axis: { color: color.fieldEdge },
  trend: { color: color.chart1 },
  point: { stroke: color.surface },
  tableKey: { tableLayout: 'fixed' },
  key: { textAlign: 'start', fontWeight: 'normal', paddingBlock: space.xs, paddingInline: 0, whiteSpace: 'pre-wrap' },
  label: { display: 'flex', alignItems: 'baseline', gap: space.sm },
  value: { width: '32%', textAlign: 'end', paddingInlineStart: space.sm },
  track: { width: '40%', paddingInline: space.sm },
  bar: { display: 'block', width: '100%', height: space.md },
  barKey: { width: space.sm, height: space.sm, flexShrink: 0, borderRadius: radius.pill },
  pie: {
    display: 'grid', alignItems: 'center', justifyItems: 'center', gap: space.lg,
    gridTemplateColumns: { default: 'minmax(0,1fr)', '@container (min-width: 24rem)': 'minmax(0, 2fr) minmax(0, 3fr)' },
  },
  wheel: { maxWidth: '12rem' },
  slice: { stroke: color.surface, strokeWidth: 1.5 },
  index: { fill: color.surface, fontFamily: type.monoFont, fontWeight: type.headingWeight },
  // In high contrast, keep sector separators and numbers opposite the system fill.
  systemMark: {
    '@media (forced-colors: active)': { forcedColorAdjust: 'none', fill: 'CanvasText', stroke: 'Canvas' },
  },
  systemNumber: {
    '@media (forced-colors: active)': { forcedColorAdjust: 'none', fill: 'Canvas' },
  },
  swatch: {
    color: color.surface, borderRadius: radius.sm, fontFamily: type.monoFont, fontSize: type.captionSize,
    textAlign: 'center', minWidth: size.iconLarge, paddingInline: space.xs,
  },
  series1: { fill: color.chart1, backgroundColor: color.chart1 },
  series2: { fill: color.chart2, backgroundColor: color.chart2 },
  series3: { fill: color.chart3, backgroundColor: color.chart3 },
  series4: { fill: color.chart4, backgroundColor: color.chart4 },
  series5: { fill: color.chart5, backgroundColor: color.chart5 },
  series6: { fill: color.chart6, backgroundColor: color.chart6 },
  diagramText: { fill: color.ink, fontFamily: type.font },
})

function cell(value: ViewScalar, t: Translate) {
  if (typeof value === 'boolean') {return t(value ? 'answer.yes' : 'answer.no')}
  return value === '' ? '—' : String(value)
}

function Table({ node, rows }: { node: TableNode; rows: ViewRows }) {
  const { t } = useI18n()
  const sticky = node.headers.length > 2 && !node.numeric[0]
  return <div role="region" aria-label={node.headers.join(' · ')} tabIndex={0} {...props(styles.scroll, focusRing.ring)}>
    <table {...props(styles.table)}>
      <thead {...props(styles.header)}><tr>{node.headers.map((header, i) => <th key={i} scope="col"
        {...props(styles.cell, styles.column, node.numeric[i] && styles.right, sticky && !i && [styles.sticky, styles.corner])}>{header}</th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{row.map((value, i) => {
        const Cell = !i && !node.numeric[i] ? 'th' : 'td'
        return <Cell key={i} scope={Cell === 'th' ? 'row' : undefined}
          {...props(styles.cell, node.numeric[i] && [styles.number, styles.right], sticky && !i && styles.sticky)}>{cell(value, t)}</Cell>
      })}</tr>)}</tbody>
    </table>
  </div>
}

const swatches = [styles.series1, styles.series2, styles.series3, styles.series4, styles.series5, styles.series6]
const tone = (i: number) => swatches[i % swatches.length]
type Series = ReturnType<typeof chartSeries>

function Wheel({ points, total, hole, label }: Series & { hole: boolean; label: string }) {
  const { t } = useI18n()
  if (!total) {return <p {...props(styles.note)}>{t('answer.zero')}</p>}
  return <svg role="img" aria-label={label} viewBox="0 0 200 200" {...props(styles.graphic, styles.wheel)}>
    {points.map(({ start, end }, i) => {
      if (start === end) {return null}
      const angle = Math.PI * (start + end)
      const r = hole ? 78 : 65
      return <g key={i}>
        <path d={sector(start, end, hole)} {...props(styles.slice, tone(i), styles.systemMark)}>
          <title>{`${i + 1} · ${cell(points[i].label, t)}: ${points[i].value}`}</title>
        </path>
        {end - start >= 0.1 && <text x={100 + r * Math.sin(angle)} y={100 - r * Math.cos(angle)} textAnchor="middle"
          dominantBaseline="central" fontSize={18} {...props(styles.index, styles.systemNumber)}>{i + 1}</text>}
      </g>
    })}
  </svg>
}

function Trend({ points, zero, area, label }: Series & { area: boolean; label: string }) {
  const { t } = useI18n()
  const baseline = 128 - zero * 120
  const coords = points.map(point => [8 + point.position * 384, 128 - point.level * 120])
  const line = coords.map(pair => pair.join(',')).join(' ')
  return <svg role="img" aria-label={label} viewBox="0 0 400 136" {...props(styles.graphic, styles.trend)}>
    <line x1={8} x2={392} y1={baseline} y2={baseline} stroke="currentColor" vectorEffect="non-scaling-stroke" {...props(styles.axis)} />
    {area && points.length > 1 && <polygon points={`8,${baseline} ${line} 392,${baseline}`} fill="currentColor" fillOpacity={0.14} />}
    <polyline points={line} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    {coords.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={points.length > 32 ? 2 : 5} strokeWidth={1.5} {...props(styles.point, tone(i), styles.systemMark)}>
      <title>{`${i + 1} · ${cell(points[i].label, t)}: ${points[i].value}`}</title>
    </circle>)}
  </svg>
}

function Chart({ node, rows }: { node: ChartNode; rows: ViewRows }) {
  const { t } = useI18n()
  const series = chartSeries(rows)
  const round = node.type === 'pie' || node.type === 'donut'
  const bar = node.type === 'bar'
  return <div {...props(styles.frame, round && styles.pie)}>
    {round ? <Wheel {...series} hole={node.type === 'donut'} label={node.label} />
      : !bar && <Trend {...series} area={node.type === 'area'} label={node.label} />}
    <table aria-label={node.label} {...props(styles.table, styles.tableKey)}>
      <tbody>{series.points.map(({ label, level, value }, i) => <tr key={i}>
        <th scope="row" {...props(styles.key)}><div {...props(styles.label)}>
          {bar ? <span aria-hidden="true" {...props(styles.barKey, tone(i))} /> : <span {...props(styles.swatch, tone(i))}>{i + 1}</span>}
          <span>{cell(label, t)}</span>
        </div></th>
        {bar && <td {...props(styles.track)}>
          <svg aria-hidden="true" viewBox="0 0 100 12" preserveAspectRatio="none" {...props(styles.bar)}>
            <line x1={100 * series.zero} x2={100 * series.zero} y2={12} stroke="currentColor" vectorEffect="non-scaling-stroke" {...props(styles.axis)} />
            <rect x={100 * Math.min(series.zero, level)} width={100 * Math.abs(level - series.zero)} height={12} {...props(tone(i))} />
          </svg>
        </td>}
        <td {...props(styles.number, styles.value)}>{value}</td>
      </tr>)}</tbody>
    </table>
  </div>
}

function Diagram({ node, shapes }: { node: DiagramNode; shapes: Array<ViewShape> }) {
  const font = Math.max(node.width / 30, node.height / 18)
  const text = shapes.flatMap(shape => shape.kind === 'SvgText' ? [shape.text] : [])
  return <svg role="img" aria-label={[node.label, ...text].join(' · ')} viewBox={`0 0 ${node.width} ${node.height}`} {...props(styles.graphic)}>
    <g fill="currentColor" fillOpacity={0.14} stroke="currentColor" strokeWidth={1.5}>
      {shapes.map((shape, i) => {
        switch (shape.kind) {
          case 'Rect': return <rect key={i} x={shape.x} y={shape.y} width={shape.w} height={shape.h} vectorEffect="non-scaling-stroke" />
          case 'Circle': return <circle key={i} cx={shape.cx} cy={shape.cy} r={shape.r} vectorEffect="non-scaling-stroke" />
          case 'Line': return <line key={i} x1={shape.x1} y1={shape.y1} x2={shape.x2} y2={shape.y2} vectorEffect="non-scaling-stroke" />
          case 'SvgText': return <text key={i} x={shape.x} y={shape.y} fontSize={font} fillOpacity={1} stroke="none"
            textAnchor={shape.x > node.width * 0.75 ? 'end' : 'start'} {...props(styles.diagramText)}>{shape.text}</text>
          default: return null
        }
      })}
    </g>
  </svg>
}

export function AnswerMedia({ node, values }: { node: TableNode | ChartNode | DiagramNode; values: ViewValues }) {
  const { t } = useI18n()
  const missing = (failed: boolean) => <p role="status" {...props(styles.note)}>{t(failed ? 'answer.check' : 'answer.empty')}</p>
  function content() {
    if (node.kind === 'Svg') {
      const shapes = node.read(values)
      return shapes?.length ? <Diagram node={node} shapes={shapes} /> : missing(!shapes)
    }
    const rows = node.read(values)
    if (!rows?.length) {return missing(!rows)}
    return node.kind === 'Table' ? <Table node={node} rows={rows} /> : <Chart node={node} rows={rows} />
  }
  return <figure {...props(styles.frame, styles.media)}>
    {node.kind !== 'Table' && <figcaption {...props(styles.caption)}>{node.label}</figcaption>}
    {content()}
  </figure>
}
