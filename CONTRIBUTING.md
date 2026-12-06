# Contributing to BATTIX

Thanks for helping build an open, provider-agnostic agent collaboration platform.

## Setup
```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements-dev.txt
uvicorn backend.app.main:app --reload --port 8000
python -m pytest tests -q
```

## Rules that keep BATTIX honest
1. Never claim an external integration works until it is implemented **and tested**
   against that provider. Label demo/simulated behaviour explicitly.
2. Never fake success: unimplemented adapters must return clear errors.
3. No secrets in code or commits; API keys are stored hashed, shown once.
4. Every visible UI control must work or be clearly marked unavailable.
5. Add tests for new behaviour; keep workspace isolation checks on every resource.

## Pull requests
Fork, branch, make focused changes, run the test suite, and describe what you
tested. Use the PR template checklist.
