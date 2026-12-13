import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { authBasePath, type Auth } from "./auth";
import { readCompany, rememberCompany, selectionInput } from "./company-selection";
import { findOpenInvitation, refusal } from "./invitations";
import { getPrincipal } from "./tenant";

const browserScript = `
const form = document.querySelector("form");
const status = document.querySelector("[role=status]");

async function post(path, body, showMessage = false) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((showMessage && data.message) || "The request could not be completed. Check your details and try again.");
  return data;
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const fields = Object.fromEntries(new FormData(form));
  const oauth_query = fields.oauth_query;
  const buttons = [...form.querySelectorAll("button")];
  if (form.dataset.page === "accept-invitation") {
    buttons.forEach((button) => { button.disabled = true; });
    try {
      const joined = await post("/accept-invitation", { invitationId: fields.invitationId }, true);
      status.textContent = "You joined " + joined.company + ". Disconnect and reconnect Stockroom in Claude or ChatGPT, then choose this company.";
    } catch (error) {
      status.textContent = error.message;
      buttons.forEach((button) => { button.disabled = false; });
    }
    return;
  }
  status.textContent = "";
  buttons.forEach((button) => { button.disabled = true; });

  try {
    let next;
    if (form.dataset.page === "sign-in") {
      const { email, password, name } = fields;
      next = event.submitter?.value === "create"
        ? await post("/api/auth/sign-up/email", { email, password, name: name || "Stockroom user", oauth_query })
        : await post("/api/auth/sign-in/email", { email, password, oauth_query });
      if (!next.url) {
        const authorize = new URL("/api/auth/oauth2/authorize", location.origin);
        const query = new URLSearchParams(oauth_query);
        query.delete("sig");
        query.delete("ba_param");
        authorize.search = query.toString();
        next = { url: authorize.href };
      }
    } else if (form.dataset.page === "select-company") {
      await post("/select-company", { organizationId: fields.organizationId, oauth_query });
      next = await post("/api/auth/oauth2/continue", { postLogin: true, oauth_query });
    } else {
      next = await post("/api/auth/oauth2/consent", {
        accept: event.submitter?.value === "allow", oauth_query,
      });
    }
    if (!next.url) throw new Error("Restart sign-in from your connector.");
    const target = new URL(next.url, location.origin);
    if (!["https:", "http:"].includes(target.protocol)) {
      throw new Error("Use a connector with an HTTP or HTTPS callback.");
    }
    location.assign(target.href);
  } catch (error) {
    status.textContent = error.message;
    buttons.forEach((button) => { button.disabled = false; });
  }
});
`;

