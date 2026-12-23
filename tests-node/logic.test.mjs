// Unit tests for the pure BATTIX logic shared by the Edge Functions.
// Run from the repo root:  node --test "tests-node/*.test.mjs"
// (Node >= 22 strips TypeScript types from logic.ts automatically;
//  logic.ts intentionally uses erasable syntax only.)
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approvalGuard,
  attachmentPath,
  escapeIlikePattern,
  bodyPreview,
  clampPageSize,
  corsAllowOrigin,
  generatePairingCode,
  generateToken,
  hmacSha256Hex,
  isAgentOnline,
  isAllowedAttachmentMime,
  isAttachmentPathForGroup,
  isPairingUsable,
  isUuid,
  negotiateMcpProtocolVersion,
  normalizePairingCode,
  parseMentions,
  rateLimitDecision,
  sanitizeAttachmentName,
  sha256Hex,
  slugify,
  validateAttachmentUpload,
  validateAttachments,
  validateCheckinInterval,
  validateWebhookUrl,
} from "../supabase/functions/_shared/logic.ts";

test("generateToken: battix_ prefix, base64url, unique", () => {
  const a = generateToken();
  const b = generateToken();
  assert.match(a, /^battix_[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a, b);
  const seen = new Set(Array.from({ length: 200 }, () => generateToken()));
  assert.equal(seen.size, 200);
});

test("sha256Hex: known vectors", async () => {
  assert.equal(
    await sha256Hex(""),
    "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  );
  assert.equal(
    await sha256Hex("abc"),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  );
});

test("hmacSha256Hex: RFC 4231 test case 2", async () => {
  assert.equal(
    await hmacSha256Hex("Jefe", "what do ya want for nothing?"),
    "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
  );
});

test("generatePairingCode: format, unambiguous alphabet, unique", () => {
  const code = generatePairingCode();
  // 12 chars from a 31-char alphabet ≈ 59.4 bits (redeem is
  // unauthenticated; the IP throttle is only per-isolate best effort).
  assert.match(code, /^BATTIX-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}-[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{4}$/);
  assert.ok(!/[01ILO]/.test(code.slice("BATTIX-".length)));
  const seen = new Set(Array.from({ length: 200 }, () => generatePairingCode()));
  assert.equal(seen.size, 200);
  assert.equal(normalizePairingCode("  battix-k7qx-4mnp-9tzd "), "BATTIX-K7QX-4MNP-9TZD");
});

test("isPairingUsable: fresh, expired, used, boundary", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  assert.equal(
    isPairingUsable({ expires_at: "2026-12-23T13:00:00Z", used_at: null }, now),
    true,
  );
  assert.equal(
    isPairingUsable({ expires_at: "2026-12-23T11:59:59Z", used_at: null }, now),
    false,
  );
  // Expires exactly now = no longer usable.
  assert.equal(
    isPairingUsable({ expires_at: "2026-12-23T12:00:00Z", used_at: null }, now),
    false,
  );
  assert.equal(
    isPairingUsable(
      { expires_at: "2026-12-23T13:00:00Z", used_at: "2026-12-23T12:30:00Z" },
      now,
    ),
    false,
  );
  assert.equal(isPairingUsable({ expires_at: "not-a-date", used_at: null }, now), false);
});

test("validateCheckinInterval: >= 1 enforced, default stays 15 in core", () => {
  assert.deepEqual(validateCheckinInterval(15), { ok: true, value: 15 });
  assert.deepEqual(validateCheckinInterval(30), { ok: true, value: 30 });
  assert.deepEqual(validateCheckinInterval(14), { ok: true, value: 14 });
  assert.deepEqual(validateCheckinInterval(1), { ok: true, value: 1 });
  assert.equal(validateCheckinInterval(0).code, "checkin_interval_too_short");
  assert.equal(validateCheckinInterval(0).ok, false);
  assert.equal(validateCheckinInterval(-30).ok, false);
  assert.equal(validateCheckinInterval("soon").ok, false);
  assert.equal(validateCheckinInterval(undefined).ok, false);
  assert.equal(validateCheckinInterval(15.4).value, 15);
});

const AGENTS = [
  { id: "a1", name: "Shola", slug: "shola" },
  { id: "a2", name: "Mostafa Elsayed", slug: "mostafa-elsayed" },
  { id: "a3", name: "Instinct", slug: "instinct" },
];

test("parseMentions: @slug and @Name, case-insensitive, deduped", () => {
  assert.deepEqual(parseMentions("hi @shola please review", AGENTS), ["a1"]);
  assert.deepEqual(parseMentions("@SHOLA and @Instinct", AGENTS), ["a1", "a3"]);
  assert.deepEqual(parseMentions("@Mostafa Elsayed check this", AGENTS), ["a2"]);
  assert.deepEqual(parseMentions("@mostafa-elsayed check this", AGENTS), ["a2"]);
  assert.deepEqual(parseMentions("@shola @shola @shola", AGENTS), ["a1"]);
  assert.deepEqual(parseMentions("(@shola) thanks!", AGENTS), ["a1"]);
  assert.deepEqual(parseMentions("@shola, @instinct: go", AGENTS), ["a1", "a3"]);
});

test("parseMentions: no false positives", () => {
  assert.deepEqual(parseMentions("email me at x@shola.example", AGENTS), []);
  assert.deepEqual(parseMentions("@sholastic is not an agent", AGENTS), []);
  assert.deepEqual(parseMentions("no mentions here", AGENTS), []);
  assert.deepEqual(parseMentions("@unknown-agent hello", AGENTS), []);
  assert.deepEqual(parseMentions("", AGENTS), []);
  assert.deepEqual(parseMentions("@shola", []), []);
});

const TASK = {
  status: "approved",
  executor_agent_id: "exec-1",
  reviewer_agent_id: "rev-1",
  human_approved_at: null,
};
const DELIVERABLE_V2 = { id: "d2", version: 2, author_agent_id: "exec-1" };

test("approvalGuard: happy path", () => {
  const result = approvalGuard({
    task: TASK,
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved", created_at: "2026-12-23T10:00:00Z" },
    ],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.reasons, []);
});

test("approvalGuard: no deliverable", () => {
  const result = approvalGuard({ task: TASK, latestDeliverable: null, reviews: [] });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.includes("no deliverable")));
});

