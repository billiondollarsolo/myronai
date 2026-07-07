// Pure action→patch mapping for the bulk-action toolbar. Kept free of React/network
// so it can be unit-tested in isolation (see mail-actions.test.ts if a runner exists).
//
// Patch fields match the batch-update contract (POST /v1/threads/batch-update):
//   starred | archived | trashed | unread (boolean), add_labels (string[]).
// Read-state is the `unread` boolean, NOT a `read` field.

export type BulkAction =
  | "archive"
  | "trash"
  | "restore"
  | "spam"
  | "unspam"
  | "read"
  | "unread"
  | "star"
  | "unstar";

export interface BulkPatch {
  starred?: boolean;
  archived?: boolean;
  trashed?: boolean;
  unread?: boolean;
  add_labels?: string[];
  remove_labels?: string[];
}

/**
 * Map a toolbar action (in the context of the current `folder`) to the batch-update
 * patch body. In the Trash folder "trash" restores instead of trashing.
 */
export function bulkPatch(action: BulkAction, folder: string): BulkPatch {
  switch (action) {
    case "archive":
      return { archived: true };
    case "trash":
      // In Trash, the destructive button restores rather than re-trashing.
      return folder === "trash" ? { trashed: false } : { trashed: true };
    case "restore":
      return { trashed: false };
    case "spam":
      // Spam is a label; archive it so it leaves the inbox list too.
      return { add_labels: ["spam"], archived: true };
    case "unspam":
      // Not-spam: drop the spam label and un-archive so it returns to the inbox.
      return { remove_labels: ["spam"], archived: false };
    case "read":
      return { unread: false };
    case "unread":
      return { unread: true };
    case "star":
      return { starred: true };
    case "unstar":
      return { starred: false };
  }
}
