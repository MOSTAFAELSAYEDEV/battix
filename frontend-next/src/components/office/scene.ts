import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Agent } from "@/lib/types";

// BATTIX Batcave v3 — NO sidebar: every app section is a PLACE in the
// cave. Dashboard = Batcomputer command center, Agents = central desk
// hall (marketing/dev team zones), Meeting = glass chat chamber,
// Tasks / Decisions / Library / Activity / Connect / Settings /
// Groups / System = themed glass chambers around the ring. Clicking a
// chamber flies the camera to a pulled-back interior viewpoint and the
// React layer opens that section's real UI in a side panel. Agents are
// cute chibi figures who walk to the Meeting Room for the side chat.

export type BuiltinRoom =
  | "dashboard" | "agents" | "meeting" | "tasks" | "decisions"
  | "library" | "activity" | "connect" | "settings" | "groups" | "system";
/** Built-in section place, or a user-created custom chamber id. */
export type OfficeRoom = BuiltinRoom | (string & {});

export interface CustomRoomDef {
  id: string;
  name: string;
  icon: string;
  color: string;
  slot: number;
}
/** Free slots around the ring for user-created chambers. */
export const CUSTOM_SLOTS: { x: number; z: number; w: number; d: number }[] = [
  { x: -16.5, z: -20, w: 11, d: 8.5 },
  { x: 16.5, z: -20, w: 11, d: 8.5 },
  { x: -33, z: -7.8, w: 10.5, d: 7.2 },
  { x: 33, z: -9.5, w: 10.5, d: 7.2 },
  { x: -33, z: 9.3, w: 10.5, d: 7.2 },
  { x: 33, z: 9.3, w: 10.5, d: 7.2 },
];

export interface OfficeCallbacks {
  onAgentClick: (agentId: string) => void;
  onRoomClick: (room: OfficeRoom) => void;
}

const PALETTE = [0xffb020, 0x2ec4b6, 0xef476f, 0x4cc9f0, 0x9b5de5, 0x80ed99, 0xff8fa3, 0xf4a261];
const YELLOW = 0xffde00;

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

export function agentColor(id: string): string {
  return `#${PALETTE[hashCode(id) % PALETTE.length].toString(16).padStart(6, "0")}`;
}

