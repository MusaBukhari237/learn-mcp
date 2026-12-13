import { afterEach, expect, it, vi } from "vitest";
import { fetchClientMetadataResource, maxMetadataBytes } from "../src/client-metadata";

const validUrl = "https://chatgpt.com/oauth/client.json";
const manual = expect.objectContaining({ redirect: "manual" });

afterEach(() => vi.restoreAllMocks());

it.each([301, 302, 303, 307, 308])("refuses client metadata redirect %s", async (status) => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {
    status, headers: { location: "https://example.com/metadata" },
  }));
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("redirects are disabled");
  expect(fetch).toHaveBeenCalledWith(validUrl, manual);
});

it("passes through 304 for the plugin's conditional revalidation", async () => {
  const headers = { "If-None-Match": '"metadata-version"' };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
  const response = await fetchClientMetadataResource(validUrl, { headers });
  expect(response.status).toBe(304);
  expect(fetch).toHaveBeenCalledWith(validUrl, expect.objectContaining({ headers, redirect: "manual" }));
});

it("limits outbound requests to the connector metadata and key endpoints", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  await expect(fetchClientMetadataResource("http://127.0.0.1/admin")).rejects.toThrow("outside");
  await expect(fetchClientMetadataResource("https://chatgpt.com/account")).rejects.toThrow("outside");
  expect(fetch).not.toHaveBeenCalled();
  await expect(fetchClientMetadataResource("https://chatgpt.com/oauth/jwks.json")).resolves.toBeInstanceOf(Response);
});

it("never calls a plain-http, private, link-local or look-alike address, whatever the path", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  for (const url of [
    "http://chatgpt.com/oauth/client.json",
    "https://169.254.169.254/oauth/client.json",
    "https://10.0.0.5/oauth/client.json",
    "https://localhost/oauth/client.json",
    "https://chatgpt.com.evil.example/oauth/client.json",
    "https://user:pass@chatgpt.com/oauth/client.json",
    "https://chatgpt.com:8443/oauth/client.json",
    "https://chatgpt.com/oauth/client.json?next=http://169.254.169.254/",
    "https://claude.ai/oauth/mcp-oauth-client-metadata#frag",
  ]) {
    await expect(fetchClientMetadataResource(url), url).rejects.toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it("gives every outbound request a time limit", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  await fetchClientMetadataResource(validUrl);
  const init = fetch.mock.calls[0]![1] as RequestInit;
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(init.signal?.aborted).toBe(false);
});

it("refuses a document that says it is larger than the limit, without reading it", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { headers: { "content-length": String(maxMetadataBytes + 1) } }));
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("larger than the limit");
});

it("stops reading a document that grows past the limit, whatever it declared", async () => {
  const chunk = new Uint8Array(16 * 1024).fill(32);
  let sent = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent++ > 100) { controller.close(); return; }
      controller.enqueue(chunk);
    },
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(endless));
  const response = await fetchClientMetadataResource(validUrl);
  await expect(response.text()).rejects.toThrow("larger than the limit");
  expect(sent).toBeLessThan(10); // it stopped long before the stream ended
});

it("passes a normal document through unchanged", async () => {
  vi.spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ client_id: validUrl }, { headers: { "cache-control": "max-age=60" } }));
  const response = await fetchClientMetadataResource(validUrl);
  expect(await response.json()).toEqual({ client_id: validUrl });
  expect(response.headers.get("cache-control")).toBe("max-age=60");
});
