import { afterEach, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/client-metadata";

const validUrl = "https://chatgpt.com/oauth/client.json";

afterEach(() => vi.restoreAllMocks());

it.each([301, 302, 303, 307, 308])("refuses client metadata redirect %s", async (status) => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {
    status, headers: { location: "https://example.com/metadata" },
  }));
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("redirects are disabled");
  expect(fetch).toHaveBeenCalledWith(validUrl, { redirect: "manual", signal: expect.any(AbortSignal) });
});

it("passes through 304 for the plugin's conditional revalidation", async () => {
  const headers = { "If-None-Match": '"metadata-version"' };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
  const response = await fetchClientMetadataResource(validUrl, { headers });
  expect(response.status).toBe(304);
  expect(fetch).toHaveBeenCalledWith(validUrl, { headers, redirect: "manual", signal: expect.any(AbortSignal) });
});

it("limits outbound requests to the connector metadata and key endpoints", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  await expect(fetchClientMetadataResource("http://127.0.0.1/admin")).rejects.toThrow("outside");
  await expect(fetchClientMetadataResource("https://chatgpt.com/account")).rejects.toThrow("outside");
  expect(fetch).not.toHaveBeenCalled();
  await expect(fetchClientMetadataResource("https://chatgpt.com/oauth/jwks.json")).resolves.toBeInstanceOf(Response);
});

it.each([
  "http://chatgpt.com/oauth/client.json",
  "https://127.0.0.1/oauth/client.json",
  "https://10.0.0.1/oauth/client.json",
  "https://169.254.169.254/oauth/client.json",
  "https://[::1]/oauth/client.json",
  "https://[fe80::1]/oauth/client.json",
  "https://chatgpt.com.unapproved.example/oauth/client.json",
])("refuses non-public or unapproved metadata URL %s", async (url) => {
  const fetch = vi.spyOn(globalThis, "fetch");
  await expect(fetchClientMetadataResource(url)).rejects.toThrow("outside");
  expect(fetch).not.toHaveBeenCalled();
});

it("caps metadata size even without a Content-Length header", async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(64 * 1024 + 1));
      controller.close();
    },
  });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream));
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("too large");
});

it("applies a timeout through the outbound fetch signal", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new Error("Fetch deadline")));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
    init?.signal?.throwIfAborted();
    return new Response("{}");
  });
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("Fetch deadline");
  expect(timeout).toHaveBeenCalledWith(5_000);
});

it("stops reading a stalled metadata body when the deadline expires", async () => {
  const deadline = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  const cancel = vi.fn();
  let reading!: () => void;
  const readStarted = new Promise<void>((resolve) => { reading = resolve; });
  const stream = new ReadableStream({ pull() { reading(); }, cancel }, { highWaterMark: 0 });
  vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(stream));
  const result = expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("Body deadline");
  await readStarted;
  deadline.abort(new Error("Body deadline"));
  await result;
  expect(cancel).toHaveBeenCalled();
});
