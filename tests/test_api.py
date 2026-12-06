from conftest import auth

def test_health_and_frontend(client):
    assert client.get("/health").json()["status"] == "ok"
    r = client.get("/"); assert r.status_code == 200 and "BATTIX" in r.text
    assert client.get("/static/app.js").status_code == 200
    assert client.get("/static/styles.css").status_code == 200
    assert client.get("/favicon.svg").status_code == 200

def test_integrations_honest(client):
    data = client.get("/api/integrations/status").json()["integrations"]
    by = {i["provider"]: i["status"] for i in data}
    assert by["instinct"] == "not_integrated" and by["Muse"] == "not_integrated"
    assert by["local_demo"] == "available"

def test_auth_login_and_bad_password(client, owner):
    h, ws, agents = owner
    assert client.get("/api/auth/me", headers=h).json()["email"] == "owner@example.com"
    assert client.post("/api/auth/login", json={"email": "owner@example.com", "password": "wrong-password"}).status_code == 401
    r = client.post("/api/auth/login", json={"email": "owner@example.com", "password": "password-123"})
    assert r.status_code == 200 and r.json()["token"]
    assert client.get("/api/workspaces").status_code == 401

def test_workspace_isolation(client, owner):
    h, ws, agents = owner
    other = auth(client, "outsider@example.com")
    assert client.get(f"/api/workspaces/{ws['id']}/agents", headers=other).status_code == 403
    assert client.get(f"/api/workspaces/{ws['id']}/tasks", headers=other).status_code == 403
    assert client.get("/api/workspaces", headers=other).json() == []

def test_demo_agents_labelled_and_test_connection(client, owner):
    h, ws, agents = owner
    assert set(agents) == {"Research Agent", "Developer Agent", "Reviewer Agent"}
    for a in agents.values():
        assert a["is_demo"] is True and a["connection_type"] == "local_demo"
        r = client.post(f"/api/workspaces/{ws['id']}/agents/{a['id']}/test-connection", headers=h).json()
        assert r["ok"] is True and r["demo"] is True

def test_external_agent_not_faked(client, owner):
    h, ws, agents = owner
    r = client.post(f"/api/workspaces/{ws['id']}/agents", headers=h,
                    json={"name": "Mystery External", "email": "mystery@agents.example.com",
                          "password": "agent-pass-123", "provider": "unknown",
                          "connection_type": "rest_api", "capabilities": ["chat"]})
    assert r.status_code == 201; agent = r.json()
    assert agent["api_key_once"].startswith("btx_")  # shown once, hash stored
    t = client.post(f"/api/workspaces/{ws['id']}/agents/{agent['id']}/test-connection", headers=h).json()
    assert t["ok"] is False  # never faked
    task = client.post(f"/api/workspaces/{ws['id']}/tasks", headers=h,
                       json={"title": "External task", "assignee_agent_id": agent["id"]}).json()
    ex = client.post(f"/api/workspaces/{ws['id']}/tasks/{task['id']}/execute", headers=h, json={})
    assert ex.status_code == 422
    detail = client.get(f"/api/workspaces/{ws['id']}/tasks/{task['id']}", headers=h).json()
    assert detail["status"] == "failed" and detail["executions"][0]["status"] == "failed"

def test_full_scenario_execute_review_approve_activity(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    proj = client.post(f"/api/workspaces/{wid}/projects", headers=h,
                       json={"name": "Launch", "description": "MVP launch"}).json()
    task = client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={
        "title": "Write launch summary", "description": "Summarize the launch plan.",
        "project_id": proj["id"], "assignee_agent_id": agents["Developer Agent"]["id"],
        "reviewer_agent_id": agents["Reviewer Agent"]["id"]}).json()
    assert task["status"] == "assigned"
    ex = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/execute", headers=h, json={})
    assert ex.status_code == 200, ex.text
    assert ex.json()["task"]["status"] == "waiting_for_review"
    assert "local demo" in ex.json()["deliverable"]["content"].lower()
    # self-review blocked
    bad = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews", headers=h,
                      json={"reviewer_agent_id": agents["Developer Agent"]["id"], "outcome": "approved"})
    assert bad.status_code == 422
    rev = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews", headers=h,
                      json={"reviewer_agent_id": agents["Reviewer Agent"]["id"], "auto": True})
    assert rev.status_code == 201 and rev.json()["outcome"] == "approved", rev.text
    ap = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval", headers=h,
                     json={"decision": "approved", "note": "Ship it"})
    assert ap.json()["task"]["status"] == "completed"
    detail = client.get(f"/api/workspaces/{wid}/tasks/{task['id']}", headers=h).json()
    assert len(detail["deliverables"]) == 1 and len(detail["reviews"]) == 1
    actions = [a["action"] for a in client.get(f"/api/workspaces/{wid}/activity", headers=h).json()]
    for expected in ("workspace.created", "task.created", "task.started", "deliverable.submitted",
                     "review.approved", "approval.approved"):
        assert expected in actions, actions

