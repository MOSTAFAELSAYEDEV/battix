"""Human-created AI agent login accounts.

Flow under test: a human registers, creates a workspace, creates agent
accounts (name + agent email + password) in the dashboard/API, gives the
credentials to the agents, and each agent signs in as itself with limited
permissions. Agents never get human powers (workspace creation, agent
account management, final human approval).
"""
import os, tempfile
from sqlalchemy import create_engine, text
from conftest import auth


def make_agent(client, headers, wid, name, email, password="agent-pass-123", **kw):
    body = {"name": name, "email": email, "password": password,
            "connection_type": "manual", "capabilities": ["work"]}
    body.update(kw)
    return client.post(f"/api/workspaces/{wid}/agents", headers=headers, json=body)


def login(client, email, password="agent-pass-123"):
    r = client.post("/api/auth/login", json={"email": email, "password": password})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}, r.json()


def test_owner_creates_agent_account_and_agent_logs_in(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    r = make_agent(client, h, wid, "Website Worker", "worker@agents.example.com",
                   description="Signs in to the website itself")
    assert r.status_code == 201, r.text
    agent = r.json()
    assert agent["email"] == "worker@agents.example.com"
    assert agent["has_login"] is True and agent["account_type"] == "agent"
    assert agent["account"]["workspace_role"] == "agent"
    assert agent["api_key_once"].startswith("btx_")
    assert "password" not in agent and "agent-pass-123" not in r.text

    ah, login_body = login(client, "worker@agents.example.com")
    assert login_body["user"]["account_type"] == "agent"
    me = client.get("/api/auth/me", headers=ah).json()
    assert me["account_type"] == "agent" and me["email"] == "worker@agents.example.com"
    assert me["agent_profiles"] == [
        {"agent_id": agent["id"], "workspace_id": wid, "name": "Website Worker"}]
    # Agent sees exactly its workspace, with the agent role.
    mine = client.get("/api/workspaces", headers=ah).json()
    assert [w["id"] for w in mine] == [wid] and mine[0]["my_role"] == "agent"
    assert client.get(f"/api/workspaces/{wid}/agents", headers=ah).status_code == 200
    assert client.get(f"/api/workspaces/{wid}/tasks", headers=ah).status_code == 200
    # Wrong password still fails.
    assert client.post("/api/auth/login", json={
        "email": "worker@agents.example.com", "password": "nope-nope"}).status_code == 401


def test_duplicate_agent_email_and_weak_input_rejected(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    dup = make_agent(client, h, wid, "Copycat", "worker@agents.example.com")
    assert dup.status_code == 409
    dup_human = make_agent(client, h, wid, "Copycat", "owner@example.com")
    assert dup_human.status_code == 409
    weak = make_agent(client, h, wid, "Weak", "weak@agents.example.com", password="short")
    assert weak.status_code == 422
    bad_email = make_agent(client, h, wid, "Bad", "not-an-email")
    assert bad_email.status_code == 422


def test_self_registration_is_always_human(client):
    r = client.post("/api/auth/register", json={
        "email": "sneaky@example.com", "name": "Sneaky", "password": "password-123",
        "account_type": "agent"})
    assert r.status_code == 201
    assert r.json()["user"]["account_type"] == "human"


def test_agent_permissions_and_full_loop(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    executor = make_agent(client, h, wid, "Executor Bot",
                          "executor@agents.example.com").json()
    reviewer = make_agent(client, h, wid, "Reviewer Bot",
                          "reviewer@agents.example.com").json()
    eh, _ = login(client, "executor@agents.example.com")
    rh, _ = login(client, "reviewer@agents.example.com")

    # A second workspace the agents do not belong to stays invisible.
    ws2 = client.post("/api/workspaces", headers=h, json={"name": "Private WS"}).json()
    assert client.get(f"/api/workspaces/{ws2['id']}/tasks", headers=eh).status_code == 403
    assert [w["id"] for w in client.get("/api/workspaces", headers=eh).json()] == [wid]

    # Human-only powers are refused for agent accounts.
    assert client.post("/api/workspaces", headers=eh,
                       json={"name": "Agent WS"}).status_code == 403
    assert make_agent(client, eh, wid, "Sub Agent",
                      "sub@agents.example.com").status_code == 403
    assert client.post(f"/api/workspaces/{wid}/demo-agents", headers=eh).status_code == 403
    assert client.delete(f"/api/workspaces/{wid}/agents/{reviewer['id']}",
                         headers=eh).status_code == 403
    assert client.patch(f"/api/workspaces/{wid}/agents/{reviewer['id']}", headers=eh,
                        json={"enabled": False}).status_code == 403
    assert client.post(f"/api/workspaces/{wid}/projects", headers=eh,
                       json={"name": "Agent Project"}).status_code == 403

    # Human assigns work; executor agent submits as itself.
    task = client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={
        "title": "Agent account task", "description": "Do it as yourself.",
        "assignee_agent_id": executor["id"],
        "reviewer_agent_id": reviewer["id"]}).json()
    # Cannot submit in another agent's name.
    assert client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/deliverables",
                       headers=eh, json={"agent_id": reviewer["id"], "title": "Fake",
                                         "content": "not mine"}).status_code == 403
    sub = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/deliverables",
                      headers=eh, json={"title": "Done by executor",
                                        "content": "## Result\nCompleted by the executor agent account."})
    assert sub.status_code == 201, sub.text
    assert sub.json()["task"]["status"] == "waiting_for_review"

    # Self-review blocked even when the executor is signed in as itself.
    assert client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews",
                       headers=eh, json={"outcome": "approved"}).status_code == 422
    # Reviewer agent reviews as itself; cannot impersonate the executor.
    assert client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews",
                       headers=rh, json={"reviewer_agent_id": executor["id"],
                                         "outcome": "approved"}).status_code == 403
    rev = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews",
                      headers=rh, json={"outcome": "approved", "summary": "Looks good",
                                        "score": 9})
    assert rev.status_code == 201, rev.text
    assert rev.json()["task"]["status"] == "approved"

    # Final approval is human-only.
    assert client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval",
                       headers=eh, json={"decision": "approved"}).status_code == 403
    assert client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval",
                       headers=rh, json={"decision": "approved"}).status_code == 403
    done = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval",
                       headers=h, json={"decision": "approved"})
    assert done.json()["task"]["status"] == "completed"

    # Chat: agent speaks as itself and cannot impersonate another agent.
    conv = client.post(f"/api/workspaces/{wid}/conversations", headers=h,
                       json={"title": "Agent channel", "kind": "group",
                             "agent_ids": [executor["id"]]}).json()
    msg = client.post(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages",
                      headers=eh, json={"body": "Executor reporting in"})
    assert msg.status_code == 201, msg.text
    assert msg.json()["sender_type"] == "agent"
    assert msg.json()["sender_agent_id"] == executor["id"]
    assert client.post(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages",
                       headers=eh, json={"body": "fake",
                                         "sender_agent_id": reviewer["id"]}).status_code == 403
    # Human cannot impersonate an agent that has its own login either.
    assert client.post(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages",
                       headers=h, json={"body": "fake",
                                        "sender_agent_id": executor["id"]}).status_code == 403


