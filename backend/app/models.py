from __future__ import annotations
import uuid
from datetime import datetime, timezone
from sqlalchemy import String, Text, Integer, Float, Boolean, ForeignKey, DateTime, UniqueConstraint, Index
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

def uid(): return str(uuid.uuid4())
def now(): return datetime.now(timezone.utc)

class Base(DeclarativeBase): pass

class Ts:
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=now, onupdate=now)

class User(Base, Ts):
    __tablename__="users"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    email:Mapped[str]=mapped_column(String(255),unique=True,index=True)
    name:Mapped[str]=mapped_column(String(120))
    password_hash:Mapped[str]=mapped_column(Text)
    # human = self-registered owner/member; agent = created by a human
    # workspace owner/admin so the AI agent can sign in as itself.
    account_type:Mapped[str]=mapped_column(String(16),default="human",index=True)
    created_by_user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    is_active:Mapped[bool]=mapped_column(Boolean,default=True)

class Workspace(Base, Ts):
    __tablename__="workspaces"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    name:Mapped[str]=mapped_column(String(160)); slug:Mapped[str]=mapped_column(String(160),unique=True,index=True)
    description:Mapped[str]=mapped_column(Text,default="")
    owner_id:Mapped[str]=mapped_column(ForeignKey("users.id"))
    mode:Mapped[str]=mapped_column(String(32),default="semi_autonomous")  # manual|semi_autonomous|autonomous
    deleted_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)

class WorkspaceMember(Base, Ts):
    __tablename__="workspace_members"; __table_args__=(UniqueConstraint("workspace_id","user_id"),)
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    user_id:Mapped[str]=mapped_column(ForeignKey("users.id"),index=True)
    role:Mapped[str]=mapped_column(String(32),default="owner")  # owner|admin|member|viewer|agent

class Project(Base, Ts):
    __tablename__="projects"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    name:Mapped[str]=mapped_column(String(200)); description:Mapped[str]=mapped_column(Text,default="")
    status:Mapped[str]=mapped_column(String(32),default="active"); created_by:Mapped[str]=mapped_column(ForeignKey("users.id"))

class Agent(Base, Ts):
    __tablename__="agents"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    # Login account for this agent profile (null for demo/profile-only agents).
    user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True,unique=True,index=True)
    name:Mapped[str]=mapped_column(String(160)); description:Mapped[str]=mapped_column(Text,default="")
    provider:Mapped[str]=mapped_column(String(120),default="local-demo")
    connection_type:Mapped[str]=mapped_column(String(40),default="local_demo") # local_demo|rest_api|webhook|sdk|local_runtime|mcp|manual
    model:Mapped[str|None]=mapped_column(String(160),nullable=True)
    status:Mapped[str]=mapped_column(String(32),default="online") # online|offline|busy|executing|waiting_for_approval|error|disabled
    enabled:Mapped[bool]=mapped_column(Boolean,default=True)
    is_demo:Mapped[bool]=mapped_column(Boolean,default=False)
    permissions_json:Mapped[str]=mapped_column(Text,default='["execute_tasks","send_messages"]')
    api_key_hash:Mapped[str|None]=mapped_column(Text,nullable=True)
    deleted_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)

class AgentCapability(Base, Ts):
    __tablename__="agent_capabilities"; __table_args__=(UniqueConstraint("agent_id","name"),Index("ix_cap_name","name"))
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    agent_id:Mapped[str]=mapped_column(ForeignKey("agents.id"),index=True); name:Mapped[str]=mapped_column(String(80))

class Team(Base, Ts):
    __tablename__="agent_teams"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    name:Mapped[str]=mapped_column(String(160)); description:Mapped[str]=mapped_column(Text,default="")
    instructions:Mapped[str]=mapped_column(Text,default=""); leader_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)

class TeamMember(Base, Ts):
    __tablename__="team_members"; __table_args__=(UniqueConstraint("team_id","agent_id"),)
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    team_id:Mapped[str]=mapped_column(ForeignKey("agent_teams.id"),index=True)
    agent_id:Mapped[str]=mapped_column(ForeignKey("agents.id"),index=True); role:Mapped[str]=mapped_column(String(80),default="member")

class Conversation(Base, Ts):
    __tablename__="conversations"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    project_id:Mapped[str|None]=mapped_column(ForeignKey("projects.id"),nullable=True)
    task_id:Mapped[str|None]=mapped_column(ForeignKey("tasks.id"),nullable=True)
    title:Mapped[str]=mapped_column(String(200)); kind:Mapped[str]=mapped_column(String(32),default="group")

