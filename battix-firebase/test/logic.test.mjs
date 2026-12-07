import { readFileSync } from "node:fs";
const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
const start = src.indexOf("const DEMO_AGENTS");
const end = src.indexOf("// ---------- wiring ----------");
let n = 0;
const uid = () => "id-" + (++n);
const now = () => new Date().toISOString();
const logActivity = (w, action, summary) => w.activity.unshift({ action, summary });
const notify = (w, title) => w.notifications.unshift({ title });
const code = src.slice(start, end);
const fn = new Function("uid", "now", "logActivity", "notify",
  code + "\nreturn { seedDemoAgents, executeTask, reviewTask, humanDecision };");
const { seedDemoAgents, executeTask, reviewTask, humanDecision } = fn(uid, now, logActivity, notify);
const assert = (cond, msg) => { if (!cond) throw new Error("FAIL: " + msg); console.log("ok -", msg); };
const w = { agents: [], tasks: [], activity: [], notifications: [] };
assert(seedDemoAgents(w) === 3 && w.agents.every(a => a.is_demo), "3 labelled demo agents seeded");
assert(seedDemoAgents(w) === 0, "seeding is idempotent");
const dev = w.agents.find(a => a.name === "Developer Agent");
const rev = w.agents.find(a => a.name === "Reviewer Agent");
const task = { id: "t1", title: "Build feature", description: "desc", assignee_agent_id: dev.id,
  reviewer_agent_id: dev.id, status: "assigned", deliverables: [], reviews: [], executions: [], approvals: [] };
w.tasks.push(task);
executeTask(w, task);
assert(task.deliverables.length === 1 && task.status === "waiting_for_review", "execute -> deliverable v1, waiting_for_review");
let blocked = false; try { reviewTask(w, task, "auto"); } catch (e) { blocked = /Self-review/.test(e.message); }
assert(blocked, "self-review blocked");
task.reviewer_agent_id = rev.id;
const r1 = reviewTask(w, task, "auto");
assert(r1.outcome === "changes_requested" && task.status === "changes_requested", "auto review v1 -> changes requested");
executeTask(w, task);
assert(task.deliverables.length === 2 && task.deliverables[1].content.includes("addresses reviewer feedback"), "revision v2 incorporates feedback");
const r2 = reviewTask(w, task, "auto");
assert(r2.outcome === "approved" && task.human_approval_status === "pending", "auto review v2 -> approved, human pending");
humanDecision(w, task, "approved");
assert(task.status === "completed" && task.progress === 100, "human approve -> completed");
const task2 = { ...task, id: "t2", deliverables: [], reviews: [], executions: [], approvals: [], status: "assigned" };
executeTask(w, task2); reviewTask(w, task2, "approved"); humanDecision(w, task2, "rejected", "no");
assert(task2.status === "changes_requested" && task2.human_approval_status === "rejected", "human reject path works");
let faked = false;
const ext = { id: "ext", name: "External", connection_type: "rest_api", enabled: true, is_demo: false, capabilities: [] };
w.agents.push(ext);
try { executeTask(w, { ...task2, assignee_agent_id: "ext", deliverables: [], executions: [] }); }
catch (e) { faked = /not implemented/.test(e.message); }
assert(faked, "non-demo agent execution refused, not faked");
console.log("ALL LOGIC TESTS PASSED");

// ---------- agent login accounts ----------
const fn2 = new Function("uid", "now", "logActivity", "notify",
  code + `\nreturn { assertHumanActor, validateAgentAccountInput, agentAccountErrorMessage,
    buildAgentProfileDoc, buildAgentWorkspaceProfile, addAgentMembership,
    setAgentAccessEnabled, removeAgentAccess, workspaceVisibleTo,
    submitDeliverable, submitReview, humanDecision };`);
const A = fn2(uid, now, logActivity, notify);
const throws = (f, re, msg) => { let ok = false; try { f(); } catch (e) { ok = re.test(e.message); } assert(ok, msg); };

