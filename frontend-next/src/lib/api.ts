// BATTIX API client — talks only to the existing FastAPI REST contract.
// No endpoints are invented here; see docs/api.md in the repo root.
export const API_URL =
  (process.env.NEXT_PUBLIC_BATTIX_API_URL || "http://localhost:8000").replace(/\/$/, "");

export const TOKEN_KEY = "battix_token";

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string | null) {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(TOKEN_KEY, token);
  else window.localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, opts: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.headers) {
    for (const [k, v] of Object.entries(opts.headers as Record<string, string>)) headers[k] = v;
  }
  if (token) headers["Authorization"] = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...opts, headers });
  } catch {
    throw new ApiError(0, `Cannot reach the BATTIX API at ${API_URL}. Is the FastAPI backend running?`);
  }
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401) setToken(null);
    throw new ApiError(res.status, (body as { detail?: string }).detail || `Request failed (HTTP ${res.status})`);
  }
  return body as T;
}

export const post = <T>(path: string, data: unknown = {}) =>
  api<T>(path, { method: "POST", body: JSON.stringify(data) });

// ---------- types (subset of the backend serializers) ----------
export interface User {
  id: string;
  email: string;
  name: string;
  account_type: "human" | "agent";
  created_by_user_id?: string | null;
  agent_profiles?: { agent_id: string; workspace_id: string; name: string }[];
}
export interface AuthResponse { token: string; user: User }
export interface Workspace {
  id: string; name: string; slug: string; description: string;
  mode: string; owner_id: string; my_role?: string; created_at: string;
}
export interface Agent {
  id: string; workspace_id: string; user_id?: string | null; email?: string | null;
  has_login: boolean; account_type?: string | null; name: string; description: string;
  provider: string; connection_type: string; model?: string | null; status: string;
  enabled: boolean; is_demo: boolean; capabilities: string[]; permissions: string[];
  created_at: string;
}
export interface AgentCreateResponse extends Agent {
  api_key_once?: string;
  account?: { id: string; email: string; name: string; account_type: string; workspace_role: string };
  credentials_note?: string;
  api_key_note?: string;
}
export interface Project { id: string; workspace_id: string; name: string; description: string; status: string; created_at: string }
export interface TeamMember { agent_id: string; role: string }
export interface Team { id: string; workspace_id: string; name: string; description: string; instructions: string; leader_agent_id?: string | null; members: TeamMember[] }
export interface Reaction { emoji: string; count: number; names: string[]; mine: boolean }
export interface ConversationMemberInfo { id: string; name: string; email?: string | null; is_demo?: boolean; status?: string; account_type?: string }
export interface Conversation {
  id: string; title: string; kind: string; project_id?: string | null; task_id?: string | null;
  created_at?: string;
  members?: { users: ConversationMemberInfo[]; agents: ConversationMemberInfo[] };
  member_user_ids?: string[]; member_agent_ids?: string[];
  last_message?: string | null; last_message_at?: string | null;
}
export interface WorkspaceMemberItem { user_id: string; name: string; email: string; account_type: string; role: string; agent_id?: string | null }
export interface ChatMessage {
  id: string; conversation_id: string; sender_type: "human" | "agent"; sender_user_id?: string | null;
  sender_agent_id?: string | null; body: string; parent_id?: string | null; created_at: string;
  reactions?: Reaction[]; pinned?: boolean;
}
export interface Task {
  id: string; workspace_id: string; project_id?: string | null; parent_id?: string | null;
  title: string; description: string; status: string; priority: string;
  assignee_agent_id?: string | null; assignee_user_id?: string | null;
  reviewer_agent_id?: string | null; team_id?: string | null; progress: number;
  human_approval_status: string; deadline?: string | null; created_at: string; updated_at: string;
}
export interface Deliverable { id: string; agent_id?: string | null; title: string; content: string; version: number; created_at: string }
export interface ReviewItem { id: string; deliverable_id?: string | null; reviewer_agent_id?: string | null; reviewer_user_id?: string | null; outcome: string; summary: string; score?: number | null; created_at: string; comments?: string[]; task_id?: string }
export interface ExecutionItem { id: string; agent_id?: string | null; status: string; attempt: number; error?: string | null; created_at: string }
export interface TaskDetail extends Task {
  deliverables: Deliverable[]; reviews: ReviewItem[]; executions: ExecutionItem[];
  dependencies: string[]; subtasks: Task[];
}
export interface Workflow { id: string; name: string; description: string; nodes: Record<string, unknown>[]; edges: unknown[] }
export interface WorkflowRun { id: string; workflow_id: string; status: string; log: { node: string; type?: string; status: string; detail: string }[]; error?: string | null }
export interface Analytics {
  agents_total: number; agents_online: number; tasks_total: number; tasks_completed: number;
  tasks_running: number; tasks_failed: number; pending_reviews: number; pending_approvals: number;
  projects_total: number; workflows_total: number; messages_total: number;
  per_agent: { agent_id: string; name: string; is_demo: boolean; tasks_assigned: number; executions: number; failed_executions: number; reviews_done: number }[];
  note?: string;
}
export interface ActivityItem { id: string; workspace_id: string; actor_type: string; actor_user_id?: string | null; actor_agent_id?: string | null; action: string; entity_type: string; entity_id: string; summary: string; metadata: Record<string, unknown>; created_at: string }
export interface NotificationItem { id: string; kind: string; title: string; body: string; is_read: boolean; created_at: string }
export interface ApprovalDecision { id: string; task_id: string; decision: string; note: string; created_at: string }
export interface Approvals { pending_tasks: Task[]; decisions: ApprovalDecision[] }
export interface SearchResult { tasks: Task[]; agents: Agent[]; projects: Project[] }
export interface Integration { provider: string; status: string; note: string }

export const TASK_COLUMNS = [
  "backlog", "todo", "assigned", "in_progress", "waiting_for_review",
  "changes_requested", "approved", "completed", "failed",
] as const;

export function wsUrl(workspaceId: string): string {
  const token = getToken() || "";
  const http = API_URL.replace(/^http/, "ws");
  return `${http}/ws/workspaces/${workspaceId}?token=${encodeURIComponent(token)}`;
}