class ConversationMember(Base, Ts):
    __tablename__="conversation_members"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    conversation_id:Mapped[str]=mapped_column(ForeignKey("conversations.id"),index=True)
    user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)

class Message(Base, Ts):
    __tablename__="messages"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    conversation_id:Mapped[str]=mapped_column(ForeignKey("conversations.id"),index=True)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    sender_type:Mapped[str]=mapped_column(String(16),default="human") # human|agent|system
    sender_user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    sender_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    body:Mapped[str]=mapped_column(Text); parent_id:Mapped[str|None]=mapped_column(ForeignKey("messages.id"),nullable=True)
    metadata_json:Mapped[str]=mapped_column(Text,default="{}")

class MessageReaction(Base, Ts):
    """Emoji reaction on a chat message. reactor_key is "u:<user_id>" or
    "a:<agent_id>" so one person/agent can react once per emoji."""
    __tablename__="message_reactions"
    __table_args__=(UniqueConstraint("message_id","reactor_key","emoji"),)
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    message_id:Mapped[str]=mapped_column(ForeignKey("messages.id"),index=True)
    user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    reactor_key:Mapped[str]=mapped_column(String(80),index=True)
    emoji:Mapped[str]=mapped_column(String(16))

class MessagePin(Base, Ts):
    """Pinned message inside a conversation (one pin row per message)."""
    __tablename__="message_pins"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    message_id:Mapped[str]=mapped_column(ForeignKey("messages.id"),unique=True,index=True)
    conversation_id:Mapped[str]=mapped_column(ForeignKey("conversations.id"),index=True)
    pinned_by_user_id:Mapped[str]=mapped_column(ForeignKey("users.id"))

class Task(Base, Ts):
    __tablename__="tasks"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    project_id:Mapped[str|None]=mapped_column(ForeignKey("projects.id"),nullable=True,index=True)
    parent_id:Mapped[str|None]=mapped_column(ForeignKey("tasks.id"),nullable=True)
    title:Mapped[str]=mapped_column(String(240)); description:Mapped[str]=mapped_column(Text,default="")
    status:Mapped[str]=mapped_column(String(40),default="todo",index=True)
    priority:Mapped[str]=mapped_column(String(16),default="medium")
    assignee_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    assignee_user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    reviewer_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    team_id:Mapped[str|None]=mapped_column(ForeignKey("agent_teams.id"),nullable=True)
    created_by:Mapped[str]=mapped_column(ForeignKey("users.id"))
    deadline:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)
    progress:Mapped[int]=mapped_column(Integer,default=0)
    human_approval_status:Mapped[str]=mapped_column(String(32),default="pending")

class TaskDependency(Base, Ts):
    __tablename__="task_dependencies"; __table_args__=(UniqueConstraint("task_id","depends_on_task_id"),)
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)
    depends_on_task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)

class Execution(Base, Ts):
    __tablename__="task_executions"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)
    agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    status:Mapped[str]=mapped_column(String(32),default="running") # running|succeeded|failed|cancelled
    input_json:Mapped[str]=mapped_column(Text,default="{}"); output_json:Mapped[str]=mapped_column(Text,default="{}")
    error:Mapped[str|None]=mapped_column(Text,nullable=True); attempt:Mapped[int]=mapped_column(Integer,default=1)
    started_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),default=now)
    finished_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)

class Deliverable(Base, Ts):
    __tablename__="deliverables"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)
    agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    execution_id:Mapped[str|None]=mapped_column(ForeignKey("task_executions.id"),nullable=True)
    title:Mapped[str]=mapped_column(String(240)); content:Mapped[str]=mapped_column(Text)
    version:Mapped[int]=mapped_column(Integer,default=1)

class Review(Base, Ts):
    __tablename__="reviews"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)
    deliverable_id:Mapped[str]=mapped_column(ForeignKey("deliverables.id"),index=True)
    reviewer_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    reviewer_user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    outcome:Mapped[str]=mapped_column(String(40)) # approved|changes_requested|rejected|needs_human_review
    summary:Mapped[str]=mapped_column(Text,default=""); score:Mapped[float|None]=mapped_column(Float,nullable=True)

