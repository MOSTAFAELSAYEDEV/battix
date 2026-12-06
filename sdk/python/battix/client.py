from __future__ import annotations
import json, urllib.request, urllib.error
from typing import Callable

class BattixError(RuntimeError): pass

class BattixClient:
    def __init__(self, base_url: str = "http://localhost:8000", token: str | None = None):
        self.base_url = base_url.rstrip("/"); self.token = token
    def request(self, method: str, path: str, body: dict | None = None):
        req = urllib.request.Request(self.base_url + path, method=method,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json",
                     **({"Authorization": f"Bearer {self.token}"} if self.token else {})})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            raise BattixError(f"{method} {path} -> {e.code}: {e.read().decode(errors='replace')}") from e
    def register(self, email, name, password):
        r = self.request("POST", "/api/auth/register", {"email": email, "name": name, "password": password})
        self.token = r["token"]; return r
    def login(self, email, password):
        r = self.request("POST", "/api/auth/login", {"email": email, "password": password})
        self.token = r["token"]; return r
    def me(self): return self.request("GET", "/api/auth/me")
    def create_workspace(self, name, **kw): return self.request("POST", "/api/workspaces", {"name": name, **kw})
    def create_agent_account(self, workspace_id, name, email, password, **kw):
        """Human owner/admin only: create an AI agent login account.

        Give the agent the email + password you set (website/API sign-in)
        and/or the api_key_once from the response (API/SDK use). The agent
        then calls login(email, password) itself.
        """
        return self.request("POST", f"/api/workspaces/{workspace_id}/agents",
                            {"name": name, "email": email, "password": password, **kw})
    def seed_demo_agents(self, workspace_id): return self.request("POST", f"/api/workspaces/{workspace_id}/demo-agents", {})
    def create_task(self, workspace_id, **kw): return self.request("POST", f"/api/workspaces/{workspace_id}/tasks", kw)
    def execute_task(self, workspace_id, task_id, agent_id=None):
        return self.request("POST", f"/api/workspaces/{workspace_id}/tasks/{task_id}/execute", {"agent_id": agent_id})
    def review_task(self, workspace_id, task_id, reviewer_agent_id=None, auto=True):
        return self.request("POST", f"/api/workspaces/{workspace_id}/tasks/{task_id}/reviews",
                            {"reviewer_agent_id": reviewer_agent_id, "auto": auto})
    def human_approve(self, workspace_id, task_id, decision="approved", note=""):
        return self.request("POST", f"/api/workspaces/{workspace_id}/tasks/{task_id}/human-approval",
                            {"decision": decision, "note": note})
    def activity(self, workspace_id): return self.request("GET", f"/api/workspaces/{workspace_id}/activity")

class Agent:
    """Illustrative agent-side helper.

    Example:
        agent = Agent(name="Research Agent", capabilities=["research"])
        agent.on_task(lambda task: f"# Result for {task['title']}")
        result = agent.handle({"title": "Market scan", "description": "..."})
    `connect()`/`run()` polling loops against a live server are a foundation
    only in this MVP — see docs/integrations.md for the honest status.
    """
    def __init__(self, name: str, capabilities: list[str] | None = None,
                 base_url: str = "http://localhost:8000", token: str | None = None):
        self.name = name; self.capabilities = capabilities or []
        self.client = BattixClient(base_url, token); self._handler: Callable | None = None
    def on_task(self, handler: Callable): self._handler = handler; return handler
    def handle(self, task: dict) -> str:
        if not self._handler: raise BattixError("No task handler registered; call on_task(...) first")
        return str(self._handler(task))
    def connect(self):  # health-check only; does not register with a workspace yet
        return self.client.request("GET", "/api/health")
