import type { ReactNode } from 'react'
import { percent } from './format'

const paths = {
  left: 'M15 6l-6 6 6 6', right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6', up: 'M6 15l6-6 6 6',
  sort: 'm8 9 4-4 4 4M8 15l4 4 4-4',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  rise: 'M5 17 17 5M6 5h11v11', fall: 'M5 7l12 12M6 19h11V8',
  chart: 'M3 18 9 10l4 4 8-10', bars: 'M5 19v-6m7 6V5m7 14V9',
  check: 'M4 12l5 5L20 6', minus: 'M5 12h14', plus: 'M5 12h14M12 5v14',
  calendar: 'M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2ZM7 3v4m10-4v4M3 10h18',
  moon: 'M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z',
  sun: 'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M20 4l-1.5 1.5m-13 13L4 20',
  wide: 'M4 4h16q2 0 2 2v10q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM8 21h8m-4-3v3',
  phone: 'M8 2h8q2 0 2 2v16q0 2-2 2H8q-2 0-2-2V4q0-2 2-2ZM11 18h2',
  box: 'm3 7 9-5 9 5v10l-9 5-9-5Zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5v4',
  alert: 'M12 9v4m0 3v.1M10 4a2.3 2.3 0 0 1 4 0l8 14a2 2 0 0 1-2 3H4a2 2 0 0 1-2-3Z',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.2',
  empty: 'M2 14 6 4h12l4 10v5H2Zm0 0h6l2 2h4l2-2h6',
  bag: 'M4 7h16l1 14H3ZM8 9V6a4 4 0 1 1 8 0v3',
  truck: 'M3 17V5h11v12H8m6-9h4l4 5v4h-2m-4 0h-2m-6 1a2 2 0 1 1-4 0 2 2 0 1 1 4 0Zm12 0a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z'
}

export function Icon({name, size = 16}: {name: keyof typeof paths; size?: number}) {
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={name === 'bars' ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}

export function Card({children, className = ''}: {children: ReactNode; className?: string}) {
  return <article className={'card ' + className}>{children}</article>
}

export function Badge({children, tone = 'neutral'}: {children: ReactNode; tone?: 'neutral'|'good'|'warn'|'bad'|'blue'}) {
  return <span className={'badge ' + tone}>{children}</span>
}

export function Delta({value, inverse}: {value: number; inverse?: boolean}) {
  return <span className={'delta ' + (value === 0 ? 'neutral' : (value > 0) !== !!inverse ? 'good' : 'bad')}>
    <Icon name={value > 0 ? 'rise' : value < 0 ? 'fall' : 'minus'} size={14}/>
    <span className="sr">{value > 0 ? 'Up ' : value < 0 ? 'Down ' : 'Unchanged '}</span>
    {percent(Math.abs(value))}
  </span>
}

export function EmptyState({title = 'No results', detail = 'Try a different date range.'}: {title?: string; detail?: string}) {
  return <div className="notice" role="status"><Icon name="empty" size={22}/><div><strong>{title}</strong><p>{detail}</p></div></div>
}

export function AbstainNotice({title, reason}: {title: string; reason: string}) {
  return <Card><div className="notice" role="status"><Icon name="info" size={21}/><div><strong>{title}</strong><p>{reason}</p></div></div></Card>
}