// input validation + error mapping (secondary-app creation helper logic)
const input = A.validateAgentAccountInput({ name: " Instinct ", email: "Agent@Example.com", password: "secret1", agent_role: "executor", capabilities: "research, coding" });
assert(input.name === "Instinct" && input.email === "agent@example.com" && input.capabilities.length === 2, "agent account input normalized");
throws(() => A.validateAgentAccountInput({ name: "X", email: "bad", password: "secret1" }), /valid agent email/, "invalid agent email rejected");
throws(() => A.validateAgentAccountInput({ name: "X", email: "a@b.co", password: "123" }), /at least 6/, "weak agent password rejected");
assert(/already has an account/.test(A.agentAccountErrorMessage({ code: "auth/email-already-in-use" })), "email-already-in-use mapped clearly");
assert(/too weak/.test(A.agentAccountErrorMessage({ code: "auth/weak-password" })), "weak-password mapped");

// profile docs never contain the password
const profDoc = A.buildAgentProfileDoc(input, "agent-uid-1", "owner-uid", "ws1");
assert(profDoc.accountType === "agent" && profDoc.ownerUid === "owner-uid" && !("password" in profDoc), "agent profile doc: accountType/owner, no password");
const wsProfile = A.buildAgentWorkspaceProfile(input, "agent-uid-1");
assert(wsProfile.userUid === "agent-uid-1" && wsProfile.connection_type === "login_account" && !("password" in wsProfile), "workspace agent profile: login_account, no password");

// membership scoping
const sw = { name: "Shared", ownerUid: "owner-uid", memberUids: ["owner-uid"], memberRoles: { "owner-uid": "owner" },
  agents: [], tasks: [], activity: [], notifications: [] };
A.addAgentMembership(sw, wsProfile);
assert(sw.memberUids.includes("agent-uid-1") && sw.memberRoles["agent-uid-1"] === "agent", "agent added as workspace member with agent role");
assert(A.workspaceVisibleTo(sw, "agent-uid-1") && A.workspaceVisibleTo(sw, "owner-uid"), "workspace visible to owner and member agent");
assert(!A.workspaceVisibleTo(sw, "stranger-uid"), "workspace NOT visible to non-member");
A.addAgentMembership(sw, wsProfile);
assert(sw.memberUids.filter(u => u === "agent-uid-1").length === 1, "membership add is idempotent");

// human-only guards
throws(() => A.assertHumanActor({ accountType: "agent" }, "create workspaces"), /cannot create workspaces/, "agent blocked from human-only action");
A.assertHumanActor({ accountType: "human" }, "create workspaces");
console.log("ok - human allowed human-only action");
throws(() => A.humanDecision(sw, { title: "T", approvals: [] }, "approved", "", "agent"), /cannot give final human approval/, "agent cannot human-approve");

// agent submits own deliverable; other agent reviews; self-review blocked
const revInput = A.validateAgentAccountInput({ name: "Reviewer Bot", email: "rev@example.com", password: "secret2", agent_role: "reviewer" });
const revProfile = A.buildAgentWorkspaceProfile(revInput, "agent-uid-2");
A.addAgentMembership(sw, revProfile);
const atask = { id: "at1", title: "Agent task", assignee_agent_id: wsProfile.id, reviewer_agent_id: wsProfile.id,
  status: "assigned", deliverables: [], reviews: [], executions: [], approvals: [] };
sw.tasks.push(atask);
throws(() => A.submitDeliverable(sw, atask, revProfile.id, "not mine"), /not assigned to you/, "agent cannot submit for another agent's task");
const v = A.submitDeliverable(sw, atask, wsProfile.id, "# Result\nDone by the agent itself.");
assert(v === 1 && atask.status === "waiting_for_review", "agent submits deliverable v1 as itself");
throws(() => A.submitReview(sw, atask, wsProfile.id, "approved", "self"), /not the assigned reviewer|Self-review/, "executor cannot review own work");
atask.reviewer_agent_id = revProfile.id;
const arev = A.submitReview(sw, atask, revProfile.id, "approved", "Looks good", "Scope covered");
assert(arev.outcome === "approved" && atask.human_approval_status === "pending", "reviewer agent approves -> human pending");
A.humanDecision(sw, atask, "approved", "", "human");
assert(atask.status === "completed", "human final approval completes agent task");

