import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Dashboard } from './dashboard'
import { OrderEntryForm } from './forms'
import { Icon } from './ui'
import { OrdersTable } from './tables'
import { SalesChart } from './metrics'
import { TaskStatus } from './tasks'
import {
  allLoadedOrders, customerSales, demoApp, monthSales, orderForm, ordersResult, reportApproving, reportCancelled, reportConfirming,
  reportPublished, reportRunning,
} from './demo'
import './theme.css'
import './metrics.css'
import './tables.css'
import './forms.css'
import './tasks.css'
import './gallery.css'

const dashboardParts = [
  { type: 'kpi', props: { label: 'Orders', value: '380', delta: 8.6, sparkline: [8, 12, 10, 14, 12, 11, 16, 15, 16, 12, 15, 19, 16, 18, 22] } },
  { type: 'kpi', props: { label: 'Average order', value: '$350.00', delta: -2.1, sparkline: [240, 265, 275, 270, 320, 312, 290, 310, 340, 325, 312, 340, 348, 325, 350] } },
  { type: 'breakdown', props: { title: 'Sales by channel', segments: [{ label: 'Wholesale', value: 7344000 }, { label: 'Retail', value: 4256000 }, { label: 'Online', value: 1700000 }] } },
  { type: 'breakdown', props: { title: 'A breakdown with twelve segments', segments: Array.from({ length: 12 }, (_, i) => ({ label: 'Segment ' + (i + 1), value: 1000 - i * 60 })) } },
  { type: 'abstain', props: { title: 'Forecast unavailable', reason: 'There are 30 days of sales history. A forecast needs at least 90 days.' } },
  { type: 'kpi', props: { label: 'Broken panel', value: 3, delta: 'x' } },
]

function Gallery() {
  const [narrow, size] = useState(false)
  const [dark, theme] = useState(false)
  return <div className="gallery" data-theme={dark ? 'dark' : 'light'}>
    <div className={'column' + (narrow ? ' narrow' : '')}>
      <header className="brandbar">
        <h1>Stockroom</h1>
        <div className="tools">
          <div className="switch" role="group" aria-label="Widget width">
            <button aria-pressed={!narrow} title="Wide · 680px" onClick={() => size(false)}><Icon name="wide"/>680px<span className="sr"> wide</span></button>
            <button aria-pressed={narrow} title="Narrow · 360px" onClick={() => size(true)}><Icon name="phone"/>360px<span className="sr"> narrow</span></button>
          </div>
          <button className="theme" aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
            title={dark ? 'Light theme' : 'Dark theme'} onClick={() => theme(!dark)}>
            <Icon name={dark ? 'sun' : 'moon'} size={18}/>
          </button>
        </div>
      </header>
      <section className="stack" aria-labelledby="orders">
        <header className="sectionTitle"><h2 id="orders">Orders</h2></header>
        <OrdersTable {...ordersResult} app={demoApp}/>
        <OrdersTable {...allLoadedOrders} orders={allLoadedOrders.orders.slice(0, 3)} totalMatching={3} nextCursor={null}/>
      </section>
      <section className="stack" aria-labelledby="sales">
        <header className="sectionTitle"><h2 id="sales">Sales</h2></header>
        <SalesChart {...monthSales}/>
        <SalesChart {...customerSales}/>
        <SalesChart by="month" rows={[]} capped={false}/>
      </section>
      <section className="stack" aria-labelledby="form">
        <header className="sectionTitle"><h2 id="form">Order form</h2></header>
        <OrderEntryForm {...orderForm} initialQty={2} app={demoApp}/>
      </section>
      <section className="stack" aria-labelledby="tasks">
        <header className="sectionTitle"><h2 id="tasks">Sales report task (step 14)</h2></header>
        <TaskStatus {...reportRunning}/>
        <TaskStatus {...reportConfirming}/>
        <TaskStatus {...reportApproving}/>
        <TaskStatus {...reportPublished}/>
        <TaskStatus {...reportCancelled}/>
      </section>
      <section className="stack" aria-labelledby="dash">
        <header className="sectionTitle"><h2 id="dash">Dashboard parts (step 19)</h2></header>
        <Dashboard parts={dashboardParts}/>
      </section>
      <footer className="foot">Sample data · USD · Orders are simulated: 7 units gets no receipt, 13 or more is declined</footer>
    </div>
  </div>
}
createRoot(document.getElementById('root')!).render(<Gallery/>)
