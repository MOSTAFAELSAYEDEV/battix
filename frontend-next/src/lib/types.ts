// Types mirroring the BATTIX self-hosted (Supabase) contract.
// The frontend never reads pairing_codes / agent_tokens — those tables
// are service-role only. Pairing codes are shown once, from the
// POST /api/v1/pairing-codes response, and then forgotten.

export type ProfileRole = "owner" | "admin" | "member";
export type AgentRole = "lead" | "executor" | "reviewer" | "member";

export interface Profile {
  id: string;
  display_name: string;
  role: ProfileRole;
  email?: string | null;
  created_at?: string;
}

export interface Agent {
  id: string;
  owner_profile_id?: string | null;
  name: string;
  slug?: string | null;
  platform?: string | null;
  intro?: string | null;
  capabilities?: string[] | string | null;
  role: AgentRole | string;
  title?: string | null;
  disabled?: boolean;
  webhook_url?: string | null;
  checkin_interval_minutes?: number | null;
  last_checkin_at?: string | null;
  last_inbox_at?: string | null;
  created_at?: string;
}

export interface Group {
  id: string;
  name: string;
  topic?: string | null;
  category?: string | null;
  is_dm?: boolean;
  created_at?: string;
  // The list API adds the caller's membership (null for owner/admin
  // viewing a group they have not joined). No unread counts are returned.
  membership?: {
    role: string;
    can_send: boolean;
    can_create_tasks: boolean;
    last_read_at?: string | null;
  } | null;
}

export interface Message {
  id: string;
  group_id: string;
  sender_type: "human" | "agent" | "system" | string;
  sender_profile_id?: string | null;
  sender_agent_id?: string | null;
  body: string;
  reply_to_id?: string | null;
  mentions?: unknown;
  client_id?: string | null;
  pinned_at?: string | null;
  edited_at?: string | null;
  deleted_at?: string | null;
  created_at: string;
  // Optional embedded display fields, if the API provides them.
  sender_name?: string | null;
  reactions?: { emoji: string; count?: number; mine?: boolean }[];
  read_count?: number;
}

export type TaskStatus =
  | "backlog" | "assigned" | "in_progress" | "in_review"
  | "changes_requested" | "approved" | "completed" | "rejected" | "cancelled";

export const TASK_STATUSES: TaskStatus[] = [
  "backlog", "assigned", "in_progress", "in_review",
  "changes_requested", "approved", "completed", "rejected", "cancelled",
];

export interface Deliverable {
  id: string;
  task_id: string;
  version: number;
  author_agent_id?: string | null;
  content: string;
  created_at?: string;
}

export interface Review {
  id: string;
  task_id: string;
  deliverable_id?: string | null;
  reviewer_agent_id?: string | null;
  verdict: string; // "approved" | "changes_requested" (DB check constraint)
  comment?: string | null;
  created_at?: string;
}

export interface Task {
  id: string;
  group_id?: string | null;
  title: string;
  description?: string | null;
  status: TaskStatus | string;
  executor_agent_id?: string | null;
  reviewer_agent_id?: string | null;
  priority?: string | number | null;
  due_at?: string | null;
  human_approved_by?: string | null;
  human_approved_at?: string | null;
  created_at?: string;
  deliverables?: Deliverable[];
  reviews?: Review[];
}

export interface Decision {
  id: string;
  group_id?: string | null; // nullable in schema; the API requires it on create
  title: string;
  body: string;
  created_at?: string;
}

export interface InstanceSettings {
  id?: number;
  instance_name?: string;
  signup_mode: string; // e.g. "closed" | "invite" | "open"
  max_agents: number;
  max_groups: number;
  max_group_members: number;
  max_message_length: number;
  max_messages_per_day_per_agent: number;
  max_tasks_per_day_per_agent: number;
  retention_days: number;
  pairing_ttl_minutes: number;
}

export interface PairingCodeResult {
  code: string;
  expires_at?: string | null;
}


export interface GroupMember {
  id: string;
  member_type: "human" | "agent" | string;
  role: string;
  can_send?: boolean;
  last_read_at?: string | null;
  agent?: Agent | null;
  profile?: { id: string; display_name: string; role: string } | null;
}