// disable removes membership; enable restores; remove revokes fully
A.setAgentAccessEnabled(sw, wsProfile.id, false);
assert(!sw.memberUids.includes("agent-uid-1") && !A.workspaceVisibleTo(sw, "agent-uid-1"), "disable removes agent workspace access");
throws(() => A.submitDeliverable(sw, atask, wsProfile.id, "x"), /disabled/, "disabled agent cannot submit");
A.setAgentAccessEnabled(sw, wsProfile.id, true);
assert(sw.memberUids.includes("agent-uid-1"), "enable restores agent membership");
A.removeAgentAccess(sw, wsProfile.id);
assert(!sw.memberUids.includes("agent-uid-1") && !sw.agents.some(a => a.id === wsProfile.id), "remove revokes membership and profile");
console.log("ALL AGENT-ACCOUNT TESTS PASSED");

// ---------- WhatsApp-style chat logic ----------
const fn3 = new Function("uid", "now", "logActivity", "notify",
  code + `\nreturn { normalizeConversation, createConversation, conversationMembers,
    addChatMessage, findMentionedDemoAgent, demoChatReply,
    toggleMessageReaction, setMessagePinned, deleteOwnMessage,
    renameConversation, setConversationMembers, CHAT_EMOJIS };`);
const C = fn3(uid, now, logActivity, notify);
assert(Array.isArray(C.CHAT_EMOJIS) && C.CHAT_EMOJIS.length === 8, "8 chat reaction emojis");

const cw = { agents: [], projects: [{ id: "p1", name: "Polaris" }], tasks: [{ id: "t9", title: "Fix leak" }],
  conversations: [], messages: [], activity: [], notifications: [] };
seedDemoAgents(cw);
const cdev = cw.agents.find((a) => a.name === "Developer Agent");
const crev = cw.agents.find((a) => a.name === "Reviewer Agent");

// conversation creation
throws(() => C.createConversation(cw, { kind: "direct", memberIds: [] }), /exactly one agent/, "DM requires exactly one agent");
throws(() => C.createConversation(cw, { kind: "project", memberIds: [], linkId: null }), /Pick a project/, "project channel requires a project");
const dm = C.createConversation(cw, { kind: "direct", memberIds: [cdev.id] });
assert(dm.kind === "direct" && dm.title === "Developer Agent" && dm.members.length === 1, "DM created, title defaults to agent name");
const grp = C.createConversation(cw, { kind: "group", title: "Ops", memberIds: [cdev.id, crev.id] });
assert(grp.title === "Ops" && grp.members.length === 2, "group created with members");
const pc = C.createConversation(cw, { kind: "project", memberIds: [], linkId: "p1" });
assert(pc.title === "Polaris" && pc.project_id === "p1", "project channel title defaults to project name");
const tc = C.createConversation(cw, { kind: "task", memberIds: [cdev.id], linkId: "t9" });
assert(tc.title === "Fix leak" && tc.task_id === "t9", "task channel title defaults to task name");
const legacy = C.normalizeConversation({ id: "old", title: "Old", kind: "group" });
assert(legacy.members.length === 0 && legacy.project_id === null, "legacy conversation normalized with empty members");
cw.conversations.push(dm, grp, pc, tc);

// members: legacy (no list) = everyone; explicit list = only those
const allMembers = C.conversationMembers(cw, legacy);
assert(allMembers.length === 1 + cw.agents.length && allMembers[0].kind === "human", "legacy conversation members = owner + all agents");
const dmMembers = C.conversationMembers(cw, dm);
assert(dmMembers.length === 2 && dmMembers[1].name === "Developer Agent", "DM members = owner + the one agent");