export function skillsOf(a: Agent): string[] {
  if (Array.isArray(a.capabilities)) return a.capabilities.filter(Boolean);
  if (typeof a.capabilities === "string") {
    return a.capabilities.split(",").map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function isOnline(a: Agent): boolean {
  if (a.disabled || !a.last_checkin_at) return false;
  const interval = (a.checkin_interval_minutes || 15) * 60_000;
  return Date.now() - new Date(a.last_checkin_at).getTime() < interval * 2.5;
}

type Zone = "marketing" | "development" | "lead" | "open";

export function zoneOf(a: Agent): Zone {
  const text = `${a.title || ""} ${a.role || ""} ${skillsOf(a).join(" ")}`.toLowerCase();
  if (/market|social|content|seo|brand|ads|campaign/.test(text)) return "marketing";
  if (/dev|code|engineer|program|backend|frontend|software|test|qa/.test(text)) return "development";
  if (/lead|manager|ceo|director/.test(text) || a.role === "lead") return "lead";
  return "open";
}

// ---------- seeded random (stable cave every load) ----------
function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------- canvas textures ----------
function canvasTex(w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  draw(c.getContext("2d")!, w, h);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function rockTexture(): THREE.CanvasTexture {
  const rand = rng(1337);
  const tex = canvasTex(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#23262c";
    ctx.fillRect(0, 0, w, h);
    const shades = ["#2b2f36", "#1c1f24", "#33373f", "#262a30", "#3a3e46", "#202329", "#2e3138"];
    for (let i = 0; i < 900; i++) {
      ctx.fillStyle = shades[Math.floor(rand() * shades.length)];
      ctx.globalAlpha = 0.25 + rand() * 0.55;
      const x = rand() * w, y = rand() * h, r = 8 + rand() * 46;
      ctx.beginPath();
      const pts = 5 + Math.floor(rand() * 4);
      for (let p = 0; p < pts; p++) {
        const a = (p / pts) * Math.PI * 2;
        const rr = r * (0.55 + rand() * 0.7);
        const px = x + Math.cos(a) * rr, py = y + Math.sin(a) * rr;
        if (p === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.closePath(); ctx.fill();
    }
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = "#121419";
    for (let i = 0; i < 90; i++) {
      ctx.lineWidth = 0.6 + rand() * 1.6;
      ctx.beginPath();
      let x = rand() * w, y = rand() * h;
      ctx.moveTo(x, y);
      for (let s = 0; s < 5; s++) { x += (rand() - 0.5) * 70; y += rand() * 46; ctx.lineTo(x, y); }
      ctx.stroke();
    }
    ctx.globalAlpha = 0.35;
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = rand() > 0.5 ? "#454a54" : "#101216";
      ctx.fillRect(rand() * w, rand() * h, 1.6, 1.6);
    }
    ctx.globalAlpha = 1;
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function floorTexture(): THREE.CanvasTexture {
  const rand = rng(4242);
  const tex = canvasTex(512, 512, (ctx, w, h) => {
    ctx.fillStyle = "#1a1d22";
    ctx.fillRect(0, 0, w, h);
    const tile = 128;
    for (let ty = 0; ty < h / tile; ty++) {
      for (let tx = 0; tx < w / tile; tx++) {
        const v = 24 + Math.floor(rand() * 14);
        ctx.fillStyle = `rgb(${v},${v + 3},${v + 8})`;
        ctx.fillRect(tx * tile + 2, ty * tile + 2, tile - 4, tile - 4);
        for (let i = 0; i < 260; i++) {
          ctx.fillStyle = rand() > 0.5 ? "rgba(90,98,112,0.25)" : "rgba(8,10,13,0.35)";
          ctx.fillRect(tx * tile + rand() * tile, ty * tile + rand() * tile, 1.8, 1.8);
        }
      }
    }
    ctx.strokeStyle = "#0c0e11";
    ctx.lineWidth = 3;
    for (let i = 0; i <= w / tile; i++) {
      ctx.beginPath(); ctx.moveTo(i * tile, 0); ctx.lineTo(i * tile, h); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i * tile); ctx.lineTo(w, i * tile); ctx.stroke();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(12, 9);
  return tex;
}

function metalTexture(): THREE.CanvasTexture {
  const rand = rng(777);
  const tex = canvasTex(256, 256, (ctx, w, h) => {
    ctx.fillStyle = "#22262e";
    ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 1600; i++) {
      ctx.fillStyle = rand() > 0.5 ? "rgba(120,130,148,0.10)" : "rgba(0,0,0,0.18)";
      ctx.fillRect(rand() * w, rand() * h, 2, 1);
    }
    ctx.strokeStyle = "#14171d";
    ctx.lineWidth = 3;
    ctx.strokeRect(3, 3, w - 6, h - 6);
    ctx.fillStyle = "#3c434f";
    for (const [x, y] of [[16, 16], [w - 16, 16], [16, h - 16], [w - 16, h - 16]]) {
      ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.fill();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  return tex;
}

function drawBat(ctx: CanvasRenderingContext2D, cx: number, cy: number, s: number, color: string) {
  const pts: [number, number][] = [
    [-3, 0.85], [-1.85, 0.15], [-1.25, 0.72], [-0.55, 0.05], [-0.28, 0.58], [0, 0.34],
    [0.28, 0.58], [0.55, 0.05], [1.25, 0.72], [1.85, 0.15], [3, 0.85], [2.25, -0.55],
    [1.25, -0.28], [0.62, -0.95], [0, -0.48], [-0.62, -0.95], [-1.25, -0.28], [-2.25, -0.55],
  ];
  ctx.fillStyle = color;
  ctx.beginPath();
  pts.forEach(([x, y], i) => {
    const px = cx + x * s, py = cy - y * s;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  });
  ctx.closePath(); ctx.fill();
}

function batShape(): THREE.Shape {
  const shape = new THREE.Shape();
  const pts: [number, number][] = [
    [-3, 0.85], [-1.85, 0.15], [-1.25, 0.72], [-0.55, 0.05], [-0.28, 0.58], [0, 0.34],
    [0.28, 0.58], [0.55, 0.05], [1.25, 0.72], [1.85, 0.15], [3, 0.85], [2.25, -0.55],
    [1.25, -0.28], [0.62, -0.95], [0, -0.48], [-0.62, -0.95], [-1.25, -0.28], [-2.25, -0.55],
  ];
  pts.forEach(([x, y], i) => { if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y); });
  shape.closePath();
  return shape;
}

type ScreenKind = "main" | "chart" | "code" | "map" | "bars" | "radar";
function screenTexture(kind: ScreenKind): THREE.CanvasTexture {
  const rand = rng(kind.length * 991 + 17);
  return canvasTex(512, 320, (ctx, w, h) => {
    ctx.fillStyle = "#04121e";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(64,196,255,0.16)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
    ctx.fillStyle = "rgba(10,40,60,0.85)";
    ctx.fillRect(0, 0, w, 34);
    ctx.fillStyle = "#ffde00";
    ctx.font = "800 19px ui-monospace, monospace";
    ctx.textAlign = "left";
    const titles: Record<ScreenKind, string> = {
      main: "BATTIX OS // COMMAND", chart: "AGENT ACTIVITY", code: "CORE.SYS",
      map: "CITY GRID", bars: "TASK THROUGHPUT", radar: "PERIMETER SCAN",
    };
    ctx.fillText(titles[kind], 14, 23);
    ctx.fillStyle = "#3fb96b";
    ctx.beginPath(); ctx.arc(w - 22, 17, 6, 0, Math.PI * 2); ctx.fill();

    if (kind === "main") {
      drawBat(ctx, w / 2, h / 2 - 6, 52, "#ffde00");
      ctx.fillStyle = "#9fdcff";
      ctx.font = "700 17px ui-monospace, monospace";
      ctx.textAlign = "center";
      ctx.fillText("ALL AGENTS ON WATCH", w / 2, h - 34);
    } else if (kind === "chart" || kind === "bars") {
      if (kind === "chart") {
        ctx.strokeStyle = "#40c4ff"; ctx.lineWidth = 3; ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const x = 24 + (i / 24) * (w - 48);
          const y = h - 50 - (Math.sin(i * 0.7) * 0.3 + rand() * 0.55 + 0.35) * (h - 120);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.strokeStyle = "#ffde00"; ctx.lineWidth = 2; ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const x = 24 + (i / 24) * (w - 48);
          const y = h - 50 - (Math.cos(i * 0.5) * 0.22 + rand() * 0.4 + 0.3) * (h - 120);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        }
        ctx.stroke();
      } else {
        for (let i = 0; i < 14; i++) {
          const bh = 40 + rand() * (h - 130);
          ctx.fillStyle = i % 3 === 0 ? "#ffde00" : "#1e7fa8";
          ctx.fillRect(28 + i * 33, h - 44 - bh, 20, bh);
        }
      }
    } else if (kind === "code") {
      const cols = ["#7ee787", "#9fdcff", "#ffde00", "#c792ea", "#8b949e"];
      ctx.font = "15px ui-monospace, monospace";
      for (let line = 0; line < 13; line++) {
        let x = 22 + (line % 3) * 26;
        const segs = 2 + Math.floor(rand() * 3);
        for (let sgm = 0; sgm < segs; sgm++) {
          ctx.fillStyle = cols[Math.floor(rand() * cols.length)];
          const len = 40 + rand() * 110;
          ctx.fillRect(x, 56 + line * 19, len, 8);
          x += len + 16;
          if (x > w - 70) break;
        }
      }
    } else if (kind === "map") {
      ctx.strokeStyle = "rgba(64,196,255,0.55)"; ctx.lineWidth = 2;
      for (let i = 0; i < 9; i++) {
        ctx.beginPath();
        ctx.moveTo(rand() * w, 44);
        ctx.lineTo(rand() * w, h - 14);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(10, 50 + rand() * (h - 70));
        ctx.lineTo(w - 10, 50 + rand() * (h - 70));
        ctx.stroke();
      }
      for (let i = 0; i < 16; i++) {
        ctx.fillStyle = i % 4 === 0 ? "#ffde00" : "#40c4ff";
        ctx.beginPath(); ctx.arc(30 + rand() * (w - 60), 60 + rand() * (h - 90), i % 4 === 0 ? 6 : 3.5, 0, Math.PI * 2); ctx.fill();
      }
    } else {
      ctx.strokeStyle = "rgba(64,196,255,0.6)"; ctx.lineWidth = 2;
      for (const r of [42, 82, 122]) {
        ctx.beginPath(); ctx.arc(w / 2, h / 2 + 18, r, 0, Math.PI * 2); ctx.stroke();
      }
      ctx.strokeStyle = "#ffde00"; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(w / 2, h / 2 + 18);
      ctx.lineTo(w / 2 + Math.cos(-0.7) * 122, h / 2 + 18 + Math.sin(-0.7) * 122); ctx.stroke();
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = "#3fb96b";
        ctx.beginPath();
        ctx.arc(w / 2 + (rand() - 0.5) * 210, h / 2 + 18 + (rand() - 0.5) * 210, 4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
}

function glowTexture(): THREE.CanvasTexture {
  return canvasTex(128, 128, (ctx, w, h) => {
    const grad = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2);
    grad.addColorStop(0, "rgba(255,255,255,1)");
    grad.addColorStop(0.35, "rgba(255,255,255,0.35)");
    grad.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
  });
}

function waterfallTexture(): THREE.CanvasTexture {
  const rand = rng(99);
  const tex = canvasTex(256, 512, (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    for (let i = 0; i < 240; i++) {
      const x = rand() * w;
      const len = 60 + rand() * 220;
      const y = rand() * h;
      ctx.strokeStyle = `rgba(${150 + rand() * 80},${210 + rand() * 40},255,${0.12 + rand() * 0.4})`;
      ctx.lineWidth = 1 + rand() * 2.6;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rand() - 0.5) * 6, y + len); ctx.stroke();
    }
  });
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1.6, 1.4);
  return tex;
}

// ---------- materials / primitives ----------
const mat = (color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.82, metalness: 0.08, ...opts });

function box(
  parent: THREE.Object3D, w: number, h: number, d: number,
  x: number, y: number, z: number, material: THREE.Material,
  opts: { shadow?: boolean; rotY?: number; rotX?: number; rotZ?: number } = {},
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  if (opts.rotY) m.rotation.y = opts.rotY;
  if (opts.rotX) m.rotation.x = opts.rotX;
  if (opts.rotZ) m.rotation.z = opts.rotZ;
  m.castShadow = opts.shadow !== false;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function cyl(
  parent: THREE.Object3D, rTop: number, rBot: number, h: number,
  x: number, y: number, z: number, material: THREE.Material, seg = 20,
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, seg), material);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function labelSprite(lines: { text: string; bold?: boolean; color?: string }[], dot?: string): THREE.Sprite {
  const scale = 2;
  const canvas = document.createElement("canvas");
  canvas.width = 320 * scale;
  canvas.height = (lines.length > 1 ? 104 : 64) * scale;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  const w = 320, h = lines.length > 1 ? 104 : 64;
  ctx.fillStyle = "rgba(5,7,11,0.88)";
  ctx.beginPath();
  ctx.roundRect(6, 6, w - 12, h - 12, 18);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,222,0,0.55)";
  ctx.lineWidth = 2;
  ctx.stroke();
  let y = lines.length > 1 ? 40 : 42;
  for (const line of lines) {
    ctx.fillStyle = line.color || "#ffffff";
    ctx.font = `${line.bold ? "700" : "500"} ${line.bold ? 30 : 24}px Inter, system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(line.text, w / 2, y, w - 36);
    y += 34;
  }
  if (dot) {
    ctx.fillStyle = dot;
    ctx.beginPath();
    ctx.arc(w - 34, 30, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#05070b";
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }),
  );
  sprite.scale.set(2.6, 2.6 * (h / w), 1);
  sprite.renderOrder = 10;
  return sprite;
}

const SIGN_ICONS: Record<string, string> = {
  dashboard: "📊", agents: "🤖", meeting: "💬", tasks: "📌", decisions: "⚖️",
  library: "📚", activity: "📈", connect: "🌀", settings: "⚙️", groups: "👥", system: "🖥️",
};

function drawSign(ctx: CanvasRenderingContext2D, text: string, icon?: string) {
  ctx.clearRect(0, 0, 1024, 168);
  ctx.fillStyle = "rgba(5,7,11,0.95)";
  ctx.beginPath(); ctx.roundRect(6, 6, 1012, 156, 30); ctx.fill();
  ctx.strokeStyle = "#ffde00";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  if (icon) {
    ctx.font = "72px Inter, system-ui, sans-serif";
    ctx.fillText(icon, 96, 88);
  } else {
    drawBat(ctx, 92, 88, 20, "#ffde00");
  }
  drawBat(ctx, 932, 88, 20, "#ffde00");
  ctx.fillStyle = "#ffde00";
  ctx.shadowColor = "rgba(255,222,0,0.65)";
  ctx.shadowBlur = 16;
  ctx.font = "900 64px Inter, system-ui, sans-serif";
  ctx.fillText(text, 512, 88, 730);
  ctx.shadowBlur = 0;
}

function roomSign(text: string, icon?: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 1024; canvas.height = 168;
  const ctx = canvas.getContext("2d")!;
  drawSign(ctx, text, icon);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  // Billboard sign, always on top so chamber names stay readable
  // from the wide overview (they were tiny/illegible before).
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set(5.8, 0.95, 1);
  s.renderOrder = 20;
  s.userData.redrawSign = (next: string) => { drawSign(ctx, next, icon); tex.needsUpdate = true; };
  return s;
}

interface Character {
  agent: Agent;
  group: THREE.Group;
  body: THREE.Group;
  head: THREE.Group;
  armL: THREE.Mesh;
  armR: THREE.Mesh;
  legL: THREE.Mesh;
  legR: THREE.Mesh;
  label: THREE.Sprite;
  bubble: THREE.Sprite;
  home: THREE.Vector3;
  homeRotY: number;
  seat: THREE.Vector3;
  seatRotY: number;
  target: THREE.Vector3;
  targetRotY: number;
  path: THREE.Vector3[];
  phase: number;
  highlightRing: THREE.Mesh;
}

// Desk home positions in the central Agents Hall, grouped by team zone.
const DESKS: Record<Zone, { x: number; z: number; rotY: number }[]> = {
  lead: [
    { x: -3, z: -10, rotY: 0 }, { x: 3, z: -10, rotY: 0 },
  ],
  marketing: [
    { x: -9.8, z: -3.1, rotY: Math.PI / 2 }, { x: -9.8, z: 1.1, rotY: Math.PI / 2 },
    { x: -9.8, z: 5.3, rotY: Math.PI / 2 }, { x: -5.3, z: -3.1, rotY: -Math.PI / 2 },
    { x: -5.3, z: 1.1, rotY: -Math.PI / 2 }, { x: -5.3, z: 5.3, rotY: -Math.PI / 2 },
  ],
  development: [
    { x: 5.3, z: -3.1, rotY: Math.PI / 2 }, { x: 5.3, z: 1.1, rotY: Math.PI / 2 },
    { x: 9.8, z: -3.1, rotY: -Math.PI / 2 }, { x: 9.8, z: 1.1, rotY: -Math.PI / 2 },
    { x: 5.3, z: 5.3, rotY: Math.PI / 2 }, { x: 9.8, z: 5.3, rotY: -Math.PI / 2 },
  ],
  open: [
    { x: -2, z: -5, rotY: 0 }, { x: 2, z: -5, rotY: 0 },
    { x: -2, z: 0.6, rotY: Math.PI }, { x: 2, z: 0.6, rotY: Math.PI },
    { x: -2, z: 6.4, rotY: 0 }, { x: 2, z: 6.4, rotY: 0 },
  ],
};

// Meeting chamber (back-left ring): table + seats (facing = agent rotY).
const MEETING_TABLE = new THREE.Vector3(-29.5, 0, -17);
const MEETING_DOOR = new THREE.Vector3(-20.6, 0.16, -17);
const MEETING_SEATS: { x: number; z: number; facing: number }[] = [
  { x: -34.7, z: -17, facing: Math.PI / 2 },
  { x: -32.3, z: -19.5, facing: 0 }, { x: -29.5, z: -19.5, facing: 0 }, { x: -26.7, z: -19.5, facing: 0 },
  { x: -32.3, z: -14.5, facing: Math.PI }, { x: -29.5, z: -14.5, facing: Math.PI }, { x: -26.7, z: -14.5, facing: Math.PI },
  { x: -24.3, z: -17, facing: -Math.PI / 2 },
];

// Section places around the wide cave ring (center = Agents Hall).
export const ROOM_CENTERS: Record<BuiltinRoom, { x: number; z: number }> = {
  dashboard: { x: 0, z: -21.4 },
  agents: { x: 0, z: -1.2 },
  meeting: { x: -29.5, z: -17 },
  decisions: { x: 29.5, z: -17 },
  library: { x: -32.5, z: 0.8 },
  system: { x: 32.5, z: 0.8 },
  activity: { x: -29.5, z: 17.8 },
  groups: { x: -16.3, z: 20.5 },
  tasks: { x: 0, z: 22.6 },
  settings: { x: 16.3, z: 20.5 },
  connect: { x: 29.5, z: 17.8 },
};

// Camera viewpoints. Overview fills the viewport (wide cave, floor and
// walls to the edges, no black margins). Chamber views are pulled well
// back outside the glass so the WHOLE room frames without clipping.
const OVERVIEW = { pos: new THREE.Vector3(25, 29, 52), target: new THREE.Vector3(0, 0.5, 1.5) };
function roomView(
  room: OfficeRoom,
  customCenters: Map<string, { x: number; z: number }>,
): { pos: THREE.Vector3; target: THREE.Vector3 } {
  const c = (ROOM_CENTERS as Record<string, { x: number; z: number }>)[room] || customCenters.get(room);
  if (!c) return OVERVIEW;
  if (room === "dashboard") {
    return { pos: new THREE.Vector3(-8.5, 8, -3), target: new THREE.Vector3(2, 5.2, -22) };
  }
  if (room === "agents") {
    return { pos: new THREE.Vector3(-5, 17, 25), target: new THREE.Vector3(2, 0.8, -2) };
  }
  const len = Math.hypot(c.x, c.z) || 1;
  const dirX = -c.x / len, dirZ = -c.z / len; // toward cave center
  const dist = room === "meeting" ? 21.5 : 17.5; // meeting chamber is bigger
  return {
    pos: new THREE.Vector3(c.x + dirX * dist, room === "meeting" ? 12 : 10.5, c.z + dirZ * dist),
    // target shifted +x so the room sits left of the side panel
    target: new THREE.Vector3(c.x + 1.8, 1.1, c.z),
  };
}

export class OfficeScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private raycaster = new THREE.Raycaster();
  private characters = new Map<string, Character>();
  private clickTargets: THREE.Object3D[] = [];
  private boardCanvas: HTMLCanvasElement;
  private boardTexture: THREE.CanvasTexture;
  private clock = new THREE.Clock();
  private raf = 0;
  private resizeObs: ResizeObserver;
  private meeting = false;
  private highlighted = new Set<string>();
  private bubbleUntil = 0;
  private disposed = false;
  private pointerDownAt = 0;
  private pointerDownX = 0;
  private pointerDownY = 0;
  private flyKeys = new Set<string>();
  private hoverRoom: OfficeRoom | null = null;
  private roomFrames = new Map<OfficeRoom, THREE.MeshStandardMaterial[]>();
  private camTween: {
    t: number; dur: number;
    fromPos: THREE.Vector3; toPos: THREE.Vector3;
    fromTg: THREE.Vector3; toTg: THREE.Vector3;
  } | null = null;
  // animated bits
  private blinkMats: THREE.MeshStandardMaterial[] = [];
  private waterfallTex: THREE.Texture | null = null;
  private vehicleSpin: THREE.Group | null = null;
  private hologram: THREE.Group | null = null;
  private spinners: { obj: THREE.Object3D; axis: "x" | "y" | "z"; speed: number }[] = [];
  private focusedRoom: OfficeRoom | null = null;
  private signSprites = new Map<string, THREE.Sprite>();
  private signDefaults = new Map<string, string>();
  private customCenters = new Map<string, { x: number; z: number }>();
  private customGroup: THREE.Group | null = null;
  private rootGroup: THREE.Group | null = null;
  private dust: THREE.Points | null = null;
  private glowTex: THREE.CanvasTexture;
  private rockTex: THREE.CanvasTexture;
  private metalTex: THREE.CanvasTexture;
  private screenTexs: Record<ScreenKind, THREE.CanvasTexture>;

  constructor(private canvas: HTMLCanvasElement, private cb: OfficeCallbacks) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.75));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.48;

    this.scene.background = new THREE.Color(0x0a0e16);
    this.scene.fog = new THREE.FogExp2(0x0a0e16, 0.0052);

    this.camera = new THREE.PerspectiveCamera(50, 16 / 10, 0.1, 320);
    this.camera.position.copy(OVERVIEW.pos);
    this.camera.lookAt(OVERVIEW.target);

    canvas.style.touchAction = "none";
    this.controls = new OrbitControls(this.camera, canvas);
    // Mobile: one finger orbits, two fingers pinch-zoom + pan.
    this.controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    this.controls.minPolarAngle = Math.PI / 9;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 120;
    this.controls.target.copy(OVERVIEW.target);

    this.glowTex = glowTexture();
    this.rockTex = rockTexture();
    this.metalTex = metalTexture();
    this.screenTexs = {
      main: screenTexture("main"), chart: screenTexture("chart"), code: screenTexture("code"),
      map: screenTexture("map"), bars: screenTexture("bars"), radar: screenTexture("radar"),
    };

    this.boardCanvas = document.createElement("canvas");
    this.boardCanvas.width = 640;
    this.boardCanvas.height = 400;
    this.boardTexture = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTexture.colorSpace = THREE.SRGBColorSpace;
    this.drawBoard(0, 0);

    this.buildLights();
    this.buildCave();

    this.resizeObs = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.resizeObs.observe(canvas.parentElement);
    this.resize();

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    canvas.addEventListener("pointermove", this.onPointerMove);
    window.addEventListener("keydown", this.onKeyDown);
    window.addEventListener("keyup", this.onKeyUp);
    window.addEventListener("blur", this.onWindowBlur);
    this.tick();
  }

  // ---------- keyboard fly (overview pan + zoom) ----------
  /** WASD/arrows pan the flying overview camera + orbit target across
   *  the cave floor plane; Q/E or +/- zoom; Shift = faster. Orbit
   *  drag/scroll stay as they are. */
  private onWindowBlur = () => { this.flyKeys.clear(); };

  private onKeyDown = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (e.code === "Escape") {
      if (t === document.body || t === this.canvas) this.flyToRoom(null);
      return;
    }
    const codes = ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE",
      "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
      "Equal", "Minus", "NumpadAdd", "NumpadSubtract",
      "ShiftLeft", "ShiftRight"];
    if (!codes.includes(e.code)) return;
    e.preventDefault();
    this.flyKeys.add(e.code);
  };

  private onKeyUp = (e: KeyboardEvent) => { this.flyKeys.delete(e.code); };

  private stepFlyKeys(dt: number) {
    const k = this.flyKeys;
    if (k.size === 0) return;
    const fast = k.has("ShiftLeft") || k.has("ShiftRight");
    // pan in the camera-relative floor plane, keeping overview angle
    const fwd = new THREE.Vector3()
      .subVectors(this.controls.target, this.camera.position);
    fwd.y = 0;
    if (fwd.lengthSq() < 0.001) fwd.set(0, 0, -1);
    fwd.normalize();
    const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
    const move = new THREE.Vector3();
    if (k.has("KeyW") || k.has("ArrowUp")) move.add(fwd);
    if (k.has("KeyS") || k.has("ArrowDown")) move.sub(fwd);
    if (k.has("KeyD") || k.has("ArrowRight")) move.add(right);
    if (k.has("KeyA") || k.has("ArrowLeft")) move.sub(right);
    if (move.lengthSq() > 0) {
      this.camTween = null;
      move.normalize().multiplyScalar((fast ? 42 : 18) * dt);
      const target = this.controls.target.clone().add(move);
      target.x = THREE.MathUtils.clamp(target.x, -42, 42);
      target.z = THREE.MathUtils.clamp(target.z, -27, 38);
      const applied = target.sub(this.controls.target);
      this.controls.target.add(applied);
      this.camera.position.add(applied);
    }
    // zoom: dolly camera toward/away from target (Q out, E in)
    let zoom = 0;
    if (k.has("KeyE") || k.has("Equal") || k.has("NumpadAdd")) zoom += 1;
    if (k.has("KeyQ") || k.has("Minus") || k.has("NumpadSubtract")) zoom -= 1;
    if (zoom !== 0) {
      this.camTween = null;
      const offset = new THREE.Vector3()
        .subVectors(this.camera.position, this.controls.target);
      const dist = THREE.MathUtils.clamp(
        offset.length() * Math.exp(-zoom * (fast ? 2.2 : 1.25) * dt), 8, 110,
      );
      offset.setLength(dist);
      this.camera.position.copy(this.controls.target).add(offset);
    }
  }

  // ---------- camera flights ----------
  flyToRoom(room: OfficeRoom | null) {
    this.focusedRoom = room;
    const view = room ? roomView(room, this.customCenters) : OVERVIEW;
    this.camTween = {
      t: 0, dur: 1.7,
      fromPos: this.camera.position.clone(), toPos: view.pos.clone(),
      fromTg: this.controls.target.clone(), toTg: view.target.clone(),
    };
  }

  focusAgent(agentId: string) {
    const ch = this.characters.get(agentId);
    if (!ch) return;
    const p = ch.group.position;
    this.camTween = {
      t: 0, dur: 1.4,
      fromPos: this.camera.position.clone(),
      toPos: new THREE.Vector3(p.x + 6, 6, p.z + 10),
      fromTg: this.controls.target.clone(),
      toTg: new THREE.Vector3(p.x + 0.8, 1.9, p.z),
    };
  }

  // ---------- lights ----------
  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0x4a6a9c, 0x141a24, 1.1));
    this.scene.add(new THREE.AmbientLight(0x2c3e5c, 1.3));

    const key = new THREE.SpotLight(0xffe9b8, 5200, 0, 0.82, 0.7, 1.5);
    key.position.set(3, 32, 15);
    key.target.position.set(0, 0, -1);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.camera.near = 6;
    key.shadow.camera.far = 85;
    this.scene.add(key, key.target);

    const computerGlow = new THREE.PointLight(0x2a9fd8, 320, 44, 1.7);
    computerGlow.position.set(0, 7, -17);
    this.scene.add(computerGlow);

    const yellowGlow = new THREE.PointLight(YELLOW, 90, 24, 1.8);
    yellowGlow.position.set(0, 5.5, 10);
    this.scene.add(yellowGlow);

    const meetingLight = new THREE.PointLight(0xffe9b8, 85, 18, 1.8);
    meetingLight.position.set(-29.5, 6, -17);
    this.scene.add(meetingLight);

    const devLight = new THREE.PointLight(0x7fd4ff, 65, 18, 1.8);
    devLight.position.set(32.5, 6, 0.8);
    this.scene.add(devLight);

    const fallsLight = new THREE.PointLight(0x3fa8d8, 70, 20, 1.8);
    fallsLight.position.set(-37, 5, -21);
    this.scene.add(fallsLight);
  }

  private glow(parent: THREE.Object3D, x: number, y: number, z: number, scale: number, color: number, opacity = 0.55) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.glowTex, color, transparent: true, opacity,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    s.position.set(x, y, z);
    s.scale.set(scale, scale, 1);
    parent.add(s);
    return s;
  }

  private lightCone(parent: THREE.Object3D, x: number, y: number, z: number, h: number, r: number, color = 0xffedb5) {
    const cone = new THREE.Mesh(
      new THREE.ConeGeometry(r, h, 24, 1, true),
      new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: 0.055, side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    cone.position.set(x, y - h / 2, z);
    parent.add(cone);
  }

  // ---------- cave shell ----------
  private rockMat(repeatX = 3, repeatY = 2): THREE.MeshStandardMaterial {
    const tex = this.rockTex.clone();
    tex.needsUpdate = true;
    tex.repeat.set(repeatX, repeatY);
    return new THREE.MeshStandardMaterial({
      map: tex, bumpMap: tex, bumpScale: 0.9, roughness: 0.96, metalness: 0.02,
    });
  }

  private displacedWall(w: number, h: number, amp: number, seed: number): THREE.Mesh {
    const rand = rng(seed);
    const geo = new THREE.PlaneGeometry(w, h, 72, 26);
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const bumps: { x: number; y: number; r: number; a: number }[] = [];
    for (let i = 0; i < 90; i++) {
      bumps.push({ x: (rand() - 0.5) * w, y: (rand() - 0.5) * h, r: 1.6 + rand() * 4.5, a: (rand() - 0.35) * amp });
    }
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i);
      let z = 0;
      for (const b of bumps) {
        const d = Math.hypot(x - b.x, y - b.y);
        if (d < b.r) z += b.a * Math.cos((d / b.r) * Math.PI * 0.5) ** 2;
      }
      // keep the bottom edge grounded
      const ground = THREE.MathUtils.clamp((y + h / 2) / 2.2, 0, 1);
      pos.setZ(i, z * ground + (rand() - 0.5) * 0.14);
    }
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, this.rockMat(w / 9, h / 9));
    mesh.receiveShadow = true;
    return mesh;
  }

  private buildCave() {
    const root = new THREE.Group();
    this.rootGroup = root;
    this.scene.add(root);
    const rand = rng(2024);

    // cave floor: dark stone tiles, metal platform in the middle
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(56, 72),
      new THREE.MeshStandardMaterial({
        map: floorTexture(), roughness: 0.42, metalness: 0.28,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    root.add(floor);

    const platform = box(root, 27, 0.22, 23, 0, 0.02, -0.7,
      new THREE.MeshStandardMaterial({ map: this.metalTex, roughness: 0.38, metalness: 0.72 }),
      { shadow: false });
    platform.receiveShadow = true;
    // glowing yellow edge strips on the platform
    const stripMat = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.6, roughness: 0.4 });
    box(root, 27, 0.07, 0.14, 0, 0.15, 10.82, stripMat, { shadow: false });
    box(root, 27, 0.07, 0.14, 0, 0.15, -12.22, stripMat, { shadow: false });
    box(root, 0.14, 0.07, 23, -13.52, 0.15, -0.7, stripMat, { shadow: false });
    box(root, 0.14, 0.07, 23, 13.52, 0.15, -0.7, stripMat, { shadow: false });

    // rock walls: back + sides (front open like a cave mouth)
    const back = this.displacedWall(108, 27, 3.2, 11);
    back.position.set(0, 11.5, -30.5);
    root.add(back);
    const left = this.displacedWall(80, 27, 3.2, 23);
    left.position.set(-45.5, 11.5, 1);
    left.rotation.y = Math.PI / 2.35;
    root.add(left);
    const right = this.displacedWall(80, 27, 3.2, 37);
    right.position.set(45.5, 11.5, 1);
    right.rotation.y = -Math.PI / 2.35;
    root.add(right);
    // ceiling slab of rock
    const ceil = this.displacedWall(108, 84, 2.8, 51);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(0, 25, -2);
    root.add(ceil);

    // boulders around the rim
    const boulderMat = this.rockMat(1.4, 1.4);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + rand() * 0.1;
      const rx = 43 + rand() * 4, rz = 31 + rand() * 3.5;
      const x = Math.cos(a) * rx, z = Math.sin(a) * rz - 1;
      if (z > 24 && Math.abs(x) < 26) continue; // keep cave mouth open
      const s = 1.1 + rand() * 2.6;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(s, 0), boulderMat);
      rock.position.set(x, s * 0.32, z);
      rock.rotation.set(rand() * 3, rand() * 3, rand() * 3);
      rock.scale.y = 0.75 + rand() * 0.7;
      rock.castShadow = rock.receiveShadow = true;
      root.add(rock);
    }
    // stalagmites
    for (let i = 0; i < 30; i++) {
      const a = rand() * Math.PI * 2;
      const rx = 38 + rand() * 6, rz = 26 + rand() * 5;
      const x = Math.cos(a) * rx, z = Math.sin(a) * rz - 1;
      if (z > 22 && Math.abs(x) < 27) continue;
      const h = 1 + rand() * 3.2;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.4 + rand() * 0.55, h, 7), boulderMat);
      cone.position.set(x, h / 2 - 0.1, z);
      cone.rotation.z = (rand() - 0.5) * 0.16;
      cone.castShadow = cone.receiveShadow = true;
      root.add(cone);
    }
    // stalactites hanging over the cave
    for (let i = 0; i < 64; i++) {
      const x = (rand() - 0.5) * 86;
      const z = -28 + rand() * 50;
      const edge = Math.max(Math.abs(x) / 43, Math.abs(z + 1) / 28);
      const h = 1.6 + rand() * 4.2 + edge * 2.4;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.32 + rand() * 0.7, h, 7), boulderMat);
      cone.position.set(x, 24.6 - h / 2, z);
      cone.rotation.x = Math.PI + (rand() - 0.5) * 0.12;
      cone.castShadow = true;
      root.add(cone);
    }

    // waterfall in the back-left corner + glowing pool
    this.waterfallTex = waterfallTexture();
    const falls = new THREE.Mesh(
      new THREE.PlaneGeometry(6.4, 18),
      new THREE.MeshBasicMaterial({
        map: this.waterfallTex, transparent: true, opacity: 0.85,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      }),
    );
    falls.position.set(-39, 8.6, -22.5);
    falls.rotation.y = Math.PI / 4.6;
    root.add(falls);
    const pool = new THREE.Mesh(
      new THREE.CircleGeometry(4.2, 36),
      mat(0x0a2e44, { emissive: 0x1a6f9e, emissiveIntensity: 0.75, roughness: 0.15, metalness: 0.4 }),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(-37, 0.03, -20.5);
    root.add(pool);
    this.glow(root, -37.4, 3, -21, 10, 0x3fa8d8, 0.4);

    // cave entrance arch (right side) with light shaft
    const arch = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.85, 10, 24, Math.PI), boulderMat);
    arch.position.set(41, 0.4, 11);
    arch.rotation.y = -Math.PI / 2.6;
    arch.castShadow = arch.receiveShadow = true;
    root.add(arch);
    this.glow(root, 41, 3.2, 11, 11, 0xffe9b8, 0.35);
    this.lightCone(root, 40, 8.5, 11, 8, 3.4);

    // dust motes drifting in the light
    const dustCount = 650;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (rand() - 0.5) * 80;
      dustPos[i * 3 + 1] = 0.4 + rand() * 16;
      dustPos[i * 3 + 2] = -26 + rand() * 54;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute("position", new THREE.BufferAttribute(dustPos, 3));
    this.dust = new THREE.Points(dustGeo, new THREE.PointsMaterial({
      color: 0xffe9b8, size: 0.055, transparent: true, opacity: 0.5,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    root.add(this.dust);

    this.buildBatcomputer(root);
    this.buildVehicle(root);
    this.buildEmblem(root);
    this.buildBatLogo(root);
    this.buildDisplayCases(root);
    this.buildSectionPlaces(root);
    this.buildOpenFloor(root);
  }

  private buildEmblem(parent: THREE.Object3D) {
    const shape = new THREE.Shape();
    const pts: [number, number][] = [
      [-3, 0.85], [-1.85, 0.15], [-1.25, 0.72], [-0.55, 0.05], [-0.28, 0.58], [0, 0.34],
      [0.28, 0.58], [0.55, 0.05], [1.25, 0.72], [1.85, 0.15], [3, 0.85], [2.25, -0.55],
      [1.25, -0.28], [0.62, -0.95], [0, -0.48], [-0.62, -0.95], [-1.25, -0.28], [-2.25, -0.55],
    ];
    pts.forEach(([x, y], i) => {
      if (i === 0) shape.moveTo(x, y); else shape.lineTo(x, y);
    });
    shape.closePath();
    const emblem = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      mat(0xbfa000, { emissive: YELLOW, emissiveIntensity: 0.38, roughness: 0.5, metalness: 0.3 }),
    );
    emblem.rotation.x = -Math.PI / 2;
    emblem.scale.setScalar(1.7);
    emblem.position.set(0, 0.16, 12.6);
    parent.add(emblem);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(5.9, 0.08, 8, 64),
      mat(0xbfa000, { emissive: YELLOW, emissiveIntensity: 0.45 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, 0.15, 12.6);
    parent.add(ring);
    this.glow(parent, 0, 0.8, 12.6, 9, YELLOW, 0.12);
  }

  /** Big glowing bat emblem on the back wall above the Batcomputer. */
  private buildBatLogo(parent: THREE.Object3D) {
    const g = new THREE.Group();
    g.position.set(0, 17.6, -26.6);
    parent.add(g);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(4.7, 48),
      mat(0x0a0d13, { roughness: 0.4, metalness: 0.6 }),
    );
    disc.scale.set(1.65, 1, 1);
    g.add(disc);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.7, 0.13, 10, 72),
      mat(0xbfa000, { emissive: YELLOW, emissiveIntensity: 0.55, roughness: 0.4, metalness: 0.5 }),
    );
    ring.scale.set(1.65, 1, 1);
    ring.position.z = 0.06;
    g.add(ring);
    const bat = new THREE.Mesh(
      new THREE.ShapeGeometry(batShape()),
      mat(0xd8b400, { emissive: YELLOW, emissiveIntensity: 0.55, roughness: 0.45, metalness: 0.35 }),
    );
    bat.scale.setScalar(2.15);
    bat.position.z = 0.14;
    g.add(bat);
    this.glow(g, 0, 0, 0.8, 17, YELLOW, 0.16);
  }

  private screen(parent: THREE.Object3D, w: number, h: number, x: number, y: number, z: number, kind: ScreenKind, rotY = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    box(g, w + 0.18, h + 0.18, 0.14, 0, 0, -0.05, mat(0x0c0f14, { roughness: 0.35, metalness: 0.65 }));
    const face = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: this.screenTexs[kind] }),
    );
    face.position.z = 0.03;
    g.add(face);
    parent.add(g);
    return g;
  }

  private buildBatcomputer(parent: THREE.Object3D) {
    const g = new THREE.Group();
    g.position.z = -7.6; // Dashboard command center, back of the cave
    g.scale.setScalar(1.3);
    parent.add(g);
    // raised platform + steps
    box(g, 15, 0.5, 4.6, 0, 0.25, -10.4,
      new THREE.MeshStandardMaterial({ map: this.metalTex, roughness: 0.35, metalness: 0.75 }), { shadow: false });
    box(g, 9, 0.24, 1.1, 0, 0.12, -7.7, mat(0x1c212a, { metalness: 0.6, roughness: 0.4 }), { shadow: false });
    const stripMat = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.5 });
    box(g, 15, 0.06, 0.12, 0, 0.52, -8.14, stripMat, { shadow: false });

    // curved multi-screen wall
    this.screen(g, 6.4, 3.9, 0, 5.6, -13.1, "main");
    this.screen(g, 3.6, 2.3, -5.6, 6.3, -12.5, "chart", 0.42);
    this.screen(g, 3.6, 2.3, 5.6, 6.3, -12.5, "map", -0.42);
    this.screen(g, 3.1, 1.95, -5.9, 3.6, -12.2, "code", 0.5);
    this.screen(g, 3.1, 1.95, 5.9, 3.6, -12.2, "radar", -0.5);
    this.screen(g, 3.4, 2.0, -2.6, 2.6, -12.6, "bars", 0.14);
    this.screen(g, 3.4, 2.0, 2.6, 2.6, -12.6, "chart", -0.14);
    // support columns + top light bar
    const colMat = mat(0x14181f, { metalness: 0.8, roughness: 0.32 });
    for (const x of [-7.4, -3.6, 3.6, 7.4]) {
      cyl(g, 0.17, 0.22, 8.6, x, 4.3, -12.9, colMat);
    }
    box(g, 15.4, 0.34, 0.4, 0, 8.75, -12.9, colMat);
    box(g, 15.4, 0.08, 0.1, 0, 8.55, -12.68, stripMat, { shadow: false });
    this.glow(g, 0, 5.6, -11.6, 15, 0x2a9fd8, 0.32);

    // console desks in front of the screens
    for (const x of [-4.4, 0, 4.4]) {
      box(g, 3.6, 0.16, 1.25, x, 1.35, -10.2, mat(0x161b23, { metalness: 0.7, roughness: 0.3 }));
      box(g, 3.2, 1.25, 1.0, x, 0.68, -10.25, mat(0x11151c, { metalness: 0.6, roughness: 0.45 }));
      const kb = box(g, 3.3, 0.05, 0.8, x, 1.46, -10.15,
        mat(0x0a2e44, { emissive: 0x1a7fb8, emissiveIntensity: 0.9 }), { shadow: false });
      kb.rotation.x = -0.16;
    }
    this.lightCone(g, 0, 13.5, -10.5, 8.5, 5.5, 0x9fdcff);
  }

  private buildVehicle(parent: THREE.Object3D) {
    const base = new THREE.Group();
    base.position.set(0, 0, 29.5);
    base.scale.setScalar(1.02);
    parent.add(base);
    const disc = cyl(base, 4.1, 4.4, 0.42, 0, 0.21, 0,
      new THREE.MeshStandardMaterial({ map: this.metalTex, roughness: 0.3, metalness: 0.85 }), 48);
    disc.receiveShadow = true;
    const ringMat = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.7 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(4.15, 0.06, 8, 72), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.44;
    base.add(ring);

    const spin = new THREE.Group();
    spin.position.y = 0.42;
    base.add(spin);
    this.vehicleSpin = spin;

    const car = new THREE.Group();
    car.rotation.y = -0.5;
    spin.add(car);
    const bodyMat = mat(0x0b0d11, { roughness: 0.22, metalness: 0.85 });
    // sleek wedge body from an extruded side profile
    const profile = new THREE.Shape();
    profile.moveTo(-2.9, 0.32);
    profile.lineTo(-2.95, 0.78);
    profile.quadraticCurveTo(-2.2, 1.02, -1.1, 1.06);
    profile.quadraticCurveTo(0.4, 1.14, 1.7, 0.86);
    profile.quadraticCurveTo(2.8, 0.66, 3.15, 0.42);
    profile.lineTo(3.1, 0.3);
    profile.closePath();
    const bodyGeo = new THREE.ExtrudeGeometry(profile, {
      depth: 1.85, bevelEnabled: true, bevelThickness: 0.22, bevelSize: 0.2, bevelSegments: 3,
    });
    bodyGeo.translate(0, 0, -0.925);
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.castShadow = body.receiveShadow = true;
    car.add(body);
    // canopy
    const canopy = new THREE.Mesh(
      new THREE.SphereGeometry(1.05, 28, 18),
      mat(0x0e2233, { roughness: 0.08, metalness: 0.9, emissive: 0x0a2e44, emissiveIntensity: 0.5 }),
    );
    canopy.scale.set(1.55, 0.52, 0.82);
    canopy.position.set(-0.25, 1.08, 0);
    canopy.castShadow = true;
    car.add(canopy);
    // rear fins
    for (const sz of [-0.85, 0.85]) {
      const fin = box(car, 1.5, 0.85, 0.1, -2.55, 1.28, sz, bodyMat);
      fin.rotation.z = 0.32;
      box(car, 0.5, 0.07, 0.12, -3.05, 1.62, sz, ringMat, { shadow: false });
    }
    // wheels
    const wheelMat = mat(0x08090b, { roughness: 0.55, metalness: 0.4 });
    const hubMat = mat(0x9aa4b2, { roughness: 0.25, metalness: 0.95 });
    for (const [x, z] of [[2.05, 1.02], [2.05, -1.02], [-2.0, 1.02], [-2.0, -1.02]] as const) {
      const wheel = cyl(car, 0.52, 0.52, 0.34, x, 0.52, z, wheelMat, 28);
      wheel.rotation.x = Math.PI / 2;
      const hub = cyl(car, 0.2, 0.2, 0.38, x, 0.52, z, hubMat, 18);
      hub.rotation.x = Math.PI / 2;
    }
    // headlights + taillight + underglow
    for (const sz of [-0.62, 0.62]) {
      box(car, 0.12, 0.13, 0.55, 3.12, 0.55, sz,
        mat(0xfff2b8, { emissive: 0xffedb5, emissiveIntensity: 2.6 }), { shadow: false });
    }
    box(car, 0.1, 0.12, 1.5, -3.02, 0.66, 0,
      mat(0xff2a2a, { emissive: 0xff2a2a, emissiveIntensity: 2.2 }), { shadow: false });
    this.glow(car, 3.5, 0.6, 0, 2.6, 0xffedb5, 0.5);
    this.glow(base, 0, 0.8, 0, 10, YELLOW, 0.22);
    this.lightCone(base, 0, 9.5, 0, 8.6, 4.2);
  }

  private buildDisplayCases(parent: THREE.Object3D) {
    // trophy cases along the left wall + armory rack on the right
    const frameMat = mat(0x14181f, { metalness: 0.75, roughness: 0.35 });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x9fd4e8, transparent: true, opacity: 0.16, roughness: 0.06, metalness: 0,
    });
    const artifacts = [0xffde00, 0x40c4ff, 0xef476f];
    artifacts.forEach((c, i) => {
      const z = -2.5 + i * 3.4;
      const g = new THREE.Group();
      g.position.set(-41.5, 0, z - 9);
      g.rotation.y = Math.PI / 2.6;
      box(g, 1.5, 0.5, 1.1, 0, 0.25, 0, frameMat);
      const glass = box(g, 1.35, 2.1, 0.95, 0, 1.55, 0, glassMat, { shadow: false });
      glass.castShadow = false;
      box(g, 1.5, 0.16, 1.1, 0, 2.68, 0, frameMat);
      const gem = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.42),
        mat(c, { emissive: c, emissiveIntensity: 1.1, roughness: 0.15, metalness: 0.4 }),
      );
      gem.position.y = 1.55;
      gem.rotation.y = i * 0.7;
      g.add(gem);
      cyl(g, 0.09, 0.3, 0.85, 0, 0.92, 0, frameMat);
      this.glow(g, 0, 1.6, 0.4, 2.4, c, 0.4);
      parent.add(g);
    });
    // armory: rack of glowing gadgets
    const rack = new THREE.Group();
    rack.position.set(41.8, 0, -10.5);
    rack.rotation.y = -Math.PI / 2.7;
    box(rack, 4.6, 3.1, 0.35, 0, 1.55, -0.3, mat(0x161b23, { metalness: 0.7, roughness: 0.4 }));
    const rand = rng(8);
    for (let shelf = 0; shelf < 3; shelf++) {
      box(rack, 4.4, 0.1, 0.75, 0, 0.55 + shelf * 0.95, 0, frameMat);
      for (let i = 0; i < 6; i++) {
        const c = [YELLOW, 0x40c4ff, 0x3fb96b, 0x9aa4b2][Math.floor(rand() * 4)];
        box(rack, 0.34, 0.55 + rand() * 0.25, 0.3, -1.85 + i * 0.74, 0.92 + shelf * 0.95, 0,
          mat(0x22262e, { metalness: 0.7, roughness: 0.35, emissive: c, emissiveIntensity: 0.35 }));
      }
    }
    parent.add(rack);
  }

  // ---------- chamber pods ----------
  private frameMatFor(room: OfficeRoom): THREE.MeshStandardMaterial {
    const m = mat(0x1a1f28, {
      metalness: 0.8, roughness: 0.3, emissive: YELLOW, emissiveIntensity: 0,
    });
    const list = this.roomFrames.get(room) || [];
    list.push(m);
    this.roomFrames.set(room, list);
    return m;
  }

  private glassWall(
    parent: THREE.Object3D, x1: number, z1: number, x2: number, z2: number, room: OfficeRoom,
  ) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const angle = Math.atan2(z2 - z1, x2 - x1);
    const g = new THREE.Group();
    g.position.set((x1 + x2) / 2, 0, (z1 + z2) / 2);
    g.rotation.y = -angle;
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(len, 3.1, 0.07),
      new THREE.MeshPhysicalMaterial({
        color: 0x8fd0e8, transparent: true, opacity: 0.09, roughness: 0.05,
        metalness: 0.1, side: THREE.DoubleSide,
      }),
    );
    glass.position.y = 1.85;
    glass.userData.room = room;
    g.add(glass);
    this.clickTargets.push(glass);
    const frame = this.frameMatFor(room);
    box(g, len, 0.18, 0.2, 0, 3.48, 0, frame);
    box(g, len, 0.3, 0.2, 0, 0.15, 0, frame);
    const strip = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.1 });
    box(g, len, 0.05, 0.06, 0, 3.34, 0.09, strip, { shadow: false });
    box(g, len, 0.09, 0.12, 0, 1.85, 0, frame); // mid rail / mullion
    const posts = Math.max(2, Math.round(len / 1.85));
    for (let i = 0; i <= posts; i++) {
      box(g, 0.14, 3.5, 0.16, -len / 2 + (len / posts) * i, 1.75, 0, frame);
    }
    parent.add(g);
  }

  /** Invisible volume so clicking anywhere in a chamber selects it. */
  private roomHitBox(parent: THREE.Object3D, room: OfficeRoom, cx: number, cz: number, w: number, d: number) {
    const hit = new THREE.Mesh(
      new THREE.BoxGeometry(w, 3.6, d),
      new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false, colorWrite: false }),
    );
    hit.position.set(cx, 1.8, cz);
    hit.userData.room = room;
    parent.add(hit);
    this.clickTargets.push(hit);
  }

  private podFloor(parent: THREE.Object3D, cx: number, cz: number, w: number, d: number, tint: number) {
    box(parent, w, 0.16, d, cx, 0.08, cz,
      new THREE.MeshStandardMaterial({ map: this.metalTex, color: tint, roughness: 0.4, metalness: 0.65 }),
      { shadow: false });
  }

  private pendant(parent: THREE.Object3D, x: number, z: number, y = 5.6, color = 0xffedb5) {
    cyl(parent, 0.03, 0.03, 24.8 - y, x, (24.8 + y) / 2, z, mat(0x0c0f14), 8);
    const shade = new THREE.Mesh(
      new THREE.ConeGeometry(0.55, 0.5, 20, 1, true),
      mat(0x14181f, { metalness: 0.8, roughness: 0.3, side: THREE.DoubleSide }),
    );
    shade.position.set(x, y, z);
    parent.add(shade);
    const bulb = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 14, 10),
      mat(color, { emissive: color, emissiveIntensity: 2.8 }),
    );
    bulb.position.set(x, y - 0.22, z);
    parent.add(bulb);
    this.glow(parent, x, y - 0.25, z, 3.2, color, 0.5);
    this.lightCone(parent, x, y - 0.2, z, y - 0.4, 2.1, color);
  }

  private chair(parent: THREE.Object3D, x: number, z: number, rotY: number, color = 0x1e242e, y = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    const leather = mat(color, { roughness: 0.55, metalness: 0.15 });
    const chrome = mat(0x39424e, { metalness: 0.85, roughness: 0.3 });
    box(g, 0.82, 0.14, 0.76, 0, 0.64, 0, leather); // seat cushion
    box(g, 0.7, 0.06, 0.62, 0, 0.73, -0.02, mat(color, { roughness: 0.75 })); // cushion top
    const back = box(g, 0.8, 1.15, 0.13, 0, 1.32, 0.42, leather);
    back.rotation.x = 0.1;
    const head = box(g, 0.46, 0.24, 0.11, 0, 2.02, 0.5, leather); // headrest
    head.rotation.x = 0.1;
    box(g, 0.08, 0.22, 0.05, 0, 1.86, 0.47, chrome);
    for (const sx of [-0.47, 0.47]) { // armrests
      box(g, 0.09, 0.34, 0.09, sx, 0.86, 0.18, chrome);
      box(g, 0.13, 0.07, 0.58, sx, 1.05, -0.02, leather);
    }
    cyl(g, 0.06, 0.06, 0.56, 0, 0.33, 0, chrome);
    for (let i = 0; i < 5; i++) { // 5-star caster base
      const a = (i / 5) * Math.PI * 2;
      const spoke = box(g, 0.5, 0.05, 0.08, Math.cos(a) * 0.24, 0.07, Math.sin(a) * 0.24, chrome);
      spoke.rotation.y = -a;
      const wheel = new THREE.Mesh(new THREE.SphereGeometry(0.07, 10, 8), mat(0x11141a, { roughness: 0.5 }));
      wheel.position.set(Math.cos(a) * 0.46, 0.07, Math.sin(a) * 0.46);
      g.add(wheel);
    }
    parent.add(g);
    return g;
  }

  private desk(parent: THREE.Object3D, x: number, z: number, rotY: number, screen: ScreenKind = "code", y = 0) {
    const g = new THREE.Group();
    g.position.set(x, y, z);
    g.rotation.y = rotY;
    const top = mat(0x161b23, { roughness: 0.28, metalness: 0.75 });
    const leg = mat(0x2a3038, { metalness: 0.85, roughness: 0.3 });
    box(g, 2.35, 0.1, 1.08, 0, 0.97, 0, top);
    box(g, 2.35, 0.05, 0.06, 0, 0.93, 0.55, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.9 }), { shadow: false });
    for (const [lx, lz] of [[-1.05, -0.42], [1.05, -0.42], [-1.05, 0.42], [1.05, 0.42]] as const) {
      box(g, 0.09, 0.92, 0.09, lx, 0.46, lz, leg);
    }
    // dual monitors
    for (const mx of [-0.42, 0.42]) {
      box(g, 0.1, 0.48, 0.1, mx, 1.26, -0.34, leg);
      const mon = new THREE.Group();
      mon.position.set(mx, 1.66, -0.36);
      mon.rotation.y = mx < 0 ? 0.16 : -0.16;
      box(mon, 0.98, 0.62, 0.05, 0, 0, 0, mat(0x0a0c10, { roughness: 0.35, metalness: 0.6 }));
      const face = new THREE.Mesh(
        new THREE.PlaneGeometry(0.9, 0.54),
        new THREE.MeshBasicMaterial({ map: this.screenTexs[screen] }),
      );
      face.position.z = 0.032;
      mon.add(face);
      g.add(mon);
    }
    const kb = box(g, 0.98, 0.04, 0.36, 0, 1.04, 0.14,
      mat(0x10141b, { emissive: 0x1a7fb8, emissiveIntensity: 0.45, metalness: 0.5, roughness: 0.4 }),
      { shadow: false });
    kb.rotation.x = -0.05;
    cyl(g, 0.09, 0.075, 0.17, -0.88, 1.1, 0.28, mat(YELLOW, { roughness: 0.5 }));
    this.chair(g, 0, 1.08, 0);
    parent.add(g);
    return g;
  }

  private sofa(parent: THREE.Object3D, x: number, z: number, rotY: number, color: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const m = mat(color, { roughness: 0.92 });
    box(g, 2.7, 0.55, 1.1, 0, 0.45, 0, m);
    box(g, 2.7, 0.9, 0.3, 0, 0.98, -0.44, m);
    box(g, 0.34, 0.78, 1.1, -1.38, 0.7, 0, m);
    box(g, 0.34, 0.78, 1.1, 1.38, 0.7, 0, m);
    box(g, 1.12, 0.18, 0.88, -0.62, 0.82, 0.05, mat(0x2a3038, { roughness: 1 }));
    box(g, 1.12, 0.18, 0.88, 0.62, 0.82, 0.05, mat(YELLOW, { roughness: 1 }));
    parent.add(g);
  }

  // ---------- section places (chambers) ----------
  /** One glass chamber for an app section: floor, glass with a door gap
   *  facing the cave center, small sign above the door, interior light,
   *  click volume, and a themed interior built in local coords. */
  private pod(
    root: THREE.Group, room: OfficeRoom, signText: string, tint: number,
    interior: (g: THREE.Group, ctx: { facing: number; backX: number; backZ: number }) => void,
    w = 11.6, d = 9.6,
    centerOverride?: { x: number; z: number },
  ) {
    const { x: cx, z: cz } = centerOverride ||
      (ROOM_CENTERS as Record<string, { x: number; z: number }>)[room];
    this.podFloor(root, cx, cz, w, d, tint);
    const x1 = cx - w / 2, x2 = cx + w / 2, z1 = cz - d / 2, z2 = cz + d / 2;
    // door side = the side facing the cave center (dominant axis)
    const frontX = Math.abs(cx) / 30 >= Math.abs(cz) / 20;
    const door = 3.4;
    if (frontX) {
      const fx = cx > 0 ? x1 : x2; // front (door) wall x
      const bx = cx > 0 ? x2 : x1;
      this.glassWall(root, bx, z1, bx, z2, room);
      this.glassWall(root, fx, z1, fx, cz - door / 2, room);
      this.glassWall(root, fx, cz + door / 2, fx, z2, room);
      this.glassWall(root, x1, z1, x2, z1, room);
      this.glassWall(root, x1, z2, x2, z2, room);
    } else {
      const fz = cz > 0 ? z1 : z2;
      const bz = cz > 0 ? z2 : z1;
      this.glassWall(root, x1, bz, x2, bz, room);
      this.glassWall(root, x1, fz, cx - door / 2, fz, room);
      this.glassWall(root, cx + door / 2, fz, x2, fz, room);
      this.glassWall(root, x1, z1, x1, z2, room);
      this.glassWall(root, x2, z1, x2, z2, room);
    }
    this.roomHitBox(root, room, cx, cz, w, d);
    // interior light so chambers read bright, not murky
    const light = new THREE.PointLight(0xffe9c4, 110, 24, 1.7);
    light.position.set(cx, 5.6, cz);
    root.add(light);
    this.pendant(root, cx, cz, 6.3);
    // small sign above the door, toward the cave center
    const len = Math.hypot(cx, cz) || 1;
    const dirX = -cx / len, dirZ = -cz / len;
    const sign = roomSign(signText, SIGN_ICONS[room] || "⭐");
    const signDist = (frontX ? w / 2 : d / 2) + 0.4;
    // staggered heights so neighbouring signs don't line up/overlap
    const stagger = (hashCode(room) % 3) * 0.55;
    sign.position.set(cx + dirX * signDist, 5.35 + stagger, cz + dirZ * signDist);
    sign.userData.room = room;
    root.add(sign);
    this.clickTargets.push(sign);
    this.signSprites.set(room, sign);
    this.signDefaults.set(room, signText);
    // themed interior (local coords, sits on pod floor)
    const g = new THREE.Group();
    g.position.set(cx, 0.16, cz);
    root.add(g);
    const backDist = (frontX ? w / 2 : d / 2) - 0.55;
    interior(g, {
      facing: Math.atan2(dirX, dirZ),
      backX: -dirX * backDist,
      backZ: -dirZ * backDist,
    });
  }

  private shelfUnit(parent: THREE.Object3D, x: number, z: number, rotY: number, seed: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const frame = mat(0x1a1410, { roughness: 0.7, metalness: 0.25 });
    box(g, 3.5, 3.3, 0.16, 0, 1.65, -0.28, frame);
    box(g, 0.16, 3.3, 0.62, -1.72, 1.65, 0, frame);
    box(g, 0.16, 3.3, 0.62, 1.72, 1.65, 0, frame);
    box(g, 3.6, 0.16, 0.68, 0, 3.36, 0, frame);
    const rand = rng(seed);
    const cols = [0xef476f, 0xffb020, 0x2ec4b6, 0x4cc9f0, 0x9b5de5, 0x80ed99, 0xffde00, 0xff8fa3];
    for (let shelf = 0; shelf < 4; shelf++) {
      const y = 0.22 + shelf * 0.8;
      box(g, 3.4, 0.09, 0.6, 0, y, 0, frame);
      let bx = -1.55;
      while (bx < 1.45) {
        const bw = 0.14 + rand() * 0.16;
        const bh = 0.48 + rand() * 0.22;
        const c = cols[Math.floor(rand() * cols.length)];
        box(g, bw, bh, 0.42, bx + bw / 2, y + 0.05 + bh / 2, 0.02,
          mat(c, { emissive: c, emissiveIntensity: 0.32, roughness: 0.8 }), { shadow: false });
        bx += bw + 0.035;
        if (rand() > 0.86) bx += 0.3;
      }
    }
    parent.add(g);
  }

  private serverRack(parent: THREE.Object3D, x: number, z: number, rotY: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    box(g, 1.15, 3.1, 0.85, 0, 1.55, 0, mat(0x10141b, { metalness: 0.75, roughness: 0.35 }));
    for (let i = 0; i < 7; i++) {
      box(g, 0.9, 0.32, 0.05, 0, 0.42 + i * 0.42, 0.45, mat(0x1c222c), { shadow: false });
      const c = i % 3 === 0 ? YELLOW : i % 3 === 1 ? 0x3fb96b : 0x40c4ff;
      const lampMat = mat(c, { emissive: c, emissiveIntensity: 1.6 });
      this.blinkMats.push(lampMat);
      box(g, 0.1, 0.1, 0.04, -0.3, 0.42 + i * 0.42, 0.49, lampMat, { shadow: false });
      box(g, 0.1, 0.1, 0.04, 0.05, 0.42 + i * 0.42, 0.49, lampMat, { shadow: false });
    }
    parent.add(g);
  }

  private roundTable(parent: THREE.Object3D, x: number, z: number, r: number, chairs: number, color = 0x24303e) {
    cyl(parent, r, r, 0.14, x, 1.0, z, mat(0x14181f, { roughness: 0.25, metalness: 0.75 }), 36);
    cyl(parent, 0.16, 0.42, 0.95, x, 0.48, z, mat(0x0e1218, { metalness: 0.7, roughness: 0.4 }), 20);
    const ringM = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.1 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r - 0.06, 0.03, 8, 48), ringM);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(x, 1.08, z);
    parent.add(ring);
    for (let i = 0; i < chairs; i++) {
      const a = (i / chairs) * Math.PI * 2 + 0.4;
      const px = x + Math.cos(a) * (r + 0.75);
      const pz = z + Math.sin(a) * (r + 0.75);
      this.chair(parent, px, pz, Math.atan2(-Math.cos(a), -Math.sin(a)) + Math.PI, color);
    }
  }

  private buildSectionPlaces(root: THREE.Group) {
    // ---- Dashboard: Batcomputer command center (back) ----
    this.roomHitBox(root, "dashboard", 0, -21.4, 21, 10);
    const dashSign = roomSign("DASHBOARD", SIGN_ICONS.dashboard);
    dashSign.scale.set(7.2, 1.18, 1);
    dashSign.position.set(0, 13.4, -23.5);
    dashSign.userData.room = "dashboard";
    root.add(dashSign);
    this.clickTargets.push(dashSign);
    this.signSprites.set("dashboard", dashSign);
    this.signDefaults.set("dashboard", "DASHBOARD");

    // ---- Meeting Room / Chat chamber (bigger, detailed) ----
    this.pod(root, "meeting", "MEETING · CHAT", 0x8fa8c8, (g, ctx) => {
      // rug with border + inner field
      box(g, 12.4, 0.05, 8.2, 0, 0.03, 0, mat(0x2a2320, { roughness: 0.95 }), { shadow: false });
      box(g, 11.6, 0.06, 7.4, 0, 0.04, 0, mat(0x3a2f28, { roughness: 0.95 }), { shadow: false });
      box(g, 12.4, 0.065, 0.14, 0, 0.04, 4.03, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.35 }), { shadow: false });
      box(g, 12.4, 0.065, 0.14, 0, 0.04, -4.03, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.35 }), { shadow: false });

      // long boardroom table: dark wood top, bevel edge, panel legs, runner
      const mt = new THREE.Group();
      g.add(mt);
      const wood = mat(0x2e2118, { roughness: 0.38, metalness: 0.25 });
      box(mt, 8.8, 0.2, 3.2, 0, 1.04, 0, wood);
      box(mt, 9.0, 0.08, 3.4, 0, 0.92, 0, mat(0x1c130d, { roughness: 0.45, metalness: 0.3 }));
      box(mt, 8.8, 0.05, 0.7, 0, 1.16, 0, mat(0x14181f, { roughness: 0.3, metalness: 0.6 }), { shadow: false }); // center runner
      box(mt, 8.8, 0.06, 0.09, 0, 0.98, 1.66, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.2 }), { shadow: false });
      box(mt, 8.8, 0.06, 0.09, 0, 0.98, -1.66, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.2 }), { shadow: false });
      for (const lx of [-3.9, 0, 3.9]) {
        box(mt, 0.28, 0.92, 2.5, lx, 0.46, 0, mat(0x17110c, { roughness: 0.5, metalness: 0.4 }));
        box(mt, 0.7, 0.08, 2.7, lx, 0.04, 0, mat(0x0e1218, { metalness: 0.7, roughness: 0.4 }));
      }
      // place settings: laptop, papers, mug in front of every seat
      for (const seat of MEETING_SEATS) {
        const lx = seat.x - MEETING_TABLE.x, lz = seat.z - MEETING_TABLE.z;
        const inward = Math.atan2(-lx, -lz);
        const px = lx * 0.72, pz = lz * 0.62;
        const lap = new THREE.Group();
        lap.position.set(px, 1.15, pz);
        lap.rotation.y = inward + Math.PI;
        box(lap, 0.62, 0.04, 0.44, 0, 0.02, 0, mat(0x1a1f28, { metalness: 0.7, roughness: 0.35 }), { shadow: false });
        const lid = box(lap, 0.62, 0.42, 0.035, 0, 0.22, -0.22,
          mat(0x0a2e44, { emissive: 0x1a7fb8, emissiveIntensity: 0.8 }), { shadow: false });
        lid.rotation.x = -0.28;
        mt.add(lap);
        box(mt, 0.42, 0.02, 0.56, px + 0.55, 1.15, pz, mat(0xe8e4d8, { roughness: 0.9 }), { shadow: false });
        cyl(mt, 0.09, 0.075, 0.18, px - 0.52, 1.23, pz + 0.1, mat(YELLOW, { roughness: 0.5 }), 14);
      }
      const holoBat = new THREE.Mesh(
        new THREE.ShapeGeometry(batShape()),
        new THREE.MeshBasicMaterial({
          color: YELLOW, transparent: true, opacity: 0.35, side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending, depthWrite: false,
        }),
      );
      holoBat.scale.setScalar(0.3);
      holoBat.position.y = 2.7;
      mt.add(holoBat);
      this.spinners.push({ obj: holoBat, axis: "y", speed: 0.6 });
      this.glow(mt, 0, 2.65, 0, 2.4, YELLOW, 0.14);
      for (const seat of MEETING_SEATS) {
        this.chair(g, seat.x - MEETING_TABLE.x, seat.z - MEETING_TABLE.z, seat.facing + Math.PI, 0x232a35);
      }
      // wall screens: big main on back wall + two flanking, credenza below
      this.screen(g, 6.2, 3.0, ctx.backX, 2.9, ctx.backZ, "chart", ctx.facing);
      const backA = Math.atan2(ctx.backX, ctx.backZ);
      const pxv = Math.cos(backA), pzv = -Math.sin(backA);
      this.screen(g, 2.6, 1.5, ctx.backX + pxv * 4.6, 2.7, ctx.backZ + pzv * 4.6, "bars", ctx.facing);
      this.screen(g, 2.6, 1.5, ctx.backX - pxv * 4.6, 2.7, ctx.backZ - pzv * 4.6, "radar", ctx.facing);
      const cred = box(g, 7.2, 0.85, 0.7, ctx.backX * 0.94, 0.43, ctx.backZ * 0.94,
        mat(0x241a12, { roughness: 0.5, metalness: 0.3 }));
      cred.rotation.y = ctx.facing;
      // pendant lights over the table (pod adds the center one)
      this.pendant(g, -3.2, 0, 5.4);
      this.pendant(g, 3.2, 0, 5.4);
      // plants in the corners
      for (const [qx, qz] of [[-6.4, -4.3], [-6.4, 4.3], [6.4, 4.3]] as const) {
        cyl(g, 0.42, 0.34, 0.7, qx, 0.35, qz, mat(0x1c212a, { metalness: 0.6, roughness: 0.4 }), 16);
        cyl(g, 0.06, 0.09, 0.9, qx, 1.1, qz, mat(0x2e4a26, { roughness: 0.9 }), 8);
        for (let i = 0; i < 5; i++) {
          const a = (i / 5) * Math.PI * 2;
          const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.42, 12, 10),
            mat(i % 2 ? 0x2f6b33 : 0x3d8a42, { roughness: 0.9 }));
          leaf.scale.set(1, 1.5, 0.45);
          leaf.position.set(qx + Math.cos(a) * 0.34, 1.85 + (i % 2) * 0.3, qz + Math.sin(a) * 0.34);
          leaf.rotation.set(Math.sin(a) * 0.5, a, Math.cos(a) * 0.5);
          leaf.castShadow = true;
          g.add(leaf);
        }
      }
    }, 14.8, 11);

    // ---- Decisions: council table + scales hologram ----
    this.pod(root, "decisions", "DECISIONS", 0xc8b88f, (g, ctx) => {
      this.roundTable(g, 0, 0.3, 2.15, 6, 0x2e2a1a);
      // scales of justice over the table
      const gold = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.85, metalness: 0.7, roughness: 0.3 });
      cyl(g, 0.07, 0.16, 1.7, 0, 1.95, 0.3, gold, 12);
      const beam = new THREE.Group();
      beam.position.set(0, 2.82, 0.3);
      box(beam, 2.5, 0.08, 0.08, 0, 0, 0, gold, { shadow: false });
      for (const sx of [-1.18, 1.18]) {
        cyl(beam, 0.02, 0.02, 0.62, sx, -0.33, 0, gold, 6);
        cyl(beam, 0.42, 0.18, 0.14, sx, -0.7, 0, gold, 20);
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10),
          mat(sx < 0 ? 0x3fb96b : 0xef476f, { emissive: sx < 0 ? 0x3fb96b : 0xef476f, emissiveIntensity: 1.2 }));
        orb.position.set(sx, -0.52, 0);
        beam.add(orb);
      }
      beam.rotation.z = 0.07;
      g.add(beam);
      this.glow(g, 0, 2.6, 0.3, 4.5, YELLOW, 0.35);
      this.screen(g, 4.6, 2.3, ctx.backX, 2.7, ctx.backZ, "bars", ctx.facing);
    });

    // ---- Library / Files: archive shelves with glowing files ----
    this.pod(root, "library", "LIBRARY · FILES", 0xa88fc8, (g, ctx) => {
      const back = Math.atan2(ctx.backX, ctx.backZ);
      const bx = Math.sin(back), bz = Math.cos(back);
      const px = Math.cos(back), pz = -Math.sin(back);
      this.shelfUnit(g, bx * 3.1 - px * 2.1, bz * 3.1 - pz * 2.1, ctx.facing, 31);
      this.shelfUnit(g, bx * 3.1 + px * 2.1, bz * 3.1 + pz * 2.1, ctx.facing, 47);
      this.shelfUnit(g, px * 3.9, pz * 3.9, ctx.facing - Math.PI / 2, 59);
      this.roundTable(g, -px * 1.2, -pz * 1.2, 1.25, 4, 0x2a2438);
      // floating glowing file holograms
      const cols = [0x4cc9f0, 0xffde00, 0x80ed99];
      cols.forEach((c, i) => {
        const f = box(g, 0.62, 0.82, 0.04, -1.4 + i * 1.4, 2.9, -0.6 + (i % 2) * 0.9,
          mat(c, { emissive: c, emissiveIntensity: 0.9, transparent: true, opacity: 0.85 }), { shadow: false });
        f.rotation.y = i * 0.5;
        this.spinners.push({ obj: f, axis: "y", speed: 0.5 + i * 0.18 });
      });
      this.glow(g, 0, 2.6, 0, 5, 0x9b5de5, 0.3);
    });

    // ---- System: server core ----
    this.pod(root, "system", "SYSTEM", 0x7fb8d8, (g, ctx) => {
      const back = Math.atan2(ctx.backX, ctx.backZ);
      const bx = Math.sin(back), bz = Math.cos(back);
      const px = Math.cos(back), pz = -Math.sin(back);
      for (const off of [-3.1, -1.05, 1.05, 3.1]) {
        this.serverRack(g, bx * 3.2 + px * off, bz * 3.2 + pz * off, ctx.facing);
      }
      this.serverRack(g, px * 4.0, pz * 4.0, ctx.facing - Math.PI / 2);
      // glowing core column
      cyl(g, 0.85, 1.05, 0.4, 0, 0.2, 0, mat(0x14181f, { metalness: 0.85, roughness: 0.3 }), 28);
      const core = cyl(g, 0.52, 0.52, 2.7, 0, 1.75, 0,
        mat(0x40c4ff, { emissive: 0x40c4ff, emissiveIntensity: 1.5, transparent: true, opacity: 0.9 }), 24);
      core.castShadow = false;
      for (let i = 0; i < 3; i++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.95, 0.05, 8, 40),
          mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.2 }));
        ring.rotation.x = Math.PI / 2 + i * 0.5;
        ring.position.y = 1.1 + i * 0.65;
        g.add(ring);
        this.spinners.push({ obj: ring, axis: "z", speed: 0.7 + i * 0.3 });
      }
      this.glow(g, 0, 1.9, 0, 6, 0x40c4ff, 0.4);
      this.screen(g, 4.2, 2.1, ctx.backX * 0.92, 3.6, ctx.backZ * 0.92, "code", ctx.facing);
    });

    // ---- Activity: timeline wall + monitors ----
    this.pod(root, "activity", "ACTIVITY", 0x8fc8a8, (g, ctx) => {
      this.screen(g, 5.4, 2.7, ctx.backX, 2.8, ctx.backZ, "chart", ctx.facing);
      // glowing timeline with event nodes
      const back = Math.atan2(ctx.backX, ctx.backZ);
      const bx = Math.sin(back), bz = Math.cos(back);
      const px = Math.cos(back), pz = -Math.sin(back);
      const cols = [0x3fb96b, 0xffde00, 0x4cc9f0, 0xef476f, 0x9b5de5];
      const line = box(g, 6.4, 0.07, 0.07, bx * 1.6, 1.15, bz * 1.6,
        mat(0x40c4ff, { emissive: 0x40c4ff, emissiveIntensity: 1.3 }), { shadow: false });
      line.rotation.y = ctx.facing;
      cols.forEach((c, i) => {
        const off = -2.7 + i * 1.35;
        const node = new THREE.Mesh(new THREE.SphereGeometry(0.21, 16, 12),
          mat(c, { emissive: c, emissiveIntensity: 1.5 }));
        node.position.set(bx * 1.6 + px * off, 1.15 + (i % 2) * 0.55, bz * 1.6 + pz * off);
        g.add(node);
        cyl(g, 0.03, 0.03, 0.55 + (i % 2) * 0.55,
          bx * 1.6 + px * off, (1.15 + (i % 2) * 0.55) / 2, bz * 1.6 + pz * off,
          mat(0x39424e, { metalness: 0.8 }), 8);
        this.glow(g, node.position.x, node.position.y, node.position.z, 1.7, c, 0.45);
      });
      this.desk(g, -2.2, -1.6, Math.PI, "radar");
      this.desk(g, 2.2, -1.6, Math.PI, "bars");
    });

    // ---- Groups: team tables ----
    this.pod(root, "groups", "GROUPS", 0xc88fa8, (g) => {
      this.roundTable(g, -2.3, -1.4, 1.3, 4, 0x38242e);
      this.roundTable(g, 2.3, -1.4, 1.3, 4, 0x243038);
      this.roundTable(g, 0, 1.9, 1.3, 4, 0x2e3824);
      const cols = [0xef476f, 0x4cc9f0, 0x80ed99];
      [[-2.3, -1.4], [2.3, -1.4], [0, 1.9]].forEach(([x, z], i) => {
        cyl(g, 0.04, 0.04, 2.6, x, 1.3, z, mat(0x39424e, { metalness: 0.8 }), 8);
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12),
          mat(cols[i], { emissive: cols[i], emissiveIntensity: 1.3 }));
        orb.position.set(x, 2.85, z);
        g.add(orb);
        this.glow(g, x, 2.85, z, 2.6, cols[i], 0.45);
      });
      this.sofa(g, 0, -3.1, 0, 0x2a2438);
    });

    // ---- Tasks & Reminders: hologram board (front center) ----
    this.pod(root, "tasks", "TASKS & REMINDERS", 0xd8c88f, (g, ctx) => {
      const holo = new THREE.Group();
      holo.position.set(ctx.backX * 0.88, 2.45, ctx.backZ * 0.88);
      holo.rotation.y = ctx.facing;
      // two correctly-oriented faces back to back (never mirrored)
      for (const side of [1, -1]) {
        const face = new THREE.Mesh(
          new THREE.PlaneGeometry(5.4, 3.35),
          new THREE.MeshBasicMaterial({ map: this.boardTexture, transparent: true, opacity: 0.97 }),
        );
        face.position.z = 0.03 * side;
        if (side < 0) face.rotation.y = Math.PI;
        face.userData.room = "tasks";
        holo.add(face);
        this.clickTargets.push(face);
      }
      const edgeMat = mat(0x40c4ff, { emissive: 0x40c4ff, emissiveIntensity: 1.8 });
      box(holo, 5.6, 0.07, 0.07, 0, 1.72, 0, edgeMat, { shadow: false });
      box(holo, 5.6, 0.07, 0.07, 0, -1.72, 0, edgeMat, { shadow: false });
      box(holo, 0.07, 3.45, 0.07, -2.76, 0, 0, edgeMat, { shadow: false });
      box(holo, 0.07, 3.45, 0.07, 2.76, 0, 0, edgeMat, { shadow: false });
      this.glow(holo, 0, 0, 0.5, 7.5, 0x40c4ff, 0.3);
      g.add(holo);
      this.hologram = holo;
      cyl(g, 0.5, 0.85, 0.5, ctx.backX * 0.88, 0.25, ctx.backZ * 0.88,
        mat(0x14181f, { metalness: 0.85, roughness: 0.3 }), 24);
      // sticky-note table
      box(g, 3.8, 0.14, 1.8, 0, 1.02, -0.6, mat(0x161b23, { metalness: 0.7, roughness: 0.3 }));
      box(g, 0.18, 0.95, 1.5, -1.6, 0.48, -0.6, mat(0x0e1218, { metalness: 0.7 }));
      box(g, 0.18, 0.95, 1.5, 1.6, 0.48, -0.6, mat(0x0e1218, { metalness: 0.7 }));
      const sticky = [YELLOW, 0xff8fa3, 0x80ed99, 0x4cc9f0, 0xffb020];
      sticky.forEach((c, i) => {
        box(g, 0.52, 0.03, 0.52, -1.3 + i * 0.66, 1.12, -0.85 + (i % 2) * 0.52,
          mat(c, { emissive: c, emissiveIntensity: 0.5, roughness: 1 }), { shadow: false, rotY: i * 0.3 });
      });
      this.chair(g, -1.2, 0.9, Math.PI, 0x2e2a1a);
      this.chair(g, 1.2, 0.9, Math.PI, 0x2e2a1a);
    });

    // ---- Settings: control core / reactor ----
    this.pod(root, "settings", "SETTINGS", 0xd8d88f, (g, ctx) => {
      cyl(g, 1.5, 1.8, 0.45, 0, 0.22, 0, mat(0x14181f, { metalness: 0.85, roughness: 0.3 }), 32);
      const core = cyl(g, 0.78, 0.78, 3.0, 0, 1.95, 0,
        mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.6, transparent: true, opacity: 0.92 }), 28);
      core.castShadow = false;
      const bat = new THREE.Mesh(new THREE.ShapeGeometry(batShape()),
        new THREE.MeshBasicMaterial({ color: 0x11141a, side: THREE.DoubleSide }));
      bat.scale.setScalar(0.16);
      bat.position.set(0, 2.1, 0.8);
      bat.rotation.y = ctx.facing;
      g.add(bat);
      for (let i = 0; i < 3; i++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(1.45, 0.06, 8, 48),
          mat(0x9aa4b2, { emissive: YELLOW, emissiveIntensity: 0.7, metalness: 0.85, roughness: 0.3 }));
        ring.rotation.x = Math.PI / 2 + i * 0.55;
        ring.position.y = 1.2 + i * 0.75;
        g.add(ring);
        this.spinners.push({ obj: ring, axis: "z", speed: 0.55 + i * 0.28 });
      }
      this.glow(g, 0, 2.1, 0, 7, YELLOW, 0.42);
      // control consoles around the core
      for (const a of [0.7, 2.4, 4.1, 5.8]) {
        const x = Math.cos(a) * 3.1, z = Math.sin(a) * 3.1;
        const console_ = new THREE.Group();
        console_.position.set(x, 0, z);
        console_.rotation.y = Math.atan2(-x, -z);
        box(console_, 1.7, 1.05, 0.7, 0, 0.53, 0, mat(0x11151c, { metalness: 0.65, roughness: 0.4 }));
        const panel = box(console_, 1.55, 0.07, 0.62, 0, 1.1, 0.05,
          mat(0x0a2e44, { emissive: 0x1a7fb8, emissiveIntensity: 0.95 }), { shadow: false });
        panel.rotation.x = -0.35;
        g.add(console_);
      }
    });

    // ---- Connect: portal gateway ----
    this.pod(root, "connect", "CONNECT", 0x8fd8d0, (g, ctx) => {
      const portal = new THREE.Group();
      portal.position.set(ctx.backX * 0.72, 2.35, ctx.backZ * 0.72);
      portal.rotation.y = ctx.facing;
      const ring = new THREE.Mesh(new THREE.TorusGeometry(1.95, 0.17, 14, 56),
        mat(0x14181f, { metalness: 0.85, roughness: 0.28, emissive: 0x2ec4b6, emissiveIntensity: 0.55 }));
      ring.castShadow = true;
      portal.add(ring);
      const inner = new THREE.Mesh(new THREE.CircleGeometry(1.82, 48),
        new THREE.MeshBasicMaterial({
          color: 0x2ec4b6, transparent: true, opacity: 0.22,
          side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false,
        }));
      portal.add(inner);
      const orbit = new THREE.Group();
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        const node = new THREE.Mesh(new THREE.OctahedronGeometry(0.17),
          mat(i % 2 ? YELLOW : 0x2ec4b6, { emissive: i % 2 ? YELLOW : 0x2ec4b6, emissiveIntensity: 1.5 }));
        node.position.set(Math.cos(a) * 1.95, Math.sin(a) * 1.95, 0.22);
        orbit.add(node);
      }
      portal.add(orbit);
      this.spinners.push({ obj: orbit, axis: "z", speed: 0.45 });
      this.glow(portal, 0, 0, 0.4, 7, 0x2ec4b6, 0.42);
      g.add(portal);
      // steps + side consoles
      box(g, 3.6, 0.22, 1.4, ctx.backX * 0.45, 0.11, ctx.backZ * 0.45,
        mat(0x1c212a, { metalness: 0.7, roughness: 0.35 }), { shadow: false });
      this.desk(g, -2.9, -1.8, Math.PI, "map");
      this.desk(g, 2.9, -1.8, Math.PI, "main");
    });
  }

  private buildOpenFloor(root: THREE.Group) {
    // Central Agents Hall: every agent's desk, team zones.
    const screenByZone: Record<Zone, ScreenKind> = {
      marketing: "chart", development: "code", lead: "main", open: "map",
    };
    (Object.keys(DESKS) as Zone[]).forEach((zone) => {
      for (const d of DESKS[zone]) this.desk(root, d.x, d.z, d.rotY, screenByZone[zone], 0.13);
    });
    this.roomHitBox(root, "agents", 0, -1.2, 24, 21);
    const hallSign = roomSign("AGENTS HALL", SIGN_ICONS.agents);
    hallSign.scale.set(6.6, 1.08, 1);
    hallSign.position.set(0, 7.3, -12.4);
    hallSign.userData.room = "agents";
    root.add(hallSign);
    this.clickTargets.push(hallSign);
    this.signSprites.set("agents", hallSign);
    this.signDefaults.set("agents", "AGENTS HALL");
    const mktSign = roomSign("MARKETING TEAM");
    mktSign.scale.set(4.4, 0.72, 1);
    mktSign.position.set(-7.6, 5.4, -5.2);
    root.add(mktSign);
    const devSign = roomSign("DEV TEAM");
    devSign.scale.set(4.4, 0.72, 1);
    devSign.position.set(7.6, 5.95, -5.2);
    root.add(devSign);
    this.pendant(root, -7.6, 1.1, 7.6);
    this.pendant(root, 7.6, 1.1, 7.6, 0x9fdcff);
    this.pendant(root, 0, 0.6, 8.2);
    // glowing guide strips from the hall toward the meeting chamber
    const strip = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.0 });
    box(root, 11, 0.04, 0.16, -17.5, 0.1, -10, strip, { shadow: false, rotY: 0.62 });
    box(root, 11, 0.04, 0.16, 17.5, 0.1, -10, strip, { shadow: false, rotY: -0.62 });
  }

  private drawBoard(open: number, total: number) {
    const ctx = this.boardCanvas.getContext("2d")!;
    ctx.fillStyle = "rgba(4,24,40,0.88)";
    ctx.fillRect(0, 0, 640, 400);
    ctx.strokeStyle = "rgba(64,196,255,0.25)";
    ctx.lineWidth = 1;
    for (let x = 0; x < 640; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 400); ctx.stroke(); }
    for (let y = 0; y < 400; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(640, y); ctx.stroke(); }
    drawBat(ctx, 320, 66, 17, "#ffde00");
    ctx.fillStyle = "#9fdcff";
    ctx.font = "800 40px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("TASKS & REMINDERS", 320, 128);
    ctx.fillStyle = "#ffde00";
    ctx.font = "800 138px Inter, system-ui, sans-serif";
    ctx.fillText(String(open), 320, 272);
    ctx.fillStyle = "#cfeaff";
    ctx.font = "600 34px Inter, system-ui, sans-serif";
    ctx.fillText(`open tickets · ${total} total`, 320, 330);
    const cols = ["#ffde00", "#ff8fa3", "#80ed99", "#4cc9f0", "#ffb020"];
    cols.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(120 + i * 84, 352, 64, 26);
    });
    this.boardTexture.needsUpdate = true;
  }

  /** Rename chamber signs live (persisted by the React layer). */
  setRoomNames(names: Record<string, string>) {
    for (const [room, sprite] of this.signSprites) {
      const fallback = this.signDefaults.get(room) || room.toUpperCase();
      const text = (names[room] || "").trim() || fallback;
      sprite.userData.redrawSign?.(text.toUpperCase());
    }
  }

  /** (Re)build user-created chambers in their free slots. */
  setCustomRooms(defs: CustomRoomDef[]) {
    if (!this.rootGroup) return;
    // tear down previous custom chambers
    if (this.customGroup) {
      this.customGroup.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.geometry) mesh.geometry.dispose();
        const material = mesh.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(material)) material.forEach((m) => m.dispose());
        else if (material) material.dispose();
      });
      this.rootGroup.remove(this.customGroup);
    }
    const customIds = new Set([...this.customCenters.keys()]);
    this.clickTargets = this.clickTargets.filter((t) => {
      let obj: THREE.Object3D | null = t;
      while (obj) {
        if (obj.userData.room && customIds.has(obj.userData.room)) return false;
        obj = obj.parent;
      }
      return true;
    });
    for (const id of customIds) {
      this.roomFrames.delete(id);
      this.signSprites.delete(id);
      this.signDefaults.delete(id);
    }
    this.customCenters.clear();

    const group = new THREE.Group();
    this.customGroup = group;
    this.rootGroup.add(group);
    for (const def of defs) {
      const slot = CUSTOM_SLOTS[def.slot % CUSTOM_SLOTS.length];
      if (!slot) continue;
      this.customCenters.set(def.id, { x: slot.x, z: slot.z });
      const tint = parseInt(def.color.replace("#", ""), 16) || 0x8fa8c8;
      this.pod(group, def.id, `${def.icon} ${def.name}`, tint, (g, ctx) => {
        this.roundTable(g, 0, 0.4, 1.7, 5, 0x24303e);
        this.sofa(g, 0, -2.6, 0, 0x2a2438);
        this.screen(g, 4.2, 2.1, ctx.backX, 2.7, ctx.backZ, "map", ctx.facing);
        const orb = new THREE.Mesh(new THREE.SphereGeometry(0.42, 18, 14),
          mat(tint, { emissive: tint, emissiveIntensity: 1.4 }));
        orb.position.set(0, 2.9, 0.4);
        g.add(orb);
        this.spinners.push({ obj: orb, axis: "y", speed: 0.8 });
        this.glow(g, 0, 2.9, 0.4, 5, tint, 0.42);
      }, slot.w, slot.d, { x: slot.x, z: slot.z });
    }
  }

  setTaskCount(open: number, total: number) {
    this.drawBoard(open, total);
  }

  // ---------- characters ----------
  private makeCharacter(agent: Agent): Character {
    // Cute chibi figure: big head, tiny body, cape + cowl ears,
    // glowing eyes, rosy cheeks, colored chest with a bat emblem.
    const color = PALETTE[hashCode(agent.id) % PALETTE.length];
    const g = new THREE.Group();
    const body = new THREE.Group();
    body.scale.setScalar(1.45); // ~1.5x chibi so agents read at overview/meeting
    g.add(body);

    const skin = mat([0xf2c49b, 0xd9a066, 0x8d5a3b, 0xffdbb4][hashCode(agent.id + "s") % 4], { roughness: 0.6 });
    const suit = mat(0x1c212a, { roughness: 0.55, metalness: 0.3 });

    // tiny legs + feet (feet ride the leg swing)
    const legGeo = new THREE.CapsuleGeometry(0.11, 0.2, 4, 10);
    legGeo.translate(0, -0.18, 0);
    const mkLeg = (x: number) => {
      const leg = new THREE.Mesh(legGeo, mat(0x14181f, { roughness: 0.7, metalness: 0.2 }));
      leg.position.set(x, 0.52, 0);
      leg.castShadow = true;
      box(leg, 0.22, 0.1, 0.37, 0, -0.46, 0.06, mat(0x0c0f14, { roughness: 0.4, metalness: 0.4 }));
      body.add(leg);
      return leg;
    };
    const legL = mkLeg(-0.16);
    const legR = mkLeg(0.16);

    // small round torso + colored chest + bat emblem
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.36, 0.3, 6, 18), suit);
    torso.position.y = 0.86;
    torso.scale.set(1, 1, 0.85);
    torso.castShadow = true;
    body.add(torso);
    const chest = new THREE.Mesh(
      new THREE.SphereGeometry(0.27, 18, 14),
      mat(color, { roughness: 0.45, emissive: color, emissiveIntensity: 0.4 }),
    );
    chest.scale.set(1.05, 1.2, 0.55);
    chest.position.set(0, 0.94, 0.17);
    body.add(chest);
    const emblem = new THREE.Mesh(
      new THREE.ShapeGeometry(batShape()),
      new THREE.MeshBasicMaterial({ color: 0x11141a, side: THREE.DoubleSide }),
    );
    emblem.scale.setScalar(0.058);
    emblem.position.set(0, 0.99, 0.33);
    body.add(emblem);

    // cape (agent-color lining edge) + utility belt
    const cape = new THREE.Mesh(
      new THREE.ConeGeometry(0.54, 1.1, 18, 1, true),
      mat(0x0a0c10, { roughness: 0.85, side: THREE.DoubleSide }),
    );
    cape.position.set(0, 0.8, -0.27);
    cape.rotation.x = 0.24;
    cape.scale.z = 0.55;
    cape.castShadow = true;
    body.add(cape);
    const capeTrim = new THREE.Mesh(
      new THREE.TorusGeometry(0.5, 0.035, 8, 28, Math.PI),
      mat(color, { emissive: color, emissiveIntensity: 0.7, roughness: 0.5 }),
    );
    capeTrim.position.set(0, 0.32, -0.42);
    capeTrim.rotation.set(0.5, 0, Math.PI);
    body.add(capeTrim);
    const belt = new THREE.Mesh(
      new THREE.TorusGeometry(0.34, 0.06, 8, 24),
      mat(YELLOW, { roughness: 0.45, metalness: 0.5, emissive: YELLOW, emissiveIntensity: 0.3 }),
    );
    belt.rotation.x = Math.PI / 2;
    belt.position.y = 0.62;
    belt.scale.set(1, 0.85, 1);
    body.add(belt);

    // tiny arms + hands
    const armGeo = new THREE.CapsuleGeometry(0.1, 0.24, 4, 10);
    armGeo.translate(0, -0.2, 0);
    const mkArm = (x: number) => {
      const arm = new THREE.Mesh(armGeo, suit);
      arm.position.set(x, 1.08, 0);
      arm.castShadow = true;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.11, 12, 10), skin);
      hand.position.y = -0.44;
      arm.add(hand);
      body.add(arm);
      return arm;
    };
    const armL = mkArm(-0.43);
    const armR = mkArm(0.43);

    // BIG head with cowl + tall bat ears
    const head = new THREE.Group();
    head.position.y = 1.46;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.54, 28, 22), skin);
    skull.scale.set(1, 0.94, 0.96);
    skull.castShadow = true;
    head.add(skull);
    const cowl = new THREE.Mesh(
      new THREE.SphereGeometry(0.57, 28, 16, 0, Math.PI * 2, 0, Math.PI * 0.56),
      mat(0x11141a, { roughness: 0.5, metalness: 0.3 }),
    );
    cowl.scale.set(1, 0.96, 0.98);
    cowl.position.y = 0.05;
    head.add(cowl);
    for (const sx of [-0.31, 0.31]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.58, 10), mat(0x11141a, { roughness: 0.5 }));
      ear.position.set(sx, 0.66, 0);
      ear.rotation.z = sx < 0 ? 0.13 : -0.13;
      ear.castShadow = true;
      head.add(ear);
      const inner = new THREE.Mesh(new THREE.ConeGeometry(0.075, 0.34, 8),
        mat(color, { emissive: color, emissiveIntensity: 0.55, roughness: 0.6 }));
      inner.position.set(sx * 0.97, 0.6, 0.07);
      inner.rotation.z = sx < 0 ? 0.13 : -0.13;
      head.add(inner);
    }
    // big glowing eyes + pupils, rosy cheeks, smile
    for (const sx of [-0.2, 0.2]) {
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.095, 14, 12),
        mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 1.7, roughness: 0.25 }),
      );
      eye.scale.set(0.82, 1.3, 0.5);
      eye.position.set(sx, 0.0, 0.48);
      head.add(eye);
      const pupil = new THREE.Mesh(new THREE.SphereGeometry(0.038, 10, 8), mat(0x11141a, { roughness: 0.3 }));
      pupil.position.set(sx, -0.01, 0.545);
      head.add(pupil);
      const cheek = new THREE.Mesh(
        new THREE.SphereGeometry(0.1, 12, 10),
        mat(0xff9db0, { emissive: 0xff7d99, emissiveIntensity: 0.45, roughness: 0.8 }),
      );
      cheek.scale.set(1.15, 0.65, 0.35);
      cheek.position.set(sx * 1.85, -0.19, 0.4);
      head.add(cheek);
    }
    const smile = new THREE.Mesh(new THREE.TorusGeometry(0.13, 0.026, 8, 18, Math.PI), mat(0x8a4b3a));
    smile.position.set(0, -0.17, 0.48);
    smile.rotation.z = Math.PI;
    head.add(smile);

    const zone = zoneOf(agent);
    if (zone === "development") {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.055, 8, 28, Math.PI), mat(0x0c0f14));
      band.position.y = 0.1;
      head.add(band);
      box(head, 0.16, 0.34, 0.34, -0.57, -0.02, 0, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.45 }));
      box(head, 0.16, 0.34, 0.34, 0.57, -0.02, 0, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.45 }));
    } else if (zone === "marketing") {
      const cap = new THREE.Mesh(
        new THREE.SphereGeometry(0.58, 24, 12, 0, Math.PI * 2, 0, Math.PI * 0.42),
        mat(0xef476f, { roughness: 0.7 }),
      );
      cap.position.y = 0.13;
      head.add(cap);
      const brim = cyl(head, 0.34, 0.38, 0.05, 0, 0.34, 0.52, mat(0xef476f, { roughness: 0.7 }), 20);
      brim.scale.z = 0.75;
    } else if (zone === "lead") {
      const circlet = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.045, 8, 36),
        mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.9, metalness: 0.7, roughness: 0.3 }));
      circlet.rotation.x = Math.PI / 2 - 0.22;
      circlet.position.y = 0.3;
      head.add(circlet);
    }
    body.add(head);

    const title = agent.title || agent.role || "";
    const label = labelSprite(
      [
        { text: agent.name, bold: true },
        ...(title ? [{ text: title, color: "#ffde00" }] : []),
      ],
      isOnline(agent) ? "#3fb96b" : "#6b7280",
    );
    label.scale.set(2.9, 2.9 * (label.scale.y / label.scale.x), 1);
    label.position.y = 4.15;
    g.add(label);

    const bubble = labelSprite([{ text: "💬", bold: true }]);
    bubble.scale.set(1.05, 0.53, 1);
    bubble.position.set(1.05, 3.65, 0);
    bubble.visible = false;
    g.add(bubble);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.92, 0.07, 10, 40),
      mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.4 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.16;
    ring.visible = false;
    g.add(ring);
    this.glow(g, 0, 0.7, 0, 3, color, 0.2);

    g.traverse((o) => { o.userData.agentId = agent.id; });
    this.clickTargets.push(g);
    this.scene.add(g);

    return {
      agent, group: g, body, head, armL, armR, legL, legR, label, bubble,
      home: new THREE.Vector3(), homeRotY: 0,
      seat: new THREE.Vector3(), seatRotY: 0,
      target: new THREE.Vector3(), targetRotY: 0,
      path: [],
      phase: Math.random() * Math.PI * 2,
      highlightRing: ring,
    };
  }

  setAgents(agents: Agent[]) {
    const seen = new Set<string>();
    const zoneCount: Record<Zone, number> = { lead: 0, marketing: 0, development: 0, open: 0 };
    agents.forEach((agent, idx) => {
      seen.add(agent.id);
      const zone = zoneOf(agent);
      const desks = DESKS[zone];
      const desk = desks[zoneCount[zone] % desks.length];
      zoneCount[zone]++;
      const home = new THREE.Vector3(
        desk.x + Math.sin(desk.rotY) * 1.1, 0.13, desk.z + Math.cos(desk.rotY) * 1.1,
      );
      const homeRotY = desk.rotY + Math.PI;
      const seatDef = MEETING_SEATS[idx % MEETING_SEATS.length];
      const seat = new THREE.Vector3(seatDef.x, 0.16, seatDef.z);

      let ch = this.characters.get(agent.id);
      if (!ch) {
        ch = this.makeCharacter(agent);
        ch.group.position.copy(home);
        ch.group.rotation.y = homeRotY;
        ch.target.copy(home);
        ch.targetRotY = homeRotY;
        this.characters.set(agent.id, ch);
      } else if (
        ch.agent.name !== agent.name || ch.agent.title !== agent.title ||
        ch.agent.role !== agent.role || isOnline(ch.agent) !== isOnline(agent)
      ) {
        const old = ch.label;
        const title = agent.title || agent.role || "";
        ch.label = labelSprite(
          [{ text: agent.name, bold: true }, ...(title ? [{ text: title, color: "#ffde00" }] : [])],
          isOnline(agent) ? "#3fb96b" : "#6b7280",
        );
        ch.label.scale.set(2.9, 2.9 * (ch.label.scale.y / ch.label.scale.x), 1);
        ch.label.position.y = 4.15;
        ch.group.remove(old);
        ch.group.add(ch.label);
        (old.material as THREE.SpriteMaterial).map?.dispose();
        (old.material as THREE.Material).dispose();
      }
      ch.agent = agent;
      ch.home.copy(home);
      ch.homeRotY = homeRotY;
      ch.seat.copy(seat);
      ch.seatRotY = seatDef.facing;
      if (!this.meeting) {
        if (!ch.target.equals(home)) this.routeTo(ch, home, false);
        ch.targetRotY = homeRotY;
      } else {
        if (!ch.target.equals(seat)) this.routeTo(ch, seat, true);
        ch.targetRotY = ch.seatRotY;
      }
      ch.highlightRing.visible = this.highlighted.has(agent.id);
    });
    for (const [id, ch] of this.characters) {
      if (!seen.has(id)) {
        this.scene.remove(ch.group);
        this.clickTargets = this.clickTargets.filter((t) => t !== ch.group);
        this.characters.delete(id);
      }
    }
  }

  /** Walk via the meeting-chamber door so paths don't clip glass/desks. */
  private routeTo(ch: Character, dest: THREE.Vector3, toMeeting: boolean) {
    ch.target.copy(dest);
    const pos = ch.group.position;
    const nearDoor = Math.hypot(pos.x - MEETING_DOOR.x, pos.z - MEETING_DOOR.z) < 1.2;
    const destNearDoor = Math.hypot(dest.x - MEETING_DOOR.x, dest.z - MEETING_DOOR.z) < 9;
    ch.path = [];
    if (!nearDoor && (toMeeting || destNearDoor || pos.x < -18)) {
      // aisle waypoint in front of the Agents Hall, then the door
      if (pos.x > -16) ch.path.push(new THREE.Vector3(-16.5, dest.y, -7));
      ch.path.push(MEETING_DOOR.clone());
    }
    ch.path.push(dest.clone());
  }

  setMeeting(on: boolean) {
    // Idempotent: re-clicking Meeting Room while in session (or End
    // twice) must NOT re-route agents out through the door and back.
    // They walk in once per meeting start, back once per end.
    if (on === this.meeting) return;
    this.meeting = on;
    for (const ch of this.characters.values()) {
      const dest = on ? ch.seat : ch.home;
      if (!ch.target.equals(dest)) this.routeTo(ch, dest, on);
      ch.targetRotY = on ? ch.seatRotY : ch.homeRotY;
    }
  }

  setHighlighted(ids: string[]) {
    this.highlighted = new Set(ids);
    for (const ch of this.characters.values()) {
      ch.highlightRing.visible = this.highlighted.has(ch.agent.id);
    }
  }

  pokeBubbles(agentIds?: string[]) {
    this.bubbleUntil = performance.now() + 6000;
    for (const ch of this.characters.values()) {
      ch.bubble.visible = !agentIds || agentIds.includes(ch.agent.id);
    }
  }

  // ---------- interaction ----------
  private pick(e: PointerEvent): { agentId?: string; room?: OfficeRoom } {
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.clickTargets, true);
    let agentHit: { id: string; dist: number } | null = null;
    let roomHit: { room: OfficeRoom; dist: number } | null = null;
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        if (obj.userData.agentId && !agentHit) {
          agentHit = { id: obj.userData.agentId, dist: hit.distance };
          break;
        }
        if (obj.userData.room && !roomHit) {
          roomHit = { room: obj.userData.room, dist: hit.distance };
          break;
        }
        obj = obj.parent;
      }
      if (agentHit && roomHit) break;
    }
    // Prefer the agent when the click lands on/near them, even inside a pod.
    if (agentHit && (!roomHit || agentHit.dist <= roomHit.dist + 5)) return { agentId: agentHit.id };
    if (roomHit) return { room: roomHit.room };
    if (agentHit) return { agentId: agentHit.id };
    return {};
  }

  private onPointerDown = (e: PointerEvent) => {
    this.pointerDownAt = performance.now();
    this.pointerDownX = e.clientX;
    this.pointerDownY = e.clientY;
  };

  private onPointerUp = (e: PointerEvent) => {
    if (Math.hypot(e.clientX - this.pointerDownX, e.clientY - this.pointerDownY) > 6) return; // drag
    if (performance.now() - this.pointerDownAt > 280) return; // drag, not click
    const hit = this.pick(e);
    if (hit.agentId) this.cb.onAgentClick(hit.agentId);
    else if (hit.room) this.cb.onRoomClick(hit.room);
  };

  private hoverTick = 0;
  private onPointerMove = (e: PointerEvent) => {
    const now = performance.now();
    if (now - this.hoverTick < 70) return;
    this.hoverTick = now;
    const hit = this.pick(e);
    const room = hit.room || null;
    this.canvas.style.cursor = hit.agentId || room ? "pointer" : "grab";
    if (room !== this.hoverRoom) {
      this.hoverRoom = room;
      for (const [r, mats] of this.roomFrames) {
        for (const m of mats) m.emissiveIntensity = r === room ? 0.55 : 0;
      }
    }
  };

  private resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || 800;
    const h = parent.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  private tick = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    const now = performance.now();

    // camera flight
    if (this.camTween) {
      const tw = this.camTween;
      tw.t += dt / tw.dur;
      const k = Math.min(1, tw.t);
      const ease = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(tw.fromPos, tw.toPos, ease);
      this.controls.target.lerpVectors(tw.fromTg, tw.toTg, ease);
      if (k >= 1) this.camTween = null;
    }

    // ambient animation
    if (this.waterfallTex) this.waterfallTex.offset.y = -(t * 0.55) % 1;
    if (this.vehicleSpin) this.vehicleSpin.rotation.y = Math.sin(t * 0.14) * 0.85;
    if (this.hologram) {
      this.hologram.position.y = 2.45 + Math.sin(t * 1.4) * 0.07;
      this.hologram.rotation.y = Math.sin(t * 0.5) * 0.05;
    }
    if (this.dust) {
      this.dust.rotation.y = t * 0.008;
      this.dust.position.y = Math.sin(t * 0.3) * 0.25;
    }
    this.blinkMats.forEach((m, i) => {
      m.emissiveIntensity = (Math.sin(t * 3.2 + i * 1.7) > 0.1 ? 1.9 : 0.25);
    });
    for (const sp of this.spinners) sp.obj.rotation[sp.axis] += dt * sp.speed;

    // Fade the focused chamber's sign (and any sign the camera is close
    // to) so it never hides seated agents in the flown-in view.
    for (const [room, sign] of this.signSprites) {
      const mat = sign.material as THREE.SpriteMaterial;
      const camDist = this.camera.position.distanceTo(sign.position);
      const target = room === this.focusedRoom ? 0.08
        : camDist < 16 ? Math.max(0.15, (camDist - 8) / 8) : 1;
      mat.opacity += (target - mat.opacity) * Math.min(1, dt * 6);
      sign.visible = mat.opacity > 0.02;
    }

    for (const ch of this.characters.values()) {
      const pos = ch.group.position;
      const dest = ch.path[0] || ch.target;
      const dx = dest.x - pos.x;
      const dz = dest.z - pos.z;
      const dist = Math.hypot(dx, dz);
      if (dist <= 0.12 && ch.path.length > 1) ch.path.shift();
      const walking = dist > 0.09 || ch.path.length > 1;
      if (walking) {
        const speed = 4.1;
        const step = Math.min(dist, speed * dt);
        pos.x += (dx / dist) * step;
        pos.z += (dz / dist) * step;
        const face = Math.atan2(dx, dz);
        let diff = face - ch.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        ch.group.rotation.y += diff * Math.min(1, dt * 10);
        const swing = Math.sin(t * 11 + ch.phase) * 0.65;
        ch.legL.rotation.x = swing;
        ch.legR.rotation.x = -swing;
        ch.armL.rotation.x = -swing * 0.8;
        ch.armR.rotation.x = swing * 0.8;
        ch.body.position.y = Math.abs(Math.sin(t * 11 + ch.phase)) * 0.11;
        ch.body.rotation.x = 0.07;
      } else {
        let diff = ch.targetRotY - ch.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        ch.group.rotation.y += diff * Math.min(1, dt * 6);
        ch.legL.rotation.x += (-1.35 - ch.legL.rotation.x) * Math.min(1, dt * 8);
        ch.legR.rotation.x += (-1.35 - ch.legR.rotation.x) * Math.min(1, dt * 8);
        const typing = !this.meeting && isOnline(ch.agent);
        const targetArm = typing ? -0.95 + Math.sin(t * 7 + ch.phase) * 0.12 : -0.35;
        ch.armL.rotation.x += (targetArm - ch.armL.rotation.x) * Math.min(1, dt * 8);
        ch.armR.rotation.x += ((typing ? -0.95 + Math.cos(t * 7.4 + ch.phase) * 0.12 : -0.35) - ch.armR.rotation.x) * Math.min(1, dt * 8);
        ch.body.position.y += (-0.3 - ch.body.position.y) * Math.min(1, dt * 6);
        ch.body.rotation.x = Math.sin(t * 1.6 + ch.phase) * 0.03;
      }
      ch.head.rotation.y = Math.sin(t * 0.7 + ch.phase) * (walking ? 0.08 : 0.22);
      ch.head.position.y = 1.46 + Math.sin(t * 2 + ch.phase) * 0.025;
      ch.head.rotation.z = Math.sin(t * 1.3 + ch.phase) * 0.05;
      if (ch.bubble.visible && now > this.bubbleUntil) ch.bubble.visible = false;
      if (ch.bubble.visible) {
        const s = 1.05 + Math.sin(t * 6 + ch.phase) * 0.08;
        ch.bubble.scale.set(s, s * 0.5, 1);
      }
      if (ch.highlightRing.visible) {
        const s = 1 + Math.sin(t * 4) * 0.08;
        ch.highlightRing.scale.set(s, s, 1);
      }
    }

    this.stepFlyKeys(dt);
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  };

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.resizeObs.disconnect();
    this.canvas.removeEventListener("pointerdown", this.onPointerDown);
    this.canvas.removeEventListener("pointerup", this.onPointerUp);
    this.canvas.removeEventListener("pointermove", this.onPointerMove);
    window.removeEventListener("keydown", this.onKeyDown);
    window.removeEventListener("keyup", this.onKeyUp);
    window.removeEventListener("blur", this.onWindowBlur);
    this.controls.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      const disposeMat = (m: THREE.Material) => {
        const withMap = m as THREE.MeshStandardMaterial;
        if (withMap.map) withMap.map.dispose();
        m.dispose();
      };
      if (Array.isArray(material)) material.forEach(disposeMat);
      else if (material) disposeMat(material);
    });
    this.boardTexture.dispose();
    this.renderer.dispose();
  }
}
