from __future__ import annotations
import json, os, re
from datetime import datetime, timezone
from pathlib import Path
from fastapi import FastAPI, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from .db import get_db, init_db
from . import models as m
from .security import hash_password, verify_password, make_token, parse_token, hash_api_key, new_api_key
from .adapters import get_adapter, TaskPayload

from contextlib import asynccontextmanager
@asynccontextmanager
async def lifespan(_app):
    init_db(); yield
app = FastAPI(title="BATTIX API", version="0.1.0", lifespan=lifespan,
              description="Open-source AI agent collaboration platform. Local demo agents are explicitly labelled; no external provider integration is claimed.")
app.add_middleware(CORSMiddleware, allow_origins=os.environ.get("BATTIX_CORS_ORIGINS","*").split(","),
                   allow_methods=["*"], allow_headers=["*"])

FRONTEND = Path(__file__).resolve().parents[2] / "frontend"

# ---------- helpers ----------
def jload(s, default):
    try: return json.loads(s) if s else default
    except Exception: return default

def activity(db, workspace_id, action, summary, user=None, agent=None, entity_type="", entity_id="", meta=None):
    a = m.Activity(workspace_id=workspace_id, action=action, summary=summary,
                   actor_type="agent" if agent else ("human" if user else "system"),
                   actor_user_id=user.id if user else None, actor_agent_id=agent.id if agent else None,
                   entity_type=entity_type, entity_id=entity_id or "", metadata_json=json.dumps(meta or {}))
    db.add(a); return a

def notify(db, workspace_id, user_id, kind, title, body=""):
    db.add(m.Notification(workspace_id=workspace_id, user_id=user_id, kind=kind, title=title, body=body))

def current_user(request: Request, db: Session = Depends(get_db)) -> m.User:
    auth = request.headers.get("authorization","")
    token = auth[7:] if auth.lower().startswith("bearer ") else ""
    uid = parse_token(token) if token else None
    user = db.get(m.User, uid) if uid else None
    if not user or not user.is_active: raise HTTPException(401, "Not authenticated")
    return user

def require_member(db, workspace_id, user, write=False):
    ws = db.get(m.Workspace, workspace_id)
    if not ws or ws.deleted_at: raise HTTPException(404, "Workspace not found")
    mem = db.scalar(select(m.WorkspaceMember).where(m.WorkspaceMember.workspace_id==workspace_id,
                                                    m.WorkspaceMember.user_id==user.id))
    if not mem: raise HTTPException(403, "Not a member of this workspace")
    if write and mem.role == "viewer": raise HTTPException(403, "Viewer role is read-only")
    return ws, mem

def is_human(user): return getattr(user, "account_type", "human") != "agent"

def require_human(user, action="do this"):
    if not is_human(user):
        raise HTTPException(403, f"Agent accounts cannot {action}; a human account is required")

def require_workspace_admin(db, workspace_id, user):
    """Only a human workspace owner/admin may manage agent accounts/settings."""
    require_human(user, "manage agent accounts or workspace settings")
    ws, mem = require_member(db, workspace_id, user, write=True)
    if mem.role not in {"owner", "admin"}:
        raise HTTPException(403, "Only a human workspace owner/admin can do this")
    return ws, mem

def my_agent_profile(db, workspace_id, user):
    if is_human(user): return None
    return db.scalar(select(m.Agent).where(m.Agent.workspace_id==workspace_id,
                                           m.Agent.user_id==user.id,
                                           m.Agent.deleted_at.is_(None)))

def get_in_ws(db, model, obj_id, workspace_id, label):
    obj = db.get(model, obj_id) if obj_id else None
    if not obj or getattr(obj, "workspace_id", None) != workspace_id:
        raise HTTPException(404, f"{label} not found in this workspace")
    return obj

def require_conversation_access(db, workspace_id, conversation_id, user):
    """Agent accounts may only access conversations they are a member of.

    Human workspace members keep workspace-wide chat access (owner/admin
    group management already depends on it); an agent login is limited to
    its own chats so it cannot read or post in conversations it was never
    added to."""
    conv = get_in_ws(db, m.Conversation, conversation_id, workspace_id, "Conversation")
    if is_human(user):
        return conv
    profile = my_agent_profile(db, workspace_id, user)
    if not profile:
        raise HTTPException(403, "Agent account has no agent profile in this workspace")
    member = db.scalar(select(m.ConversationMember).where(
        m.ConversationMember.conversation_id == conv.id,
        (m.ConversationMember.agent_id == profile.id) |
        (m.ConversationMember.user_id == user.id)))
    if not member:
        raise HTTPException(403, "Agent accounts can only access conversations they are a member of")
    return conv

# serializers
def user_out(u, db=None):
    out={"id":u.id,"email":u.email,"name":u.name,
         "account_type":getattr(u,"account_type","human") or "human",
         "created_by_user_id":getattr(u,"created_by_user_id",None)}
    if db is not None:
        out["agent_profiles"]=[{"agent_id":a.id,"workspace_id":a.workspace_id,"name":a.name}
            for a in db.scalars(select(m.Agent).where(m.Agent.user_id==u.id,
                                                      m.Agent.deleted_at.is_(None)))]
    return out
def ws_out(w, role=None): return {"id":w.id,"name":w.name,"slug":w.slug,"description":w.description,"mode":w.mode,"owner_id":w.owner_id,"my_role":role,"created_at":str(w.created_at)}
def agent_out(db,a):
    caps=[c.name for c in db.scalars(select(m.AgentCapability).where(m.AgentCapability.agent_id==a.id))]
    account=db.get(m.User,a.user_id) if getattr(a,"user_id",None) else None
    return {"id":a.id,"workspace_id":a.workspace_id,"user_id":getattr(a,"user_id",None),
            "email":account.email if account else None,"has_login":account is not None,
            "account_type":"agent" if account else None,
            "name":a.name,"description":a.description,"provider":a.provider,
            "connection_type":a.connection_type,"model":a.model,"status":a.status,"enabled":a.enabled,"is_demo":a.is_demo,
            "capabilities":caps,"permissions":jload(a.permissions_json,[]),"created_at":str(a.created_at)}
def project_out(p): return {"id":p.id,"workspace_id":p.workspace_id,"name":p.name,"description":p.description,"status":p.status,"created_at":str(p.created_at)}
def team_out(db,t):
    members=[{"agent_id":tm.agent_id,"role":tm.role} for tm in db.scalars(select(m.TeamMember).where(m.TeamMember.team_id==t.id))]
    return {"id":t.id,"workspace_id":t.workspace_id,"name":t.name,"description":t.description,"instructions":t.instructions,"leader_agent_id":t.leader_agent_id,"members":members}
def task_out(t): return {"id":t.id,"workspace_id":t.workspace_id,"project_id":t.project_id,"parent_id":t.parent_id,"title":t.title,
    "description":t.description,"status":t.status,"priority":t.priority,"assignee_agent_id":t.assignee_agent_id,
    "assignee_user_id":t.assignee_user_id,"reviewer_agent_id":t.reviewer_agent_id,"team_id":t.team_id,
    "progress":t.progress,"human_approval_status":t.human_approval_status,
    "deadline":str(t.deadline) if t.deadline else None,"created_at":str(t.created_at),"updated_at":str(t.updated_at)}
def reactions_out(db, message_id, reactor_key=None):
    rows = db.scalars(select(m.MessageReaction).where(m.MessageReaction.message_id==message_id)).all()
    grouped: dict[str, dict] = {}
    for r in rows:
        g = grouped.setdefault(r.emoji, {"emoji": r.emoji, "count": 0, "names": [], "mine": False})
        g["count"] += 1
        if reactor_key and r.reactor_key == reactor_key: g["mine"] = True
        name = None
        if r.user_id:
            u = db.get(m.User, r.user_id); name = u.name if u else None
        elif r.agent_id:
            a = db.get(m.Agent, r.agent_id); name = a.name if a else None
        if name and name not in g["names"]: g["names"].append(name)
    return list(grouped.values())