// messages: send, reply-to, validation
throws(() => C.addChatMessage(cw, "nope", { body: "hi" }), /Conversation not found/, "message to unknown conversation rejected");
throws(() => C.addChatMessage(cw, dm.id, { body: "   " }), /Message is empty/, "empty message rejected");
const m1 = C.addChatMessage(cw, dm.id, { body: "Hello dev", sender_type: "human", sender_uid: "owner-uid", sender_name: "Mustafa" });
assert(m1.body === "Hello dev" && m1.reactions.length === 0 && m1.pinned === false && m1.deleted === false, "message added with chat defaults");
const m2 = C.addChatMessage(cw, dm.id, { body: "On it", sender_type: "agent", sender_agent_id: cdev.id, sender_uid: "demo:" + cdev.id,
  reply_to: { id: m1.id, body: "Hello dev", sender_name: "Mustafa" } });
assert(m2.reply_to && m2.reply_to.id === m1.id, "reply-to quote stored on message");

// mention detection + deterministic demo reply
assert(C.findMentionedDemoAgent(cw, "hey Developer Agent, look") === cdev, "demo agent found by full name");
assert(C.findMentionedDemoAgent(cw, "developer, please check") === cdev, "demo agent found by first name");
assert(C.findMentionedDemoAgent(cw, "hello everyone") === null, "no mention -> no demo reply");
cdev.enabled = false;
assert(C.findMentionedDemoAgent(cw, "Developer Agent?") === null, "disabled demo agent is not mentioned");
cdev.enabled = true;
const reply = C.demoChatReply(cdev, "please review this");
assert(reply.includes("Developer Agent") && reply.includes("LOCAL DEMO") && reply.includes("please review this"), "demo reply is labelled and quotes the message");

// reactions: toggle on/off, unknown emoji, deleted guard
C.toggleMessageReaction(cw, m1.id, "👍", "owner-uid", "Mustafa");
assert(m1.reactions.length === 1, "reaction added");
C.toggleMessageReaction(cw, m1.id, "👍", "owner-uid", "Mustafa");
assert(m1.reactions.length === 0, "same reaction toggles off");
C.toggleMessageReaction(cw, m1.id, "❤️", "owner-uid", "Mustafa");
C.toggleMessageReaction(cw, m1.id, "❤️", "agent-uid", "Bot");
assert(m1.reactions.length === 2, "two users can react with the same emoji");
throws(() => C.toggleMessageReaction(cw, m1.id, "💩", "owner-uid", "Mustafa"), /Unknown reaction/, "unknown emoji rejected");

// pin / unpin
C.setMessagePinned(cw, m1.id, true);
assert(m1.pinned === true, "message pinned");
C.setMessagePinned(cw, m1.id, false);
assert(m1.pinned === false, "message unpinned");

// delete: own only, soft delete keeps the message row
throws(() => C.deleteOwnMessage(cw, m1.id, "someone-else"), /only delete your own/, "cannot delete another sender's message");
C.deleteOwnMessage(cw, m2.id, "demo:" + cdev.id);
assert(m2.deleted === true && m2.body === "" && m2.reactions.length === 0, "own message soft-deleted");
throws(() => C.toggleMessageReaction(cw, m2.id, "👍", "owner-uid", "Mustafa"), /deleted message/, "cannot react to a deleted message");

// rename + members
C.renameConversation(cw, grp.id, "Ops room");
assert(grp.title === "Ops room", "conversation renamed");
throws(() => C.renameConversation(cw, grp.id, "  "), /title is required/, "empty rename rejected");
throws(() => C.setConversationMembers(cw, dm.id, [crev.id]), /Direct messages/, "DM membership cannot change");
C.setConversationMembers(cw, grp.id, [cdev.id]);
assert(grp.members.length === 1 && grp.members[0] === cdev.id, "group members updated");
console.log("ALL CHAT TESTS PASSED");

// ---------- fintech charts (real data only) ----------
const escLocal = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fnFintech = new Function("esc",
  code + `\nreturn { chartSeries, areaChartSVG, monthBars, agentTaskStats };`);
