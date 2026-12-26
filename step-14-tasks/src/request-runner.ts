/**
 * Answers a request inside a Durable Object instead of in the Worker itself.
 *
 * Cloudflare's free plan gives a Worker 10 ms of CPU for each request. Checking a token, building the tools and hashing
 * a password take 20 to 130 ms here (measured in Workers Logs), so a busy server started to refuse people with error
 * 1102. A Durable Object gets 30 seconds of CPU on the same free plan, so the Worker only passes the request on.
 *
 * The object stores nothing, so any of them can answer any request and the server stays stateless. There are a few of
 * them, picked at random, so that one slow request does not hold up the rest. On the paid plan this file can go:
 * export `app` from index.ts directly.
 */
const runners = 8;

interface Runner extends Rpc.DurableObjectBranded { answer(request: Request): Promise<Response> }

export function inRunner(namespace: DurableObjectNamespace<Runner>, request: Request): Promise<Response> {
  const name = `runner-${crypto.getRandomValues(new Uint8Array(1))[0]! % runners}`;
  return namespace.getByName(name).answer(request);
}