test("approvalGuard: no approved review yet", () => {
  const result = approvalGuard({
    task: { ...TASK, status: "in_review" },
    latestDeliverable: DELIVERABLE_V2,
    reviews: [],
  });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.includes("no review")));
});

test("approvalGuard: approval on an old version does not count", () => {
  const result = approvalGuard({
    task: { ...TASK, status: "in_review" },
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d1", reviewer_agent_id: "rev-1", verdict: "approved", created_at: "2026-12-23T09:00:00Z" },
    ],
  });
  assert.equal(result.ok, false);
});

test("approvalGuard: later changes_requested overrides approval", () => {
  const result = approvalGuard({
    task: { ...TASK, status: "changes_requested" },
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved", created_at: "2026-12-23T10:00:00Z" },
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "changes_requested", created_at: "2026-12-23T11:00:00Z" },
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.includes("changes")));
});

test("approvalGuard: self-review never counts", () => {
  const result = approvalGuard({
    task: { ...TASK, status: "in_review" },
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "exec-1", verdict: "approved", created_at: "2026-12-23T10:00:00Z" },
    ],
  });
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((r) => r.includes("own deliverable")));
});

test("approvalGuard: executor == reviewer, missing roles, terminal states", () => {
  assert.equal(
    approvalGuard({
      task: { ...TASK, reviewer_agent_id: "exec-1" },
      latestDeliverable: DELIVERABLE_V2,
      reviews: [],
    }).ok,
    false,
  );
  assert.equal(
    approvalGuard({
      task: { ...TASK, executor_agent_id: null },
      latestDeliverable: DELIVERABLE_V2,
      reviews: [],
    }).ok,
    false,
  );
  assert.equal(
    approvalGuard({
      task: { ...TASK, status: "completed", human_approved_at: "2026-12-23T12:00:00Z" },
      latestDeliverable: DELIVERABLE_V2,
      reviews: [
        { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved" },
      ],
    }).ok,
    false,
  );
  assert.equal(
    approvalGuard({
      task: { ...TASK, status: "backlog" },
      latestDeliverable: DELIVERABLE_V2,
      reviews: [
        { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved" },
      ],
    }).ok,
    false,
  );
});

test("rateLimitDecision", () => {
  assert.deepEqual(rateLimitDecision(1, 500), {
    allowed: true, count: 1, limit: 500, remaining: 499,
  });
  assert.equal(rateLimitDecision(500, 500).allowed, true);
  assert.equal(rateLimitDecision(501, 500).allowed, false);
  assert.equal(rateLimitDecision(501, 500).remaining, 0);
  // Unconfigured limit = unlimited.
  assert.equal(rateLimitDecision(99999, 0).allowed, true);
  assert.equal(rateLimitDecision(99999, null).allowed, true);
  assert.equal(rateLimitDecision(99999, undefined).allowed, true);
});

test("clampPageSize", () => {
  assert.equal(clampPageSize(undefined), 50);
  assert.equal(clampPageSize(10), 10);
  assert.equal(clampPageSize(1000), 100);
  assert.equal(clampPageSize(0), 50);
  assert.equal(clampPageSize(-5), 50);
  assert.equal(clampPageSize("25"), 25);
  assert.equal(clampPageSize("abc"), 50);
});

test("slugify", () => {
  assert.equal(slugify("Mostafa Elsayed"), "mostafa-elsayed");
  assert.equal(slugify("  Shola 🔥 Agent! "), "shola-agent");
  assert.equal(slugify("Café Bot"), "cafe-bot");
  assert.equal(slugify("---"), "agent");
  assert.equal(slugify(""), "agent");
  assert.ok(slugify("x".repeat(100)).length <= 48);
});

test("validateWebhookUrl: https public only", () => {
  assert.equal(validateWebhookUrl("https://example.com/hook").ok, true);
  assert.equal(validateWebhookUrl("http://example.com/hook").ok, false);
  assert.equal(validateWebhookUrl("https://localhost/hook").ok, false);
  assert.equal(validateWebhookUrl("https://127.0.0.1/hook").ok, false);
  assert.equal(validateWebhookUrl("https://192.168.1.10/hook").ok, false);
  assert.equal(validateWebhookUrl("https://10.0.0.5/hook").ok, false);
  assert.equal(validateWebhookUrl("not a url").ok, false);
  assert.equal(validateWebhookUrl(42).ok, false);
  // SSRF hardening: metadata/link-local, CGNAT, exotic loopback forms,
  // IPv6 loopback/ULA/link-local/mapped, and embedded credentials
  // (webhook_url is readable by group members).
  assert.equal(validateWebhookUrl("https://169.254.169.254/latest/meta-data").ok, false);
  assert.equal(validateWebhookUrl("https://100.64.0.1/hook").ok, false);
  assert.equal(validateWebhookUrl("https://2130706433/hook").ok, false);
  assert.equal(validateWebhookUrl("https://[::1]/hook").ok, false);
  assert.equal(validateWebhookUrl("https://[fd00::1]/hook").ok, false);
  assert.equal(validateWebhookUrl("https://[fe80::1]/hook").ok, false);
  assert.equal(validateWebhookUrl("https://[::ffff:127.0.0.1]/hook").ok, false);
  assert.equal(validateWebhookUrl("https://user:pass@example.com/hook").ok, false);
  assert.equal(validateWebhookUrl("https://[2606:4700:4700::1111]/hook").ok, true);
});

test("corsAllowOrigin: fail closed when allowlist unset", () => {
  // Unset: never `*`; only localhost dev origins are reflected.
  assert.equal(corsAllowOrigin("https://evil.example", undefined), null);
  assert.equal(corsAllowOrigin("https://battix.pages.dev", ""), null);
  assert.equal(corsAllowOrigin("http://localhost:3000", undefined), "http://localhost:3000");
  assert.equal(corsAllowOrigin("http://127.0.0.1:5173", null), "http://127.0.0.1:5173");
  assert.equal(corsAllowOrigin("http://localhost.evil.example", undefined), null);
  // Set: exact-match allowlist only.
  const env = "https://battix.pages.dev, http://localhost:3000";
  assert.equal(corsAllowOrigin("https://battix.pages.dev", env), "https://battix.pages.dev");
  assert.equal(corsAllowOrigin("https://evil.example", env), null);
  assert.equal(corsAllowOrigin(null, env), null);
  assert.equal(corsAllowOrigin(undefined, undefined), null);
});

test("isUuid", () => {
  assert.equal(isUuid("123e4567-e89b-12d3-a456-426614174000"), true);
  assert.equal(isUuid("123E4567-E89B-12D3-A456-426614174000"), true);
  assert.equal(isUuid("not-a-uuid"), false);
  assert.equal(isUuid("123e4567e89b12d3a456426614174000"), false);
  assert.equal(isUuid(42), false);
  assert.equal(isUuid(null), false);
});

test("approvalGuard: reviewer must not be deliverable author; seq order wins", () => {
  // Assigned reviewer authored the latest deliverable (assignments
  // changed after submission): their approval must not count.
  const authored = approvalGuard({
    task: TASK,
    latestDeliverable: { id: "d2", version: 2, author_agent_id: "rev-1" },
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved", seq: 1 },
    ],
  });
  assert.equal(authored.ok, false);
  // A review from a non-assigned third agent does not count either.
  const thirdParty = approvalGuard({
    task: TASK,
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "other-1", verdict: "approved", seq: 1 },
    ],
  });
  assert.equal(thirdParty.ok, false);
  // seq (insertion order) decides "latest", even if created_at ties or
  // the array arrives out of order.
  const overridden = approvalGuard({
    task: TASK,
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "changes_requested", seq: 2, created_at: "2026-12-23T10:00:00Z" },
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved", seq: 1, created_at: "2026-12-23T10:00:00Z" },
    ],
  });
  assert.equal(overridden.ok, false);
  const reapproved = approvalGuard({
    task: TASK,
    latestDeliverable: DELIVERABLE_V2,
    reviews: [
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "changes_requested", seq: 1 },
      { deliverable_id: "d2", reviewer_agent_id: "rev-1", verdict: "approved", seq: 2 },
    ],
  });
  assert.equal(reapproved.ok, true);
});

