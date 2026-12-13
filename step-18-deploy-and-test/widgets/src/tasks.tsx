import { useEffect, useRef, useState } from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import {
  confirmAboveMonths, monthCount, reportFinished, reportStatusResult, reportSteps, toMinor, widgetTools, type ReportStatusResult,
} from './contracts'
import { count, money } from './format'
import { Badge, Card, Icon } from './ui'

const finished: readonly string[] = reportFinished
const sad = ['refused', 'expired', 'failed', 'cancelled'] as const

export type TaskStatusProps = ReportStatusResult & {
  app?: Pick<App, 'callServerTool'>
  /** How often, in milliseconds, to ask the server again while the report is running. */
  pollMs?: number
}

const tones = { published: 'good', refused: 'bad', expired: 'warn', failed: 'bad', cancelled: 'warn' } as const

function stateWords(report: ReportStatusResult) {
  switch (report.phase) {
    case 'queued': return 'Queued'
    case 'awaiting_confirmation': return 'Waiting for the requester to confirm'
    case 'reading_orders': return 'Reading orders'
    case 'calculating_totals': return 'Calculating totals'
    case 'awaiting_approval': return report.approvalRecorded ? 'Approved, publishing' : 'Waiting for approval'
    case 'published': return 'Published'
    case 'refused': return 'Stopped'
    case 'expired': return 'Expired'
    case 'failed': return 'Failed'
    case 'cancelled': return 'Cancelled'
  }
}

/** The steps of the report as a checklist: done, now, or still to come. A report of a year or less has no confirmation step. */
function Steps({ report }: { report: ReportStatusResult }) {
  const shown = reportSteps.filter(([phase]) => phase !== 'awaiting_confirmation' || monthCount(report.from, report.to) > confirmAboveMonths)
  const current = shown.findIndex(([phase]) => phase === report.phase)
  return <ol className="steps" aria-label="Report steps">
    {shown.map(([phase, label], i) => {
      const state = report.phase === 'published' || i < current ? 'done' : i === current ? 'now' : 'next'
      return <li key={phase} data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
        <span className="mark" aria-hidden="true">{state === 'done' ? <Icon name="check" size={13}/> : i + 1}</span>
        <span>{label}</span>
        <span className="sr">{state === 'done' ? ', done' : state === 'now' ? ', in progress' : ', not started'}</span>
      </li>
    })}
  </ol>
}

function Totals({ title, rows, currency }: { title: string; rows: { key: string; totalMinor: string }[]; currency: string }) {
  if (!rows.length) return null
  return <section aria-label={title}>
    <h4>{title} <small>({count(rows.length)})</small></h4>
    <table>
      <tbody>{rows.map(row => <tr key={row.key}><th scope="row">{row.key}</th><td>{money(toMinor(row.totalMinor), currency)}</td></tr>)}</tbody>
    </table>
  </section>
}

/** Progress while a sales report runs, then the finished report. It asks the server again until the report ends. */
export function TaskStatus({ app, pollMs = 5000, ...first }: TaskStatusProps) {
  const [report, setReport] = useState<ReportStatusResult>(first)
  const [problem, setProblem] = useState('')
  const busy = useRef(false)
  const over = finished.includes(report.phase)

  async function refresh() {
    if (!app || busy.current) return
    busy.current = true
    try {
      const result = await app.callServerTool({ name: widgetTools.reportStatus, arguments: { runId: report.runId } })
      const parsed = reportStatusResult.safeParse(result.structuredContent)
      if (result.isError || !parsed.success) setProblem('The status could not be read. Try again.')
      else { setReport(parsed.data); setProblem('') }
    } catch {
      setProblem('The status could not be read. Try again.')
    } finally {
      busy.current = false
    }
  }

  useEffect(() => {
    if (!app || over) return
    const timer = setInterval(refresh, pollMs)
    return () => clearInterval(timer)
  }, [app, over, report.runId, pollMs])

  const period = report.from === report.to ? report.from : `${report.from} to ${report.to}`
  const { summary } = report
  return <Card className="task">
    <header className="heading">
      <div><h3>Sales report</h3><small className="subtitle" data-testid="task-period">{period} · {count(monthCount(report.from, report.to))} months</small></div>
      <Badge tone={(tones as Record<string, 'good' | 'warn' | 'bad'>)[report.phase] ?? 'blue'}>{stateWords(report)}</Badge>
    </header>
    {(sad as readonly string[]).includes(report.phase)
      ? <div className="notice" role="status"><Icon name="alert" size={21}/><div><strong>{stateWords(report)}</strong><p>{report.error ?? 'The report did not finish.'}</p></div></div>
      : <Steps report={report}/>}
    {problem && <p className="error" role="alert">{problem}</p>}
    {summary && <div className="summary-report" data-testid="task-summary">
      <p className="figure"><strong data-testid="task-total">{money(toMinor(summary.totalMinor), report.currency, true)}</strong>
        <small>{count(summary.orderCount)} orders</small></p>
      <Totals title="By month" rows={summary.monthly} currency={report.currency}/>
      <Totals title="Top products" rows={summary.topProducts} currency={report.currency}/>
      <Totals title="Top customers" rows={summary.topCustomers} currency={report.currency}/>
    </div>}
    {app && !over && <footer className="more"><button onClick={refresh}>Check now</button><span className="sr" aria-live="polite">{stateWords(report)}</span></footer>}
  </Card>
}
