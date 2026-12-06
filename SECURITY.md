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

## Known MVP limitations
Set a strong `BATTIX_SECRET_KEY` in production, terminate TLS at a reverse proxy,
and review `docs/architecture.md` before exposing an instance publicly.
Rate limiting and encrypted-at-rest secret storage are roadmap items.