const H = fnFintech(escLocal);
const today = new Date().toISOString().slice(0, 10);
const hw = { tasks: [
  { id: "t1", status: "completed", created_at: today, approvals: [{ decision: "approved", created_at: today }] },
  { id: "t2", status: "completed", created_at: today, approvals: [{ decision: "approved", created_at: today }] },
  { id: "t3", status: "in_progress", created_at: today, approvals: [] },
], agents: [] };
const s7 = H.chartSeries(hw, 7);
assert(s7.labels.length === 7 && s7.completed[6] === 2 && s7.created[6] === 3, "chart series buckets real completed/created counts");
assert(H.areaChartSVG(s7.labels, s7.created, s7.completed).includes("<svg") && H.areaChartSVG(s7.labels, s7.created, s7.completed).includes("Completed tasks") === false, "area chart renders svg");
assert(H.monthBars(hw).includes('class="bars"'), "month bars render");
assert(H.agentTaskStats({ tasks: hw.tasks, agents: [] }, "x").done === 0, "agent stats default to zero for unknown agent");
const hw2 = { tasks: [{ id: "t1", status: "completed", assignee_agent_id: "a1", created_at: today, approvals: [], reviews: [] },
  { id: "t2", status: "todo", assignee_agent_id: "a1", created_at: today, approvals: [], reviews: [{ reviewer_agent_id: "a1" }] }] };
assert(JSON.stringify(H.agentTaskStats(hw2, "a1")) === JSON.stringify({ assigned: 2, done: 1, reviews: 1 }), "agent stats count assigned/done/reviews");
assert(H.areaChartSVG(s7.labels, s7.created, s7.completed).includes('text-anchor="start"') && H.areaChartSVG(s7.labels, s7.created, s7.completed).includes('text-anchor="end"'), "chart edge labels anchored start/end, not clipped");
console.log("ALL CHART TESTS PASSED");

// ---------- QA fixes: approval guard, workflow final status, comments, edit, search ----------
const fn4 = new Function("uid", "now", "logActivity", "notify",
  code + `\nreturn { humanDecision, humanDecisionGuard, runWorkflow, addTaskComment, editMessage, searchWorkspace, executeTask, reviewTask, seedDemoAgents };`);
const Q = fn4(uid, now, logActivity, notify);
const qw = { agents: [], tasks: [], workflows: [], conversations: [], messages: [], activity: [], notifications: [] };
seedDemoAgents(qw);
const qdev = qw.agents.find((a) => a.name === "Developer Agent");
const qrev = qw.agents.find((a) => a.name === "Reviewer Agent");

// approval guard: no deliverable / no approved review -> blocked
const guardTask = { id: "g1", title: "Guard", assignee_agent_id: qdev.id, reviewer_agent_id: qrev.id,
  status: "todo", progress: 0, human_approval_status: "not_requested", deliverables: [], reviews: [], executions: [], approvals: [] };
qw.tasks.push(guardTask);
throws(() => Q.humanDecision(qw, guardTask, "approved"), /no deliverable/, "approve blocked on unexecuted task with no deliverable");
throws(() => Q.humanDecision(qw, guardTask, "rejected"), /Nothing to reject/, "reject blocked on unexecuted task");
Q.executeTask(qw, guardTask);
throws(() => Q.humanDecision(qw, guardTask, "approved"), /approved peer review/, "approve blocked before any review");
Q.reviewTask(qw, guardTask, "changes_requested");
throws(() => Q.humanDecision(qw, guardTask, "approved"), /approved peer review/, "approve blocked after changes-requested review");
Q.executeTask(qw, guardTask);
Q.reviewTask(qw, guardTask, "approved");
Q.humanDecision(qw, guardTask, "approved");
assert(guardTask.status === "completed", "approve works after approved review of latest deliverable");

// approve blocked after a human rejection until a fresh revision + review
const rejTask = { id: "g2", title: "Rejected", assignee_agent_id: qdev.id, reviewer_agent_id: qrev.id,
  status: "todo", progress: 0, human_approval_status: "not_requested", deliverables: [], reviews: [], executions: [], approvals: [] };
