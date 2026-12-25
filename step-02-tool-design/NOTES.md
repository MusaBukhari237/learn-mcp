# Step 02: Designing Good Tools — notes

Live server: https://learn-mcp-step-02.stockroom-mb237.workers.dev/mcp  
Route: FDE Hackathon  
Hours: in class ___ · at home ___ · total ___

**Remote check · 13 December 2026** — Created a synthetic note with the demo tag, read it back by ID and found the same ID in list_notes. Tested over Streamable HTTP. Claude and ChatGPT screenshots are pending. This is a public, shared teaching namespace. Use synthetic data only.

## What I built

I replaced the two demo tools with `list_notes`, `get_note`,
`create_note` and `delete_note`. Each note contains a short title,
plain text, up to eight tags and a server-generated ID and timestamp.

## Choices I made (and why)

I gave each operation a verb and the noun “note.” Listing returns
summaries and a continuation cursor. Getting a note returns its full
text. Creation and deletion have separate descriptions and side-effect
hints. Claude and ChatGPT can use those hints to display approvals.
The host controls whether and when it asks.

I kept note storage behind one small KV store. A new request can land
on a different isolate, so it reads the same namespace through the
binding. A list scans one page of keys and fetches their bodies in one
batch. With a tag filter, a page can contain no matches and still have
a cursor. If a note disappears between list and read, the list skips it.

The deliberately poor `do_it` in `examples/poor-tool-design.ts`
accepts an untyped data field and has no description. It leaves the model
to guess the intended action, acceptable fields and likely result. The
live tools name the action, constrain its inputs and tell the model how
to find an ID. I use an explicit missing-note result that suggests
listing the visible notes before choosing a new ID.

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

In the Inspector, create a note, copy its ID, list by tag, read it and
delete it. Run the read again to see the recovery message.

## Deploy

This step needs the Worker `learn-mcp-step-02` and its own KV namespace.

```sh
npx cf auth login
npx cf kv namespaces create learn-mcp-step-02-notes
```

Set `STOCKROOM_STEP_02_KV_ID` to the namespace ID in your deployment environment, then run `npx cf deploy`. Add `/mcp` to the Worker
URL. Choose **No sign in** and use sample notes.

## Submission checklist evidence

| Item | Evidence |
| --- | --- |
| Fork sync, step code and push | `src/` and `test/` are self-contained. Sync and push are pending. |
| Secrets | `cloudflare.config.ts` uses a placeholder KV ID. No credentials are needed. |
| Notes tools, schemas and annotations | `src/notes-tools.ts`, `src/note-schemas.ts` and `test/index.test.ts`. |
| Workers KV persistence | `src/notes-store.ts` and the test that writes and reads across MCP requests. |
| Bad vs. good tool | `examples/poor-tool-design.ts` and the comparison above. |
| Deployment and working clients | Deployed. Test in both clients. |
| Screenshots | Capture `claude.png` and `chatgpt.png` showing a tool choice. |
| Live URL and reflection | Live URL above and reflection pending. |
| Tag and submission | Create `step-02-done` and update the form after verification. |

## Tests

`npm ci` and typecheck passed. Vitest passed 6 of 6 Workers-runtime
tests. My local HTTP smoke test listed all four tools. It created, listed,
read and deleted a note, then checked the missing-note response.

## Tenant isolation

All callers in this step use a shared training namespace. I used sample
data here. Sign-in and per-user isolation are introduced later.

## Client support

In Claude, open **Customize → Connectors → Add → Custom connector** and
enter the Worker URL ending in `/mcp`. Enable the connector in a chat.
The same account connector is available in Claude Desktop.
[Claude connector instructions](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp)

In ChatGPT on the web, open **Plugins → + → Add custom MCP server**.
Enter the same endpoint, select the authentication method for this step,
review the prompt, and create the plugin. Use `@` in chat to select it.
[ChatGPT custom MCP server instructions](https://developers.openai.com/api/docs/guides/custom-mcp-server)

I use these five prompts in each client, in order:

1. “Make a note for Karachi Foods: Ali asked for the price list by Friday. Tag it follow-up.”
2. “Which of my notes are tagged follow-up?”
3. “What did I write in the Karachi Foods note?”
4. “Show me the next page of notes if there is one.”
5. “Delete the Karachi Foods note I just created.”

If a client overlooks a tool, I check the displayed names and
descriptions first. “Save a new account note” and “List account note
titles” give a client both a verb and a search term.

## Build findings

- **Finding:** A useful list response includes IDs that a later tool can act on.
- **Problem and fix:** Bounded scans can produce an empty filtered page with more results after it. I kept the cursor and tested pagination with a one-note page.
- **Open question:** I want to compare letting a model fetch a note with letting a person attach it as context.

## Reflection

- What I learned:
- What was hard, and how I got past it:
- What I will learn next on my own:
