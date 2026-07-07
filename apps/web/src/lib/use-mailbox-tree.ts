import { useQuery } from "@tanstack/react-query";
import { api } from "./api";

export interface Mailbox {
  id: string;
  email_address: string;
  display_name: string | null;
  type: string;
  agent_id: string | null;
  user_id: string | null;
}

export interface Agent {
  id: string;
  name: string;
  description: string | null;
  status: string;
}

export interface ApprovalItem {
  id: string;
  agent_id: string | null;
  status: string;
}

export interface AgentMailboxGroup {
  agent: Agent;
  mailboxes: Mailbox[];
  pendingCount: number;
}

export interface MailboxTree {
  personal: Mailbox[];
  agents: AgentMailboxGroup[];
  sharedGroups: Mailbox[];
  totalPending: number;
}

/**
 * Shared hook that combines inbox, agent, and approval data into a single tree
 * for the Gmail-style sidebar. Uses shared query keys so TanStack Query
 * deduplicates with the mail view and approvals page.
 */
export function useMailboxTree(): {
  tree: MailboxTree;
  isLoading: boolean;
} {
  const { data: inboxData } = useQuery({
    queryKey: ["mailboxes"],
    queryFn: () => api.get<{ items: Mailbox[] }>("/v1/inboxes"),
  });

  const { data: agentData } = useQuery({
    queryKey: ["agents"],
    queryFn: () => api.get<{ items: Agent[] }>("/v1/agents"),
  });

  const { data: approvalData } = useQuery({
    queryKey: ["approvals"],
    queryFn: () => api.get<{ items: ApprovalItem[] }>("/v1/approvals?status=pending"),
    refetchInterval: 10_000,
  });

  const mailboxes = inboxData?.items ?? [];
  const agents = agentData?.items ?? [];
  const approvals = approvalData?.items ?? [];

  const personal = mailboxes.filter((m) => m.type === "personal");
  const sharedGroups = mailboxes.filter((m) => m.type === "shared" || m.type === "group");

  // Build agent groups: each agent with their mailboxes + pending count
  const agentGroups: AgentMailboxGroup[] = agents
    .map((agent) => {
      const agentMailboxes = mailboxes.filter((m) => m.agent_id === agent.id);
      const pendingCount = approvals.filter((a) => a.agent_id === agent.id).length;
      return { agent, mailboxes: agentMailboxes, pendingCount };
    })
    // Include agents even if they have no mailboxes (they might have pending approvals)
    .filter((g) => g.mailboxes.length > 0 || g.pendingCount > 0);

  // Also include agent mailboxes whose agent_id isn't in the agents list (edge case)
  const knownAgentIds = new Set(agents.map((a) => a.id));
  const orphanAgentMailboxes = mailboxes.filter(
    (m) => m.type === "agent" && m.agent_id && !knownAgentIds.has(m.agent_id),
  );

  const totalPending = approvals.length;

  return {
    tree: {
      personal,
      agents: agentGroups,
      sharedGroups,
      totalPending,
    },
    isLoading: !inboxData || !agentData,
  };
}