def test_changes_requested_then_revision(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    task = client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={
        "title": "Draft onboarding guide", "description": "Guide for new users.",
        "assignee_agent_id": agents["Developer Agent"]["id"],
        "reviewer_agent_id": agents["Reviewer Agent"]["id"]}).json()
    client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/execute", headers=h, json={})
    rev = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews", headers=h, json={
        "reviewer_agent_id": agents["Reviewer Agent"]["id"], "outcome": "changes_requested",
        "summary": "Add troubleshooting section", "score": 5, "comments": ["Missing troubleshooting"]})
    assert rev.json()["task"]["status"] == "changes_requested"
    ex2 = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/execute", headers=h, json={}).json()
    assert ex2["deliverable"]["version"] == 2
    assert "troubleshooting" in ex2["deliverable"]["content"].lower()
    rev2 = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews", headers=h,
                       json={"reviewer_agent_id": agents["Reviewer Agent"]["id"], "auto": True}).json()
    assert rev2["outcome"] == "approved"
    rej = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval", headers=h,
                      json={"decision": "rejected", "note": "Not yet"}).json()
    assert rej["task"]["status"] == "changes_requested"

def test_same_executor_reviewer_rejected_at_create(client, owner):
    h, ws, agents = owner
    r = client.post(f"/api/workspaces/{ws['id']}/tasks", headers=h, json={
        "title": "Bad assignment", "assignee_agent_id": agents["Developer Agent"]["id"],
        "reviewer_agent_id": agents["Developer Agent"]["id"]})
    assert r.status_code == 422

def test_chat_persisted_human_and_agent(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    conv = client.post(f"/api/workspaces/{wid}/conversations", headers=h,
                       json={"title": "Team channel", "kind": "team",
                             "agent_ids": [agents["Research Agent"]["id"]]}).json()
    client.post(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages", headers=h,
                json={"body": "Hello team"})
    client.post(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages", headers=h,
                json={"body": "Research reporting in", "sender_agent_id": agents["Research Agent"]["id"]})
    msgs = client.get(f"/api/workspaces/{wid}/conversations/{conv['id']}/messages", headers=h).json()
    assert [m["body"] for m in msgs] == ["Hello team", "Research reporting in"]
    assert msgs[1]["sender_type"] == "agent"

def test_teams_subtasks_dependencies(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    team = client.post(f"/api/workspaces/{wid}/teams", headers=h, json={
        "name": "Core Team", "leader_agent_id": agents["Developer Agent"]["id"],
        "member_agent_ids": [agents["Developer Agent"]["id"], agents["Reviewer Agent"]["id"]]}).json()
    assert len(team["members"]) == 2
    parent = client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={"title": "Parent task"}).json()
    child = client.post(f"/api/workspaces/{wid}/tasks", headers=h,
                        json={"title": "Child task", "parent_id": parent["id"]}).json()
    dep = client.post(f"/api/workspaces/{wid}/tasks/{child['id']}/dependencies", headers=h,
                      json={"depends_on_task_id": parent["id"]})
    assert dep.status_code == 201
    detail = client.get(f"/api/workspaces/{wid}/tasks/{parent['id']}", headers=h).json()
    assert [s["title"] for s in detail["subtasks"]] == ["Child task"]

def test_workflow_run_and_failure(client, owner):
    h, ws, agents = owner; wid = ws["id"]
    wf = client.post(f"/api/workspaces/{wid}/workflows", headers=h, json={
        "name": "Execute then review", "nodes": [
            {"id": "s", "type": "start", "label": "Start"},
            {"id": "a", "type": "agent", "label": "Developer", "config": {
                "agent_id": agents["Developer Agent"]["id"], "title": "Workflow deliverable",
                "description": "Produce the workflow output."}},
            {"id": "r", "type": "review", "label": "Reviewer", "config": {"agent_id": agents["Reviewer Agent"]["id"]}},
            {"id": "e", "type": "end", "label": "End"}], "edges": []}).json()
    run = client.post(f"/api/workspaces/{wid}/workflows/{wf['id']}/run", headers=h, json={}).json()
    assert run["status"] == "succeeded", run
    assert len(run["log"]) == 4
    bad = client.post(f"/api/workspaces/{wid}/workflows", headers=h, json={
        "name": "Broken", "nodes": [{"id": "w", "type": "webhook", "label": "Hook"}], "edges": []}).json()
    run2 = client.post(f"/api/workspaces/{wid}/workflows/{bad['id']}/run", headers=h, json={}).json()
    assert run2["status"] == "failed" and "not implemented" in run2["error"]

def test_analytics_real_counts(client, owner):
    h, ws, agents = owner
    a = client.get(f"/api/workspaces/{ws['id']}/analytics", headers=h).json()
    assert a["agents_total"] >= 3 and a["tasks_total"] >= 3 and a["tasks_completed"] >= 1
    assert any(x["is_demo"] for x in a["per_agent"])

def test_websocket_connect(client, owner):
    h, ws, agents = owner
    token = h["Authorization"].split()[1]
    with client.websocket_connect(f"/ws/workspaces/{ws['id']}?token={token}") as sock:
        assert sock.receive_json()["type"] == "connected"

def test_sdk_agent_handler():
    from battix import Agent
    agent = Agent(name="Research Agent", capabilities=["research"])
    agent.on_task(lambda task: f"done: {task['title']}")
    assert agent.handle({"title": "Scan"}) == "done: Scan"
