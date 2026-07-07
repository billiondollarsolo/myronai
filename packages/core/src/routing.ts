import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "@myronai/db";

/**
 * Inbound mail routing resolver.
 *
 * Resolution order:
 *   1. Exact match on inboxes.email_address
 *   2. Alias match on mailbox_aliases.email_address → parent mailbox
 *   3. Domain catch-all: domains.catch_all_inbox_id
 *   4. None found → null
 *
 * This replaces the old single exact-match lookup in the ingest worker.
 */

export type MatchType = "primary" | "alias" | "catchall" | null;

export interface ResolvedInbox {
  inbox: typeof schema.inboxes.$inferSelect | null;
  matchedVia: MatchType;
}

/**
 * Resolve a destination email address to an inbox.
 * Returns `{ inbox: null, matchedVia: null }` when no match is found.
 */
export async function resolveInbox(toAddress: string): Promise<ResolvedInbox> {
  const address = toAddress.toLowerCase().trim();

  // 1. Exact match on inbox primary address
  const primaryRows = await db
    .select()
    .from(schema.inboxes)
    .where(eq(schema.inboxes.email_address, address))
    .limit(1);
  if (primaryRows[0]) {
    return { inbox: primaryRows[0], matchedVia: "primary" };
  }

  // 2. Alias match
  const aliasRows = await db
    .select()
    .from(schema.mailbox_aliases)
    .where(eq(schema.mailbox_aliases.email_address, address))
    .limit(1);
  if (aliasRows[0]) {
    const aliasInboxRows = await db
      .select()
      .from(schema.inboxes)
      .where(eq(schema.inboxes.id, aliasRows[0].mailbox_id))
      .limit(1);
    if (aliasInboxRows[0]) {
      return { inbox: aliasInboxRows[0], matchedVia: "alias" };
    }
  }

  // 3. Domain catch-all
  const domain = address.split("@")[1];
  if (domain) {
    const domainRows = await db
      .select()
      .from(schema.domains)
      .where(eq(schema.domains.name, domain))
      .limit(1);
    if (domainRows[0]?.catch_all_inbox_id) {
      const catchAllRows = await db
        .select()
        .from(schema.inboxes)
        .where(eq(schema.inboxes.id, domainRows[0].catch_all_inbox_id))
        .limit(1);
      if (catchAllRows[0]) {
        return { inbox: catchAllRows[0], matchedVia: "catchall" };
      }
    }
  }

  // 4. No match
  return { inbox: null, matchedVia: null };
}

/**
 * Expand a group inbox: if the inbox is a group, deliver copies to members
 * (for forward/both distribution modes). The shared inbox already has the
 * message stored by the caller (for shared/both modes).
 *
 * Loop prevention: the caller sets `X-MyronAI-Group-Expanded` on forwarded
 * copies so nested groups don't recurse infinitely.
 */
export async function expandGroup(
  inbox: typeof schema.inboxes.$inferSelect,
  orgId: string,
  messageData: { from: string; subject: string; text: string | null; html: string | null; messageId: string | null; threadId?: string },
): Promise<{ forwarded: number }> {
  if (inbox.type !== "group" || !inbox.group_id) {
    return { forwarded: 0 };
  }

  // Load the group config
  const groupRows = await db
    .select()
    .from(schema.mail_groups)
    .where(eq(schema.mail_groups.id, inbox.group_id))
    .limit(1);
  const group = groupRows[0];
  if (!group) return { forwarded: 0 };

  // Only forward/both modes create member copies
  if (group.distribution_mode === "shared") {
    return { forwarded: 0 };
  }

  // Load members
  const members = await db
    .select()
    .from(schema.mail_group_members)
    .where(eq(schema.mail_group_members.group_id, group.id));

  // Resolve member target inboxes
  const targetInboxIds = new Set<string>();
  for (const member of members) {
    if (member.user_id) {
      // Find the member's personal mailbox
      const personalInboxes = await db
        .select({ id: schema.inboxes.id })
        .from(schema.inboxes)
        .where(
          and(
            eq(schema.inboxes.org_id, orgId),
            eq(schema.inboxes.user_id, member.user_id),
            eq(schema.inboxes.type, "personal"),
          ),
        )
        .limit(1);
      if (personalInboxes[0]) {
        targetInboxIds.add(personalInboxes[0].id);
      }
    } else if (member.mailbox_id) {
      targetInboxIds.add(member.mailbox_id);
    }
  }

  // Create internal copies in each member's inbox
  let forwarded = 0;
  for (const targetInboxId of targetInboxIds) {
    const { resolveThread } = await import("./mail.js");
    const { thread_id } = await resolveThread({
      inbox_id: targetInboxId,
      org_id: orgId,
      subject: messageData.subject,
      participants: [messageData.from],
    });
    await db.insert(schema.messages).values({
      id: `msg_grp_${Math.random().toString(36).slice(2, 22)}`,
      org_id: orgId,
      thread_id,
      inbox_id: targetInboxId,
      from_address: messageData.from,
      to_addresses: [],
      cc_addresses: [],
      bcc_addresses: [],
      subject: messageData.subject,
      text_body: messageData.text,
      html_body: messageData.html,
      extracted_text: messageData.text,
      extracted_html: messageData.html,
      direction: "inbound",
      status: "received",
      message_id_header: messageData.messageId,
      headers: { "x-myronai-group-expanded": inbox.group_id } as Record<string, string>,
    });
    forwarded++;
  }

  return { forwarded };
}

/**
 * Check whether an address is a valid alias or primary of a given mailbox.
 * Used for send-as validation.
 */
export async function isAliasOfMailbox(emailAddress: string, mailboxId: string): Promise<boolean> {
  // Check the inbox's own primary address
  const inboxRows = await db
    .select({ email_address: schema.inboxes.email_address })
    .from(schema.inboxes)
    .where(eq(schema.inboxes.id, mailboxId))
    .limit(1);
  if (inboxRows[0]?.email_address.toLowerCase() === emailAddress.toLowerCase()) {
    return true;
  }
  // Check aliases
  const aliasRows = await db
    .select()
    .from(schema.mailbox_aliases)
    .where(
      and(
        eq(schema.mailbox_aliases.mailbox_id, mailboxId),
        eq(schema.mailbox_aliases.email_address, emailAddress.toLowerCase()),
      ),
    )
    .limit(1);
  return !!aliasRows[0];
}

// silence unused import warning
void inArray;