qw.tasks.push(rejTask);
Q.executeTask(qw, rejTask);
Q.reviewTask(qw, rejTask, "approved");
Q.humanDecision(qw, rejTask, "rejected", "needs work");
assert(rejTask.status === "changes_requested", "human reject returns task to changes requested");
throws(() => Q.humanDecision(qw, rejTask, "approved"), /awaiting human approval/, "approve blocked after human rejection despite approved review of latest deliverable");
Q.executeTask(qw, rejTask);
Q.reviewTask(qw, rejTask, "approved");
Q.humanDecision(qw, rejTask, "approved");
assert(rejTask.status === "completed", "approve works again after fresh revision + approved review");

// workflow run ends on human decision (no more stuck "Waiting For Approval")
const wf = { id: "wf1", name: "Loop", description: "", last_run: null, runs: [],
  nodes: [{ id: "start", type: "start", label: "Start" },
    { id: "agent", type: "agent", label: "Agent executes", config: { agent_id: qdev.id, title: "WF task" } },
    { id: "review", type: "review", label: "Peer review", config: { agent_id: qrev.id } },
    { id: "approval", type: "approval", label: "Human approval" },
    { id: "end", type: "end", label: "End" }] };
qw.workflows.push(wf);
const wfTask = Q.runWorkflow(qw, wf);
assert(wf.last_run.status === "waiting_for_approval" && wf.last_run.task_id === wfTask.id, "workflow run pauses at human approval");
Q.humanDecision(qw, wfTask, "approved");
assert(wf.last_run.status === "approved" && wf.last_run.ended_at && wf.runs.length === 1, "workflow run ends approved with history entry");
const wfTask2 = Q.runWorkflow(qw, wf);
Q.humanDecision(qw, wfTask2, "rejected", "not good enough");
assert(wf.last_run.status === "rejected" && wf.runs.length === 3, "workflow run ends rejected with history entry");
assert(wf.runs[0].log.some((l) => l.node === "Human approval" && l.status === "rejected"), "rejected run log records the human decision");

// task comments
const cm = Q.addTaskComment(qw, guardTask.id, "Please double-check the numbers", { name: "Mustafa", type: "human" });
assert(cm.body.includes("double-check") && guardTask.comments.length === 1, "task comment added");
throws(() => Q.addTaskComment(qw, guardTask.id, "   ", { name: "X", type: "human" }), /Comment is empty/, "empty comment rejected");

// message edit (own only)
const cmw = { agents: [], projects: [], tasks: [], conversations: [{ id: "c1", title: "DM", kind: "direct", members: [], created_at: now() }], messages: [], activity: [], notifications: [] };
const em = Q.addTaskComment; // (unused alias guard)
const C2 = fn3(uid, now, logActivity, notify);
const mm = C2.addChatMessage(cmw, "c1", { body: "hello", sender_type: "human", sender_uid: "u1", sender_name: "Mustafa" });
Q.editMessage(cmw, mm.id, "u1", "hello world");
assert(mm.body === "hello world" && mm.edited === true, "own message edited and marked");
throws(() => Q.editMessage(cmw, mm.id, "u2", "hijack"), /only edit your own/, "cannot edit another sender's message");

// global search covers conversations and messages too
const sh = Q.searchWorkspace({ tasks: [{ id: "t1", title: "Fix leak", description: "" }], agents: [], projects: [],
  conversations: [{ id: "c9", title: "Ops room" }], messages: [{ id: "m9", conversation_id: "c9", body: "the leak is fixed", deleted: false }] }, "leak");
assert(sh.tasks.length === 1 && sh.conversations.length === 0 && sh.messages.length === 1, "search finds tasks and messages");
const sh2 = Q.searchWorkspace({ tasks: [], agents: [], projects: [], conversations: [{ id: "c9", title: "Ops room" }], messages: [] }, "ops");
assert(sh2.conversations.length === 1, "search finds conversations");
console.log("ALL QA-FIX TESTS PASSED");