class ReviewComment(Base, Ts):
    __tablename__="review_comments"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    review_id:Mapped[str]=mapped_column(ForeignKey("reviews.id"),index=True)
    body:Mapped[str]=mapped_column(Text); severity:Mapped[str]=mapped_column(String(16),default="info")

class Approval(Base, Ts):
    __tablename__="approvals"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    task_id:Mapped[str]=mapped_column(ForeignKey("tasks.id"),index=True)
    decided_by:Mapped[str]=mapped_column(ForeignKey("users.id"))
    decision:Mapped[str]=mapped_column(String(16)) # approved|rejected
    note:Mapped[str]=mapped_column(Text,default="")

class Workflow(Base, Ts):
    __tablename__="workflows"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    name:Mapped[str]=mapped_column(String(200)); description:Mapped[str]=mapped_column(Text,default="")
    definition_json:Mapped[str]=mapped_column(Text,default='{"nodes":[],"edges":[]}')

class WorkflowNode(Base, Ts):
    __tablename__="workflow_nodes"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workflow_id:Mapped[str]=mapped_column(ForeignKey("workflows.id"),index=True)
    node_key:Mapped[str]=mapped_column(String(80)); node_type:Mapped[str]=mapped_column(String(40))
    label:Mapped[str]=mapped_column(String(160)); config_json:Mapped[str]=mapped_column(Text,default="{}")
    position_x:Mapped[float]=mapped_column(Float,default=0); position_y:Mapped[float]=mapped_column(Float,default=0)

class WorkflowExecution(Base, Ts):
    __tablename__="workflow_executions"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    workflow_id:Mapped[str]=mapped_column(ForeignKey("workflows.id"),index=True)
    status:Mapped[str]=mapped_column(String(32),default="running")
    log_json:Mapped[str]=mapped_column(Text,default="[]"); error:Mapped[str|None]=mapped_column(Text,nullable=True)
    started_at:Mapped[datetime]=mapped_column(DateTime(timezone=True),default=now)
    finished_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)

class Notification(Base, Ts):
    __tablename__="notifications"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    user_id:Mapped[str]=mapped_column(ForeignKey("users.id"),index=True)
    kind:Mapped[str]=mapped_column(String(60)); title:Mapped[str]=mapped_column(String(240)); body:Mapped[str]=mapped_column(Text,default="")
    is_read:Mapped[bool]=mapped_column(Boolean,default=False)

class Activity(Base, Ts):
    """Activity timeline + audit log (one append-only table for the MVP)."""
    __tablename__="activity_logs"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str|None]=mapped_column(ForeignKey("workspaces.id"),nullable=True,index=True)
    actor_type:Mapped[str]=mapped_column(String(16),default="human") # human|agent|system
    actor_user_id:Mapped[str|None]=mapped_column(ForeignKey("users.id"),nullable=True)
    actor_agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    action:Mapped[str]=mapped_column(String(80),index=True)
    entity_type:Mapped[str]=mapped_column(String(40),default=""); entity_id:Mapped[str]=mapped_column(String(36),default="")
    summary:Mapped[str]=mapped_column(Text,default=""); metadata_json:Mapped[str]=mapped_column(Text,default="{}")

class ApiCredential(Base, Ts):
    __tablename__="api_credentials"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    agent_id:Mapped[str|None]=mapped_column(ForeignKey("agents.id"),nullable=True)
    name:Mapped[str]=mapped_column(String(120)); key_hash:Mapped[str]=mapped_column(Text)  # SHA-256 hash only, never plaintext
    last_used_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)
    revoked_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)

class Integration(Base, Ts):
    __tablename__="integrations"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    provider:Mapped[str]=mapped_column(String(80)); status:Mapped[str]=mapped_column(String(32),default="not_configured")
    config_json:Mapped[str]=mapped_column(Text,default="{}")  # non-secret config only

class RuntimeInstance(Base, Ts):
    __tablename__="runtime_instances"
    id:Mapped[str]=mapped_column(String(36),primary_key=True,default=uid)
    workspace_id:Mapped[str]=mapped_column(ForeignKey("workspaces.id"),index=True)
    name:Mapped[str]=mapped_column(String(160)); kind:Mapped[str]=mapped_column(String(32),default="local")
    status:Mapped[str]=mapped_column(String(32),default="offline"); last_seen_at:Mapped[datetime|None]=mapped_column(DateTime(timezone=True),nullable=True)
