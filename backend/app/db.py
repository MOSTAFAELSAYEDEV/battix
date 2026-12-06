import os
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.orm import sessionmaker
from .models import Base

DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///./battix.db")
# psycopg driver name normalization for docker-compose URLs
if DATABASE_URL.startswith("postgresql://"):
    DATABASE_URL = "postgresql+psycopg://" + DATABASE_URL[len("postgresql://"):]
connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args, pool_pre_ping=True)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)

# Columns added after the first MVP release. Fresh installs get them from
# create_all(); existing SQLite/PostgreSQL databases get them through this
# idempotent lightweight upgrade (mirrored by the Alembic revision
# alembic/versions/0001_agent_accounts.py for managed deployments).
_ADDED_COLUMNS = {
    "users": {
        "account_type": "VARCHAR(16) NOT NULL DEFAULT 'human'",
        "created_by_user_id": "VARCHAR(36)",
    },
    "agents": {
        "user_id": "VARCHAR(36)",
    },
}

def ensure_schema(bind=engine):
    """Create tables and add post-MVP columns to pre-existing databases."""
    Base.metadata.create_all(bind=bind)
    inspector = inspect(bind)
    tables = set(inspector.get_table_names())
    with bind.begin() as conn:
        for table, columns in _ADDED_COLUMNS.items():
            if table not in tables:
                continue
            existing = {c["name"] for c in inspector.get_columns(table)}
            for name, ddl in columns.items():
                if name not in existing:
                    conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}"))
        if "users" in tables:
            conn.execute(text(
                "UPDATE users SET account_type='human' "
                "WHERE account_type IS NULL OR account_type=''"))
        if "agents" in tables:
            # One login account per agent profile (also on upgraded DBs).
            conn.execute(text(
                "CREATE UNIQUE INDEX IF NOT EXISTS ix_agents_user_id_unique "
                "ON agents (user_id)"))

def init_db():
    ensure_schema(engine)

def get_db():
    db = SessionLocal()
    try: yield db
    finally: db.close()