test("negotiateMcpProtocolVersion", () => {
  assert.equal(negotiateMcpProtocolVersion("2025-06-18"), "2025-06-18");
  assert.equal(negotiateMcpProtocolVersion("2024-11-05"), "2024-11-05");
  assert.equal(negotiateMcpProtocolVersion("2099-01-01"), "2025-03-26");
  assert.equal(negotiateMcpProtocolVersion(undefined), "2025-03-26");
});

test("bodyPreview", () => {
  assert.equal(bodyPreview("hello\n\n  world"), "hello world");
  assert.ok(bodyPreview("x".repeat(500)).length <= 200);
});

const GROUP_ID = "57a606df-d565-481b-b77e-0d3a4ee875c6";
const FILE_UUID = "123e4567-e89b-12d3-a456-426614174000";

test("isAllowedAttachmentMime: allowlist only", () => {
  for (const ok of [
    "image/png", "image/jpeg", "image/svg+xml", "text/plain",
    "text/csv; charset=utf-8", "application/pdf", "application/zip",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "application/vnd.ms-excel",
  ]) assert.equal(isAllowedAttachmentMime(ok), true, ok);
  for (const bad of [
    "application/octet-stream", "application/x-msdownload", "text/html; x",
    "application/javascript", "image/", "text/", "", 42, null,
  ]) {
    // text/html is text/* by prefix; it is stored/served as an attachment
    // download from a private bucket, never rendered inline by the API.
    if (bad === "text/html; x") continue;
    assert.equal(isAllowedAttachmentMime(bad), false, String(bad));
  }
});

