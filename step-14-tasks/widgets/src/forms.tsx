import { useEffect, useId, useRef, useState } from 'react'
import type { App } from '@modelcontextprotocol/ext-apps'
import {
  createOrderInput, createOrderResult, toMinor, widgetTools, type CreateOrderResult, type OrderFormData,
} from './contracts'
import { count, formatDay, money } from './format'
import { Card, EmptyState, Icon } from './ui'

const maxQuantity = 10_000

export type OrderFormProps = OrderFormData & {
  app: Pick<App, 'callServerTool'>
  initialQty?: number
}

type Phase = 'idle' | 'pending' | 'success' | 'error'

/**
 * The order-entry form. It checks what the user typed with the same schema the server uses, sends it
 * through the host to create_order, and says "recorded" only when a receipt comes back that the shared
 * schema accepts. Anything else is shown as a problem, with the values kept, and a retry asks first.
 */
export function OrderEntryForm({ app, today, currency, customers, products, moreCustomers, moreProducts, initialQty = 1 }: OrderFormProps) {
  const [customerId, chooseCustomer] = useState(customers[0]?.id ?? '')
  const [productId, chooseProduct] = useState(products[0]?.id ?? '')
  const [qty, setQty] = useState(String(initialQty))
  const [orderedOn, setDate] = useState(today)
  const [phase, setPhase] = useState<Phase>('idle')
  const [error, report] = useState('')
  const [receipt, setReceipt] = useState<CreateOrderResult | null>(null)
  const locked = useRef(false)
  const success = useRef<HTMLDivElement>(null)
  const firstField = useRef<HTMLSelectElement>(null)
  const id = useId()
  const product = products.find(p => p.id === productId)
  const customer = customers.find(c => c.id === customerId)
  const amount = Number(qty)
  const quantityOk = /^\d+$/.test(qty) && Number.isSafeInteger(amount) && amount >= 1 && amount <= maxQuantity
  const request = createOrderInput.safeParse({ customerId, orderedOn, items: [{ productId, quantity: amount }] })
  const dateOk = createOrderInput.shape.orderedOn.safeParse(orderedOn).success
  const pending = phase === 'pending'
  const done = phase === 'success'
  const blocked = pending || done
  const ready = request.success && quantityOk && !!product && !!customer

  // After a confirmed order, move focus to the confirmation so a screen reader announces it
  // and a keyboard user is not left on a button that has just disappeared.
  useEffect(() => { if (done) success.current?.focus() }, [done])

  function edit(change: () => void) { change(); if (phase !== 'pending') setPhase('idle') }

  function startAnother() {
    setReceipt(null)
    setPhase('idle')
    setQty(String(initialQty))
    // Wait for the fields to be enabled again before moving focus to the first one.
    setTimeout(() => firstField.current?.focus(), 0)
  }

  async function submit() {
    if (locked.current || blocked || !ready || !request.success) return
    locked.current = true
    setPhase('pending')
    try {
      const result = await app.callServerTool({ name: widgetTools.createOrder, arguments: request.data })
      const confirmed = createOrderResult.safeParse(result.structuredContent)
      if (result.isError) {
        const text = result.content.find(c => c.type === 'text')
        report(text?.type === 'text' && text.text ? text.text : 'The server declined this order. Check the customer, product and quantity.')
        setPhase('error')
      } else if (!confirmed.success) {
        report('The server did not confirm the order. Check recent orders before trying again.')
        setPhase('error')
      } else {
        setReceipt(confirmed.data)
        setPhase('success')
      }
    } catch {
      report('Could not confirm the order. Check recent orders before trying again.')
      setPhase('error')
    } finally { locked.current = false }
  }

  const empty = !customers.length || !products.length
  return <Card className="entry">
    <header className="heading"><h3>New sales order</h3>
      <span className="partner"><Icon name="bag"/>{customer?.name ?? 'Choose a customer'}</span>
    </header>
    {empty ? <EmptyState title={customers.length ? 'No products available' : 'No customers yet'}
      detail="Add them to the catalog first, then open the form again."/> :
      <div role="form" aria-label="New sales order">
        <div className="fields">
          <div className="wide"><label htmlFor={id + '-customer'}>Customer</label>
            <div className="picker"><select id={id + '-customer'} ref={firstField} value={customerId} required disabled={blocked}
              onChange={e => edit(() => chooseCustomer(e.target.value))}>
              {customers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select><Icon name="down"/></div>
            {moreCustomers && <small>Showing the first {count(customers.length)} customers. For another, ask Claude to place the order by its ID.</small>}
          </div>
          <div><label htmlFor={id + '-product'}>Product</label>
            <div className="picker"><select id={id + '-product'} value={productId} required disabled={blocked}
              onChange={e => edit(() => chooseProduct(e.target.value))}>
              {products.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select><Icon name="down"/></div>
            {product && <small>{money(toMinor(product.unitCents), currency)} per unit</small>}
            {moreProducts && <small>Showing the first {count(products.length)} products.</small>}
          </div>
          <div><label htmlFor={id + '-qty'}>Quantity</label>
            <div className={'stepper' + (quantityOk ? '' : ' invalid')}>
              <button type="button" aria-label="Decrease quantity" disabled={blocked || !quantityOk || amount <= 1}
                onClick={() => edit(() => setQty(String(amount - 1)))}><Icon name="minus"/></button>
              <input id={id + '-qty'} type="text" required inputMode="numeric" autoComplete="off"
                value={qty} disabled={blocked} aria-invalid={!quantityOk} aria-describedby={id + '-hint'}
                onChange={e => edit(() => setQty(e.target.value))}
                onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); void submit() } }}/>
              <button type="button" aria-label="Increase quantity" disabled={blocked || (quantityOk && amount >= maxQuantity)}
                onClick={() => edit(() => setQty(String(quantityOk ? amount + 1 : 1)))}><Icon name="plus"/></button>
            </div>
            <small id={id + '-hint'} className={quantityOk ? '' : 'error'} aria-live="polite">
              {quantityOk ? 'Up to ' + count(maxQuantity) : 'Enter 1–' + count(maxQuantity) + ' in whole units.'}
            </small>
          </div>
          <div className="wide"><label htmlFor={id + '-date'}>Order date</label>
            <input id={id + '-date'} className="dateInput" type="date" required value={orderedOn} disabled={blocked}
              aria-invalid={!dateOk} onChange={e => edit(() => setDate(e.target.value))}/>
            {!dateOk && <small className="error">Choose a date.</small>}
          </div>
        </div>
        {phase === 'error' && <p className="error" role="alert">{error}</p>}
        <div className="summary">
          <div><small>{done ? 'Order total (from the server)' : 'Estimated total'}</small>
            <output>{done && receipt ? money(toMinor(receipt.totalCents), currency) :
              !product || !quantityOk ? '—' : money(amount * toMinor(product.unitCents), currency)}</output>
          </div>
          {done && receipt ?
            <div className="complete" role="status" tabIndex={-1} ref={success}>
              <Icon name="check"/>
              <span>Order <code>{receipt.orderId.slice(0, 8)}</code> recorded for {customer?.name} on {formatDay(orderedOn, true)}</span>
              <button type="button" onClick={startAnother}>Start another order</button>
            </div> :
            <button type="button" onClick={() => void submit()} className="primary" disabled={blocked || !ready} aria-busy={pending}>
              {pending ? <><span className="spinner"/>Creating…</> : <>Create order<Icon name="arrow"/></>}
            </button>}
        </div>
      </div>}
  </Card>
}
