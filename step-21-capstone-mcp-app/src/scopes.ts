// The OAuth scopes of this server, and which scope each tool needs. A scope says what the *token* may do;
// the role in the company database says what the *person* may do. A call needs both, so a token cannot
// raise a member to an admin, and an admin's read-only token cannot change anything.

/** Read tools and resources. Every token for this server carries it. */
export const inventoryScope = "mcp:inventory";
/** Tools that create or change business data for the person's own work: purchase orders and drafts. */
export const writeScope = "mcp:inventory:write";
/** Tools about the company itself: members, settings, the playbook, policies, imports and approvals. */
export const adminScope = "mcp:admin";

/** Every scope the server issues, in the order a client is asked for them. */
export const allScopes = [inventoryScope, writeScope, adminScope] as const;

export type Access = "read" | "write" | "admin";

export const scopeFor: Record<Access, string> = { read: inventoryScope, write: writeScope, admin: adminScope };

/**
 * One line per tool: the access it needs. A tool that is not listed here cannot be registered (see
 * guardTools), so a new tool is read-only by default, and cannot slip in without somebody choosing its level.
 */
export const toolAccess = {
  list_stock:"read",list_suppliers:"read",inventory_overview:"read",open_reorder:"read",get_purchase_order:"read",list_purchase_orders:"read",
  draft_reorder:"write",create_purchase_order:"write",approve_purchase_order:"admin",receive_purchase_order:"admin",cancel_purchase_order:"admin",
  list_company_members:"admin",invite_member:"admin",remove_member:"admin",list_my_companies:"read",list_audit_log:"admin",
} as const satisfies Record<string, Access>;

export type ToolName = keyof typeof toolAccess;

export function accessOf(tool: string): Access | undefined {
  return Object.hasOwn(toolAccess, tool) ? toolAccess[tool as ToolName] : undefined;
}

/** The scopes a token must carry to call a tool: the base scope, and the tool's own. */
export function scopesNeeded(access: Access): [string, ...string[]] {
  return access === "read" ? [inventoryScope] : [inventoryScope, scopeFor[access]];
}

export function hasScopes(granted: readonly string[], access: Access) {
  return scopesNeeded(access).every((scope) => granted.includes(scope));
}
