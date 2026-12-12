import { z } from 'zod'
import {
  confirmAboveMonths, createOrderInput, createOrderResult, currencyCode, listOrdersInput, listOrdersResult, minorAmount, monthCount,
  orderFormData, reportFinished, reportStatusResult, reportSteps, salesSummaryResult, widgetTools,
} from '../../src/contracts'

// The widgets and the server validate with the same schemas: these three come straight from the
// server's contracts, so a tool's output and a widget's input are one definition.
export {
  confirmAboveMonths, createOrderInput, createOrderResult, listOrdersInput, listOrdersResult, monthCount, orderFormData, reportFinished,
  reportStatusResult, reportSteps, salesSummaryResult, widgetTools,
}
export type {
  CreateOrderInput, CreateOrderResult, ListOrdersResult, OrderFormData, OrderRow, ReportStatusResult, SalesSummaryResult,
} from '../../src/contracts'

// ---- Schemas for the dashboard screens that step 19 serves. They are data
// only: tool names, URLs and markup are never props that arrive in a result.
const text = z.string().min(1).max(200)
const amount = z.int().min(0).max(1e12)

export const kpiSchema = z.object({
  label: text, value: text, delta: z.number(), sparkline: z.array(z.number()).max(366),
  comparison: text.optional(), inverse: z.boolean().optional(),
})
export const accountsSchema = z.object({
  accounts: z.array(z.object({ name: text, orders: amount, salesCents: amount })).max(100), currency: currencyCode.optional(),
})
export const breakdownSchema = z.object({
  title: text, segments: z.array(z.object({ label: text, value: amount })).max(12),
  currency: currencyCode.optional(), units: z.boolean().optional(),
})
export const noticeSchema = z.object({ title: text, reason: text })
const salesPoint = z.object({ date: z.string().min(7).max(10), cents: z.int().min(-1e12).max(1e12) })
export const trendSchema = z.object({
  points: z.array(salesPoint).max(366), previous: z.array(salesPoint).max(366).optional(), currency: currencyCode.optional(),
  title: text.optional(), period: text.optional(), mode: z.enum(['line', 'bar']).optional(),
})

export const partSchemas = {
  kpi: kpiSchema, trend: trendSchema, accounts: accountsSchema, breakdown: breakdownSchema,
  abstain: noticeSchema,
} as const
export type PartType = keyof typeof partSchemas
export type Part = { [T in PartType]: { type: T; props: z.infer<typeof partSchemas[T]> } }[PartType]
export const maxParts = 12

/**
 * Checks a dashboard one panel at a time, so one bad panel is left out and reported instead of
 * blanking the whole screen. The caller shows how many were left out.
 */
export function parseParts(input: unknown): { parts: Part[]; omitted: number } {
  const list = Array.isArray(input) ? input.slice(0, maxParts) : []
  const parts: Part[] = []
  for (const item of list) {
    const shape = z.object({ type: z.string(), props: z.unknown() }).safeParse(item)
    if (!shape.success || !(shape.data.type in partSchemas)) continue
    const type = shape.data.type as PartType
    const props = partSchemas[type].safeParse(shape.data.props)
    if (props.success) parts.push({ type, props: props.data } as Part)
  }
  const sent = Array.isArray(input) ? input.length : 0
  return { parts, omitted: sent - parts.length }
}

export const dashboardSchema = z.object({ parts: z.array(z.unknown()).max(50) })

/** Every amount in a result is converted once, here, from the wire string to a whole number of minor units. */
export function toMinor(value: string | number): number {
  const parsed = typeof value === 'number' ? value : Number(minorAmount.parse(value))
  return parsed
}
