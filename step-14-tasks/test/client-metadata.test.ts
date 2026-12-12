import { afterEach, expect, it, vi } from "vitest";
import { fetchClientMetadataResource } from "../src/client-metadata";

const validUrl = "https://chatgpt.com/oauth/client.json";

afterEach(() => vi.restoreAllMocks());

it.each([301, 302, 303, 307, 308])("refuses client metadata redirect %s", async (status) => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, {
    status, headers: { location: "https://example.com/metadata" },
  }));
  await expect(fetchClientMetadataResource(validUrl)).rejects.toThrow("redirects are disabled");
  expect(fetch).toHaveBeenCalledWith(validUrl, { redirect: "manual" });
});

it("passes through 304 for the plugin's conditional revalidation", async () => {
  const headers = { "If-None-Match": '"metadata-version"' };
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 304 }));
  const response = await fetchClientMetadataResource(validUrl, { headers });
  expect(response.status).toBe(304);
  expect(fetch).toHaveBeenCalledWith(validUrl, { headers, redirect: "manual" });
});

it("limits outbound requests to the connector metadata and key endpoints", async () => {
  const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}"));
  await expect(fetchClientMetadataResource("http://127.0.0.1/admin")).rejects.toThrow("outside");
  await expect(fetchClientMetadataResource("https://chatgpt.com/account")).rejects.toThrow("outside");
  expect(fetch).not.toHaveBeenCalled();
  await expect(fetchClientMetadataResource("https://chatgpt.com/oauth/jwks.json")).resolves.toBeInstanceOf(Response);
});