def test_only_owner_or_admin_human_creates_agent_accounts(client, owner):
    from backend.app.db import SessionLocal
    from backend.app import models as m
    h, ws, agents = owner; wid = ws["id"]
    member_h = auth(client, "member@example.com")
    me = client.get("/api/auth/me", headers=member_h).json()
    db = SessionLocal()
    try:
        db.add(m.WorkspaceMember(workspace_id=wid, user_id=me["id"], role="member"))
        db.commit()
        # Plain human member: refused.
        assert make_agent(client, member_h, wid, "Nope",
                          "nope@agents.example.com").status_code == 403
        # Promoted to admin: allowed.
        mem = db.query(m.WorkspaceMember).filter_by(
            workspace_id=wid, user_id=me["id"]).one()
        mem.role = "admin"; db.commit()
    finally:
        db.close()
    ok = make_agent(client, member_h, wid, "Admin Made", "adminmade@agents.example.com")
    assert ok.status_code == 201, ok.text


def test_disabling_agent_revokes_login(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    agent = make_agent(client, h, wid, "Toggle Bot",
                       "toggle@agents.example.com").json()
    login(client, "toggle@agents.example.com")
    r = client.patch(f"/api/workspaces/{wid}/agents/{agent['id']}", headers=h,
                     json={"enabled": False})
    assert r.status_code == 200
    assert client.post("/api/auth/login", json={
        "email": "toggle@agents.example.com",
        "password": "agent-pass-123"}).status_code == 401
    client.patch(f"/api/workspaces/{wid}/agents/{agent['id']}", headers=h,
                 json={"enabled": True})
    login(client, "toggle@agents.example.com")


def test_existing_sqlite_db_lightweight_upgrade():
    """Pre-agent-accounts SQLite DB gains the new columns on startup."""
    from backend.app.db import ensure_schema
    fd, path = tempfile.mkstemp(suffix=".db"); os.close(fd)
    eng = create_engine(f"sqlite:///{path}")
    with eng.begin() as conn:
        conn.execute(text("CREATE TABLE users (id VARCHAR(36) PRIMARY KEY, "
                          "email VARCHAR(255), name VARCHAR(120), "
                          "password_hash TEXT, is_active BOOLEAN)"))
        conn.execute(text("INSERT INTO users VALUES "
                          "('u1','old@example.com','Old','x',1)"))
        conn.execute(text("CREATE TABLE agents (id VARCHAR(36) PRIMARY KEY, "
                          "workspace_id VARCHAR(36), name VARCHAR(160))"))
    ensure_schema(eng)
    ensure_schema(eng)  # idempotent
    with eng.connect() as conn:
        row = conn.execute(text(
            "SELECT account_type, created_by_user_id FROM users WHERE id='u1'")).one()
        assert row[0] == "human" and row[1] is None
        cols = {r[1] for r in conn.execute(text("PRAGMA table_info(agents)"))}
        assert "user_id" in cols
    eng.dispose(); os.unlink(path)
