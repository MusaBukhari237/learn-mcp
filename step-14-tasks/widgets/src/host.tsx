import { App, applyHostStyleVariables, type McpUiHostContext } from '@modelcontextprotocol/ext-apps'
import type { Transport } from '@modelcontextprotocol/client'
import { createRoot } from 'react-dom/client'
import type { ComponentType } from 'react'
import { setLocale } from './format'
import { EmptyState } from './ui'

type Contract<P> = { safeParse(input: unknown): { success: true; data: P } | { success: false } }

export type MountOptions = {
  /** Where to draw. The built widgets use #root. */
  container?: HTMLElement
  /** The host connection. The built widgets use the page that framed them; tests pass their own. */
  transport?: Transport
  /** True when the widget is open outside a host. Defaults to "has no parent window". */
  standalone?: boolean
}

/**
 * Starts a widget: waits for the host, checks each tool result with the widget's schema, draws it,
 * and follows the host's theme and locale. A result that does not match the schema is shown as a
 * problem and nothing else, so the screen never draws data it cannot vouch for.
 */
export function mount<P extends object>(
  name: string, Component: ComponentType<P & { app: App }>, schema: Contract<P>, options: MountOptions = {},
) {
  const app = new App({ name: 'Stockroom · ' + name, version: '1.0.0' }, {}, { autoResize: true })
  const root = createRoot(options.container ?? document.getElementById('root')!)
  let revision = 0
  let previousKeys: string[] = []
  function apply(ctx: Partial<McpUiHostContext>) {
    const html = document.documentElement
    if (ctx.theme) html.dataset.theme = ctx.theme
    if (ctx.locale) setLocale(ctx.locale)
    if (ctx.styles?.variables) {
      previousKeys.forEach(key => html.style.removeProperty(key))
      applyHostStyleVariables(ctx.styles.variables)
      previousKeys = Object.keys(ctx.styles.variables)
    }
  }
  const message = (title: string, detail: string) => root.render(<EmptyState title={title} detail={detail}/>)
  if (options.standalone ?? window.parent === window) {
    message('Open this widget in an MCP host', 'For an offline preview of the widgets, build and open gallery.html.')
    return { app, root }
  }
  message('Waiting for data', 'The result will appear here.')
  app.onhostcontextchanged = apply
  app.ontoolresult = result => {
    const parsed = schema.safeParse(result.structuredContent)
    if (result.isError || !parsed.success) {
      message('Result unavailable', 'Ask for a fresh result or check the tool response format.')
      return
    }
    root.render(<Component key={++revision} {...parsed.data} app={app}/>)
  }
  app.ontoolcancelled = () => message('Request cancelled', 'Ask again to reload this view.')
  app.connect(options.transport).then(() => apply(app.getHostContext() ?? {}))
    .catch(() => message('Could not connect', 'Reopen the widget in your chat.'))
  return { app, root }
}
