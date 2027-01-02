import { Spinner, focusRing } from '@bangent/ui'
import { border, breakpoint, color, space, type } from '@bangent/ui/tokens.stylex'
import type { UsageReport, UsageTotals } from '@bangent/protocol'
import { create, props } from '@stylexjs/stylex'
import { Link } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import type { ReactNode } from 'react'
import { api } from '../api'
import { cacheHitRate, formatTokens } from '../chat/usage'
import { costText } from './cost'
import { useI18n } from '../i18n/locale'
import { page } from '../page-styles'
import { Heatmap } from './heatmap'

const styles = create({
  header: { paddingBottom: 0 },
  section: {
    display: 'grid',
    gridTemplateColumns: 'minmax(0, 1fr)',
    gap: space.md,
    marginBlockStart: { default: space.x2l, [breakpoint.compact]: space.xl },
  },
  figures: {
    display: 'grid',
    gridTemplateColumns: { default: 'repeat(4, minmax(0, 1fr))', [breakpoint.compact]: 'repeat(2, minmax(0, 1fr))' },
    gap: space.lg,
    width: '100%',
    margin: 0,
  },
  figure: { display: 'flex', flexDirection: 'column-reverse', gap: space.xs, margin: 0 },
  label: { color: color.ink2, fontSize: type.captionSize, lineHeight: type.captionLineHeight },
  value: {
    margin: 0,
    fontFamily: type.monoFont,
    fontSize: type.titleSize,
    lineHeight: type.titleLineHeight,
    fontVariantNumeric: 'tabular-nums',
    overflowWrap: 'anywhere',
    color: color.ink,
  },
  tableScroll: { width: '100%', overflowX: 'auto' },
  table: { width: '100%', borderCollapse: 'collapse', fontSize: type.bodySize, lineHeight: type.bodyLineHeight },
  head: {
    paddingBlock: space.xs,
    paddingInline: space.sm,
    color: color.ink2,
    fontSize: type.captionSize,
    fontWeight: 'normal',
    textAlign: 'end',
    whiteSpace: 'nowrap',
    borderBottomWidth: border.hairline,
    borderBottomStyle: 'solid',
    borderBottomColor: color.hairline,
  },
  name: { textAlign: 'start', paddingInlineStart: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' },
  rowName: { fontWeight: type.controlWeight, minWidth: '9ch' },
  cell: {
    paddingBlock: space.sm,
    paddingInline: space.sm,
    textAlign: 'end',
    verticalAlign: 'top',
    whiteSpace: 'nowrap',
    fontFamily: type.monoFont,
    fontSize: type.monoSize,
    lineHeight: type.monoLineHeight,
    fontVariantNumeric: 'tabular-nums',
  },
  detail: { color: color.ink2, fontWeight: 'normal', fontSize: type.captionSize },
  empty: { margin: 0, color: color.ink2 },
  error: { margin: 0, color: color.bad, fontSize: type.captionSize },
})

type Row = { key: string; name: ReactNode; totals: UsageTotals }

function UsageTable({ id, title, column, rows }: { id: string; title: string; column: string; rows: Array<Row> }) {
  const { t, locale } = useI18n()
  const count = new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US')
  return (
    <section aria-labelledby={id} {...props(styles.section)}>
      <h2 id={id} {...props(page.heading)}>{title}</h2>
      <div role="region" aria-labelledby={id} tabIndex={0} {...props(styles.tableScroll, focusRing.ring)}>
        <table aria-labelledby={id} {...props(styles.table)}>
          <thead>
            <tr>
              <th scope="col" {...props(styles.head, styles.name)}>{column}</th>
              <th scope="col" {...props(styles.head)}>{t('usageReport.tokens')}</th>
              <th scope="col" {...props(styles.head)}>{t('usage.cost')}</th>
              <th scope="col" {...props(styles.head)}>{t('usageReport.calls')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                <th scope="row" {...props(styles.cell, styles.name, styles.rowName)}>{row.name}</th>
                <td {...props(styles.cell)}>{formatTokens(row.totals.tokens.total)}</td>
                <td {...props(styles.cell)}>{costText(row.totals.cost)}</td>
                <td {...props(styles.cell)}>{count.format(row.totals.calls)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** The project a session ran in, as the rail names it: the root by its folder name, any other by its id. */
const projectName = (project: string, root: string | undefined) => (project === '.' ? (root?.split('/').filter(Boolean).at(-1) ?? project) : project)

export function UsagePage() {
  const { t } = useI18n()
  return (
    <main data-testid="usage-page" {...props(page.column, page.document)}>
      <header {...props(page.header, styles.header)}>
        <h1 {...props(page.title)}>{t('common.usage')}</h1>
        <Link to="/" {...props(page.link, focusRing.ring)}>
          {t('common.backToChat')}
        </Link>
      </header>

      <UsageContent />
    </main>
  )
}

export function UsageContent() {
  const { t, locale } = useI18n()
  const [report, setReport] = useState<UsageReport>()
  const [root, setRoot] = useState<string>()
  const [error, setError] = useState<string>()
  const intlLocale = locale === 'zh' ? 'zh-CN' : 'en-US'

  useEffect(() => {
    const abort = new AbortController()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
    void Promise.all([api.usage(timeZone, { signal: abort.signal }), api.projects({ signal: abort.signal })])
      .then(([answer, projects]) => {
        setReport(answer)
        setRoot(projects.root)
      })
      .catch((error_: unknown) => {
        if (!abort.signal.aborted) {setError(error_ instanceof Error ? error_.message : String(error_))}
      })
    return () => abort.abort()
  }, [])

  const total = report?.total
  const hit = total ? cacheHitRate(total.tokens) : null
  const figures: Array<[string, string]> = [
    [t('usageReport.tokens'), total ? formatTokens(total.tokens.total) : '—'],
    [t('usage.cost'), total ? costText(total.cost) : '—'],
    [t('usageReport.calls'), total ? new Intl.NumberFormat(intlLocale).format(total.calls) : '—'],
    [t('usage.cacheHit'), hit === null ? '—' : `${hit}%`],
  ]

  return (
    <div aria-busy={!report && !error}>
      <section aria-labelledby="usage-year" {...props(styles.section)}>
        <h2 id="usage-year" {...props(page.heading)}>{t('usageReport.lastYear')}</h2>
        {!report && !error ? (
          <p data-testid="usage-loading" {...props(page.loading)}>
            <span aria-hidden="true"><Spinner pattern="pulse" /></span>
            {t('common.loading')}
          </p>
        ) : (
          <dl {...props(styles.figures)}>
            {figures.map(([label, value]) => (
              <div key={label} {...props(styles.figure)}>
                <dt {...props(styles.label)}>{label}</dt>
                <dd data-testid="usage-figure" {...props(styles.value)}>{value}</dd>
              </div>
            ))}
          </dl>
        )}
        <Heatmap report={report} t={t} locale={intlLocale} />
        {error && <p role="alert" {...props(styles.error)}>{error}</p>}
        {report && report.total.calls === 0 && <p {...props(styles.empty)}>{t('usageReport.empty')}</p>}
      </section>

      {report && report.models.length > 0 && (
        <UsageTable
          id="usage-models"
          title={t('usageReport.byModel')}
          column={t('usageReport.model')}
          rows={report.models.map((model) => ({
            key: `${model.provider}/${model.model}`,
            name: <>{model.model} <span {...props(styles.detail)}>{model.provider}</span></>,
            totals: model,
          }))}
        />
      )}
      {report && report.projects.length > 0 && (
        <UsageTable
          id="usage-projects"
          title={t('usageReport.byProject')}
          column={t('usageReport.project')}
          rows={report.projects.map((project) => ({ key: project.project, name: projectName(project.project, root), totals: project }))}
        />
      )}
    </div>
  )
}
