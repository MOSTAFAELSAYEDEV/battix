"""Chat: reactions, pins, group management, message delete, members list."""
import pytest
from tests.conftest import auth


@pytest.fixture(scope="module")
def chat_setup(client, owner):
    h, ws, agents = owner
    conv = client.post(f"/api/workspaces/{ws['id']}/conversations",
                       json={"title": "Team channel", "kind": "group",
                             "agent_ids": [agents["Research Agent"]["id"]]},
                       headers=h).json()
    assert conv["id"]
    assert conv["member_agent_ids"] == [agents["Research Agent"]["id"]]
    assert len(conv["member_user_ids"]) == 1  # the human creator is a member
    return h, ws, agents, conv


def _post(client, h, wid, cid, body, **kw):
    r = client.post(f"/api/workspaces/{wid}/conversations/{cid}/messages",
                    json={"body": body, **kw}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()


def test_reply_parent_id_and_message_shape(client, chat_setup):
    h, ws, agents, conv = chat_setup
    first = _post(client, h, ws["id"], conv["id"], "Hello team")
    assert first["reactions"] == [] and first["pinned"] is False
    reply = _post(client, h, ws["id"], conv["id"], "Replying to hello", parent_id=first["id"])
    assert reply["parent_id"] == first["id"]


def test_reaction_toggle(client, chat_setup):
    h, ws, agents, conv = chat_setup
    msg = _post(client, h, ws["id"], conv["id"], "React to this")
    url = f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{msg['id']}/reactions"
    r = client.post(url, json={"emoji": "👍"}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["action"] == "added"
    assert r.json()["reactions"][0]["count"] == 1
    assert r.json()["reactions"][0]["mine"] is True
    # Same emoji again toggles it off.
    r = client.post(url, json={"emoji": "👍"}, headers=h)
    assert r.json()["action"] == "removed"
    assert r.json()["reactions"] == []
    # Different emoji is a separate reaction.
    client.post(url, json={"emoji": "❤️"}, headers=h)
    msgs = client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages", headers=h).json()
    mine = [m for m in msgs if m["id"] == msg["id"]][0]
    assert [r["emoji"] for r in mine["reactions"]] == ["❤️"]


def test_pin_unpin_and_pins_list(client, chat_setup):
    h, ws, agents, conv = chat_setup
    msg = _post(client, h, ws["id"], conv["id"], "Pin me")
    base = f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{msg['id']}/pin"
    assert client.post(base, headers=h).status_code == 200
    pins = client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/pins", headers=h).json()
    assert [p["id"] for p in pins] == [msg["id"]]
    msgs = client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages", headers=h).json()
    assert [m for m in msgs if m["id"] == msg["id"]][0]["pinned"] is True
    assert client.delete(base, headers=h).status_code == 200
    assert client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/pins", headers=h).json() == []


def test_group_rename_and_members_owner_only(client, chat_setup):
    h, ws, agents, conv = chat_setup
    url = f"/api/workspaces/{ws['id']}/conversations/{conv['id']}"
    other = auth(client, "chatmember@example.com")
    # Non-member cannot even read the conversation.
    assert client.get(url, headers=other).status_code == 403
    # Add the second human to the workspace first via a new workspace member?
    # (No member-invite endpoint in MVP; use a workspace the second user owns.)
    r = client.patch(url, json={"title": "Renamed channel",
                                "add_agent_ids": [agents["Developer Agent"]["id"]],
                                "remove_agent_ids": [agents["Research Agent"]["id"]]}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "Renamed channel"
    assert r.json()["member_agent_ids"] == [agents["Developer Agent"]["id"]]
    # A non-member (and therefore non-admin) may not rename.
    outsider = auth(client, "chatoutsider2@example.com")
    assert client.patch(url, json={"title": "Nope"}, headers=outsider).status_code == 403


def test_workspace_members_list(client, chat_setup):
    h, ws, agents, conv = chat_setup
    rows = client.get(f"/api/workspaces/{ws['id']}/members", headers=h).json()
    assert any(r["email"] == "owner@example.com" and r["role"] == "owner" for r in rows)
    other = auth(client, "chatoutsider@example.com")
    assert client.get(f"/api/workspaces/{ws['id']}/members", headers=other).status_code == 403


def test_delete_own_message_and_forbidden_delete(client, chat_setup):
    h, ws, agents, conv = chat_setup
    mine = _post(client, h, ws["id"], conv["id"], "Delete me")
    url = f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{mine['id']}"
    assert client.delete(url, headers=h).status_code == 200
    msgs = client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages", headers=h).json()
    assert mine["id"] not in [m["id"] for m in msgs]
    # Replying to a deleted message leaves the reply intact with parent cleared.
    parent = _post(client, h, ws["id"], conv["id"], "Parent")
    child = _post(client, h, ws["id"], conv["id"], "Child", parent_id=parent["id"])
    client.delete(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{parent['id']}", headers=h)
    msgs = client.get(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages", headers=h).json()
    assert [m for m in msgs if m["id"] == child["id"]][0]["parent_id"] is None


def test_agent_cannot_delete_human_message(client, owner):
    h, ws, agents = owner
    conv = client.post(f"/api/workspaces/{ws['id']}/conversations",
                       json={"title": "Agent DM", "kind": "direct"}, headers=h).json()
    human_msg = _post(client, h, ws["id"], conv["id"], "Human message")
    # Create a real agent login account and sign in as it.
    agent = client.post(f"/api/workspaces/{ws['id']}/agents", headers=h, json={
        "name": "Chat Agent", "email": "chatagent@example.com", "password": "password-123"}).json()
    login = client.post("/api/auth/login", json={"email": "chatagent@example.com", "password": "password-123"}).json()
    ah = {"Authorization": f"Bearer {login['token']}"}
    url = f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{human_msg['id']}"
    assert client.delete(url, headers=ah).status_code == 403
    # Add the agent to the conversation (agents only access their own chats),
    # then it still cannot delete the human's message.
    client.patch(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}",
                 headers=h, json={"add_agent_ids": [agent["id"]]})
    assert client.delete(url, headers=ah).status_code == 403
    # The agent can delete its own message.
    own = client.post(f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages",
                      json={"body": "Agent message"}, headers=ah)
    assert own.status_code == 201, own.text
    assert client.delete(
        f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{own.json()['id']}",
        headers=ah).status_code == 200
    # The agent can react as itself.
    r = client.post(
        f"/api/workspaces/{ws['id']}/conversations/{conv['id']}/messages/{human_msg['id']}/reactions",
        json={"emoji": "👍"}, headers=ah)
    assert r.status_code == 200, r.text
    assert r.json()["reactions"][0]["names"] == ["Chat Agent"]