def msg_out(db, x, reactor_key=None):
    pinned = db.scalar(select(m.MessagePin).where(m.MessagePin.message_id==x.id)) is not None
    return {"id":x.id,"conversation_id":x.conversation_id,"sender_type":x.sender_type,"sender_user_id":x.sender_user_id,
    "sender_agent_id":x.sender_agent_id,"body":x.body,"parent_id":x.parent_id,"created_at":str(x.created_at),
    "reactions":reactions_out(db, x.id, reactor_key),"pinned":pinned}

def conv_out(db, c):
    members = db.scalars(select(m.ConversationMember).where(m.ConversationMember.conversation_id==c.id)).all()
    mem_users, mem_agents = [], []
    for mm in members:
        if mm.user_id:
            u = db.get(m.User, mm.user_id)
            if u: mem_users.append({"id":u.id,"name":u.name,"email":u.email,
                                    "account_type":getattr(u,"account_type","human") or "human"})
        if mm.agent_id:
            a = db.get(m.Agent, mm.agent_id)
            if a: mem_agents.append({"id":a.id,"name":a.name,"is_demo":a.is_demo,"status":a.status})
    last = db.scalar(select(m.Message).where(m.Message.conversation_id==c.id)
                     .order_by(m.Message.created_at.desc(), m.Message.id.desc()))
    return {"id":c.id,"workspace_id":c.workspace_id,"title":c.title,"kind":c.kind,
            "project_id":c.project_id,"task_id":c.task_id,"created_at":str(c.created_at),
            "members":{"users":mem_users,"agents":mem_agents},
            "member_user_ids":[u["id"] for u in mem_users],
            "member_agent_ids":[a["id"] for a in mem_agents],
            "last_message":last.body[:160] if last else None,
            "last_message_at":str(last.created_at) if last else None}

def reactor_key_for(db, workspace_id, user):
    """Identity key for reactions/deletes: agents react as their agent profile."""
    if is_human(user): return f"u:{user.id}", None
    agent = my_agent_profile(db, workspace_id, user)
    return (f"a:{agent.id}", agent) if agent else (f"u:{user.id}", None)
def act_out(a): return {"id":a.id,"workspace_id":a.workspace_id,"actor_type":a.actor_type,"actor_user_id":a.actor_user_id,
    "actor_agent_id":a.actor_agent_id,"action":a.action,"entity_type":a.entity_type,"entity_id":a.entity_id,
    "summary":a.summary,"metadata":jload(a.metadata_json,{}),"created_at":str(a.created_at)}

# ---------- schemas ----------
class RegisterIn(BaseModel): email:str=Field(min_length=3,max_length=255); name:str=Field(min_length=1,max_length=120); password:str=Field(min_length=8,max_length=200)
class LoginIn(BaseModel): email:str; password:str
class WorkspaceIn(BaseModel): name:str=Field(min_length=1,max_length=160); description:str=""; mode:str="semi_autonomous"
class AgentIn(BaseModel):
    # A human owner/admin creates the agent's login account in the dashboard:
    # name + agent email + password, then gives those credentials to the agent.
    name:str=Field(min_length=1,max_length=160)
    email:str=Field(min_length=3,max_length=255)
    password:str=Field(min_length=8,max_length=200)
    description:str=""; provider:str="custom"
    connection_type:str="manual"; model:str|None=None; capabilities:list[str]=[]
    permissions:list[str]=["execute_tasks","send_messages","review_tasks"]
class AgentPatch(BaseModel): name:str|None=None; description:str|None=None; status:str|None=None; enabled:bool|None=None
class ProjectIn(BaseModel): name:str=Field(min_length=1,max_length=200); description:str=""
class TeamIn(BaseModel): name:str=Field(min_length=1,max_length=160); description:str=""; instructions:str=""; leader_agent_id:str|None=None; member_agent_ids:list[str]=[]
class ConversationIn(BaseModel): title:str=Field(min_length=1,max_length=200); kind:str="group"; project_id:str|None=None; task_id:str|None=None; agent_ids:list[str]=[]
class MessageIn(BaseModel): body:str=Field(min_length=1,max_length=10000); sender_agent_id:str|None=None; parent_id:str|None=None
class ConversationPatch(BaseModel):
    title:str|None=None
    add_agent_ids:list[str]=[]
    remove_agent_ids:list[str]=[]
    add_user_ids:list[str]=[]
    remove_user_ids:list[str]=[]
class ReactionIn(BaseModel): emoji:str=Field(min_length=1,max_length=16)
class TaskIn(BaseModel):
    title:str=Field(min_length=1,max_length=240); description:str=""; project_id:str|None=None; parent_id:str|None=None
    priority:str="medium"; status:str="todo"; assignee_agent_id:str|None=None; reviewer_agent_id:str|None=None; team_id:str|None=None
class TaskPatch(BaseModel): title:str|None=None; description:str|None=None; status:str|None=None; priority:str|None=None
class ExecuteIn(BaseModel): agent_id:str|None=None
class DeliverableIn(BaseModel): agent_id:str|None=None; title:str=Field(min_length=1,max_length=240); content:str=Field(min_length=1)
class ReviewIn(BaseModel): reviewer_agent_id:str|None=None; outcome:str|None=None; summary:str=""; score:float|None=None; comments:list[str]=[]; auto:bool=False
class ApprovalIn(BaseModel): decision:str; note:str=""
class DependencyIn(BaseModel): depends_on_task_id:str
class WorkflowIn(BaseModel): name:str=Field(min_length=1,max_length=200); description:str=""; nodes:list[dict]=[]; edges:list[dict]=[]

TASK_STATUSES={"backlog","todo","assigned","in_progress","waiting_for_review","changes_requested","approved","completed","failed","cancelled"}
REVIEW_OUTCOMES={"approved","changes_requested","rejected","needs_human_review"}

# ---------- websocket (best-effort; frontend also polls) ----------
class Hub:
    def __init__(self): self.rooms: dict[str,set[WebSocket]]={}
    async def join(self, ws_id, sock): await sock.accept(); self.rooms.setdefault(ws_id,set()).add(sock)
    def leave(self, ws_id, sock): self.rooms.get(ws_id,set()).discard(sock)
    async def broadcast(self, ws_id, payload):
        for sock in list(self.rooms.get(ws_id,[])):
            try: await sock.send_json(payload)
            except Exception: self.leave(ws_id, sock)
hub = Hub()

@app.websocket("/ws/workspaces/{workspace_id}")
async def ws_endpoint(sock: WebSocket, workspace_id: str, token: str = ""):
    db = next(get_db())
    try:
        uid = parse_token(token); user = db.get(m.User, uid) if uid else None
        if not user: await sock.close(code=4401); return
        mem = db.scalar(select(m.WorkspaceMember).where(m.WorkspaceMember.workspace_id==workspace_id, m.WorkspaceMember.user_id==user.id))
        if not mem: await sock.close(code=4403); return
    finally: db.close()
    await hub.join(workspace_id, sock)
    try:
        await sock.send_json({"type":"connected","workspace_id":workspace_id})
        while True: await sock.receive_text()
    except WebSocketDisconnect:
        hub.leave(workspace_id, sock)

# ---------- health / meta ----------
@app.get("/health")
@app.get("/api/health")
def health(): return {"status":"ok","service":"battix","version":"0.1.0"}

