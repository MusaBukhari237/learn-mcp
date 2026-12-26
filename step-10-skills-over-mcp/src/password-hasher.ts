import { DurableObject } from "cloudflare:workers";
import { hashPassword, verifyPassword } from "better-auth/crypto";

/**
 * Hashing a password is slow on purpose: it is what makes a stolen hash expensive to guess. On Cloudflare's free plan
 * a Worker gets 10 ms of CPU for each request, which is less than one hash needs, so sign-in failed at random with
 * error 1102. A Durable Object gets 30 seconds, so only this one calculation runs in one. The hash itself is
 * Better Auth's own, unchanged. The object stores nothing and never logs what it is given.
 */
export class PasswordHasher extends DurableObject {
  hash(password: string) { return hashPassword(password); }
  verify(hash: string, password: string) { return verifyPassword({ hash, password }); }
}

/** Better Auth's two password functions, run in one of a few objects so that sign-ins do not queue behind each other. */
export function passwordsIn(hashers: DurableObjectNamespace<PasswordHasher>) {
  const hasher = () => hashers.getByName(`hasher-${crypto.getRandomValues(new Uint8Array(1))[0]! % 8}`);
  return {
    hash: (password: string) => hasher().hash(password),
    verify: ({ hash, password }: { hash: string; password: string }) => hasher().verify(hash, password),
  };
}
