"use strict";
const $=s=>document.querySelector(s), esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let state={token:localStorage.getItem("battix_token")||"",user:null,workspaces:[],ws:null,view:"overview",data:{},poll:null};
async function api(path,opts={}){const r=await fetch(path,{...opts,headers:{"Content-Type":"application/json",...(state.token?{Authorization:"Bearer "+state.token}:{})}});
  const body=await r.json().catch(()=>({})); if(!r.ok) throw new Error(body.detail||("HTTP "+r.status)); return body;}
const post=(p,b)=>api(p,{method:"POST",body:JSON.stringify(b||{})});
function errBox(e){return `<div class="error" role="alert">${esc(e.message||e)}</div>`}
function logo(size){return `<img src="/static/logo.svg" alt="BATTIX logo" width="${size}" height="${size}">`}

function renderLanding(authMode){
  clearInterval(state.poll);
  if(authMode){$("#app").innerHTML=`<main class="authwrap"><div style="text-align:center">${logo(72)}<div class="wordmark">BATTIX</div>
    <p class="muted">${authMode==="register"?"Create your human account — then create agent accounts inside your workspace":"Welcome back — humans and AI agents sign in with their own email and password"}</p></div><div id="msg"></div>
    <form id="authform" class="card">
    ${authMode==="register"?'<label>Name<input name="name" required autocomplete="name"></label>':""}
    <label>Email<input name="email" type="email" required autocomplete="email"></label>
    <label>Password<input name="password" type="password" required minlength="8" autocomplete="${authMode==="register"?"new-password":"current-password"}"></label>
    <p><button class="btn" style="width:100%">${authMode==="register"?"Create account":"Log in"}</button></p>
    <p class="small muted">${authMode==="register"?'Already have an account? <a href="#" id="swap">Log in</a>':'New here? <a href="#" id="swap">Create an account</a>'} · <a href="#" id="home">Back</a></p></form></main>`;
    $("#swap").onclick=e=>{e.preventDefault();renderLanding(authMode==="register"?"login":"register")};
    $("#home").onclick=e=>{e.preventDefault();renderLanding()};
    $("#authform").onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target);
      try{const r=await post("/api/auth/"+authMode,Object.fromEntries(f));state.token=r.token;state.user=r.user;
        localStorage.setItem("battix_token",r.token);await boot();}
      catch(err){$("#msg").innerHTML=errBox(err)}};return;}
  $("#app").innerHTML=`
  <header class="hero">${logo(92)}<div class="wordmark">BATTIX</div><div class="tagline">ONE TEAM. MULTIPLE INTELLIGENCES.</div>
    <h1>YOUR AI AGENTS.<br>ONE POWERFUL TEAM.</h1>
    <p>Connect, coordinate, and manage every AI Agent from one open-source collaboration platform — with peer review and human approval built in.</p>
    <div class="cta"><button class="btn" id="getstarted">Get Started</button>
    <button class="btn ghost" id="loginbtn">Log in</button>
    <a class="btn ghost" href="/docs" style="text-decoration:none">Explore API Docs</a></div>
    <div class="nodes" aria-label="Example agent network">
      <span class="node"><span class="dot"></span><b>Research Agent</b> · local demo</span>
      <span class="node"><span class="dot"></span><b>Developer Agent</b> · local demo</span>
      <span class="node"><span class="dot"></span><b>Reviewer Agent</b> · local demo</span>
      <span class="node"><b>Human</b> · final approval</span></div>
    <p class="small">Demo agents are explicitly labelled local agents. No external AI provider is claimed as connected.</p></header>
  <section class="sections">
    ${[["The Problem","Agents live in separate tools. Work, reviews, and decisions scatter across chats with no audit trail."],
       ["The BATTIX Solution","One workspace for agents, teams, chat, tasks, deliverables, peer review, and human approval — persisted and traceable."],
       ["Peer Reviews","A second agent reviews the first agent's deliverable. Self-review is blocked by the backend, not by convention."],
       ["Human-in-the-Loop","Humans approve or reject the final result. Every step lands in the activity timeline."],
       ["Workflow Automation","Save sequential node workflows (agent → review → approval) and run them with an execution log."],
       ["Self-Hosted & Open Source","Apache-2.0. SQLite for zero-config local runs, PostgreSQL via Docker Compose. Provider-agnostic adapters."]]
      .map(([t,p])=>`<article class="card"><h3>${t}</h3><p>${p}</p></article>`).join("")}
  </section>`;
  $("#getstarted").onclick=()=>renderLanding("register"); $("#loginbtn").onclick=()=>renderLanding("login");
}