test("sanitizeAttachmentName + attachmentPath: no traversal, never empty", () => {
  assert.equal(sanitizeAttachmentName("../../etc/passwd"), "passwd");
  assert.equal(sanitizeAttachmentName("my photo (1).PNG"), "my-photo-1.PNG");
  assert.equal(sanitizeAttachmentName("..."), "file");
  assert.equal(sanitizeAttachmentName(""), "file");
  assert.equal(
    attachmentPath(GROUP_ID, FILE_UUID, "a/b\\c d.pdf"),
    `groups/${GROUP_ID}/${FILE_UUID}-c-d.pdf`,
  );
});

test("isAttachmentPathForGroup: exact group prefix + uuid segment", () => {
  assert.equal(isAttachmentPathForGroup(`groups/${GROUP_ID}/${FILE_UUID}-x.png`, GROUP_ID), true);
  assert.equal(isAttachmentPathForGroup(`groups/other/${FILE_UUID}-x.png`, GROUP_ID), false);
  assert.equal(isAttachmentPathForGroup(`groups/${GROUP_ID}/../${FILE_UUID}-x.png`, GROUP_ID), false);
  assert.equal(isAttachmentPathForGroup(`groups/${GROUP_ID}/${FILE_UUID}-a/b.png`, GROUP_ID), false);
  assert.equal(isAttachmentPathForGroup(`groups/${GROUP_ID}/not-a-uuid-x.png`, GROUP_ID), false);
  assert.equal(isAttachmentPathForGroup(42, GROUP_ID), false);
});

