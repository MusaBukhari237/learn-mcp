# Step 01: Hello World — notes

Live server: https://learn-mcp-step-01.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

**Remote check · 13 December 2026** — tools/list returned greet and get_time. The greeting for Lahore was “Hello, Lahore! Welcome to Stockroom.” Tested over Streamable HTTP. Claude and ChatGPT screenshots are pending.

## What I built

I built a Cloudflare Worker that serves MCP over Streamable HTTP at `/mcp`.
`greet` returns a greeting for a name. `get_time` returns a UTC instant
and the formatted time in the requested IANA zone. Both return structured
data and a short text response.

## Choices I made (and why)

I keep the handler at module scope and create an MCP server inside its
factory for each request. A shared server would share registrations and
transport attachment between overlapping calls. Separate instances let
each request dispatch and finish independently.

I used the files from a scratch `cf init` scaffold as the basis for this
folder, with explicit Vite and Vitest packages. `cloudflare.config.ts`
sets the Worker name, entry point and UTC compatibility date.
`vite.config.ts` enables the Cloudflare build integration.
`vitest.config.ts` starts the Workers test runtime. TypeScript checks
the source, test and generated environment types without emitting code.

I pinned `cf` 1.0.0 and TypeScript 7.0.2. Agents 0.36.0 requires the MCP
SDK v2 server at exactly 2.4.0. The handler uses the current protocol and
keeps the SDK's stateless compatibility for older tool clients.

## How to run it

I used Node 24.22.1. Run these commands from this step's folder.

```sh
npm ci
npm run typecheck
npm test
npm run dev
```

Open the [MCP Inspector](https://modelcontextprotocol.io/docs/2026-07-28/tools/inspector)
with `npx @modelcontextprotocol/inspector@2.19.0`. Choose Streamable HTTP and enter
`http://localhost:8787/mcp`, or use the port printed by `npm run dev`.

List the tools, greet Musa and get the time in `Asia/Karachi`.

## Deploy

This step needs one Worker named `learn-mcp-step-01`. It has no storage
bindings or secrets.

```sh
npx cf auth login
npx cf deploy
```

Add `/mcp` to the workers.dev URL printed by deploy. Use **No sign in**
in both clients. Try “Greet Musa using my Stockroom connector.”

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Fork sync | Confirm upstream sync before submission. |
| Step code and push | `src/`, `test/` and the configs in this step. Push is pending. |
| Secrets | No secret bindings or credentials are needed. |
| Deployment and endpoint | Local and remote MCP checks passed. |
| Claude and ChatGPT | Connect and call the tools in both hosts. |
| Client screenshots | Capture `claude.png` and `chatgpt.png` after the greeting call. |
| Live URL and reflection | Live URL above and reflection pending. |
| Tag and submission | Create `step-01-done` and update the submission form after verification. |

## Tests

`npm ci`, the generated Worker types and TypeScript typecheck passed.
Vitest passed 5 of 5 tests, including 20 concurrent greetings with
distinct input, request IDs and output. A separate HTTP smoke test on
`npm run dev` listed both tools and called each one.

## Tenant isolation

This step has no accounts and stores no data. Each call reads only its
own input and, for `get_time`, the current clock.

## Client support

In Claude, open **Customize → Connectors → Add → Custom connector** and
enter the Worker URL ending in `/mcp`. Enable the connector in a chat.
The same account connector is available in Claude Desktop.
[Claude connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

In ChatGPT on the web, open **Plugins → + → Add custom MCP server**.
Enter the same endpoint, select the authentication method for this step,
review the prompt, and create the plugin. Use `@` in chat to select it.
[ChatGPT custom MCP server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server)

## Build findings

- **Finding:** The handler can live for the life of the Worker while every MCP server belongs to one request.
- **Problem and fix:** The typed Worker import needed the TypeScript extension option, and the first Workers test needed time to load the runtime. I fixed both and reran the suite.
- **Open question:** I want to see which field descriptions help clients tell similar account-note tools apart.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