@app.get("/api/integrations/status")
def integrations_status():
    return {"integrations":[
        {"provider":"local_demo","status":"available","note":"Explicitly labelled in-process demo agents. No external AI called."},
        {"provider":"manual","status":"available","note":"Humans/agents submit deliverables and reviews through the API/UI."},
        {"provider":"rest_api","status":"not_implemented","note":"Adapter interface exists; no generic REST executor yet."},
        {"provider":"webhook","status":"not_implemented","note":"Documented in docs/integrations.md."},
        {"provider":"sdk","status":"foundation","note":"Python SDK client in sdk/python; agent runtime loop is basic."},
        {"provider":"instinct","status":"not_integrated","note":"Not connected or tested. Do not claim otherwise."},
        {"provider":"Muse","status":"not_integrated","note":"Not connected or tested. Do not claim otherwise."},
        {"provider":"mcp","status":"not_implemented","note":"Planned tool-protocol support."},
    ]}

# ---------- auth ----------
@app.post("/api/auth/register", status_code=201)
def register(body: RegisterIn, db: Session = Depends(get_db)):
    email = body.email.strip().lower()
    if "@" not in email: raise HTTPException(422,"Invalid email")
    if db.scalar(select(m.User).where(m.User.email==email)): raise HTTPException(409,"Email already registered")
    # Self-registration always creates a HUMAN account. Agent accounts can
    # only be created by a human workspace owner/admin (see create_agent).
    u = m.User(email=email, name=body.name.strip(), password_hash=hash_password(body.password),
               account_type="human")
    db.add(u); db.commit(); db.refresh(u)
    return {"token": make_token(u.id), "user": user_out(u)}

@app.post("/api/auth/login")
def login(body: LoginIn, db: Session = Depends(get_db)):
    u = db.scalar(select(m.User).where(m.User.email==body.email.strip().lower()))
    if not u or not u.is_active or not verify_password(body.password, u.password_hash): raise HTTPException(401,"Invalid email or password")
    return {"token": make_token(u.id), "user": user_out(u)}

@app.get("/api/auth/me")
def me(user: m.User = Depends(current_user), db: Session = Depends(get_db)): return user_out(user, db)

# ---------- workspaces ----------
@app.post("/api/workspaces", status_code=201)
def create_workspace(body: WorkspaceIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "create workspaces")
    if body.mode not in {"manual","semi_autonomous","autonomous"}: raise HTTPException(422,"Invalid mode")
    base = re.sub(r"[^a-z0-9]+","-", body.name.lower()).strip("-") or "workspace"
    slug, i = base, 2
    while db.scalar(select(m.Workspace).where(m.Workspace.slug==slug)): slug=f"{base}-{i}"; i+=1
    w = m.Workspace(name=body.name, slug=slug, description=body.description, owner_id=user.id, mode=body.mode)
    db.add(w); db.flush()
    db.add(m.WorkspaceMember(workspace_id=w.id, user_id=user.id, role="owner"))
    activity(db,w.id,"workspace.created",f"Workspace '{w.name}' created",user=user,entity_type="workspace",entity_id=w.id)
    db.commit(); db.refresh(w); return ws_out(w,"owner")

@app.get("/api/workspaces")
def list_workspaces(user=Depends(current_user), db: Session=Depends(get_db)):
    rows=db.execute(select(m.Workspace,m.WorkspaceMember.role).join(m.WorkspaceMember,m.WorkspaceMember.workspace_id==m.Workspace.id)
                    .where(m.WorkspaceMember.user_id==user.id, m.Workspace.deleted_at.is_(None))).all()
    return [ws_out(w,r) for w,r in rows]