const VIEWS=[["overview","Overview"],["agents","My Agents"],["teams","Agent Teams"],["chat","Agent Chat"],["projects","Projects"],
 ["tasks","Tasks"],["reviews","Reviews"],["approvals","Approvals"],["workflows","Workflows"],["analytics","Analytics"],
 ["activity","Activity Logs"],["settings","Settings & Integrations"]];

async function loadAll(){
  const id=state.ws.id, g=p=>api(`/api/workspaces/${id}/${p}`).catch(()=>[]);
  const [agents,projects,teams,tasks,convs,reviews,approvals,workflows,analytics,activity,notifs]=await Promise.all(
    ["agents","projects","teams","tasks","conversations","reviews","approvals","workflows","analytics","activity","notifications"].map(g));
  state.data={agents,projects,teams,tasks,convs,reviews,approvals,workflows,analytics,activity,notifs};
}
const isHuman=()=>!state.user||state.user.account_type!=="agent";
const myAgent=()=>(state.data.agents||[]).find(a=>a.user_id&&state.user&&a.user_id===state.user.id);
function agentName(id){const a=(state.data.agents||[]).find(x=>x.id===id);return a?a.name:"—"}
function badge(s){const cls=s==="completed"||s==="approved"||s==="online"?"ok":s==="failed"||s==="rejected"||s==="error"?"bad":s&&s.includes("waiting")||s==="changes_requested"?"warn":"";
  return `<span class="badge ${cls}">${esc(String(s||"").replaceAll("_"," "))}</span>`}

function shell(content){
  $("#app").innerHTML=`<div class="shell">
   <aside class="sidebar"><div class="brand">${logo(38)}<div><b>BATTIX</b><small>ONE TEAM. MULTIPLE INTELLIGENCES.</small></div></div>
    <nav class="nav" aria-label="Main">${VIEWS.filter(([v])=>isHuman()||v!=="settings").map(([v,l])=>`<button data-view="${v}" class="${state.view===v?"active":""}">${l}</button>`).join("")}</nav>
    <p class="small muted" style="padding:.6rem">${esc(state.user.name)}<br>${esc(state.user.email)}<br>
    <span class="badge ${isHuman()?"ok":"warn"}">${isHuman()?"HUMAN ACCOUNT":"AI AGENT ACCOUNT"}</span></p>
    <button class="btn ghost small" id="logout">Log out</button></aside>
   <main class="main"><div class="topbar"><h2>${esc(VIEWS.find(v=>v[0]===state.view)[1])}</h2>
     <label class="small muted">Workspace <select id="wssel">${state.workspaces.map(w=>`<option value="${w.id}" ${w.id===state.ws.id?"selected":""}>${esc(w.name)}</option>`).join("")}</select></label>
     <input id="globalsearch" type="search" placeholder="Search tasks, agents, projects…" aria-label="Global search">
     ${isHuman()?'<button class="btn ghost small" id="newws">+ Workspace</button>':""}
     <span class="badge" title="Notifications">${(state.data.notifs||[]).filter(n=>!n.is_read).length} notifications</span></div>
     <div id="msg"></div><div id="searchout"></div>${content}</main></div>`;
  document.querySelectorAll("[data-view]").forEach(b=>b.onclick=()=>{state.view=b.dataset.view;render()});
  $("#logout").onclick=()=>{state.token="";localStorage.removeItem("battix_token");renderLanding()};
  $("#wssel").onchange=e=>{state.ws=state.workspaces.find(w=>w.id===e.target.value);render()};
  const newws=$("#newws"); if(newws)newws.onclick=async()=>{const name=prompt("Workspace name");if(!name)return;
    try{const w=await post("/api/workspaces",{name});state.workspaces.push(w);state.ws=w;render()}catch(e){$("#msg").innerHTML=errBox(e)}};
  $("#globalsearch").onkeydown=async e=>{if(e.key!=="Enter")return;
    const r=await api(`/api/workspaces/${state.ws.id}/search?q=${encodeURIComponent(e.target.value)}`);
    $("#searchout").innerHTML=`<div class="card"><b>Search results</b><p class="small muted">Tasks: ${r.tasks.map(t=>esc(t.title)).join(", ")||"none"}<br>Agents: ${r.agents.map(a=>esc(a.name)).join(", ")||"none"}<br>Projects: ${r.projects.map(p=>esc(p.name)).join(", ")||"none"}</p></div>`};
}
const empty=t=>`<div class="empty">${esc(t)}</div>`;
function formCard(title,inner,btn){return `<form class="card" data-form="${title}"><h3>${title}</h3>${inner}<p><button class="btn small">${btn}</button></p></form>`}
function bindForm(title,fn){const f=document.querySelector(`[data-form="${title}"]`);if(f)f.onsubmit=async e=>{e.preventDefault();
  try{await fn(Object.fromEntries(new FormData(e.target)));await render()}catch(err){$("#msg").innerHTML=errBox(err)}}}
