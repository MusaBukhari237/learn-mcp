import { useEffect, useId, useRef, useState } from 'react'
import { isMonth, monthsBetween, compactMoney, count, formatDate, money, percent } from './format'
import { toMinor, type SalesSummaryResult } from './contracts'
import { Card, Delta, EmptyState, Icon } from './ui'

export type SalesPoint = { date: string; cents: number }
export type TrendProps = {
  points: SalesPoint[]
  previous?: SalesPoint[]
  currency?: string
  mode?: 'line' | 'bar'
  title?: string
  period?: string
}
const sum = (values: SalesPoint[]) => values.reduce((n, p) => n + p.cents, 0)

function niceStep(range: number) {
  const unit = 10 ** Math.floor(Math.log10(range || 1))
  return Math.max(1, Math.ceil([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(n => n * unit >= range)! * unit))
}

/** A trend over time: a line or bars, a comparison period if there is one, a hidden table for screen readers. */
export function TrendChart({ points, previous, currency = 'USD', mode = 'line', title = 'Net sales', period = 'Current period' }: TrendProps) {
  const [view, show] = useState(mode)
  const [active, highlight] = useState<number | null>(null)
  const [comparison, compare] = useState(true)
  const id = useId()
  const frame = useRef<HTMLDivElement>(null)
  const [width, resize] = useState(300)

  useEffect(() => {
    if (!frame.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => resize(Math.max(170, entry.contentRect.width)))
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [points.length > 0])

  if (!points.length) return <Card><EmptyState title="No sales to chart"/></Card>
  const total = sum(points)
  const earlier = previous?.length === points.length ? previous : undefined
  const prior = earlier && sum(earlier)
  const overlay = comparison && earlier
  const values = [...points, ...(overlay || [])].map(p => p.cents)
  const min = Math.min(0, ...values), max = Math.max(0, ...values)
  const step = niceStep((max - min) / 4)
  const low = Math.floor(min / step) * step
  const high = Math.max(low + step, Math.ceil(max / step) * step)
  const ticks = Array.from({ length: 1 + Math.round((high - low) / step) }, (_, i) => low + i * step)
  const labels = ticks.map(t => compactMoney(t, currency, step < 100 ? 2 : 1))
  const left = Math.max(...labels.map(t => t.length)) * 7 + 10
  const right = width - 10
  const top = 12, bottom = width >= 460 ? 184 : 150
  const y = (value: number) => top + (high - value) / (high - low) * (bottom - top)
  const n = points.length
  const bar = view === 'bar'
  const space = (right - left) / (bar || n === 1 ? n : n - 1)
  const x = (i: number) => left + (i + (bar || n === 1 ? .5 : 0)) * space
  const path = (series: SalesPoint[]) => series.map((p, i) => (i ? 'L' : 'M') + x(i) + ' ' + y(p.cents)).join(' ')
  const steps = Math.max(1, Math.min(n, Math.floor((right - left) / 70)))
  const indices = Array.from({ length: steps }, (_, i) => steps === 1 ? 0 : Math.round(i * (n - 1) / (steps - 1)))
  const focus = active !== null && points[active] ? active : null
  const describe = (i: number) => formatDate(points[i].date) + ', ' + money(points[i].cents, currency) +
    (overlay ? ', previously ' + money(overlay[i].cents, currency) + ' on ' + formatDate(overlay[i].date) : '')
  return <Card className="trend">
    <div className="flex">
      <h3>{title}</h3>
      <div className="switch" role="group" aria-label="Chart type">{(['line', 'bar'] as const).map(v =>
        <button key={v} aria-label={v === 'line' ? 'Line chart' : 'Bar chart'} aria-pressed={view === v} onClick={() => show(v)}>
          <Icon name={v === 'bar' ? 'bars' : 'chart'} size={17}/>
        </button>)}</div>
    </div>
    <div className="figure"><strong data-testid="chart-total">{money(total, currency, true)}</strong>
      {prior !== undefined && prior > 0 && <Delta value={100 * (total - prior) / prior}/>}</div>
    <small className="subtitle" data-testid="chart-count">
      {count(n)} {n === 1 ? 'period' : 'periods'} · {formatDate(points[0].date, true)}{n > 1 && ' to ' + formatDate(points[n - 1].date, true)}
    </small>
    <div className="legend">
      <span><i/>{period}</span>
      {earlier && <button aria-pressed={comparison} onClick={() => compare(!comparison)}><i/>Previous period</button>}
    </div>
    <div className="plot" ref={frame}
      onPointerLeave={() => { if (!frame.current?.contains(document.activeElement)) highlight(null) }}>
      <svg width="100%" height={bottom + 31} viewBox={`0 0 ${width} ${bottom + 31}`}
        role="group" aria-label={title + '. Use left and right arrows to explore each point. A table of the same values follows.'}>
        <defs>
          <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
            <stop stopColor="var(--accent)" stopOpacity=".23"/><stop offset="1" stopColor="var(--accent)" stopOpacity=".015"/>
          </linearGradient>
        </defs>
        <g aria-hidden="true">
          {ticks.map((v, i) => <g key={v}>
            <path d={`M${left} ${y(v)}H${right}`} stroke="var(--rule)" strokeDasharray={v ? '3 4' : undefined}/>
            <text x={left - 10} y={y(v) + 4} textAnchor="end">{labels[i]}</text>
          </g>)}
          {indices.map(i => <text key={i} x={x(i)} y={bottom + 23}
            textAnchor={n === 1 ? 'middle' : !i ? 'start' : i === n - 1 ? 'end' : 'middle'}>{formatDate(points[i].date)}</text>)}
          {!bar && <path d={path(points) + 'L' + x(n - 1) + ' ' + y(0) + 'H' + x(0) + 'Z'} fill={'url(#' + id + ')'}/>}
          {bar && points.map((p, i) => <rect key={i} fill="var(--accent)" opacity={focus === null || focus === i ? 1 : .55}
            x={x(i) - space * .32} width={space * .64} y={Math.min(y(0), y(p.cents))} height={Math.abs(y(0) - y(p.cents))} rx="2"/>)}
          {overlay && <path d={path(overlay)} fill="none" stroke="var(--compare)" strokeWidth="1.8" strokeDasharray="4 5" strokeLinecap="round" strokeLinejoin="round"/>}
          {!bar && <path d={path(points)} fill="none" stroke="var(--accent)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"/>}
          {focus !== null && <path d={`M${x(focus)} ${top}V${bottom}`} stroke="var(--muted)" strokeDasharray="3 3"/>}
          {(!bar || focus !== null) && <circle cx={x(focus ?? n - 1)} cy={y(points[focus ?? n - 1].cents)}
            r="4.6" fill="var(--accent)" stroke="var(--paper)" strokeWidth="2"/>}
        </g>
        {points.map((_, i) => <rect key={i} role="img" aria-label={describe(i)} fill="transparent"
          tabIndex={i === (focus ?? 0) ? 0 : -1}
          x={Math.max(left - 5, x(i) - space / 2)} y={top - 6}
          width={Math.min(right + 5, x(i) + space / 2) - Math.max(left - 5, x(i) - space / 2)}
          height={bottom - top + 12}
          onFocus={() => highlight(i)} onBlur={() => highlight(null)}
          onPointerEnter={() => highlight(i)} onPointerDown={e => e.currentTarget.focus()}
          onKeyDown={e => {
            if (e.key === 'Escape') { highlight(null); return }
            const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: n - 1 }[e.key]
            if (next === undefined) return
            e.preventDefault()
            frame.current?.querySelectorAll<SVGRectElement>('[role=img]')[Math.min(n - 1, Math.max(0, next))]?.focus()
          }}/>)}
      </svg>
      {focus !== null && <div className="tip" aria-hidden="true"
        style={{ left: x(focus) > width / 2 ? 'auto' : x(focus) + 10, right: x(focus) > width / 2 ? width - x(focus) + 10 : 'auto' }}>
        <div>{formatDate(points[focus].date)} <b>{money(points[focus].cents, currency)}</b></div>
        {overlay && <div>{formatDate(overlay[focus].date)} <b>{money(overlay[focus].cents, currency)}</b></div>}
      </div>}
    </div>
    <table className="sr" data-testid="chart-table">
      <caption>{title}, every period</caption>
      <thead><tr><th scope="col">Period</th><th scope="col">Sales</th>{earlier && <th scope="col">Previous period</th>}</tr></thead>
      <tbody>{points.map((p, i) => <tr key={p.date}>
        <th scope="row">{formatDate(p.date, true)}</th><td>{money(p.cents, currency)}</td>
        {earlier && <td>{money(earlier[i].cents, currency)}</td>}
      </tr>)}</tbody>
      <tfoot><tr><th scope="row">Total</th><td>{money(total, currency)}</td>{earlier && <td>{money(prior ?? 0, currency)}</td>}</tr></tfoot>
    </table>
  </Card>
}

/** Months in order, with a month that had no sales shown as zero. Null when a label is not a month. */
export function monthlyPoints(rows: SalesSummaryResult['rows']): SalesPoint[] | null {
  if (!rows.length || !rows.every(row => isMonth(row.label))) return null
  const byMonth = new Map(rows.map(row => [row.label, toMinor(row.value)]))
  const months = [...byMonth.keys()].sort()
  return monthsBetween(months[0], months[months.length - 1]).map(date => ({ date, cents: byMonth.get(date) ?? 0 }))
}

const titles = { month: 'Revenue by month', customer: 'Revenue by customer', product: 'Revenue by product' } as const

/** Largest first, one bar each: the right chart for customers and products, and for months when only the biggest are known. */
export function RankedBars({ by, rows, currency = 'USD', capped }: Pick<SalesSummaryResult, 'by' | 'rows' | 'capped'> & { currency?: string }) {
  const amounts = rows.map(row => toMinor(row.value))
  const total = amounts.reduce((a, b) => a + b, 0)
  const largest = Math.max(1, ...amounts)
  const name = (label: string) => by === 'month' ? formatDate(label) : label
  return <Card className="ranked">
    <h3>{titles[by]}</h3>
    <div className="figure"><strong data-testid="chart-total">{money(total, currency, true)}</strong></div>
    <small className="subtitle" data-testid="chart-count">
      {capped ? `The ${count(rows.length)} largest ${by === 'month' ? 'months' : by + 's'}` : `${count(rows.length)} ${by === 'month' ? 'months' : by + 's'}`}
      {capped && ' · narrow the date range to see the rest'}
    </small>
    <ol aria-label={titles[by]}>{rows.map((row, i) => <li key={row.label}>
      <span className="label" title={name(row.label)}>{name(row.label)}</span>
      <span className="bar" aria-hidden="true"><i style={{ width: Math.max(1.5, 100 * amounts[i] / largest) + '%' }}/></span>
      <strong>{money(amounts[i], currency)}</strong>
    </li>)}</ol>
  </Card>
}

/** What the get_sales_summary result shows: a trend for a full run of months, a ranking for everything else. */
export function SalesChart({ by, rows, currency = 'USD', capped }: Pick<SalesSummaryResult, 'by' | 'rows' | 'capped'> & { currency?: string }) {
  if (!rows.length) return <Card><EmptyState title="No sales to chart" detail="No orders were found for this period."/></Card>
  const months = by === 'month' && !capped ? monthlyPoints(rows) : null
  return months
    ? <TrendChart points={months} currency={currency} title={titles.month}/>
    : <RankedBars by={by} rows={rows} currency={currency} capped={capped}/>
}

export type KpiProps = { label: string; value: string; delta: number; sparkline: number[]; inverse?: boolean; comparison?: string }

export function KpiTile({ label, value, delta, sparkline, inverse, comparison = 'vs. prior period' }: KpiProps) {
  const min = Math.min(...sparkline), max = Math.max(...sparkline)
  const points = sparkline.map((v, i) => [i * 96 / Math.max(1, sparkline.length - 1), max === min ? 17 : 31 - 28 * (v - min) / (max - min)].join(',')).join(' ')
  return <Card className="kpi">
    <h3>{label}</h3><strong>{value}</strong>
    <div className="comparison"><Delta value={delta} inverse={inverse}/><span>{comparison}</span></div>
    {sparkline.length > 1 && <svg viewBox="-2 0 100 36" aria-hidden="true" className={((delta < 0) !== !!inverse) ? 'spark negative' : 'spark'}>
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinejoin="round" strokeLinecap="round"/>
    </svg>}
  </Card>
}

export type BreakdownProps = { title: string; segments: { label: string; value: number }[]; currency?: string; units?: boolean }

/** How many different series colours exist: one for each of the most segments a breakdown can have. */
export const seriesColours = 12

export function BreakdownBar({ title, segments, currency, units }: BreakdownProps) {
  const total = segments.reduce((n, s) => n + s.value, 0)
  const amounts = segments.map(s => total ? s.value * 1000 / total : 0)
  const tenths = amounts.map(Math.floor)
  const rest = 1000 - tenths.reduce((a, b) => a + b, 0)
  amounts.map((v, i) => ({ i, part: v - tenths[i] })).sort((a, b) => b.part - a.part).slice(0, rest).forEach(s => tenths[s.i]++)
  // Each segment has its own colour (twelve of them), and its label and number sit beside it, so colour is never the only cue.
  return <Card className="breakdown">
    <h3>{title}</h3>
    {total <= 0 ? <EmptyState/> : <>
      <div className="track" aria-hidden="true">{segments.map((s, i) => s.value > 0 &&
        <i key={s.label} className={'swatch-' + i % seriesColours} style={{ flex: s.value }}/>)}</div>
      <ul>{segments.map((s, i) => <li key={s.label}>
        <i className={'swatch-' + i % seriesColours}/><span>{s.label}</span>
        <strong>{units ? count(s.value) : money(s.value, currency, true)}</strong>
        <span>{percent(tenths[i] / 10)}</span>
      </li>)}</ul>
    </>}
  </Card>
}
