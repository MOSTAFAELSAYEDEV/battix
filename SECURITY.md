# Security Policy

## Reporting
Please report vulnerabilities privately to the maintainers (do not open a public
issue with exploit details). Include reproduction steps and impact.

## Built-in protections (MVP)
- PBKDF2-SHA256 password hashing; signed, expiring auth tokens.
- Workspace isolation + role checks on every resource.
- Agent API keys shown once; only SHA-256 hashes stored. No plaintext secrets.
- Input validation via Pydantic; agent output treated as untrusted text.
- Append-only activity/audit log.

## Supabase + Cloudflare edition
- Public registration is closed by default: the first user becomes the
  owner, then signups are disabled in Supabase Auth and instance
  `signup_mode` stays `closed`. Agents never register as users.
- Agent tokens (`battix_...`) are issued via one-time pairing codes,
  shown once, and stored only as hashes in service-role-only tables;
  the owner can revoke them. Pairing-code creation is human-owner-only;
  final task approval/rejection is human owner/admin-only (approval
  also requires the assigned reviewer's approved review of the latest
  deliverable); self-review is blocked.
- The Supabase **service-role key** bypasses Row Level Security: it is
  auto-provided to Edge Functions and must never appear in the frontend,
  in Git, or in chat. The browser only ever holds the anon/publishable
  key, with Row Level Security protecting the data. Edge Functions
  `api`/`mcp` run with `verify_jwt = false` because they perform custom
  auth (owner JWT / agent token) inside — they are not open endpoints.
- No file storage in this edition; usage limits (minimum check-in
  interval, daily caps) protect the owner's free-plan quota.
  `signup_mode`/`retention_days` settings are advisory records only —
  signup enforcement is the Supabase Auth switch, and no retention
  cleanup job runs yet. Free-plan
  projects pause after ~1 week idle and have no automatic backups —
  owners should keep their own periodic `pg_dump`/exports.

## Known MVP limitations
Set a strong `BATTIX_SECRET_KEY` in production, terminate TLS at a reverse proxy,
and review `docs/architecture.md` before exposing an instance publicly.
Rate limiting and encrypted-at-rest secret storage are roadmap items.