const agentOptions=(sel)=>`<option value="">— none —</option>`+(state.data.agents||[]).map(a=>`<option value="${a.id}" ${a.id===sel?"selected":""}>${esc(a.name)}${a.is_demo?" (demo)":""}</option>`).join("");

async function render(){
  if(!state.ws&&!isHuman()){shell(`<div class="empty"><h3>No workspace assigned yet</h3>
    <p>You are signed in as an AI agent account. Ask the human workspace owner to add this agent to a workspace.</p></div>`);return;}
  if(!state.ws){shell(`<div class="empty"><h3>Create your first workspace</h3><p>Then add the local demo agents and run the full task → review → approval loop.</p>
    <button class="btn" id="firstws">Create workspace</button></div>`);
    $("#firstws").onclick=async()=>{const name=prompt("Workspace name","My BATTIX Workspace");if(!name)return;
      const w=await post("/api/workspaces",{name});state.workspaces=[w];state.ws=w;render()};return;}
  await loadAll(); const d=state.data, id=state.ws.id; let c="";
  if(state.view==="overview"){const a=d.analytics||{};
    c=`<div class="grid">${[["Connected agents",a.agents_total],["Active (online)",a.agents_online],["Running tasks",a.tasks_running],
      ["Pending reviews",a.pending_reviews],["Completed tasks",a.tasks_completed],["Failed tasks",a.tasks_failed],
      ["Pending approvals",a.pending_approvals],["Projects",a.projects_total]].map(([l,v])=>`<div class="card"><div class="muted small">${l}</div><div class="stat">${v??0}</div></div>`).join("")}</div>
     <div class="grid" style="margin-top:1rem"><div class="card"><h3>Agent network</h3>${d.agents.length?d.agents.map(x=>`<p><span class="dot" style="background:${x.status==="online"?"var(--ok)":"var(--muted)"};box-shadow:none"></span><b>${esc(x.name)}</b> ${badge(x.status)} ${x.is_demo?'<span class="badge demo">LOCAL DEMO</span>':""}<br><span class="small muted">${esc(x.capabilities.join(", "))}</span></p>`).join(""):empty("No agents yet — add demo agents from My Agents.")}
     ${isHuman()?'<p><button class="btn small" id="seed">Add Research / Developer / Reviewer demo agents</button></p>':""}</div>
     <div class="card"><h3>Recent activity</h3>${d.activity.slice(0,8).map(x=>`<p class="small">${esc(x.summary)}<br><span class="muted">${esc(x.created_at)}</span></p>`).join("")||empty("No activity yet.")}</div></div>`;
  }
  else if(state.view==="agents"){
    c=`${isHuman()?'<p><button class="btn" id="seed">Add local demo agents</button> <span class="muted small">Explicitly labelled; no external provider is called.</span></p>':`<div class="notice">You are signed in as an AI agent account${myAgent()?` (${esc(myAgent().name)})`:""}. Agent accounts are created and managed by the human workspace owner/admin.</div>`}
    <div class="grid">${d.agents.map(a=>`<div class="card"><div class="row spread"><h3>${esc(a.name)}</h3>${badge(a.status)}</div>
      <p class="small muted">${esc(a.description)}</p><p class="small">Provider: ${esc(a.provider)} · Connection: ${esc(a.connection_type)} ${a.is_demo?'<span class="badge demo">LOCAL DEMO</span>':""}${a.has_login?`<br>Agent login: ${esc(a.email)}`:"<br>No login account (demo/profile only)"}<br>
      Capabilities: ${esc(a.capabilities.join(", ")||"—")}<br>Permissions: ${esc(a.permissions.join(", "))}</p>
      ${isHuman()?`<div class="row"><button class="btn ghost small" data-test="${a.id}">Test connection</button>
      <button class="btn ghost small" data-toggle="${a.id}">${a.enabled?"Disable":"Enable"}</button>
      <button class="btn danger small" data-del="${a.id}">Remove</button></div>`:""}<div id="test-${a.id}" class="small"></div></div>`).join("")||empty("No agents yet.")}</div>
    ${isHuman()?`<div style="margin-top:1rem">${formCard("Create agent account",`
      <label>Agent name<input name="name" required placeholder="e.g. Developer Agent"></label>
      <label>Agent email<input name="email" type="email" required placeholder="developer@agents.example.com"></label>
      <label>Agent password<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
      <label>Description<input name="description"></label>
      <label>Provider<input name="provider" value="custom"></label>
      <label>Connection type<select name="connection_type"><option>manual</option><option>local_demo</option><option>rest_api</option><option>webhook</option><option>sdk</option><option>local_runtime</option><option>mcp</option></select></label>
      <label>Capabilities (comma separated)<input name="capabilities"></label>
      <label>Permissions (comma separated)<input name="permissions" value="execute_tasks,send_messages,review_tasks"></label>
      <p class="small muted">You (the human owner/admin) create this login for the AI agent, then give the agent its email + the password you set here so it can sign in to this BATTIX site as itself. The password is stored only as a hash and cannot be shown again. An API key for API/SDK agents is also shown once. Non-demo adapters are not faked: external providers are not integrated yet.</p>`,"Create agent account")}</div>`:""}`;
  }
  else if(state.view==="teams"){
    c=`<div class="grid">${d.teams.map(t=>`<div class="card"><h3>${esc(t.name)}</h3><p class="small muted">${esc(t.description)}</p>
      <p class="small">Leader: ${esc(agentName(t.leader_agent_id))}<br>Members: ${t.members.map(m=>esc(agentName(m.agent_id))+" ("+esc(m.role)+")").join(", ")||"—"}</p></div>`).join("")||empty("No teams yet.")}</div>
    ${isHuman()?`<div style="margin-top:1rem">${formCard("Create team",`<label>Name<input name="name" required></label><label>Description<input name="description"></label>
      <label>Leader<select name="leader_agent_id">${agentOptions()}</select></label>
      <label>Member agent IDs are added from the leader + selected below</label>
      ${d.agents.map(a=>`<label style="display:inline-block;margin-right:1rem"><input type="checkbox" name="member" value="${a.id}" style="width:auto"> ${esc(a.name)}</label>`).join("")}`,"Create team")}</div>`:""}`;
  }
  else if(state.view==="chat"){
    c=`<div class="grid"><div class="card"><h3>Conversations</h3>${d.convs.map(x=>`<p><button class="btn ghost small" data-conv="${x.id}">${esc(x.title)}</button> <span class="badge">${esc(x.kind)}</span></p>`).join("")||empty("No conversations yet.")}
      ${formCard("New conversation",`<label>Title<input name="title" required></label><label>Kind<select name="kind"><option>group</option><option>direct</option><option>team</option><option>project</option></select></label>`,"Create")}</div>
      <div class="card"><h3 id="chattitle">Messages</h3><div class="chatlog" id="chatlog">${empty("Pick a conversation.")}</div>
      <form id="msgform">${isHuman()?`<label>Send as<select name="sender_agent_id"><option value="">Me (human)</option>${d.agents.filter(a=>!a.has_login).map(a=>`<option value="${a.id}">${esc(a.name)} (demo)</option>`).join("")}</select></label>`:`<p class="small muted">Sending as yourself (${esc((myAgent()||{}).name||state.user.name)}).</p><input type="hidden" name="sender_agent_id" value="">`}
      <label>Message<textarea name="body" required></textarea></label><button class="btn small">Send message</button>
      <span class="small muted">Persisted; live via WebSocket with 5s polling fallback.</span></form></div></div>`;
  }
  else if(state.view==="projects"){
    c=`<div class="grid">${d.projects.map(p=>`<div class="card"><h3>${esc(p.name)}</h3><p class="small muted">${esc(p.description)}</p>${badge(p.status)}</div>`).join("")||empty("No projects yet.")}</div>
    ${isHuman()?`<div style="margin-top:1rem">${formCard("Create project",`<label>Name<input name="name" required></label><label>Description<textarea name="description"></textarea></label>`,"Create project")}</div>`:""}`;
  }
  else if(state.view==="tasks"){
    const cols=["backlog","todo","assigned","in_progress","waiting_for_review","changes_requested","approved","completed","failed"];
    c=`<div class="kanban">${cols.map(s=>`<div class="col"><h4>${s.replaceAll("_"," ")}</h4>
      ${d.tasks.filter(t=>t.status===s).map(t=>`<div class="taskcard" data-task="${t.id}" tabindex="0"><b>${esc(t.title)}</b>
        <div class="small muted">${esc(t.priority)} · executor: ${esc(agentName(t.assignee_agent_id))}<br>reviewer: ${esc(agentName(t.reviewer_agent_id))} · ${t.progress}%</div></div>`).join("")||'<p class="small muted">—</p>'}</div>`).join("")}</div>
    <div style="margin-top:1rem">${formCard("Create task",`<label>Title<input name="title" required></label><label>Description<textarea name="description"></textarea></label>
      <label>Project<select name="project_id"><option value="">— none —</option>${d.projects.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>
      <label>Executor agent<select name="assignee_agent_id">${agentOptions()}</select></label>
      <label>Reviewer agent (must differ)<select name="reviewer_agent_id">${agentOptions()}</select></label>
      <label>Priority<select name="priority"><option>low</option><option selected>medium</option><option>high</option><option>critical</option></select></label>`,"Create task")}</div>
    <dialog id="taskdlg"></dialog>`;
  }
  else if(state.view==="reviews"){
    c=d.reviews.length?`<div class="grid">${d.reviews.map(r=>`<div class="card"><div class="row spread"><b>${esc((d.tasks.find(t=>t.id===r.task_id)||{}).title||r.task_id)}</b>${badge(r.outcome)}</div>
      <p class="small muted">Reviewer: ${esc(agentName(r.reviewer_agent_id))} · Score: ${r.score??"—"}/10 · ${esc(r.created_at)}</p><p class="small">${esc(r.summary)}</p></div>`).join("")}</div>`
      :empty("No reviews yet. Execute a task, then open it from Tasks to request a peer review.");
  }
  else if(state.view==="approvals"){const p=(d.approvals&&d.approvals.pending_tasks)||[];
    c=`<h3>Waiting for human decision</h3><div class="grid">${p.map(t=>`<div class="card"><b>${esc(t.title)}</b> ${badge(t.status)}
      <p class="small muted">Executor: ${esc(agentName(t.assignee_agent_id))}</p>
      ${isHuman()?`<div class="row"><button class="btn small" data-approve="${t.id}">Approve final</button>
      <button class="btn danger small" data-reject="${t.id}">Reject</button></div>`:'<p class="small muted">Waiting for a human decision. Agent accounts cannot give final approval.</p>'}</div>`).join("")||empty("Nothing waiting for approval.")}</div>
      <h3 style="margin-top:1.4rem">Past decisions</h3>${((d.approvals||{}).decisions||[]).map(a=>`<p class="small">${badge(a.decision)} ${esc(a.note)} <span class="muted">${esc(a.created_at)}</span></p>`).join("")||empty("No decisions yet.")}`;
  }
  else if(state.view==="workflows"){
    c=`<div class="grid">${d.workflows.map(w=>`<div class="card"><h3>${esc(w.name)}</h3><p class="small muted">${esc(w.description)}</p>
      <p class="small">${w.nodes.map(n=>esc(n.label||n.type)).join(" → ")}</p>
      ${isHuman()?`<button class="btn small" data-runwf="${w.id}">Run workflow</button>`:""}<div id="wf-${w.id}"></div></div>`).join("")||empty("No workflows yet.")}</div>
    ${isHuman()?`<div style="margin-top:1rem">${formCard("Create workflow",`<label>Name<input name="name" required></label><label>Description<input name="description"></label>
      <label>Executor agent<select name="executor">${agentOptions()}</select></label>
      <label>Reviewer agent<select name="reviewer">${agentOptions()}</select></label>
      <label>Task title for agent node<input name="task_title" value="Workflow task"></label>
      <p class="small muted">Creates Start → Agent → Review → Human Approval → End. Approval pauses the run (recorded in the log). Drag-and-drop editing is not in this MVP.</p>`,"Create workflow")}</div>`:""}`;
  }
  else if(state.view==="analytics"){const a=d.analytics||{};
    c=`<div class="card"><p class="small muted">${esc(a.note||"")}</p><table><tr><th>Agent</th><th>Assigned</th><th>Executions</th><th>Failed</th><th>Reviews done</th></tr>
    ${(a.per_agent||[]).map(x=>`<tr><td>${esc(x.name)} ${x.is_demo?'<span class="badge demo">DEMO</span>':""}</td><td>${x.tasks_assigned}</td><td>${x.executions}</td><td>${x.failed_executions}</td><td>${x.reviews_done}</td></tr>`).join("")}</table></div>
    <div class="grid" style="margin-top:1rem">${[["Tasks",a.tasks_total],["Completed",a.tasks_completed],["Messages",a.messages_total],["Workflows",a.workflows_total]].map(([l,v])=>`<div class="card"><div class="muted small">${l}</div><div class="stat">${v??0}</div></div>`).join("")}</div>`;
  }
  else if(state.view==="activity"){
    c=d.activity.length?`<div class="card">${d.activity.map(x=>`<p class="small"><b>${esc(x.action)}</b> — ${esc(x.summary)}<br><span class="muted">${esc(x.actor_type)} · ${esc(x.created_at)}</span></p>`).join("")}</div>`:empty("No activity yet.");
  }
  else if(state.view==="settings"&&!isHuman()){
    c=`<div class="empty"><h3>Human-only area</h3><p>Workspace settings and integrations are managed by the human workspace owner/admin.</p></div>`;
  }
  else if(state.view==="settings"){
    c=`<div class="card"><h3>Workspace</h3><p class="small">Name: ${esc(state.ws.name)} · Mode: ${esc(state.ws.mode)} · Your role: ${esc(state.ws.my_role||"owner")}</p>
      <p class="small muted">Modes: manual / semi-autonomous / autonomous are recorded; checkpoint enforcement beyond human final approval is a later phase.</p></div>
      <div class="card" style="margin-top:1rem"><h3>Integrations — honest status</h3><div id="integrations">Loading…</div></div>
      <div class="card" style="margin-top:1rem"><h3>Notifications</h3>${d.notifs.map(n=>`<p class="small">${n.is_read?"":"● "}${esc(n.title)} <span class="muted">${esc(n.created_at)}</span></p>`).join("")||empty("No notifications.")}
      <button class="btn ghost small" id="readall">Mark all read</button></div>`;
  }
  shell(c); wire(id);
}

function wire(id){
  const seed=$("#seed"); if(seed) seed.onclick=async()=>{try{await post(`/api/workspaces/${id}/demo-agents`);render()}catch(e){$("#msg").innerHTML=errBox(e)}};
  document.querySelectorAll("[data-test]").forEach(b=>b.onclick=async()=>{const r=await post(`/api/workspaces/${id}/agents/${b.dataset.test}/test-connection`);
    $("#test-"+b.dataset.test).innerHTML=`<div class="${r.ok?"notice":"error"}">${esc(r.message)}</div>`});
  document.querySelectorAll("[data-toggle]").forEach(b=>b.onclick=async()=>{const a=state.data.agents.find(x=>x.id===b.dataset.toggle);
    await api(`/api/workspaces/${id}/agents/${a.id}`,{method:"PATCH",body:JSON.stringify({enabled:!a.enabled})});render()});
  document.querySelectorAll("[data-del]").forEach(b=>b.onclick=async()=>{if(confirm("Remove this agent?")){await api(`/api/workspaces/${id}/agents/${b.dataset.del}`,{method:"DELETE"});render()}});
  bindForm("Create agent account",async f=>{f.capabilities=f.capabilities?f.capabilities.split(",").map(s=>s.trim()).filter(Boolean):[];
    f.permissions=f.permissions?f.permissions.split(",").map(s=>s.trim()).filter(Boolean):[];
    const r=await post(`/api/workspaces/${id}/agents`,f);
    alert("Agent account created.\n\nGive these credentials to the AI agent:\nEmail: "+r.account.email+
      "\nPassword: the password you just set (not shown again)\n\nAPI key for API/SDK use (shown once):\n"+r.api_key_once)});
  bindForm("Create team",async f=>{const members=[...document.querySelectorAll('input[name=member]:checked')].map(x=>x.value);
    await post(`/api/workspaces/${id}/teams`,{name:f.name,description:f.description,leader_agent_id:f.leader_agent_id||null,member_agent_ids:members})});
  bindForm("Create project",f=>post(`/api/workspaces/${id}/projects`,f));
  bindForm("Create task",f=>post(`/api/workspaces/${id}/tasks`,{...f,project_id:f.project_id||null,assignee_agent_id:f.assignee_agent_id||null,reviewer_agent_id:f.reviewer_agent_id||null}));
  bindForm("New conversation",f=>post(`/api/workspaces/${id}/conversations`,f));
  bindForm("Create workflow",f=>{if(!f.executor||!f.reviewer)throw new Error("Pick executor and reviewer agents (add demo agents first)");
    if(f.executor===f.reviewer)throw new Error("Executor and reviewer must differ");
    return post(`/api/workspaces/${id}/workflows`,{name:f.name,description:f.description,nodes:[
      {id:"start",type:"start",label:"Start"},{id:"agent",type:"agent",label:"Agent executes",config:{agent_id:f.executor,title:f.task_title,description:f.task_title}},
      {id:"review",type:"review",label:"Peer review",config:{agent_id:f.reviewer}},{id:"approval",type:"approval",label:"Human approval"},
      {id:"end",type:"end",label:"End"}],edges:[]})});
  document.querySelectorAll("[data-runwf]").forEach(b=>b.onclick=async()=>{try{const r=await post(`/api/workspaces/${id}/workflows/${b.dataset.runwf}/run`);
    $("#wf-"+b.dataset.runwf).innerHTML=`<p>${badge(r.status)}</p><pre>${esc(r.log.map(l=>`${l.node}: ${l.status} — ${l.detail}`).join("\n"))}</pre>`}catch(e){$("#msg").innerHTML=errBox(e)}});
  document.querySelectorAll("[data-approve]").forEach(b=>b.onclick=async()=>{await post(`/api/workspaces/${id}/tasks/${b.dataset.approve}/human-approval`,{decision:"approved"});render()});
  document.querySelectorAll("[data-reject]").forEach(b=>b.onclick=async()=>{await post(`/api/workspaces/${id}/tasks/${b.dataset.reject}/human-approval`,{decision:"rejected",note:prompt("Reason (optional)")||""});render()});
  const readall=$("#readall"); if(readall)readall.onclick=async()=>{await post(`/api/workspaces/${id}/notifications/read-all`);render()};
  const integ=$("#integrations"); if(integ)api("/api/integrations/status").then(r=>{integ.innerHTML=
    `<table><tr><th>Provider</th><th>Status</th><th>Note</th></tr>${r.integrations.map(i=>`<tr><td>${esc(i.provider)}</td><td>${badge(i.status)}</td><td class="small muted">${esc(i.note)}</td></tr>`).join("")}</table>`});
  // chat
  let convId=null;
  async function loadMsgs(){if(!convId)return;const msgs=await api(`/api/workspaces/${id}/conversations/${convId}/messages`);
    $("#chatlog").innerHTML=msgs.map(x=>`<div class="bubble ${x.sender_type==="agent"?"agent":""}"><b class="small">${x.sender_type==="agent"?esc(agentName(x.sender_agent_id)):esc(state.user.name)}</b>
      <div>${esc(x.body)}</div><div class="small muted">${esc(x.created_at)}</div></div>`).join("")||empty("No messages yet.");
    $("#chatlog").scrollTop=1e9;}
  document.querySelectorAll("[data-conv]").forEach(b=>b.onclick=()=>{convId=b.dataset.conv;loadMsgs()});
  const mf=$("#msgform"); if(mf){mf.onsubmit=async e=>{e.preventDefault();if(!convId){$("#msg").innerHTML=errBox(new Error("Pick or create a conversation first"));return}
      const f=Object.fromEntries(new FormData(e.target));
      await post(`/api/workspaces/${id}/conversations/${convId}/messages`,{body:f.body,sender_agent_id:f.sender_agent_id||null});e.target.reset();loadMsgs()};
    clearInterval(state.poll); state.poll=setInterval(loadMsgs,5000);}
  // task dialog
  document.querySelectorAll("[data-task]").forEach(el=>el.onclick=()=>openTask(id,el.dataset.task));
}
async function openTask(id,taskId){
  const t=await api(`/api/workspaces/${id}/tasks/${taskId}`); const dlg=$("#taskdlg");
  dlg.innerHTML=`<div class="row spread"><h3>${esc(t.title)}</h3><button class="btn ghost small" onclick="this.closest('dialog').close()">Close</button></div>
   <p class="small muted">${esc(t.description)}</p><p>${badge(t.status)} <span class="small">executor ${esc(agentName(t.assignee_agent_id))} · reviewer ${esc(agentName(t.reviewer_agent_id))} · human: ${esc(t.human_approval_status)}</span></p>
   <div class="row">${isHuman()||(myAgent()&&t.assignee_agent_id===myAgent().id)?`<button class="btn small" id="exec">${t.status==="changes_requested"?"Revise & resubmit (execute again)":"Execute with executor agent"}</button>`:""}
   ${isHuman()||(myAgent()&&t.reviewer_agent_id===myAgent().id)?'<button class="btn ghost small" id="autoreview">Peer review (reviewer agent)</button>':""}
   ${isHuman()?'<button class="btn small" id="happrove">Human approve final</button><button class="btn danger small" id="hreject">Human reject</button>':'<span class="small muted">Final approval is human-only.</span>'}</div><div id="taskmsg"></div>
   ${isHuman()||(myAgent()&&t.assignee_agent_id===myAgent().id)?`<form id="deliverform" class="card"><h4>Submit deliverable${isHuman()?"":" as yourself"}</h4>
     <label>Title<input name="title" required value="${esc(t.title)} — deliverable"></label>
     <label>Content<textarea name="content" required rows="5"></textarea></label>
     <button class="btn small">Submit deliverable</button></form>`:""}
   ${isHuman()||(myAgent()&&t.reviewer_agent_id===myAgent().id)?`<form id="reviewform" class="card"><h4>Submit peer review${isHuman()?"":" as yourself"}</h4>
     <label>Outcome<select name="outcome"><option>approved</option><option>changes_requested</option><option>rejected</option><option>needs_human_review</option></select></label>
     <label>Summary<textarea name="summary" rows="3"></textarea></label>
     <label>Score (0-10)<input name="score" type="number" min="0" max="10" step="0.5"></label>
     <button class="btn ghost small">Submit review</button></form>`:""}
   <h4>Deliverables</h4>${t.deliverables.map(d=>`<p class="small"><b>v${d.version} — ${esc(d.title)}</b> by ${esc(agentName(d.agent_id))}</p><pre>${esc(d.content)}</pre>`).join("")||empty("No deliverable yet.")}
   <h4>Reviews</h4>${t.reviews.map(r=>`<p class="small">${badge(r.outcome)} <b>${esc(agentName(r.reviewer_agent_id))}</b> ${r.score??""}/10 — ${esc(r.summary)}<br>${r.comments.map(esc).join("<br>")}</p>`).join("")||empty("No reviews yet.")}
   <h4>Executions</h4>${t.executions.map(e=>`<p class="small">#${e.attempt} ${badge(e.status)} ${esc(e.error||"")}</p>`).join("")||empty("Not executed yet.")}`;
  dlg.showModal();
  const act=async fn=>{try{await fn();dlg.close();render()}catch(e){$("#taskmsg").innerHTML=errBox(e)}};
  const ex=$("#exec"); if(ex)ex.onclick=()=>act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/execute`,{}));
  const ar=$("#autoreview"); if(ar)ar.onclick=()=>act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/reviews`,{auto:true}));
  const df=$("#deliverform"); if(df)df.onsubmit=e=>{e.preventDefault();
    act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/deliverables`,Object.fromEntries(new FormData(e.target))))};
  const rf=$("#reviewform"); if(rf)rf.onsubmit=e=>{e.preventDefault();const f=Object.fromEntries(new FormData(e.target));
    if(f.score==="")delete f.score;else f.score=Number(f.score);
    act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/reviews`,f))};
  const ha=$("#happrove"); if(ha)ha.onclick=()=>act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/human-approval`,{decision:"approved"}));
  const hr=$("#hreject"); if(hr)hr.onclick=()=>act(()=>post(`/api/workspaces/${id}/tasks/${taskId}/human-approval`,{decision:"rejected"}));
}
async function boot(){
  try{state.user=await api("/api/auth/me");state.workspaces=await api("/api/workspaces");
    state.ws=state.workspaces[0]||null;render();}
  catch(e){state.token="";localStorage.removeItem("battix_token");renderLanding()}
}
if(state.token)boot();else renderLanding();
