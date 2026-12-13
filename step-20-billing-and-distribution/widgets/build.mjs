// Builds each widget into one self-contained HTML file in widgets/dist: React, the MCP Apps client,
// the schemas and the styles are all inlined, because the sandbox the host puts a widget in
// allows no outside scripts or styles. The Worker imports these files as text and serves them
// as ui:// resources. Run it with `npm run build:widgets`.
import { build } from 'vite'
import { gzipSync } from 'node:zlib'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const root = import.meta.dirname
// Each widget has its own entry, so Vite leaves out the screens it does not show.
// [component, source file, the schema its result is checked with]
const targets = {
  plan: ["Plan", "plan", "billingOutput"],
  review: ["Dashboard", "dashboard", "dashboardSchema"],
  orders: ['OrdersTable', 'tables', 'listOrdersResult'],
  sales: ['SalesChart', 'metrics', 'salesSummaryResult'],
  'order-entry': ['OrderEntryForm', 'forms', 'orderFormData'],
  'task-status': ['TaskStatus', 'tasks', 'reportStatusResult'],
  // An offline page with sample data for looking at every screen in light and dark. Not served by the Worker.
  gallery: null,
}

// No outside access at all. The widget talks to its host with postMessage and to nothing else.
const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

await mkdir(join(root, 'dist'), { recursive: true })
const sizes = {}
for (const [name, target] of Object.entries(targets)) {
  const [view, source, contract] = target ?? []
  const entry = target ? `
    import { mount } from './host'
    import { ${view} } from './${source}'
    import { ${contract} } from './contracts'
    import './theme.css'
    import './${source}.css'
    mount('${name}', ${view}, ${contract})
  ` : "import './gallery'"
  const [result] = await build({
    root, configFile: false, publicDir: false, logLevel: 'error',
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    plugins: [{
      name: 'widget-entry',
      resolveId: id => id.endsWith('widget-entry.js') ? id : null,
      load: id => id.endsWith('widget-entry.js') ? entry : null,
    }],
    build: {
      target: 'es2022', write: false, minify: true, cssMinify: true,
      lib: { entry: join(root, 'src/widget-entry.js'), name: 'Stockroom', formats: ['iife'] },
    },
  })
  const chunks = result.output.filter(o => o.type === 'chunk')
  const css = result.output.filter(o => o.fileName.endsWith('.css'))
  if (chunks.length !== 1 || css.length !== 1 || result.output.length !== 2) throw Error('Unexpected build output for ' + name)
  const script = chunks[0].code.replace(/<\/script/gi, '<\/script')
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${csp}"><title>Stockroom · ${name}</title><style>${css[0].source}</style></head><body><main id="root"></main><script>${script}</script></body></html>`
  await writeFile(join(root, 'dist', name + '.html'), html)
  const bytes = Buffer.byteLength(html), gzip = gzipSync(html, { level: 9 }).length
  sizes[name] = { bytes, gzip }
  console.log(name.padEnd(12), String(bytes).padStart(8), 'bytes', String(gzip).padStart(7), 'gzip')
}
await writeFile(join(root, 'dist', 'sizes.json'), JSON.stringify(sizes, null, 2) + '\n')
