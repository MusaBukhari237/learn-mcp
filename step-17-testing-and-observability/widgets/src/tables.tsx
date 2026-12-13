import { useRef, useState } from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import { listOrdersResult, toMinor, widgetTools, type ListOrdersResult, type OrderRow } from './contracts'
import { count, dateKey, formatDay, money } from './format'
import { Card, EmptyState, Icon } from './ui'

const labels = { orderId: 'Order', customerName: 'Customer', orderedOn: 'Date', total: 'Total' } as const
type SortKey = keyof typeof labels
const columns = Object.keys(labels) as SortKey[]
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
const pageLimit = 30

/** A generated order ID is a long UUID; the first block is enough to read, and the full ID stays in the tooltip. */
export const shortId = (id: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(id) ? id.slice(0, 8) : id

export type OrdersProps = Partial<Pick<ListOrdersResult, 'nextCursor' | 'totalMatching' | 'filters'>> & {
  orders: OrderRow[]
  currency?: string
  pageSize?: number
  app?: Pick<App, 'callServerTool'>
}

function filterSummary(filters: ListOrdersResult['filters'] = {}) {
  const parts: string[] = []
  if (filters.from) parts.push('from ' + formatDay(filters.from, true))
  if (filters.through) parts.push('through ' + formatDay(filters.through, true))
  if (filters.customerId) parts.push('customer ' + filters.customerId)
  if (filters.productId) parts.push('product ' + filters.productId)
  return parts.join(' · ')
}

export function OrdersTable({ orders: first, nextCursor = null, totalMatching, filters, currency = 'USD', pageSize = 5, app }: OrdersProps) {
  const [orders, setOrders] = useState(first)
  const [cursor, setCursor] = useState(nextCursor)
  const [total, setTotal] = useState(totalMatching ?? first.length)
  const [sort, setSort] = useState<{ by: SortKey; desc: boolean }>({ by: 'orderedOn', desc: true })
  const [index, go] = useState(0)
  const [loading, setLoading] = useState(false)
  const [problem, setProblem] = useState('')
  const busy = useRef(false)
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 5
  const pages = Math.ceil(orders.length / size)
  const page = Math.max(0, Math.min(index, pages - 1))
  const start = page * size
  const rows = [...orders].sort((a, b) => {
    const key = sort.by
    const delta = key === 'total' ? toMinor(a.totalCents) - toMinor(b.totalCents)
      : key === 'orderedOn' ? dateKey(a.orderedOn) - dateKey(b.orderedOn)
      : collator.compare(a[key], b[key])
    return sort.desc ? -delta : delta
  }).slice(start, start + size)
  const matching = Math.max(total, orders.length)
  const more = cursor !== null

  function change(by: SortKey, desc = sort.by === by ? !sort.desc : by === 'orderedOn' || by === 'total') {
    setSort({ by, desc })
    go(0)
  }

  // The next page comes from the server through the host, as the signed-in user, with the same filters.
  async function loadMore() {
    if (!app || !cursor || busy.current) return
    busy.current = true
    setLoading(true)
    setProblem('')
    try {
      const result = await app.callServerTool({ name: widgetTools.listOrders, arguments: { ...filters, limit: pageLimit, cursor } })
      const parsed = listOrdersResult.safeParse(result.structuredContent)
      if (result.isError || !parsed.success) {
        setProblem('Could not load more orders. Ask Claude for the next page.')
      } else {
        const seen = new Set(orders.map(order => order.orderId))
        setOrders([...orders, ...parsed.data.orders.filter(order => !seen.has(order.orderId))])
        setCursor(parsed.data.nextCursor)
        setTotal(parsed.data.totalMatching)
      }
    } catch {
      setProblem('Could not load more orders. Ask Claude for the next page.')
    } finally {
      busy.current = false
      setLoading(false)
    }
  }

  const scope = filterSummary(filters)
  return <Card className="orders">
    <header className="heading"><div><h3>Orders</h3>
      <small className="subtitle" data-testid="order-count">
        {more ? `${count(orders.length)} loaded of ${count(matching)} matching orders` :
          matching === 1 ? '1 order' : `${count(matching)} orders`}{scope && ' · ' + scope}
      </small></div>
      <span className="mobileSort">
        <select aria-label="Sort orders by" value={sort.by}
          onChange={e => change(e.target.value as SortKey)}>
          {columns.map(key => <option key={key} value={key}>{labels[key]}</option>)}
        </select>
        <button aria-label={sort.desc ? 'Sort ascending' : 'Sort descending'} onClick={() => change(sort.by)}>
          <Icon name={sort.desc ? 'down' : 'up'}/>
        </button>
      </span>
    </header>
    {!rows.length ? <EmptyState title="No orders" detail="No orders match this view."/> : <>
      <table aria-label="Orders">
        <thead><tr>{columns.map(key =>
          <th key={key} scope="col" className={'c-' + key}
            aria-sort={sort.by === key ? sort.desc ? 'descending' : 'ascending' : undefined}>
            <button onClick={() => change(key)}>{labels[key]}
              <Icon size={13} name={sort.by !== key ? 'sort' : sort.desc ? 'down' : 'up'}/>
            </button>
          </th>)}</tr></thead>
        <tbody>{rows.map(row =>
          <tr key={row.orderId}>
            <th scope="row" className="c-orderId" title={row.orderId}>#{shortId(row.orderId)}</th>
            <td className="c-customerName">{row.customerName}
              <small className="mobileMeta">#{shortId(row.orderId)} · {formatDay(row.orderedOn)}</small></td>
            <td className="c-orderedOn"><time dateTime={row.orderedOn}>{formatDay(row.orderedOn)}</time></td>
            <td className="c-total">{money(toMinor(row.totalCents), currency)}</td>
          </tr>)}</tbody>
      </table>
      <footer className="pager">
        <span aria-live="polite">Showing {start + 1}–{start + rows.length} of {count(orders.length)} loaded</span>
        <div className="switch">
          <button aria-label="Previous page" disabled={page === 0} onClick={() => go(page - 1)}><Icon name="left"/></button>
          <button aria-label="Next page" disabled={page + 1 >= pages} onClick={() => go(page + 1)}><Icon name="right"/></button>
        </div>
      </footer>
      {(more || problem) && <div className="more">
        {more && <button type="button" onClick={() => void loadMore()} disabled={!app || loading} aria-busy={loading}>
          {loading ? <><span className="spinner"/>Loading…</> : <>Load {count(Math.min(pageLimit, matching - orders.length) || pageLimit)} more</>}
        </button>}
        {problem && <p className="error" role="alert">{problem}</p>}
      </div>}
    </>}
  </Card>
}

export type Account = { name: string; orders: number; salesCents: number }

export function TopAccountsTable({ accounts, currency }: { accounts: Account[]; currency?: string }) {
  return <Card className="accounts">
    <header className="heading"><h3>Top accounts</h3></header>
    {!accounts.length ? <EmptyState title="No accounts"/> :
      <table aria-label="Top accounts by sales"><thead><tr>
        <th scope="col">Customer</th><th scope="col">Orders</th><th scope="col">Net sales</th>
      </tr></thead>
      <tbody>{[...accounts].sort((a, b) => b.salesCents - a.salesCents).map(({ name, orders, salesCents }, i) =>
        <tr key={name}><th scope="row"><span className="account">
          <span className={'monogram swatch-' + i % 5} aria-hidden="true">{name.split(/\s+/).slice(0, 2).map(word => word[0]).join('')}</span>
          {name}</span></th>
          <td>{count(orders)}</td><td>{money(salesCents, currency)}</td></tr>)}</tbody></table>}
  </Card>
}
