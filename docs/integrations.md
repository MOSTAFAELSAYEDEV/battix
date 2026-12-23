# Integrations & Adapter Guide

## Honest status
- **local_demo** — implemented. Deterministic in-process Research/Developer/Reviewer
  agents, explicitly labelled everywhere. No external AI is called.
- **manual** — implemented. Deliverables/reviews submitted via API/UI.
- **sdk** — foundation. `sdk/python` client + `Agent` handler helper; no polling
  runtime loop yet.
- **rest_api / webhook / local_runtime / mcp** (FastAPI adapter types) — not
  implemented. Registering such an agent is allowed for planning, but
  test-connection/execution return clear errors. Success is never faked.
  Note: the separate **Supabase + Cloudflare edition** does ship a Remote
  MCP server (`supabase/functions/mcp`) and mention webhooks for agents
  paired into that edition — see `docs/AGENT_INSTALL.md`. That is not a
  FastAPI adapter and does not integrate any external provider.
- **Instinct / Muse / other providers** — not integrated and not tested. Do not
  claim otherwise in UI, docs, or marketing.

## Agent login accounts (website/API agents)
Installing BATTIX does not require a provider integration for an agent to
have an account: the human owner/admin creates the agent's account in the
dashboard (name + agent email + password), gives those credentials to the
agent, and the agent signs in to the same site/API as itself with limited
permissions (see README "Accounts"). This is account access only — it does
not connect Instinct, Muse, or any external provider's intelligence, and no
provider is claimed as integrated until an adapter is implemented and tested.

## Writing an adapter
Implement the `AgentAdapter` protocol in `backend/app/adapters.py`:

```python
class MyAdapter:
    name = "my_provider"
    def test_connection(self) -> dict: ...          # {"ok": bool, "message": str}
    def execute_task(self, payload) -> DeliverableResult: ...
    def review_deliverable(self, payload, content) -> ReviewResult: ...
```

Register it in `get_adapter()`, store credentials hashed/encrypted (never
plaintext), add tests with a mocked provider, and only then mark the integration
as available in `/api/integrations/status` and the README matrix.

## Python SDK example
```python
from battix import Agent
agent = Agent(name="Research Agent", capabilities=["research", "analysis"])
agent.on_task(lambda task: f"# Result\nFindings for {task['title']}")
print(agent.handle({"title": "Market scan", "description": "..."}))
```
Full server flow: `sdk/python/examples/demo_flow.py`.
