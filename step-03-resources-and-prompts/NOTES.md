# Step 03: Resources and Prompts — notes

Live server: https://learn-mcp-step-03.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

**Remote check · 13 December 2026** — Created, fetched and listed a synthetic note, discovered summarize_notes and read the matching note:// resource. Tested over Streamable HTTP. Claude and ChatGPT screenshots are pending. This is a public, shared teaching namespace. Use synthetic data only.

## What I built

I kept the four notes tools and added each note as a `note://{id}`
resource. The host can browse and attach a note. The model can still
fetch the same note through `get_note`. The user can select
`summarize_notes` with an optional tag.

## Choices I made (and why)

Tool calls fit the four model-directed operations, including changes.
Resources fit a person's choice to attach one note as read-only
context. I kept the prompt small. It tells the model how to retrieve the
notes and asks for a summary. It does no work until someone uses it.

Resource listing uses the same paginated store as the tools. The SDK's
combined template list callback omits cursors, so I added the paginated
`resources/list` handler explicitly. A read resolves the note by ID.

After a successful create or delete I call the handler's resource
notifier. Open subscriptions on the same handler get an invalidation.
A client on another Worker isolate can relist the resources. That is
enough for this shared training server.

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

In the Inspector, create a note, list resources, open its `note://`
URI and fetch `summarize_notes`. In two Git Bash terminals with the
Worker running, first subscribe and wait for the acknowledgement:

```sh
curl -NsS http://localhost:8787/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: subscriptions/listen' \
  -d '{"jsonrpc":"2.0","id":1,"method":"subscriptions/listen","params":{"notifications":{"resourcesListChanged":true},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

Then create a note. The first terminal should show
`notifications/resources/list_changed`.

```sh
curl -sS http://localhost:8787/mcp \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -H 'MCP-Protocol-Version: 2026-07-28' -H 'Mcp-Method: tools/call' -H 'Mcp-Name: create_note' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"create_note","arguments":{"title":"Friday follow-up","text":"Send a quote."},"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientInfo":{"name":"curl","version":"1"},"io.modelcontextprotocol/clientCapabilities":{}}}}'
```

## Deploy

This step needs the Worker `learn-mcp-step-03` and its own KV namespace.

```sh
npx cf auth login
npx cf kv namespaces create learn-mcp-step-03-notes
```

Set `STOCKROOM_STEP_03_KV_ID` to the namespace ID in your deployment environment, then run `npx cf deploy`. Append `/mcp` to the printed URL.
Select **No sign in** in the clients.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Fork sync, step code and push | The source and lockfile are in this folder. Sync and push are pending. |
| Secrets | No secret bindings. The KV ID is a placeholder. |
| Resources and prompt | `src/note-primitives.ts` and `test/primitives.test.ts`. |
| Notification | Worker test and local HTTP stream verified on create and delete. |
| Live URL and client checks | Deployed. Connect both clients. Check resource and prompt controls. |
| Screenshots | Capture `claude.png` and `chatgpt.png`. Use the fallbacks below where needed. |
| Notes and reflection | Live URL above and reflection pending. |
| Tag and form submission | Create `step-03-done` and update the form after verification. |

## Tests

`npm ci` and typecheck passed. Vitest passed 10 of 10 tests.
A local HTTP smoke test exercised the four tools, resource list and read,
and prompt retrieval. On a separate open HTTP stream I saw one
list-change event after creation and another after deletion.

## Tenant isolation

This step keeps a shared training namespace and uses sample data.
A notification reveals that the list changed. The signed-in Worker
will need a private scope before it can send that signal safely.

## Client support

In Claude, open **Customize → Connectors → Add → Custom connector** and
enter the Worker URL ending in `/mcp`. Enable the connector in a chat.
The same account connector is available in Claude Desktop.
[Claude connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

In ChatGPT on the web, open **Plugins → + → Add custom MCP server**.
Enter the same endpoint, select the authentication method for this step,
review the prompt, and create the plugin. Use `@` in chat to select it.
[ChatGPT custom MCP server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server)

If Claude or Claude Desktop offers connector attachments, select a note
resource from the chat's attachment menu. Use the prompt picker if it
exposes MCP prompts. Apply the same check in ChatGPT. I have verified the
protocol locally. Live client controls still need verification. Use the
Inspector Resources and Prompts tabs to check both primitives when a host
offers only tools. A chat can also use `list_notes` and `get_note`.

A prompt depends on the user finding a picker. A skill can be discovered
and loaded by the model when the task matches it in clients that support
Skills over MCP. I would keep the resource and tool interfaces here and
use a skill for a longer, reusable analysis procedure.

## Build findings

- **Finding:** Resources can reuse a tool's storage while giving a person control over which data to attach.
- **Problem and fix:** The listen body needs a notifications filter. I checked the SDK router, tested the stream in a single test I/O context, then verified both events over actual HTTP.
- **Open question:** I want to trace how an OAuth connection picks its company and how the next call sees a role change.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
