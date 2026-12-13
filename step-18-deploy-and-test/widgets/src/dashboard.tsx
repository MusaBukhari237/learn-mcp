import { parseParts } from './contracts'
import { BreakdownBar, KpiTile, TrendChart } from './metrics'
import { TopAccountsTable } from './tables'
import { AbstainNotice, EmptyState } from './ui'

/**
 * A dashboard of approved parts. Each part is checked on its own, so one that does not match its
 * schema is left out and counted in a notice instead of replacing the whole screen with an error.
 */
export function Dashboard({ parts: input }: { parts: unknown }) {
  const { parts, omitted } = parseParts(input)
  if (!parts.length) return <EmptyState title="No dashboard data" detail={omitted ? `${omitted} panels could not be shown.` : undefined}/>
  const panels = []
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i], next = parts[i + 1]
    switch (part.type) {
      case 'kpi':
        if (next?.type === 'kpi') {
          panels.push(<div key={i} className="pair"><KpiTile {...part.props}/><KpiTile {...next.props}/></div>)
          i++
        } else panels.push(<KpiTile key={i} {...part.props}/>)
        break
      case 'trend': panels.push(<TrendChart key={i} {...part.props}/>); break
      case 'accounts': panels.push(<TopAccountsTable key={i} {...part.props}/>); break
      case 'breakdown': panels.push(<BreakdownBar key={i} {...part.props}/>); break
      case 'abstain': panels.push(<AbstainNotice key={i} {...part.props}/>); break
    }
  }
  return <div className="dashboard">
    {panels}
    {omitted > 0 && <p className="omitted" role="status">{omitted === 1 ? '1 panel' : `${omitted} panels`} could not be shown because the data was not valid.</p>}
  </div>
}
