"""Add human/agent account types and agent login accounts.

Revision ID: 0001_agent_accounts
Revises:
Create Date: 2026-12-06

Incremental migration for databases created by the first BATTIX MVP
(create_all). Fresh zero-config installs do not need it: startup creates the
current schema and also runs the same idempotent column additions
(backend/app/db.py: ensure_schema).
"""
from alembic import op
import sqlalchemy as sa

revision = "0001_agent_accounts"
down_revision = None
branch_labels = None
depends_on = None


def _columns(table):
    inspector = sa.inspect(op.get_bind())
    if table not in inspector.get_table_names():
        return None
    return {c["name"] for c in inspector.get_columns(table)}


def upgrade():
    users = _columns("users")
    if users is not None:
        if "account_type" not in users:
            op.add_column("users", sa.Column(
                "account_type", sa.String(16), nullable=False,
                server_default="human"))
        if "created_by_user_id" not in users:
            op.add_column("users", sa.Column(
                "created_by_user_id", sa.String(36), nullable=True))
        op.execute(
            "UPDATE users SET account_type='human' "
            "WHERE account_type IS NULL OR account_type=''")
    agents = _columns("agents")
    if agents is not None and "user_id" not in agents:
        op.add_column("agents", sa.Column("user_id", sa.String(36), nullable=True))
    if agents is not None:
        op.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS ix_agents_user_id_unique "
            "ON agents (user_id)")


def downgrade():
    agents = _columns("agents")
    if agents is not None:
        op.execute("DROP INDEX IF EXISTS ix_agents_user_id_unique")
        if "user_id" in agents:
            with op.batch_alter_table("agents") as batch:
                batch.drop_column("user_id")
    users = _columns("users")
    if users is not None:
        with op.batch_alter_table("users") as batch:
            if "created_by_user_id" in users:
                batch.drop_column("created_by_user_id")
            if "account_type" in users:
                batch.drop_column("account_type")