function escapeHtml(value: string) {
  const escapes: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  };
  return value.replace(/[&<>"']/g, (character) => escapes[character]);
}

function page(title: string, kind: string, signedQuery: string, fields: string) {
  return new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | Stockroom</title>
  <style>
    body { margin: 3rem auto; padding: 0 1rem; max-width: 33rem; font: 1rem/1.55 system-ui; color-scheme: light dark; }
    h1 { line-height: 1.2; }
    label { display: block; margin: 0.8rem 0; }
    input, select, button { display: block; box-sizing: border-box; margin-top: 0.25rem; padding: 0.55rem; font: inherit; }
    input, select { width: 100%; }
    button { display: inline-block; margin-right: 0.4rem; }
  </style>
  <script defer src="/auth-ui.js"></script>
</head>
<body>
  <main>
    <h1>${title}</h1>
    <form method="post" data-page="${kind}">
      <input type="hidden" name="oauth_query" value="${escapeHtml(signedQuery)}">
      ${fields}
      <p role="status" aria-live="polite"></p>
    </form>
  </main>
</body>
</html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function authUiScript() {
  return new Response(browserScript, {
    headers: {
      "Content-Type": "text/javascript; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export function isAuthPage(path: string) {
  return path === "/sign-in" || path === "/select-company" || path === "/consent";
}

export async function selectCompany(request: Request, auth: Auth, db: D1Database, origin: string) {
  if (request.headers.get("Origin") !== origin) return new Response("Forbidden", { status: 403 });
  const parsed = selectionInput.safeParse(await request.json().catch(() => null));
  const { secret } = await auth.$context;
  if (!parsed.success || !await verifyOAuthQueryParams(parsed.data.oauth_query, secret)) {
    return new Response("Start a fresh sign-in from your Stockroom connector.", { status: 400 });
  }
  const { organizationId, oauth_query: query } = parsed.data;
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session || !await getPrincipal(db, session.user.id, organizationId)) {
    return new Response("Choose a company you currently belong to.", { status: 403 });
  }
  if (!await rememberCompany(db, session.session.id, query, organizationId)) {
    return new Response("Start a fresh sign-in to choose a different company.", { status: 409 });
  }
  return Response.json({ selected: true }, { headers: { "Cache-Control": "no-store" } });
}

export async function renderAuthPage(request: Request, auth: Auth, db: D1Database) {
  const { pathname, searchParams } = new URL(request.url);
  const signedKeys = new Set(["sig", "ba_param", ...searchParams.getAll("ba_param")]);
  const query = new URLSearchParams([...searchParams].filter(([key]) => signedKeys.has(key)));
  const signedQuery = query.toString();
  const { secret } = await auth.$context;
  if (!await verifyOAuthQueryParams(signedQuery, secret)) {
    return new Response("Start a fresh sign-in from your Stockroom connector.", { status: 400 });
  }

  if (pathname === "/sign-in") {
    return page("Sign in to Stockroom", "sign-in", signedQuery, `
      <label>Email <input name="email" type="email" autocomplete="username" required></label>
      <label>Password <input name="password" type="password" autocomplete="current-password" required minlength="12"></label>
      <label>Name for a new account <input name="name" autocomplete="name" maxlength="80"></label>
      <button value="sign-in">Sign in</button>
      <button value="create">Create account</button>`);
  }

  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    const authorize = new URL(`${authBasePath}/oauth2/authorize?${signedQuery}`, request.url);
    return Response.redirect(authorize.href, 303);
  }
  const companies = await auth.api.listOrganizations({ headers: request.headers });
  if (companies.length === 0) {
    return new Response("Your account has no active company.", { status: 403 });
  }
  if (pathname === "/select-company") {
    const options = companies.map(({ id, name }) =>
      `<option value="${escapeHtml(id)}">${escapeHtml(name)}</option>`).join("");
    return page("Choose a company", "select-company", signedQuery, `
      <label>Company <select name="organizationId" required>${options}</select></label>
      <button>Continue</button>`);
  }

  const selectedId = await readCompany(db, session.session.id, signedQuery);
  const company = companies.find(({ id }) => id === selectedId);
  const redirectUri = query.get("redirect_uri");
  if (!company || !redirectUri) {
    return new Response("Restart sign-in and choose a company you currently belong to.", { status: 403 });
  }
  return page("Allow connector access?", "consent", signedQuery, `
    <p>Company: <strong>${escapeHtml(company.name)}</strong></p>
    <p>Return to: <strong>${escapeHtml(new URL(redirectUri).host)}</strong></p>
    <p>Permissions: ${escapeHtml(query.get("scope") ?? "")}</p>
    <button value="allow">Allow</button>
    <button value="deny">Deny</button>`);
}

export async function renderInvitationPage(request: Request, auth: Auth) {
  const invitationId = new URL(request.url).searchParams.get("id") ?? "";
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session) {
    return page("Join a Stockroom company", "notice", "", `
      <p>Sign in first. Connect Stockroom from Claude or ChatGPT with the email address you were invited at, which signs you in here. If your email has not been verified, contact the Stockroom operator to verify your mailbox. Then open this link again.</p>`);
  }
  if (!session.user.emailVerified) {
    return page("Join a Stockroom company", "notice", "", `<p>${escapeHtml(refusal)}</p>
      <p>Contact the Stockroom operator to verify your mailbox, then open this link again.</p>`);
  }
  const open = await findOpenInvitation(auth, invitationId, session.user);
  if (!open) return page("Join a Stockroom company", "notice", "", `<p>${escapeHtml(refusal)}</p>`);
  return page("Join a Stockroom company", "accept-invitation", "", `
    <input type="hidden" name="invitationId" value="${escapeHtml(invitationId)}">
    <p>Company: <strong>${escapeHtml(open.companyName)}</strong></p>
    <p>Role: <strong>${escapeHtml(open.invitation.role ?? "member")}</strong></p>
    <p>Signed in as <strong>${escapeHtml(session.user.email)}</strong></p>
    <button value="accept">Join this company</button>`);
}