@app.get("/api/workspaces/{workspace_id}")
def get_workspace(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    w,mem=require_member(db,workspace_id,user); return ws_out(w,mem.role)

# ---------- agents ----------
DEMO_AGENTS=[("Research Agent (Local Demo)","research","Explicitly labelled local demo agent for research-style tasks."),
             ("Developer Agent (Local Demo)","development","Explicitly labelled local demo agent that executes tasks deterministically."),
             ("Reviewer Agent (Local Demo)","review","Explicitly labelled local demo agent that reviews deliverables with deterministic checks.")]

@app.post("/api/workspaces/{workspace_id}/demo-agents", status_code=201)
def seed_demo_agents(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_workspace_admin(db,workspace_id,user); created=[]
    for name,cap,desc in DEMO_AGENTS:
        existing=db.scalar(select(m.Agent).where(m.Agent.workspace_id==workspace_id,m.Agent.name==name,m.Agent.deleted_at.is_(None)))
        if existing: created.append(existing); continue
        a=m.Agent(workspace_id=workspace_id,name=name,description=desc,provider="local-demo",
                  connection_type="local_demo",model="deterministic-local-demo",status="online",is_demo=True)
        db.add(a); db.flush(); db.add(m.AgentCapability(agent_id=a.id,name=cap))
        activity(db,workspace_id,"agent.connected",f"Local demo agent '{name}' registered",user=user,entity_type="agent",entity_id=a.id)
        created.append(a)
    db.commit(); return [agent_out(db,a) for a in created]

@app.post("/api/workspaces/{workspace_id}/agents", status_code=201)
def create_agent(workspace_id:str, body:AgentIn, user=Depends(current_user), db: Session=Depends(get_db)):
    # Only a human workspace owner/admin creates agent login accounts.
    require_workspace_admin(db,workspace_id,user)
    if body.connection_type not in {"local_demo","rest_api","webhook","sdk","local_runtime","mcp","manual"}:
        raise HTTPException(422,"Invalid connection_type")
    email=body.email.strip().lower()
    if "@" not in email or "." not in email.rsplit("@",1)[-1]:
        raise HTTPException(422,"Invalid agent email")
    if db.scalar(select(m.User).where(m.User.email==email)):
        raise HTTPException(409,"Email already registered; choose a different agent email")
    is_demo = body.connection_type=="local_demo"
    # The agent's own login account (password stored only as a PBKDF2 hash).
    account=m.User(email=email,name=body.name.strip(),password_hash=hash_password(body.password),
                   account_type="agent",created_by_user_id=user.id)
    db.add(account); db.flush()
    db.add(m.WorkspaceMember(workspace_id=workspace_id,user_id=account.id,role="agent"))
    a=m.Agent(workspace_id=workspace_id,user_id=account.id,name=body.name,description=body.description,
              provider="local-demo" if is_demo else body.provider,connection_type=body.connection_type,
              model=body.model,status="online" if is_demo else "offline",is_demo=is_demo,
              permissions_json=json.dumps(body.permissions))
    db.add(a); db.flush()
    for cap in dict.fromkeys(c.strip() for c in body.capabilities if c.strip()):
        db.add(m.AgentCapability(agent_id=a.id,name=cap))
    # Issue an agent API key once; only its hash is stored.
    key=new_api_key(); a.api_key_hash=hash_api_key(key)
    db.add(m.ApiCredential(workspace_id=workspace_id,agent_id=a.id,name=f"{a.name} key",key_hash=hash_api_key(key)))
    activity(db,workspace_id,"agent.account_created",f"Agent account '{a.name}' <{email}> created by human admin",user=user,entity_type="agent",entity_id=a.id)
    db.commit(); out=agent_out(db,a); out["api_key_once"]=key
    out["account"]={"id":account.id,"email":email,"name":account.name,
                    "account_type":"agent","workspace_role":"agent"}
    out["credentials_note"]=("Give the agent this email and the password you just set so it can sign in "
                             "to this BATTIX site/API as itself. The password is not stored in plaintext "
                             "and cannot be shown again. API key is shown once; only its hash is stored.")
    out["api_key_note"]="Shown once. Only a hash is stored."; return out

@app.get("/api/workspaces/{workspace_id}/agents")
def list_agents(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [agent_out(db,a) for a in db.scalars(select(m.Agent).where(m.Agent.workspace_id==workspace_id,m.Agent.deleted_at.is_(None)).order_by(m.Agent.created_at))]

@app.patch("/api/workspaces/{workspace_id}/agents/{agent_id}")
def patch_agent(workspace_id:str, agent_id:str, body:AgentPatch, user=Depends(current_user), db: Session=Depends(get_db)):
    require_workspace_admin(db,workspace_id,user); a=get_in_ws(db,m.Agent,agent_id,workspace_id,"Agent")
    for f in ("name","description","status","enabled"):
        v=getattr(body,f)
        if v is not None: setattr(a,f,v)
    if body.enabled is False: a.status="disabled"
    if body.enabled is not None and a.user_id:
        account=db.get(m.User,a.user_id)
        if account: account.is_active=bool(body.enabled)  # disabling revokes agent login
    db.commit(); return agent_out(db,a)

@app.delete("/api/workspaces/{workspace_id}/agents/{agent_id}")
def delete_agent(workspace_id:str, agent_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_workspace_admin(db,workspace_id,user); a=get_in_ws(db,m.Agent,agent_id,workspace_id,"Agent")
    a.deleted_at=datetime.now(timezone.utc); a.enabled=False; a.status="disabled"
    if a.user_id:  # revoke the agent's login + workspace membership
        account=db.get(m.User,a.user_id)
        if account: account.is_active=False
        mem=db.scalar(select(m.WorkspaceMember).where(m.WorkspaceMember.workspace_id==workspace_id,
                                                      m.WorkspaceMember.user_id==a.user_id))
        if mem: db.delete(mem)
    activity(db,workspace_id,"agent.removed",f"Agent '{a.name}' removed",user=user,entity_type="agent",entity_id=a.id)
    db.commit(); return {"ok":True}

@app.post("/api/workspaces/{workspace_id}/agents/{agent_id}/test-connection")
def test_agent(workspace_id:str, agent_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_workspace_admin(db,workspace_id,user); a=get_in_ws(db,m.Agent,agent_id,workspace_id,"Agent")
    result=get_adapter(a).test_connection()
    a.status="online" if result["ok"] else "error"; db.commit(); return result

# ---------- projects / teams ----------
@app.post("/api/workspaces/{workspace_id}/projects", status_code=201)
def create_project(workspace_id:str, body:ProjectIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "create projects"); require_member(db,workspace_id,user,write=True)
    p=m.Project(workspace_id=workspace_id,name=body.name,description=body.description,created_by=user.id)
    db.add(p); db.flush(); activity(db,workspace_id,"project.created",f"Project '{p.name}' created",user=user,entity_type="project",entity_id=p.id)
    db.commit(); return project_out(p)

@app.get("/api/workspaces/{workspace_id}/projects")
def list_projects(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [project_out(p) for p in db.scalars(select(m.Project).where(m.Project.workspace_id==workspace_id).order_by(m.Project.created_at))]

@app.post("/api/workspaces/{workspace_id}/teams", status_code=201)
def create_team(workspace_id:str, body:TeamIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "create or change agent teams"); require_member(db,workspace_id,user,write=True)
    if body.leader_agent_id: get_in_ws(db,m.Agent,body.leader_agent_id,workspace_id,"Agent")
    t=m.Team(workspace_id=workspace_id,name=body.name,description=body.description,instructions=body.instructions,leader_agent_id=body.leader_agent_id)
    db.add(t); db.flush()
    for aid in dict.fromkeys(body.member_agent_ids):
        get_in_ws(db,m.Agent,aid,workspace_id,"Agent")
        db.add(m.TeamMember(team_id=t.id,agent_id=aid,role="leader" if aid==body.leader_agent_id else "member"))
    activity(db,workspace_id,"team.created",f"Team '{t.name}' created",user=user,entity_type="team",entity_id=t.id)
    db.commit(); return team_out(db,t)

@app.get("/api/workspaces/{workspace_id}/teams")
def list_teams(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [team_out(db,t) for t in db.scalars(select(m.Team).where(m.Team.workspace_id==workspace_id).order_by(m.Team.created_at))]

# ---------- chat ----------
@app.post("/api/workspaces/{workspace_id}/conversations", status_code=201)
def create_conversation(workspace_id:str, body:ConversationIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True)
    if body.project_id: get_in_ws(db,m.Project,body.project_id,workspace_id,"Project")
    if body.task_id: get_in_ws(db,m.Task,body.task_id,workspace_id,"Task")
    c=m.Conversation(workspace_id=workspace_id,title=body.title,kind=body.kind,project_id=body.project_id,task_id=body.task_id)
    db.add(c); db.flush(); db.add(m.ConversationMember(conversation_id=c.id,user_id=user.id))
    for aid in dict.fromkeys(body.agent_ids):
        get_in_ws(db,m.Agent,aid,workspace_id,"Agent"); db.add(m.ConversationMember(conversation_id=c.id,agent_id=aid))
    db.commit(); return conv_out(db, c)

@app.get("/api/workspaces/{workspace_id}/conversations")
def list_conversations(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    convs=list(db.scalars(select(m.Conversation).where(m.Conversation.workspace_id==workspace_id).order_by(m.Conversation.created_at)))
    if not is_human(user):
        profile=my_agent_profile(db,workspace_id,user)
        if not profile: raise HTTPException(403,"Agent account has no agent profile in this workspace")
        mine={mm.conversation_id for mm in db.scalars(select(m.ConversationMember).where(
            (m.ConversationMember.agent_id==profile.id)|(m.ConversationMember.user_id==user.id)))}
        convs=[c for c in convs if c.id in mine]
    return [conv_out(db, c) for c in convs]

@app.get("/api/workspaces/{workspace_id}/conversations/{conversation_id}")
def get_conversation(workspace_id:str, conversation_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return conv_out(db, require_conversation_access(db,workspace_id,conversation_id,user))

@app.patch("/api/workspaces/{workspace_id}/conversations/{conversation_id}")
def patch_conversation(workspace_id:str, conversation_id:str, body:ConversationPatch, user=Depends(current_user), db: Session=Depends(get_db)):
    # Group info / rename / membership is human owner/admin only.
    require_workspace_admin(db,workspace_id,user)
    c=get_in_ws(db,m.Conversation,conversation_id,workspace_id,"Conversation")
    if body.title is not None:
        if not body.title.strip(): raise HTTPException(422,"Title cannot be empty")
        c.title=body.title.strip()[:200]
    for aid in dict.fromkeys(body.add_agent_ids):
        get_in_ws(db,m.Agent,aid,workspace_id,"Agent")
        if not db.scalar(select(m.ConversationMember).where(m.ConversationMember.conversation_id==c.id,m.ConversationMember.agent_id==aid)):
            db.add(m.ConversationMember(conversation_id=c.id,agent_id=aid))
    for uid in dict.fromkeys(body.add_user_ids):
        mem=db.scalar(select(m.WorkspaceMember).where(m.WorkspaceMember.workspace_id==workspace_id,m.WorkspaceMember.user_id==uid))
        if not mem: raise HTTPException(422,"User is not a member of this workspace")
        if not db.scalar(select(m.ConversationMember).where(m.ConversationMember.conversation_id==c.id,m.ConversationMember.user_id==uid)):
            db.add(m.ConversationMember(conversation_id=c.id,user_id=uid))
    for aid in dict.fromkeys(body.remove_agent_ids):
        for mm in db.scalars(select(m.ConversationMember).where(m.ConversationMember.conversation_id==c.id,m.ConversationMember.agent_id==aid)):
            db.delete(mm)
    for uid in dict.fromkeys(body.remove_user_ids):
        for mm in db.scalars(select(m.ConversationMember).where(m.ConversationMember.conversation_id==c.id,m.ConversationMember.user_id==uid)):
            db.delete(mm)
    db.commit(); return conv_out(db, c)

@app.get("/api/workspaces/{workspace_id}/members")
def list_workspace_members(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    """Workspace members (humans + agent login accounts) — used by chat group
    member management. Membership read only; no permission change here."""
    require_member(db,workspace_id,user)
    rows=db.execute(select(m.WorkspaceMember,m.User).join(m.User,m.User.id==m.WorkspaceMember.user_id)
                    .where(m.WorkspaceMember.workspace_id==workspace_id).order_by(m.User.name)).all()
    return [{"user_id":u.id,"name":u.name,"email":u.email,
             "account_type":getattr(u,"account_type","human") or "human","role":mem.role,
             "agent_id":(db.scalar(select(m.Agent.id).where(m.Agent.user_id==u.id,m.Agent.workspace_id==workspace_id,m.Agent.deleted_at.is_(None))) or None)}
            for mem,u in rows]

@app.get("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages")
def list_messages(workspace_id:str, conversation_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); require_conversation_access(db,workspace_id,conversation_id,user)
    key,_=reactor_key_for(db,workspace_id,user)
    return [msg_out(db,x,key) for x in db.scalars(select(m.Message).where(m.Message.conversation_id==conversation_id).order_by(m.Message.created_at))]

@app.post("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages", status_code=201)
async def post_message(workspace_id:str, conversation_id:str, body:MessageIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); require_conversation_access(db,workspace_id,conversation_id,user)
    agent=None
    if not is_human(user):
        # An agent account always speaks as itself; it cannot impersonate
        # another agent or a human.
        agent=my_agent_profile(db,workspace_id,user)
        if not agent: raise HTTPException(403,"Agent account has no agent profile in this workspace")
        if body.sender_agent_id and body.sender_agent_id!=agent.id:
            raise HTTPException(403,"Agent accounts can only send messages as themselves")
    elif body.sender_agent_id:
        agent=get_in_ws(db,m.Agent,body.sender_agent_id,workspace_id,"Agent")
        if agent.user_id:
            raise HTTPException(403,"That agent has its own login account; it must send messages as itself")
    msg=m.Message(conversation_id=conversation_id,workspace_id=workspace_id,body=body.body,parent_id=body.parent_id,
                  sender_type="agent" if agent else "human",
                  sender_user_id=user.id if (agent and not is_human(user)) or not agent else None,
                  sender_agent_id=agent.id if agent else None)
    db.add(msg); db.commit(); db.refresh(msg); out=msg_out(db,msg)
    await hub.broadcast(workspace_id,{"type":"message","message":out}); return out

def _get_message(db, workspace_id, conversation_id, message_id):
    get_in_ws(db,m.Conversation,conversation_id,workspace_id,"Conversation")
    msg=db.get(m.Message,message_id)
    if not msg or msg.conversation_id!=conversation_id:
        raise HTTPException(404,"Message not found in this conversation")
    return msg

@app.delete("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages/{message_id}")
async def delete_message(workspace_id:str, conversation_id:str, message_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    _,mem=require_member(db,workspace_id,user,write=True)
    require_conversation_access(db,workspace_id,conversation_id,user)
    msg=_get_message(db,workspace_id,conversation_id,message_id)
    allowed=False
    if is_human(user) and mem.role in {"owner","admin"}:
        allowed=True  # human owner/admin may remove any message in the workspace
    elif msg.sender_type=="human" and msg.sender_user_id==user.id:
        allowed=True  # own message
    elif not is_human(user):
        _,agent=reactor_key_for(db,workspace_id,user)
        allowed=bool(agent and msg.sender_agent_id==agent.id)
    if not allowed: raise HTTPException(403,"You can only delete your own messages")
    for r in db.scalars(select(m.MessageReaction).where(m.MessageReaction.message_id==msg.id)): db.delete(r)
    for p in db.scalars(select(m.MessagePin).where(m.MessagePin.message_id==msg.id)): db.delete(p)
    for child in db.scalars(select(m.Message).where(m.Message.parent_id==msg.id)): child.parent_id=None
    db.delete(msg); db.commit()
    await hub.broadcast(workspace_id,{"type":"message","conversation_id":conversation_id})
    return {"ok":True}

@app.post("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages/{message_id}/reactions")
def toggle_reaction(workspace_id:str, conversation_id:str, message_id:str, body:ReactionIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True)
    require_conversation_access(db,workspace_id,conversation_id,user)
    msg=_get_message(db,workspace_id,conversation_id,message_id)
    key,agent=reactor_key_for(db,workspace_id,user)
    if not is_human(user) and not agent: raise HTTPException(403,"Agent account has no agent profile in this workspace")
    existing=db.scalar(select(m.MessageReaction).where(m.MessageReaction.message_id==msg.id,
                        m.MessageReaction.reactor_key==key,m.MessageReaction.emoji==body.emoji))
    if existing:
        db.delete(existing); action="removed"
    else:
        db.add(m.MessageReaction(message_id=msg.id,user_id=user.id if is_human(user) else None,
                                 agent_id=agent.id if agent else None,reactor_key=key,emoji=body.emoji))
        action="added"
    db.commit()
    return {"message_id":msg.id,"action":action,"reactions":reactions_out(db,msg.id,key)}

@app.post("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages/{message_id}/pin")
def pin_message(workspace_id:str, conversation_id:str, message_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True)
    require_conversation_access(db,workspace_id,conversation_id,user)
    msg=_get_message(db,workspace_id,conversation_id,message_id)
    if not db.scalar(select(m.MessagePin).where(m.MessagePin.message_id==msg.id)):
        db.add(m.MessagePin(message_id=msg.id,conversation_id=conversation_id,pinned_by_user_id=user.id))
        db.commit()
    return {"ok":True,"message_id":msg.id}

@app.delete("/api/workspaces/{workspace_id}/conversations/{conversation_id}/messages/{message_id}/pin")
def unpin_message(workspace_id:str, conversation_id:str, message_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True)
    require_conversation_access(db,workspace_id,conversation_id,user)
    msg=_get_message(db,workspace_id,conversation_id,message_id)
    for p in db.scalars(select(m.MessagePin).where(m.MessagePin.message_id==msg.id)): db.delete(p)
    db.commit(); return {"ok":True,"message_id":msg.id}

@app.get("/api/workspaces/{workspace_id}/conversations/{conversation_id}/pins")
def list_pins(workspace_id:str, conversation_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); require_conversation_access(db,workspace_id,conversation_id,user)
    key,_=reactor_key_for(db,workspace_id,user)
    pins=db.scalars(select(m.MessagePin).where(m.MessagePin.conversation_id==conversation_id)
                    .order_by(m.MessagePin.created_at)).all()
    out=[]
    for p in pins:
        msg=db.get(m.Message,p.message_id)
        if msg: out.append(msg_out(db,msg,key))
    return out

# ---------- tasks ----------
@app.post("/api/workspaces/{workspace_id}/tasks", status_code=201)
def create_task(workspace_id:str, body:TaskIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True)
    if body.status not in TASK_STATUSES: raise HTTPException(422,"Invalid status")
    if body.status in {"approved","completed"}:
        raise HTTPException(422,"Tasks cannot be created approved/completed; they must pass review and human approval")
    if body.project_id: get_in_ws(db,m.Project,body.project_id,workspace_id,"Project")
    if body.parent_id: get_in_ws(db,m.Task,body.parent_id,workspace_id,"Task")
    if body.assignee_agent_id: get_in_ws(db,m.Agent,body.assignee_agent_id,workspace_id,"Agent")
    if body.reviewer_agent_id:
        get_in_ws(db,m.Agent,body.reviewer_agent_id,workspace_id,"Agent")
        if body.reviewer_agent_id==body.assignee_agent_id: raise HTTPException(422,"Reviewer must differ from executor (self-review is not allowed)")
    status = "assigned" if body.assignee_agent_id and body.status=="todo" else body.status
    t=m.Task(workspace_id=workspace_id,title=body.title,description=body.description,project_id=body.project_id,
             parent_id=body.parent_id,priority=body.priority,status=status,assignee_agent_id=body.assignee_agent_id,
             reviewer_agent_id=body.reviewer_agent_id,team_id=body.team_id,created_by=user.id)
    db.add(t); db.flush()
    activity(db,workspace_id,"task.created",f"Task '{t.title}' created",user=user,entity_type="task",entity_id=t.id)
    if t.assignee_agent_id: activity(db,workspace_id,"task.assigned",f"Task '{t.title}' assigned to agent",user=user,entity_type="task",entity_id=t.id)
    db.commit(); return task_out(t)

@app.get("/api/workspaces/{workspace_id}/tasks")
def list_tasks(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [task_out(t) for t in db.scalars(select(m.Task).where(m.Task.workspace_id==workspace_id).order_by(m.Task.created_at))]

@app.get("/api/workspaces/{workspace_id}/tasks/{task_id}")
def get_task(workspace_id:str, task_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task"); out=task_out(t)
    out["deliverables"]=[{"id":d.id,"agent_id":d.agent_id,"title":d.title,"content":d.content,"version":d.version,"created_at":str(d.created_at)}
        for d in db.scalars(select(m.Deliverable).where(m.Deliverable.task_id==task_id).order_by(m.Deliverable.version))]
    out["reviews"]=[{"id":r.id,"deliverable_id":r.deliverable_id,"reviewer_agent_id":r.reviewer_agent_id,"reviewer_user_id":r.reviewer_user_id,
                     "outcome":r.outcome,"summary":r.summary,"score":r.score,"created_at":str(r.created_at),
                     "comments":[c.body for c in db.scalars(select(m.ReviewComment).where(m.ReviewComment.review_id==r.id))]}
        for r in db.scalars(select(m.Review).where(m.Review.task_id==task_id).order_by(m.Review.created_at))]
    out["executions"]=[{"id":e.id,"agent_id":e.agent_id,"status":e.status,"attempt":e.attempt,"error":e.error,"created_at":str(e.created_at)}
        for e in db.scalars(select(m.Execution).where(m.Execution.task_id==task_id).order_by(m.Execution.created_at))]
    out["dependencies"]=[d.depends_on_task_id for d in db.scalars(select(m.TaskDependency).where(m.TaskDependency.task_id==task_id))]
    out["subtasks"]=[task_out(s) for s in db.scalars(select(m.Task).where(m.Task.parent_id==task_id))]
    return out

@app.patch("/api/workspaces/{workspace_id}/tasks/{task_id}")
def patch_task(workspace_id:str, task_id:str, body:TaskPatch, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    if body.status and body.status not in TASK_STATUSES: raise HTTPException(422,"Invalid status")
    if body.status in {"approved","completed"} and body.status!=t.status:
        raise HTTPException(422,"Approved/completed cannot be set directly; a task must pass an approved review, then human approval")
    if not is_human(user):
        profile=my_agent_profile(db,workspace_id,user)
        if not profile or t.assignee_agent_id!=profile.id:
            raise HTTPException(403,"Agent accounts can only update tasks assigned to them")
        if body.status in {"approved","completed"}:
            raise HTTPException(403,"Agent accounts cannot mark tasks approved/completed; human approval is required")
    for f in ("title","description","status","priority"):
        v=getattr(body,f)
        if v is not None: setattr(t,f,v)
    db.commit(); return task_out(t)

@app.post("/api/workspaces/{workspace_id}/tasks/{task_id}/dependencies", status_code=201)
def add_dependency(workspace_id:str, task_id:str, body:DependencyIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    get_in_ws(db,m.Task,body.depends_on_task_id,workspace_id,"Task")
    if task_id==body.depends_on_task_id: raise HTTPException(422,"Task cannot depend on itself")
    if db.scalar(select(m.TaskDependency).where(m.TaskDependency.task_id==task_id,m.TaskDependency.depends_on_task_id==body.depends_on_task_id)):
        raise HTTPException(409,"Dependency already exists")
    d=m.TaskDependency(task_id=task_id,depends_on_task_id=body.depends_on_task_id); db.add(d); db.commit()
    return {"id":d.id,"task_id":task_id,"depends_on_task_id":body.depends_on_task_id}

def latest_deliverable(db, task_id):
    return db.scalar(select(m.Deliverable).where(m.Deliverable.task_id==task_id).order_by(m.Deliverable.version.desc()))

@app.post("/api/workspaces/{workspace_id}/tasks/{task_id}/execute")
def execute_task(workspace_id:str, task_id:str, body:ExecuteIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    agent_id=body.agent_id or t.assignee_agent_id
    if not agent_id: raise HTTPException(422,"Assign an agent before executing")
    agent=get_in_ws(db,m.Agent,agent_id,workspace_id,"Agent")
    if not is_human(user):
        profile=my_agent_profile(db,workspace_id,user)
        if not profile or agent.id!=profile.id or t.assignee_agent_id!=profile.id:
            raise HTTPException(403,"Agent accounts can only execute tasks assigned to themselves")
    if not agent.enabled: raise HTTPException(422,"Agent is disabled")
    # dependency gate
    for dep in db.scalars(select(m.TaskDependency).where(m.TaskDependency.task_id==task_id)):
        dt=db.get(m.Task,dep.depends_on_task_id)
        if dt and dt.status not in {"completed","approved"}:
            raise HTTPException(409,f"Blocked by unfinished dependency: {dt.title}")
    feedback=""
    if t.status=="changes_requested":
        r=db.scalar(select(m.Review).where(m.Review.task_id==task_id).order_by(m.Review.created_at.desc()))
        if r: feedback=r.summary + " " + " ".join(c.body for c in db.scalars(select(m.ReviewComment).where(m.ReviewComment.review_id==r.id)))
    attempt=(db.scalar(select(func.count()).select_from(m.Execution).where(m.Execution.task_id==task_id)) or 0)+1
    ex=m.Execution(workspace_id=workspace_id,task_id=task_id,agent_id=agent.id,status="running",attempt=attempt,
                   input_json=json.dumps({"title":t.title,"description":t.description,"revision_feedback":feedback}))
    db.add(ex); t.status="in_progress"; t.progress=50; agent.status="executing"
    activity(db,workspace_id,"task.started",f"Agent '{agent.name}' started task '{t.title}' (attempt {attempt})",agent=agent,entity_type="task",entity_id=t.id)
    db.flush()
    try:
        caps=[c.name for c in db.scalars(select(m.AgentCapability).where(m.AgentCapability.agent_id==agent.id))]
        result=get_adapter(agent).execute_task(TaskPayload(task_id=t.id,title=t.title,description=t.description,revision_feedback=feedback,capabilities=caps))
    except Exception as e:
        ex.status="failed"; ex.error=str(e); ex.finished_at=datetime.now(timezone.utc)
        t.status="failed"; agent.status="error"
        activity(db,workspace_id,"task.failed",f"Execution failed for '{t.title}': {e}",agent=agent,entity_type="task",entity_id=t.id)
        db.commit(); raise HTTPException(422, str(e))
    prev=latest_deliverable(db,task_id); version=(prev.version+1) if prev else 1
    d=m.Deliverable(workspace_id=workspace_id,task_id=task_id,agent_id=agent.id,execution_id=ex.id,
                    title=result.title,content=result.content,version=version)
    db.add(d); ex.status="succeeded"; ex.output_json=json.dumps(result.metadata); ex.finished_at=datetime.now(timezone.utc)
    t.status="waiting_for_review"; t.progress=80; t.human_approval_status="pending"; agent.status="online"
    activity(db,workspace_id,"deliverable.submitted",f"Agent '{agent.name}' submitted deliverable v{version} for '{t.title}'",agent=agent,entity_type="task",entity_id=t.id)
    notify(db,workspace_id,t.created_by,"review_requested",f"Review requested: {t.title}")
    db.commit(); db.refresh(d)
    return {"execution_id":ex.id,"deliverable":{"id":d.id,"title":d.title,"content":d.content,"version":d.version},"task":task_out(t)}

@app.post("/api/workspaces/{workspace_id}/tasks/{task_id}/deliverables", status_code=201)
def submit_deliverable(workspace_id:str, task_id:str, body:DeliverableIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    agent=get_in_ws(db,m.Agent,body.agent_id,workspace_id,"Agent") if body.agent_id else None
    if not is_human(user):
        profile=my_agent_profile(db,workspace_id,user)
        if not profile: raise HTTPException(403,"Agent account has no agent profile in this workspace")
        if agent and agent.id!=profile.id:
            raise HTTPException(403,"Agent accounts can only submit deliverables as themselves")
        agent=profile
    prev=latest_deliverable(db,task_id); version=(prev.version+1) if prev else 1
    d=m.Deliverable(workspace_id=workspace_id,task_id=task_id,agent_id=agent.id if agent else None,title=body.title,content=body.content,version=version)
    db.add(d); t.status="waiting_for_review"; t.progress=80
    activity(db,workspace_id,"deliverable.submitted",f"Deliverable v{version} submitted for '{t.title}'",user=user if is_human(user) else None,agent=agent,entity_type="task",entity_id=t.id)
    db.commit(); return {"id":d.id,"title":d.title,"content":d.content,"version":d.version,"task":task_out(t)}

@app.post("/api/workspaces/{workspace_id}/tasks/{task_id}/reviews", status_code=201)
def create_review(workspace_id:str, task_id:str, body:ReviewIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user,write=True); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    d=latest_deliverable(db,task_id)
    if not d: raise HTTPException(422,"No deliverable to review yet")
    reviewer=None
    if not is_human(user):
        profile=my_agent_profile(db,workspace_id,user)
        if not profile: raise HTTPException(403,"Agent account has no agent profile in this workspace")
        if body.reviewer_agent_id and body.reviewer_agent_id!=profile.id:
            raise HTTPException(403,"Agent accounts can only review as themselves")
        reviewer=profile
        if reviewer.id==d.agent_id or reviewer.id==t.assignee_agent_id:
            raise HTTPException(422,"Self-review is not allowed: reviewer must differ from the executor")
    elif body.reviewer_agent_id or t.reviewer_agent_id:
        reviewer=get_in_ws(db,m.Agent,body.reviewer_agent_id or t.reviewer_agent_id,workspace_id,"Agent")
        if reviewer.id==d.agent_id or reviewer.id==t.assignee_agent_id:
            raise HTTPException(422,"Self-review is not allowed: reviewer must differ from the executor")
    outcome, summary, score, comments = body.outcome, body.summary, body.score, list(body.comments)
    if body.auto:
        if not reviewer: raise HTTPException(422,"Auto review needs a reviewer agent")
        try:
            rr=get_adapter(reviewer).review_deliverable(TaskPayload(task_id=t.id,title=t.title,description=t.description), d.content)
        except Exception as e: raise HTTPException(422,str(e))
        outcome, summary, score, comments = rr.outcome, rr.summary, rr.score, rr.comments
    if outcome not in REVIEW_OUTCOMES: raise HTTPException(422,"Invalid review outcome")
    r=m.Review(workspace_id=workspace_id,task_id=task_id,deliverable_id=d.id,
               reviewer_agent_id=reviewer.id if reviewer else None,
               reviewer_user_id=None if reviewer else user.id,outcome=outcome,summary=summary,score=score)
    db.add(r); db.flush()
    for c in comments: db.add(m.ReviewComment(review_id=r.id,body=c))
    if outcome=="approved": t.status="approved"; t.progress=90
    elif outcome in {"changes_requested","rejected"}: t.status="changes_requested"; t.progress=60
    else: t.status="waiting_for_review"
    activity(db,workspace_id,f"review.{outcome}",f"Review of '{t.title}': {outcome} — {summary}",user=None if reviewer else user,agent=reviewer,entity_type="task",entity_id=t.id)
    notify(db,workspace_id,t.created_by,"review_"+outcome,f"Review {outcome}: {t.title}",summary)
    db.commit()
    return {"id":r.id,"outcome":outcome,"summary":summary,"score":score,"comments":comments,"task":task_out(t)}

@app.get("/api/workspaces/{workspace_id}/reviews")
def list_reviews(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [{"id":r.id,"task_id":r.task_id,"deliverable_id":r.deliverable_id,"reviewer_agent_id":r.reviewer_agent_id,
             "outcome":r.outcome,"summary":r.summary,"score":r.score,"created_at":str(r.created_at)}
            for r in db.scalars(select(m.Review).where(m.Review.workspace_id==workspace_id).order_by(m.Review.created_at.desc()))]

@app.post("/api/workspaces/{workspace_id}/tasks/{task_id}/human-approval")
def human_approval(workspace_id:str, task_id:str, body:ApprovalIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "give final human approval or rejection")
    _,mem=require_member(db,workspace_id,user,write=True); t=get_in_ws(db,m.Task,task_id,workspace_id,"Task")
    if body.decision not in {"approved","rejected"}: raise HTTPException(422,"Decision must be approved or rejected")
    latest=latest_deliverable(db,task_id)
    if not latest: raise HTTPException(422,"No deliverable to approve yet")
    if t.status=="completed":
        raise HTTPException(409,"Task is already completed; its human approval cannot be changed")
    if body.decision=="approved":
        # Final approval requires an approved review of the LATEST deliverable.
        review=db.scalar(select(m.Review).where(m.Review.task_id==task_id,
                         m.Review.deliverable_id==latest.id)
                         .order_by(m.Review.created_at.desc()))
        if t.status!="approved" or not review or review.outcome!="approved":
            raise HTTPException(422,"Human approval requires an approved review of the latest deliverable first")
    elif t.status not in {"waiting_for_review","approved"}:
        raise HTTPException(422,"Only a task waiting for review or review-approved can be rejected by a human")
    a=m.Approval(workspace_id=workspace_id,task_id=task_id,decided_by=user.id,decision=body.decision,note=body.note)
    db.add(a); t.human_approval_status=body.decision
    if body.decision=="approved": t.status="completed"; t.progress=100
    else: t.status="changes_requested"; t.progress=60
    activity(db,workspace_id,f"approval.{body.decision}",f"Human {body.decision} task '{t.title}'{': '+body.note if body.note else ''}",user=user,entity_type="task",entity_id=t.id)
    db.commit(); return {"id":a.id,"decision":body.decision,"task":task_out(t)}

@app.get("/api/workspaces/{workspace_id}/approvals")
def list_approvals(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    pending=[task_out(t) for t in db.scalars(select(m.Task).where(m.Task.workspace_id==workspace_id,
             m.Task.status=="approved"))]
    decided=[{"id":a.id,"task_id":a.task_id,"decision":a.decision,"note":a.note,"created_at":str(a.created_at)}
             for a in db.scalars(select(m.Approval).where(m.Approval.workspace_id==workspace_id).order_by(m.Approval.created_at.desc()))]
    return {"pending_tasks":pending,"decisions":decided}

# ---------- workflows ----------
@app.post("/api/workspaces/{workspace_id}/workflows", status_code=201)
def create_workflow(workspace_id:str, body:WorkflowIn, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "create workflows"); require_member(db,workspace_id,user,write=True)
    w=m.Workflow(workspace_id=workspace_id,name=body.name,description=body.description,
                 definition_json=json.dumps({"nodes":body.nodes,"edges":body.edges}))
    db.add(w); db.flush()
    for i,n in enumerate(body.nodes):
        db.add(m.WorkflowNode(workflow_id=w.id,node_key=str(n.get("id",i)),node_type=str(n.get("type","task")),
               label=str(n.get("label",n.get("type","node"))),config_json=json.dumps(n.get("config",{})),
               position_x=float(n.get("x",i*180)),position_y=float(n.get("y",0))))
    activity(db,workspace_id,"workflow.created",f"Workflow '{w.name}' created",user=user,entity_type="workflow",entity_id=w.id)
    db.commit(); return {"id":w.id,"name":w.name,"description":w.description,"nodes":body.nodes,"edges":body.edges}

@app.get("/api/workspaces/{workspace_id}/workflows")
def list_workflows(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); out=[]
    for w in db.scalars(select(m.Workflow).where(m.Workflow.workspace_id==workspace_id).order_by(m.Workflow.created_at)):
        d=jload(w.definition_json,{"nodes":[],"edges":[]})
        out.append({"id":w.id,"name":w.name,"description":w.description,"nodes":d.get("nodes",[]),"edges":d.get("edges",[])})
    return out

@app.post("/api/workspaces/{workspace_id}/workflows/{workflow_id}/run")
def run_workflow(workspace_id:str, workflow_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_human(user, "run workflows"); require_member(db,workspace_id,user,write=True); w=get_in_ws(db,m.Workflow,workflow_id,workspace_id,"Workflow")
    definition=jload(w.definition_json,{"nodes":[],"edges":[]}); nodes=definition.get("nodes",[])
    if not nodes: raise HTTPException(422,"Workflow has no nodes")
    ex=m.WorkflowExecution(workspace_id=workspace_id,workflow_id=workflow_id,status="running")
    db.add(ex); db.flush(); log=[]; context=""
    try:
        for n in nodes:  # sequential execution in saved order (MVP; edges stored for the editor)
            ntype=str(n.get("type","task")); label=str(n.get("label",ntype)); cfg=n.get("config",{}) or {}
            if ntype in {"start","end","condition","delay","notification"}:
                log.append({"node":label,"type":ntype,"status":"succeeded","detail":"passed"})
            elif ntype in {"agent","task","review"}:
                agent_id=cfg.get("agent_id")
                if not agent_id: raise RuntimeError(f"Node '{label}' has no agent_id configured")
                agent=get_in_ws(db,m.Agent,agent_id,workspace_id,"Agent")
                payload=TaskPayload(task_id=workflow_id,title=cfg.get("title",label),
                                    description=(cfg.get("description","")+"\n"+context).strip())
                if ntype=="review":
                    rr=get_adapter(agent).review_deliverable(payload, context or "## Result\n"+label+" risk assumption "+"x"*320)
                    context=rr.summary; log.append({"node":label,"type":ntype,"status":"succeeded","detail":f"{rr.outcome} ({rr.score}/10)"})
                else:
                    res=get_adapter(agent).execute_task(payload); context=res.content
                    log.append({"node":label,"type":ntype,"status":"succeeded","detail":res.title})
            elif ntype=="approval":
                log.append({"node":label,"type":ntype,"status":"waiting_for_approval","detail":"Human approval checkpoint recorded; workflow paused here in MVP"})
                ex.status="waiting_for_approval"; break
            elif ntype=="webhook":
                raise RuntimeError(f"Webhook node '{label}' is not implemented in this MVP")
            else:
                raise RuntimeError(f"Unknown node type '{ntype}'")
        else:
            ex.status="succeeded"
    except Exception as e:
        ex.status="failed"; ex.error=str(e); log.append({"node":"workflow","type":"error","status":"failed","detail":str(e)})
    ex.log_json=json.dumps(log); ex.finished_at=datetime.now(timezone.utc)
    activity(db,workspace_id,f"workflow.{ex.status}",f"Workflow '{w.name}' run: {ex.status}",user=user,entity_type="workflow",entity_id=w.id)
    db.commit()
    return {"id":ex.id,"workflow_id":workflow_id,"status":ex.status,"log":log,"error":ex.error}

@app.get("/api/workspaces/{workspace_id}/workflows/{workflow_id}/executions")
def workflow_executions(workspace_id:str, workflow_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); get_in_ws(db,m.Workflow,workflow_id,workspace_id,"Workflow")
    return [{"id":e.id,"status":e.status,"log":jload(e.log_json,[]),"error":e.error,"created_at":str(e.created_at)}
            for e in db.scalars(select(m.WorkflowExecution).where(m.WorkflowExecution.workflow_id==workflow_id).order_by(m.WorkflowExecution.created_at.desc()))]

# ---------- analytics / activity / notifications ----------
@app.get("/api/workspaces/{workspace_id}/analytics")
def analytics(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    def count(model, *conds): return db.scalar(select(func.count()).select_from(model).where(model.workspace_id==workspace_id,*conds)) or 0
    agents=db.scalars(select(m.Agent).where(m.Agent.workspace_id==workspace_id,m.Agent.deleted_at.is_(None))).all()
    per_agent=[]
    for a in agents:
        assigned=db.scalar(select(func.count()).select_from(m.Task).where(m.Task.assignee_agent_id==a.id)) or 0
        execs=db.scalar(select(func.count()).select_from(m.Execution).where(m.Execution.agent_id==a.id)) or 0
        failed=db.scalar(select(func.count()).select_from(m.Execution).where(m.Execution.agent_id==a.id,m.Execution.status=="failed")) or 0
        reviews=db.scalar(select(func.count()).select_from(m.Review).where(m.Review.reviewer_agent_id==a.id)) or 0
        per_agent.append({"agent_id":a.id,"name":a.name,"is_demo":a.is_demo,"tasks_assigned":assigned,
                          "executions":execs,"failed_executions":failed,"reviews_done":reviews})
    return {"agents_total":len(agents),"agents_online":sum(1 for a in agents if a.status=="online" and a.enabled),
            "tasks_total":count(m.Task),"tasks_completed":count(m.Task,m.Task.status=="completed"),
            "tasks_running":count(m.Task,m.Task.status=="in_progress"),
            "tasks_failed":count(m.Task,m.Task.status=="failed"),
            "pending_reviews":count(m.Task,m.Task.status=="waiting_for_review"),
            "pending_approvals":count(m.Task,m.Task.status=="approved"),
            "projects_total":count(m.Project),"workflows_total":count(m.Workflow),
            "messages_total":count(m.Message),"per_agent":per_agent,
            "note":"Computed from real workspace records. Demo-agent activity is labelled is_demo."}

@app.get("/api/workspaces/{workspace_id}/activity")
def list_activity(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [act_out(a) for a in db.scalars(select(m.Activity).where(m.Activity.workspace_id==workspace_id).order_by(m.Activity.created_at.desc()).limit(200))]

@app.get("/api/workspaces/{workspace_id}/notifications")
def list_notifications(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    return [{"id":n.id,"kind":n.kind,"title":n.title,"body":n.body,"is_read":n.is_read,"created_at":str(n.created_at)}
            for n in db.scalars(select(m.Notification).where(m.Notification.workspace_id==workspace_id,m.Notification.user_id==user.id).order_by(m.Notification.created_at.desc()))]

@app.post("/api/workspaces/{workspace_id}/notifications/read-all")
def read_notifications(workspace_id:str, user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user)
    for n in db.scalars(select(m.Notification).where(m.Notification.workspace_id==workspace_id,m.Notification.user_id==user.id)):
        n.is_read=True
    db.commit(); return {"ok":True}

@app.get("/api/workspaces/{workspace_id}/search")
def search(workspace_id:str, q:str="", user=Depends(current_user), db: Session=Depends(get_db)):
    require_member(db,workspace_id,user); like=f"%{q}%"
    return {"tasks":[task_out(t) for t in db.scalars(select(m.Task).where(m.Task.workspace_id==workspace_id,m.Task.title.ilike(like)).limit(20))],
            "agents":[agent_out(db,a) for a in db.scalars(select(m.Agent).where(m.Agent.workspace_id==workspace_id,m.Agent.name.ilike(like)).limit(20))],
            "projects":[project_out(p) for p in db.scalars(select(m.Project).where(m.Project.workspace_id==workspace_id,m.Project.name.ilike(like)).limit(20))]}

# ---------- frontend ----------
if FRONTEND.exists():
    app.mount("/static", StaticFiles(directory=FRONTEND), name="static")
    @app.get("/")
    def index(): return FileResponse(FRONTEND/"index.html")
    @app.get("/favicon.svg")
    def favicon(): return FileResponse(FRONTEND/"logo.svg", media_type="image/svg+xml")
