"""End-to-end demo against a running BATTIX server.

Usage:
  uvicorn backend.app.main:app --port 8000   # in another terminal, from repo root
  PYTHONPATH=sdk/python python sdk/python/examples/demo_flow.py
Uses explicitly-labelled local demo agents only.
"""
import secrets, sys
sys.path.insert(0, "sdk/python")
from battix import BattixClient

c = BattixClient("http://localhost:8000")
email = f"demo-{secrets.token_hex(4)}@example.com"
c.register(email, "Demo User", "demo-password-123")
ws = c.create_workspace("Demo Workspace")
agents = c.seed_demo_agents(ws["id"])
dev = next(a for a in agents if "Developer" in a["name"])
rev = next(a for a in agents if "Reviewer" in a["name"])
task = c.create_task(ws["id"], title="Write a launch summary",
                     description="Summarize the BATTIX launch plan.",
                     assignee_agent_id=dev["id"], reviewer_agent_id=rev["id"])
print("executed:", c.execute_task(ws["id"], task["id"])["task"]["status"])
print("review:", c.review_task(ws["id"], task["id"], rev["id"])["outcome"])
print("human:", c.human_approve(ws["id"], task["id"])["task"]["status"])
print("activity events:", len(c.activity(ws["id"])))
