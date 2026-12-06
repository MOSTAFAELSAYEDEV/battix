"""Agent adapter contract + explicitly-labelled local demo adapter.

External providers (Instinct, Muse, ...) are NOT implemented here and must
never be reported as connected. A real adapter implements AgentAdapter and
is registered in ADAPTERS; until then those connection types return a clear
'not implemented / manual' result instead of faking success.
"""
from __future__ import annotations
from dataclasses import dataclass, field
from typing import Protocol

@dataclass
class TaskPayload:
    task_id: str; title: str; description: str
    revision_feedback: str = ""; capabilities: list[str] = field(default_factory=list)

@dataclass
class DeliverableResult:
    title: str; content: str; metadata: dict = field(default_factory=dict)

@dataclass
class ReviewResult:
    outcome: str; summary: str; score: float; comments: list[str] = field(default_factory=list)

class AgentAdapter(Protocol):
    name: str
    def test_connection(self) -> dict: ...
    def execute_task(self, payload: TaskPayload) -> DeliverableResult: ...
    def review_deliverable(self, payload: TaskPayload, deliverable_content: str) -> ReviewResult: ...

class LocalDemoAdapter:
    """Deterministic local demo agent. No external AI provider is called."""
    name = "local_demo"
    def __init__(self, agent_name: str = "Local Demo Agent", role: str = "developer"):
        self.agent_name = agent_name; self.role = role
    def test_connection(self) -> dict:
        return {"ok": True, "adapter": self.name, "demo": True,
                "message": "Local demo adapter reachable (in-process). No external provider involved."}
    def execute_task(self, payload: TaskPayload) -> DeliverableResult:
        revision = ""
        if payload.revision_feedback:
            revision = f"\n\n## Revision addressing reviewer feedback\n{payload.revision_feedback}\n" \
                       "The points above have been incorporated into this revised version."
        content = (
            f"# Deliverable: {payload.title}\n\n"
            f"Produced by **{self.agent_name}** (local demo agent, role: {self.role}). "
            "This is a deterministic local demonstration — no external AI provider was called.\n\n"
            f"## Task\n{payload.description or payload.title}\n\n"
            "## Result\n"
            f"- Analysed the task requirements for “{payload.title}”.\n"
            "- Produced a structured first implementation / research summary.\n"
            "- Listed assumptions, risks, and next steps for human verification.\n\n"
            "## Assumptions & risks\n"
            "- Scope is limited to the task description as written.\n"
            "- A human should verify facts before production use."
            f"{revision}\n"
        )
        return DeliverableResult(title=f"{payload.title} — deliverable", content=content,
                                 metadata={"demo": True, "adapter": self.name, "role": self.role})
    def review_deliverable(self, payload: TaskPayload, deliverable_content: str) -> ReviewResult:
        # Deterministic checks on the actual deliverable text.
        checks = {
            "has_result_section": "## Result" in deliverable_content,
            "mentions_task": payload.title.split()[0].lower() in deliverable_content.lower() if payload.title else False,
            "substantive_length": len(deliverable_content) >= 300,
            "notes_risks": "risk" in deliverable_content.lower() or "assumption" in deliverable_content.lower(),
        }
        passed = sum(checks.values()); score = round(passed / len(checks) * 10, 1)
        comments = [f"Check '{k}': {'passed' if v else 'FAILED — please address'}" for k, v in checks.items()]
        if passed == len(checks):
            return ReviewResult("approved",
                f"{self.agent_name} (local demo reviewer) verified structure, task coverage, length and risk notes. All checks passed.",
                score, comments)
        return ReviewResult("changes_requested",
            f"{self.agent_name} (local demo reviewer) found {len(checks)-passed} failing check(s). See comments.",
            score, comments)

class NotImplementedAdapter:
    """Honest placeholder for external connection types not yet implemented."""
    def __init__(self, connection_type: str): self.name = connection_type
    def test_connection(self) -> dict:
        return {"ok": False, "adapter": self.name, "demo": False,
                "message": f"Connection type '{self.name}' is not implemented in this MVP. "
                           "Register a local demo agent, submit deliverables manually, or build an adapter (docs/integrations.md)."}
    def execute_task(self, payload: TaskPayload) -> DeliverableResult:
        raise RuntimeError(f"Adapter '{self.name}' is not implemented; execution cannot be faked.")
    def review_deliverable(self, payload: TaskPayload, deliverable_content: str) -> ReviewResult:
        raise RuntimeError(f"Adapter '{self.name}' is not implemented; review cannot be faked.")

def get_adapter(agent) -> AgentAdapter:
    if agent.connection_type == "local_demo" or agent.is_demo:
        role = "reviewer" if "review" in agent.name.lower() else ("research" if "research" in agent.name.lower() else "developer")
        return LocalDemoAdapter(agent.name, role)
    return NotImplementedAdapter(agent.connection_type)
