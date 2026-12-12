// A small receiver for trying Stockroom's event webhooks. Deploy it as its own Worker (not part of this step's
// server), subscribe with its https URL and the secret below, then save an order and watch it arrive.
//
//   events/subscribe { name: "order.created", delivery: { mode: "webhook", url: "https://<your-receiver>/", secret: "whsec_..." } }
//
// It does what every receiver must: check the signature over the RAW body, refuse a stale timestamp, answer the
// verification challenge, and ignore a message ID it has already seen. Keep the secret in a Worker secret.

interface Env { WEBHOOK_SECRET: string; SEEN: KVNamespace }

const fromBase64 = (value: string) => Uint8Array.from(atob(value), (char) => char.charCodeAt(0));

async function verified(request: Request, body: string, secret: string) {
  const id = request.headers.get("webhook-id");
  const timestamp = request.headers.get("webhook-timestamp");
  const signatures = request.headers.get("webhook-signature");
  if (!id || !timestamp || !signatures) return false;
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 5 * 60) return false; // more than five minutes old
  const key = await crypto.subtle.importKey("raw", fromBase64(secret.replace(/^whsec_/, "")), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  for (const entry of signatures.split(" ")) {
    const [version, value] = entry.split(",");
    if (version !== "v1" || !value) continue;
    if (await crypto.subtle.verify("HMAC", key, fromBase64(value), new TextEncoder().encode(`${id}.${timestamp}.${body}`))) return true;
  }
  return false;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const body = await request.text();
    if (request.method !== "POST" || !await verified(request, body, env.WEBHOOK_SECRET)) return new Response("Unauthorized", { status: 401 });
    const message = JSON.parse(body) as { type?: string; challenge?: string; eventId?: string; name?: string };
    // The handshake: prove this endpoint wants the events by echoing the nonce.
    if (message.type === "verification") return Response.json({ challenge: message.challenge });
    // Retries and repeats carry the same webhook-id, so one KV entry makes the second one harmless.
    const id = request.headers.get("webhook-id")!;
    if (await env.SEEN.get(id)) return new Response("Already received");
    await env.SEEN.put(id, "1", { expirationTtl: 7 * 24 * 60 * 60 });
    console.log("event received", message.name, message.eventId);
    return new Response("ok");
  },
} satisfies ExportedHandler<Env>;
