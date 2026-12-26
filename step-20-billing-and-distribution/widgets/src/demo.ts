import type { CreateOrderResult, ListOrdersResult, OrderFormData, ReportStatusResult, SalesSummaryResult } from './contracts'

// Sample results for the offline gallery and the tests. They have the exact shape the server
// returns, a month of a small coffee distributor, and no real company's data.

const customers = [
  { id: 'juniper-market', name: 'Juniper Market' }, { id: 'northstar-grocers', name: 'Northstar Grocers' },
  { id: 'linden-co', name: 'Linden & Co.' }, { id: 'portside-pantry', name: 'Portside Pantry' },
]
const totals = [128000, 84550, 234000, 39600, 152075, 46000, 224500, 22850, 64200, 39000, 145000, 32000]

export const orderRows: ListOrdersResult['orders'] = totals.map((total, i) => ({
  orderId: 'SO-' + String(1086 - i).padStart(4, '0'),
  orderedOn: '2026-09-' + String(30 - Math.floor(i / 2)).padStart(2, '0'),
  customerId: customers[i % customers.length].id,
  customerName: customers[i % customers.length].name,
  totalCents: String(total),
}))

/** Twelve loaded of thirty-seven matching: the header must say so. */
export const ordersResult: ListOrdersResult = {
  orders: orderRows, nextCursor: '2026-09-25~SO-1075', totalMatching: 37, currency: 'USD', filters: { from: '2026-09-01', through: '2026-09-30' },
}
export const allLoadedOrders: ListOrdersResult = { ...ordersResult, nextCursor: null, totalMatching: orderRows.length }

const months = ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09']
const monthly = [96000, 104000, 158000, 91000, 0, 112000, 118000, 125000, 119000, 130000, 126000, 133000]
export const monthSales: SalesSummaryResult = {
  by: 'month', currencyUnit: 'cents', currency: 'USD', capped: false,
  rows: months.map((label, i) => ({ label, value: String(monthly[i] * 100) })).filter(row => row.value !== '0'),
}
export const customerSales: SalesSummaryResult = {
  by: 'customer', currencyUnit: 'cents', currency: 'USD', capped: true,
  rows: [
    { label: 'juniper-market: Juniper Market', value: '2752000' }, { label: 'northstar-grocers: Northstar Grocers', value: '2184000' },
    { label: 'linden-co: Linden & Co.', value: '1524000' }, { label: 'portside-pantry: Portside Pantry', value: '1257000' },
  ],
}

export const orderForm: OrderFormData = {
  today: '2026-09-30', currency: 'USD', moreCustomers: false, moreProducts: false,
  customers,
  products: [
    { id: 'CF-014', name: 'House blend · 1 kg', unitCents: '2450' },
    { id: 'TE-203', name: 'Jasmine green tea · 250 g', unitCents: '1200' },
    { id: 'SY-017', name: 'Vanilla syrup · 750 ml', unitCents: '880' },
    { id: 'CH-118', name: 'Dark cocoa · 500 g', unitCents: '1025' },
  ],
}

/**
 * A stand-in for the host, so the gallery and the tests can press the real buttons. Ordering 13 or
 * more units is declined, an order for 7 gets no receipt, and anything else succeeds with a receipt.
 */
export const demoApp = {
  async callServerTool({ name, arguments: args }: { name: string; arguments?: Record<string, unknown> }) {
    await new Promise(resolve => setTimeout(resolve, 300))
    if (name === 'get_report_status') return { content: [{ type: 'text' as const, text: 'Published' }], structuredContent: reportPublished }
    if (name === 'list_orders') {
      return { content: [{ type: 'text' as const, text: 'More orders' }], structuredContent: { ...allLoadedOrders, orders: orderRows.slice(0, 2).map(row => ({ ...row, orderId: row.orderId + 'B' })), totalMatching: 37 } }
    }
    const items = args?.items as { quantity: number; productId: string }[] | undefined
    const quantity = items?.[0]?.quantity ?? 0
    if (quantity >= 13) return { isError: true, content: [{ type: 'text' as const, text: 'A customer or product is unavailable. Check the IDs and try again.' }] }
    if (quantity === 7) return { content: [{ type: 'text' as const, text: 'Recorded' }] }
    const receipt: CreateOrderResult = { orderId: crypto.randomUUID(), lines: 1, totalCents: String(quantity * 2450) }
    return { content: [{ type: 'text' as const, text: 'Recorded order ' + receipt.orderId }], structuredContent: receipt }
  },
}

// ---- sales report samples (step 14): one for each screen the task widget can show ----------------------------

const runId = '3f6c1b2e-5a47-4d8e-9b0c-7a1e2d3c4b5a'
const reportBase = { runId, from: '2025-01', to: '2026-06', currency: 'USD', error: null, approvalRecorded: false, summary: null } as const
export const reportRunning: ReportStatusResult = { ...reportBase, phase: 'reading_orders' }
export const reportConfirming: ReportStatusResult = { ...reportBase, phase: 'awaiting_confirmation' }
export const reportApproving: ReportStatusResult = { ...reportBase, phase: 'awaiting_approval' }
export const reportCancelled: ReportStatusResult = { ...reportBase, phase: 'cancelled', error: 'The task was cancelled by request.' }
export const reportPublished: ReportStatusResult = {
  ...reportBase, from: '2025-10', to: '2026-02', phase: 'published', approvalRecorded: true,
  summary: {
    orderCount: 1240, totalMinor: '48250000',
    monthly: ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02'].map((key, i) => ({ key, totalMinor: String(7650000 + i * 1000000) })),
    topProducts: [{ key: 'CF-014', totalMinor: '15500000' }, { key: 'TE-203', totalMinor: '9100000' }],
    topCustomers: [{ key: 'juniper-market', totalMinor: '12000000' }, { key: 'northstar-grocers', totalMinor: '8800000' }],
  },
}
