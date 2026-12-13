// The OAuth scopes of this server, and which scope each tool needs. A scope says what the *token* may do;
// the role in the company database says what the *person* may do. A call needs both, so a token cannot
// raise a member to an admin, and an admin's read-only token cannot change anything.

/** Read tools and resources. Every token for this server carries it. */
export const salesScope = "mcp:sales";
/** Tools that create or change business data for the person's own work: orders, drafts, reports. */
export const writeScope = "mcp:sales:write";
/** Tools about the company itself: members, settings, the playbook, policies, imports and approvals. */
export const adminScope = "mcp:admin";

/** Every scope the server issues, in the order a client is asked for them. */
export const allScopes = [salesScope, writeScope, adminScope] as const;

export type Access = "read" | "write" | "admin";

export const scopeFor: Record<Access, string> = { read: salesScope, write: writeScope, admin: adminScope };

/**
 * One line per tool: the access it needs. A tool that is not listed here cannot be registered (see
 * guardTools), so a new tool is read-only by default, and cannot slip in without somebody choosing its level.
 */
export const toolAccess = {
  // Read: look at the company's data and the person's own state.
  get_my_plan:"read",
  upgrade_plan:"admin",
  review_sales_month: "read",
  list_orders: "read",
  get_sales_summary: "read",
  open_order_form: "read",
  describe_schema: "read",
  answer_business_question: "read",
  compare_designs: "read",
  search_sales_policy: "read",
  find_products: "read",
  list_recent_events: "read",
  get_company_settings: "read",
  get_company_playbook: "read",
  view_draft: "read",
  get_import_status: "read",
  get_report_status: "read",
  list_my_companies: "read",
  // Write: a person's own orders, drafts and reports.
  create_order: "write",
  add_to_draft: "write",
  clear_draft: "write",
  submit_draft: "write",
  start_sales_report: "write",
  generate_sales_report: "write",
  // Admin: the company itself (and the role check in the database still applies).
  list_company_members: "admin",
  invite_member: "admin",
  remove_member: "admin",
  update_company_settings: "admin",
  update_company_playbook: "admin",
  add_policy_document: "admin",
  bulk_import_orders: "admin",
  approve_report: "admin",
  list_audit_log: "admin",
} as const satisfies Record<string, Access>;

export type ToolName = keyof typeof toolAccess;

export function accessOf(tool: string): Access | undefined {
  return Object.hasOwn(toolAccess, tool) ? toolAccess[tool as ToolName] : undefined;
}

/** The scopes a token must carry to call a tool: the base scope, and the tool's own. */
export function scopesNeeded(access: Access): [string, ...string[]] {
  return access === "read" ? [salesScope] : [salesScope, scopeFor[access]];
}

export function hasScopes(granted: readonly string[], access: Access) {
  return scopesNeeded(access).every((scope) => granted.includes(scope));
}
