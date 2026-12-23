"""Regression tests for the fresh-install findings (2026-12-09).

- Human approval must require an approved review of the latest deliverable.
- A completed task cannot be rejected back open.
- Approved/completed cannot be set directly via create/patch.
- Only review-approved tasks count as pending human approval.
- Agent accounts cannot read or post in conversations they are not in.
"""
from conftest import auth


def _setup(client, email):
    h = auth(client, email)
    ws = client.post("/api/workspaces", headers=h, json={"name": "Gate WS"}).json()
    agents = client.post(f"/api/workspaces/{ws['id']}/demo-agents", headers=h).json()
    by_name = {a["name"].split(" (")[0]: a for a in agents}
    return h, ws["id"], by_name["Developer Agent"], by_name["Reviewer Agent"]


def _task(client, h, wid, executor, reviewer, title="Gate task"):
    return client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={
        "title": title, "description": "d",
        "assignee_agent_id": executor["id"],
        "reviewer_agent_id": reviewer["id"]}).json()


def _submit(client, h, wid, task, executor, content="v1"):
    r = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/deliverables",
                    headers=h, json={"agent_id": executor["id"],
                                     "title": "Result", "content": content})
    assert r.status_code == 201, r.text
    return r.json()


def _review(client, h, wid, task, reviewer, outcome):
    r = client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/reviews",
                    headers=h, json={"reviewer_agent_id": reviewer["id"],
                                     "outcome": outcome, "summary": outcome})
    assert r.status_code == 201, r.text
    return r.json()


def _approve(client, h, wid, task, decision="approved"):
    return client.post(f"/api/workspaces/{wid}/tasks/{task['id']}/human-approval",
                       headers=h, json={"decision": decision})


def test_human_approval_requires_approved_review_of_latest(client):
    h, wid, executor, reviewer = _setup(client, "gate1@example.com")
    task = _task(client, h, wid, executor, reviewer)
    _submit(client, h, wid, task, executor)
    # No review yet: approval refused, and not listed as pending approval.
    assert _approve(client, h, wid, task).status_code == 422
    pending = client.get(f"/api/workspaces/{wid}/approvals", headers=h).json()["pending_tasks"]
    assert task["id"] not in [t["id"] for t in pending]
    # Reviewer requested changes: approval still refused.
    _review(client, h, wid, task, reviewer, "changes_requested")
    assert _approve(client, h, wid, task).status_code == 422
    # New deliverable: the old review must not approve the new version.
    _submit(client, h, wid, task, executor, content="v2")
    assert _approve(client, h, wid, task).status_code == 422
    # Approved review of the latest deliverable: now pending + approvable.
    _review(client, h, wid, task, reviewer, "approved")
    pending = client.get(f"/api/workspaces/{wid}/approvals", headers=h).json()["pending_tasks"]
    assert task["id"] in [t["id"] for t in pending]
    done = _approve(client, h, wid, task)
    assert done.status_code == 200 and done.json()["task"]["status"] == "completed"
    # A completed task cannot be rejected back open or re-approved.
    assert _approve(client, h, wid, task, "rejected").status_code == 409
    assert _approve(client, h, wid, task).status_code == 409


def test_approved_completed_cannot_be_set_directly(client):
    h, wid, executor, reviewer = _setup(client, "gate2@example.com")
    r = client.post(f"/api/workspaces/{wid}/tasks", headers=h, json={
        "title": "Born done", "status": "completed"})
    assert r.status_code == 422
    task = _task(client, h, wid, executor, reviewer, title="Patch bypass")
    for status in ("approved", "completed"):
        r = client.patch(f"/api/workspaces/{wid}/tasks/{task['id']}",
                         headers=h, json={"status": status})
        assert r.status_code == 422, r.text


def test_agent_cannot_access_non_member_conversation(client):
    h, wid, executor, reviewer = _setup(client, "gate3@example.com")
    agent = client.post(f"/api/workspaces/{wid}/agents", headers=h, json={
        "name": "Chat Bot", "email": "chatbot@agents.example.com",
        "password": "agent-pass-123", "connection_type": "manual",
        "capabilities": ["chat"]}).json()
    login = client.post("/api/auth/login", json={
        "email": "chatbot@agents.example.com", "password": "agent-pass-123"})
    ah = {"Authorization": f"Bearer {login.json()['token']}"}
    conv = client.post(f"/api/workspaces/{wid}/conversations", headers=h,
                       json={"title": "Private", "kind": "group"}).json()
    base = f"/api/workspaces/{wid}/conversations/{conv['id']}"
    assert conv["id"] not in [c["id"] for c in
                              client.get(f"/api/workspaces/{wid}/conversations", headers=ah).json()]
    assert client.get(base, headers=ah).status_code == 403
    assert client.get(f"{base}/messages", headers=ah).status_code == 403
    assert client.post(f"{base}/messages", headers=ah,
                       json={"body": "sneaking in"}).status_code == 403
    # Once added as a member, the same agent can read and post.
    client.patch(base, headers=h, json={"add_agent_ids": [agent["id"]]})
    assert client.get(f"{base}/messages", headers=ah).status_code == 200
    msg = client.post(f"{base}/messages", headers=ah, json={"body": "hello team"})
    assert msg.status_code == 201, msg.text
