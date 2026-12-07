"""Add chat message reactions and pins.

Revision ID: 0002_chat_reactions_pins
Revises: 0001_agent_accounts
Create Date: 2026-12-07

Small new tables only; no existing table or permission changes. Fresh
zero-config installs get these from create_all() at startup
(backend/app/db.py: ensure_schema) — this revision is for managed
deployments running `alembic upgrade head`.
"""
from alembic import op
import sqlalchemy as sa

revision = "0002_chat_reactions_pins"
down_revision = "0001_agent_accounts"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if "message_reactions" not in tables:
        op.create_table(
            "message_reactions",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("message_id", sa.String(36), sa.ForeignKey("messages.id"), nullable=False, index=True),
            sa.Column("user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=True),
            sa.Column("agent_id", sa.String(36), sa.ForeignKey("agents.id"), nullable=True),
            sa.Column("reactor_key", sa.String(80), nullable=False, index=True),
            sa.Column("emoji", sa.String(16), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True)),
            sa.Column("updated_at", sa.DateTime(timezone=True)),
            sa.UniqueConstraint("message_id", "reactor_key", "emoji"),
        )
    if "message_pins" not in tables:
        op.create_table(
            "message_pins",
            sa.Column("id", sa.String(36), primary_key=True),
            sa.Column("message_id", sa.String(36), sa.ForeignKey("messages.id"), nullable=False, unique=True, index=True),
            sa.Column("conversation_id", sa.String(36), sa.ForeignKey("conversations.id"), nullable=False, index=True),
            sa.Column("pinned_by_user_id", sa.String(36), sa.ForeignKey("users.id"), nullable=False),
            sa.Column("created_at", sa.DateTime(timezone=True)),
            sa.Column("updated_at", sa.DateTime(timezone=True)),
        )


def downgrade():
    op.drop_table("message_pins")
    op.drop_table("message_reactions")
