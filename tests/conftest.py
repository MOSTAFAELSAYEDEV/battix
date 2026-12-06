import os, sys, tempfile
# Isolated test DB before importing the app
_fd, _path = tempfile.mkstemp(suffix=".db"); os.close(_fd)
os.environ["DATABASE_URL"] = f"sqlite:///{_path}"
os.environ["BATTIX_SECRET_KEY"] = "test-secret"
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "sdk", "python"))
import pytest
from fastapi.testclient import TestClient
from backend.app.main import app
from backend.app.db import init_db

init_db()

@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c

def auth(client, email):
    r = client.post("/api/auth/register", json={"email": email, "name": "Test User", "password": "password-123"})
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['token']}"}

@pytest.fixture(scope="session")
def owner(client):
    h = auth(client, "owner@example.com")
    ws = client.post("/api/workspaces", json={"name": "Test Workspace"}, headers=h).json()
    agents = client.post(f"/api/workspaces/{ws['id']}/demo-agents", headers=h).json()
    return h, ws, {a["name"].split(" (")[0]: a for a in agents}
