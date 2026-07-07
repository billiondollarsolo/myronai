import { and, eq, isNull, or } from "drizzle-orm";
import { getDb, schema } from "@myronai/db";

export type ListDirection = "send" | "receive" | "reply";

/** Derive whether an entry is an email address or a bare domain. */
export function entryType(entry: string): "email" | "domain" {
  return entry.includes("@") ? "email" : "domain";
}

/** Does `address` match a list entry (email exact, or domain incl. subdomains)? */
export function matchesEntry(entry: string, kind: "email" | "domain", address: string): boolean {
  const addr = address.trim().toLowerCase();
  const e = entry.trim().toLowerCase();
  if (kind === "email") return addr === e;
  const dom = addr.split("@")[1] ?? addr;
  return dom === e || dom.endsWith(`.${e}`);
}

export interface ListDecision {
  /** recipients that hit a block entry */
  blocked: string[];
  /** recipients not permitted because an allow-list is set and they don't match */
  notAllowed: string[];
}

/**
 * Evaluate directional allow/block lists for a set of addresses. Considers both
 * inbox-scoped (inbox_id) and org-wide (inbox_id IS NULL) entries.
 *
 * Semantics: any block match → blocked. If an allow-list exists for this
 * scope+direction, addresses that match no allow entry are notAllowed.
 */
export async function evaluateList(opts: {
  org_id: string;
  inbox_id: string | null;
  direction: ListDirection;
  addresses: string[];
}): Promise<ListDecision> {
  const db = getDb();
  const rows = await db
    .select()
    .from(schema.list_entries)
    .where(
      and(
        eq(schema.list_entries.org_id, opts.org_id),
        eq(schema.list_entries.direction, opts.direction),
        opts.inbox_id
          ? or(eq(schema.list_entries.inbox_id, opts.inbox_id), isNull(schema.list_entries.inbox_id))
          : isNull(schema.list_entries.inbox_id),
      ),
    );

  const blocks = rows.filter((r) => r.type === "block");
  const allows = rows.filter((r) => r.type === "allow");

  const blocked: string[] = [];
  const notAllowed: string[] = [];
  for (const addr of opts.addresses) {
    if (blocks.some((b) => matchesEntry(b.entry, b.entry_type, addr))) {
      blocked.push(addr);
      continue;
    }
    if (allows.length > 0 && !allows.some((a) => matchesEntry(a.entry, a.entry_type, addr))) {
      notAllowed.push(addr);
    }
  }
  return { blocked, notAllowed };
}