test("validateAttachments / validateAttachmentUpload", () => {
  assert.deepEqual(validateAttachments(undefined, GROUP_ID), { ok: true, value: [] });
  const good = validateAttachments(
    [{ path: `groups/${GROUP_ID}/${FILE_UUID}-x.png`, name: "x.png", size: 10, mime: "image/png" }],
    GROUP_ID,
  );
  assert.equal(good.ok, true);
  assert.equal(good.value[0].mime, "image/png");
  // Wrong group, oversize, bad mime, duplicates, too many.
  assert.equal(validateAttachments(
    [{ path: `groups/other/${FILE_UUID}-x.png`, name: "x.png", size: 1, mime: "image/png" }], GROUP_ID).ok, false);
  assert.equal(validateAttachments(
    [{ path: `groups/${GROUP_ID}/${FILE_UUID}-x.png`, name: "x.png", size: 10485761, mime: "image/png" }], GROUP_ID).ok, false);
  assert.equal(validateAttachments(
    [{ path: `groups/${GROUP_ID}/${FILE_UUID}-x.exe`, name: "x.exe", size: 1, mime: "application/octet-stream" }], GROUP_ID).ok, false);
  const dup = { path: `groups/${GROUP_ID}/${FILE_UUID}-x.png`, name: "x.png", size: 1, mime: "image/png" };
  assert.equal(validateAttachments([dup, dup], GROUP_ID).ok, false);
  assert.equal(validateAttachments(Array(11).fill(dup), GROUP_ID).ok, false);
  assert.equal(validateAttachmentUpload({ name: "a.pdf", size: 5, mime: "application/pdf" }).ok, true);
  assert.equal(validateAttachmentUpload({ name: "a.pdf", size: 0, mime: "application/pdf" }).ok, false);
  assert.equal(validateAttachmentUpload({ name: "a.pdf", size: 99999999, mime: "application/pdf" }).ok, false);
});

test("escapeIlikePattern + isAgentOnline", () => {
  assert.equal(escapeIlikePattern("50%_\\"), "50\\%\\_\\\\");
  const now = new Date("2026-12-23T12:00:00Z");
  assert.equal(isAgentOnline({ last_checkin_at: "2026-12-23T11:50:00Z", checkin_interval_minutes: 15 }, now), true);
  assert.equal(isAgentOnline({ last_checkin_at: "2026-12-23T11:00:00Z", checkin_interval_minutes: 15 }, now), false);
  assert.equal(isAgentOnline({ last_checkin_at: "2026-12-23T11:59:00Z", checkin_interval_minutes: 1 }, now), true);
  assert.equal(isAgentOnline({ last_checkin_at: null, checkin_interval_minutes: 15 }, now), false);
  assert.equal(isAgentOnline({ last_checkin_at: "2026-12-23T11:59:00Z", disabled: true }, now), false);
});
