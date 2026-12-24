import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Agent } from "@/lib/types";

// BATTIX Batcave — a dark cave headquarters: rock walls, stalactites,
// a huge curved Batcomputer, a sleek vehicle on a rotating platform,
// glowing bat emblem in the floor, and glass chamber pods around an
// open cave floor where every agent sits at their own desk. Clicking a
// chamber flies the camera inside it; clicking the Meeting Room also
// gathers the agents around the table for the side chat.

export type OfficeRoom = "meeting" | "tasks" | "marketing" | "development" | "lounge";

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
  tex.repeat.set(7, 5);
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

function roomSign(text: string): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 640; canvas.height = 104;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(5,7,11,0.92)";
  ctx.beginPath(); ctx.roundRect(4, 4, 632, 96, 18); ctx.fill();
  ctx.strokeStyle = "rgba(255,222,0,0.8)";
  ctx.lineWidth = 3;
  ctx.stroke();
  drawBat(ctx, 62, 56, 13, "#ffde00");
  drawBat(ctx, 578, 56, 13, "#ffde00");
  ctx.fillStyle = "#ffde00";
  ctx.font = "800 42px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 320, 68, 440);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set(5.2, 0.85, 1);
  s.renderOrder = 9;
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
  phase: number;
  highlightRing: THREE.Mesh;
}

// Desk home positions on the open cave floor, grouped by zone.
const DESKS: Record<Zone, { x: number; z: number; rotY: number }[]> = {
  lead: [
    { x: -2.1, z: -4.6, rotY: 0 }, { x: 2.1, z: -4.6, rotY: 0 },
  ],
  marketing: [
    { x: -6.8, z: 0.4, rotY: Math.PI / 2 }, { x: -6.8, z: 3.4, rotY: Math.PI / 2 },
    { x: -3.9, z: 0.4, rotY: -Math.PI / 2 }, { x: -3.9, z: 3.4, rotY: -Math.PI / 2 },
    { x: -6.8, z: 6.4, rotY: Math.PI / 2 }, { x: -3.9, z: 6.4, rotY: -Math.PI / 2 },
  ],
  development: [
    { x: 3.9, z: 0.4, rotY: Math.PI / 2 }, { x: 3.9, z: 3.4, rotY: Math.PI / 2 },
    { x: 6.8, z: 0.4, rotY: -Math.PI / 2 }, { x: 6.8, z: 3.4, rotY: -Math.PI / 2 },
    { x: 3.9, z: 6.4, rotY: Math.PI / 2 }, { x: 6.8, z: 6.4, rotY: -Math.PI / 2 },
  ],
  open: [
    { x: -1.4, z: 0.6, rotY: 0 }, { x: 1.4, z: 0.6, rotY: 0 },
    { x: -1.4, z: 3.8, rotY: Math.PI }, { x: 1.4, z: 3.8, rotY: Math.PI },
    { x: -1.4, z: -1.9, rotY: Math.PI }, { x: 1.4, z: -1.9, rotY: Math.PI },
  ],
};

// Meeting pod (back-left): table + seats (facing = agent rotY).
const MEETING_TABLE = new THREE.Vector3(-14, 0, -8);
const MEETING_SEATS: { x: number; z: number; facing: number }[] = [
  { x: -17.7, z: -8, facing: Math.PI / 2 },
  { x: -16.4, z: -10.05, facing: 0 }, { x: -14, z: -10.05, facing: 0 }, { x: -11.6, z: -10.05, facing: 0 },
  { x: -16.4, z: -5.95, facing: Math.PI }, { x: -14, z: -5.95, facing: Math.PI }, { x: -11.6, z: -5.95, facing: Math.PI },
  { x: -10.3, z: -8, facing: -Math.PI / 2 },
];

// Camera viewpoints: overview + inside each chamber.
const OVERVIEW = { pos: new THREE.Vector3(21, 19, 34), target: new THREE.Vector3(0, 0.6, -1.5) };
const ROOM_VIEWS: Record<OfficeRoom, { pos: THREE.Vector3; target: THREE.Vector3 }> = {
  meeting: { pos: new THREE.Vector3(-14, 7.2, 3.4), target: new THREE.Vector3(-12.6, 1.1, -8.2) },
  marketing: { pos: new THREE.Vector3(-14.5, 7, 16.5), target: new THREE.Vector3(-13.1, 1.1, 5.8) },
  development: { pos: new THREE.Vector3(14, 7.2, 3.4), target: new THREE.Vector3(15.4, 1.1, -8.2) },
  tasks: { pos: new THREE.Vector3(15, 7, 16.5), target: new THREE.Vector3(16.4, 1.3, 5.8) },
  lounge: { pos: new THREE.Vector3(-3.5, 6.6, 17.5), target: new THREE.Vector3(-2.1, 1.0, 7.8) },
};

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
    this.renderer.toneMappingExposure = 1.18;

    this.scene.background = new THREE.Color(0x05070b);
    this.scene.fog = new THREE.FogExp2(0x05070b, 0.0105);

    this.camera = new THREE.PerspectiveCamera(46, 16 / 10, 0.1, 240);
    this.camera.position.copy(OVERVIEW.pos);
    this.camera.lookAt(OVERVIEW.target);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2.05;
    this.controls.minPolarAngle = Math.PI / 9;
    this.controls.minDistance = 4;
    this.controls.maxDistance = 72;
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
    this.tick();
  }

  // ---------- camera flights ----------
  flyToRoom(room: OfficeRoom | null) {
    const view = room ? ROOM_VIEWS[room] : OVERVIEW;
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
      toPos: new THREE.Vector3(p.x + 5.5, 5.2, p.z + 8.5),
      fromTg: this.controls.target.clone(),
      toTg: new THREE.Vector3(p.x + 0.8, 1.4, p.z),
    };
  }

  // ---------- lights ----------
  private buildLights() {
    this.scene.add(new THREE.HemisphereLight(0x35507a, 0x0a0c10, 0.55));
    this.scene.add(new THREE.AmbientLight(0x1a2436, 0.7));

    const key = new THREE.SpotLight(0xffe9b8, 2600, 0, 0.78, 0.65, 1.55);
    key.position.set(2, 21, 10);
    key.target.position.set(0, 0, -1);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.bias = -0.0004;
    key.shadow.camera.near = 6;
    key.shadow.camera.far = 55;
    this.scene.add(key, key.target);

    const computerGlow = new THREE.PointLight(0x2a9fd8, 190, 30, 1.7);
    computerGlow.position.set(0, 5.5, -8.5);
    this.scene.add(computerGlow);

    const yellowGlow = new THREE.PointLight(YELLOW, 90, 24, 1.8);
    yellowGlow.position.set(0, 4.2, 7);
    this.scene.add(yellowGlow);

    const meetingLight = new THREE.PointLight(0xffe9b8, 85, 18, 1.8);
    meetingLight.position.set(-14, 5.2, -8);
    this.scene.add(meetingLight);

    const devLight = new THREE.PointLight(0x7fd4ff, 65, 18, 1.8);
    devLight.position.set(14, 5, -8);
    this.scene.add(devLight);

    const fallsLight = new THREE.PointLight(0x3fa8d8, 70, 20, 1.8);
    fallsLight.position.set(-19, 4, -10);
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
    this.scene.add(root);
    const rand = rng(2024);

    // cave floor: dark stone tiles, metal platform in the middle
    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(30, 72),
      new THREE.MeshStandardMaterial({
        map: floorTexture(), roughness: 0.42, metalness: 0.28,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -0.04;
    floor.receiveShadow = true;
    root.add(floor);

    const platform = box(root, 23, 0.22, 17, 0, 0.02, 0.5,
      new THREE.MeshStandardMaterial({ map: this.metalTex, roughness: 0.38, metalness: 0.72 }),
      { shadow: false });
    platform.receiveShadow = true;
    // glowing yellow edge strips on the platform
    const stripMat = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.6, roughness: 0.4 });
    box(root, 23, 0.07, 0.14, 0, 0.15, 9.02, stripMat, { shadow: false });
    box(root, 23, 0.07, 0.14, 0, 0.15, -8.02, stripMat, { shadow: false });
    box(root, 0.14, 0.07, 17, -11.52, 0.15, 0.5, stripMat, { shadow: false });
    box(root, 0.14, 0.07, 17, 11.52, 0.15, 0.5, stripMat, { shadow: false });

    // rock walls: back + sides (front open like a cave mouth)
    const back = this.displacedWall(58, 19, 2.6, 11);
    back.position.set(0, 8.2, -16.5);
    root.add(back);
    const left = this.displacedWall(44, 19, 2.6, 23);
    left.position.set(-24.5, 8.2, 1);
    left.rotation.y = Math.PI / 2.35;
    root.add(left);
    const right = this.displacedWall(44, 19, 2.6, 37);
    right.position.set(24.5, 8.2, 1);
    right.rotation.y = -Math.PI / 2.35;
    root.add(right);
    // ceiling slab of rock
    const ceil = this.displacedWall(58, 46, 2.2, 51);
    ceil.rotation.x = Math.PI / 2;
    ceil.position.set(0, 16.5, -2);
    root.add(ceil);

    // boulders around the rim
    const boulderMat = this.rockMat(1.4, 1.4);
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + rand() * 0.1;
      const rx = 23.5 + rand() * 3.5, rz = 17.5 + rand() * 3;
      const x = Math.cos(a) * rx, z = Math.sin(a) * rz - 1;
      if (z > 13.5 && Math.abs(x) < 15) continue; // keep cave mouth open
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
      const rx = 20 + rand() * 5, rz = 14.5 + rand() * 4;
      const x = Math.cos(a) * rx, z = Math.sin(a) * rz - 1;
      if (z > 12 && Math.abs(x) < 16) continue;
      const h = 1 + rand() * 3.2;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.4 + rand() * 0.55, h, 7), boulderMat);
      cone.position.set(x, h / 2 - 0.1, z);
      cone.rotation.z = (rand() - 0.5) * 0.16;
      cone.castShadow = cone.receiveShadow = true;
      root.add(cone);
    }
    // stalactites hanging over the cave
    for (let i = 0; i < 64; i++) {
      const x = (rand() - 0.5) * 46;
      const z = -15 + rand() * 27;
      const edge = Math.max(Math.abs(x) / 23, Math.abs(z + 1) / 15);
      const h = 1.6 + rand() * 4.2 + edge * 2.4;
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.32 + rand() * 0.7, h, 7), boulderMat);
      cone.position.set(x, 16.2 - h / 2, z);
      cone.rotation.x = Math.PI + (rand() - 0.5) * 0.12;
      cone.castShadow = true;
      root.add(cone);
    }

    // waterfall in the back-left corner + glowing pool
    this.waterfallTex = waterfallTexture();
    const falls = new THREE.Mesh(
      new THREE.PlaneGeometry(4.6, 13),
      new THREE.MeshBasicMaterial({
        map: this.waterfallTex, transparent: true, opacity: 0.85,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      }),
    );
    falls.position.set(-20.6, 6.4, -12.6);
    falls.rotation.y = Math.PI / 4.6;
    root.add(falls);
    const pool = new THREE.Mesh(
      new THREE.CircleGeometry(2.9, 36),
      mat(0x0a2e44, { emissive: 0x1a6f9e, emissiveIntensity: 0.75, roughness: 0.15, metalness: 0.4 }),
    );
    pool.rotation.x = -Math.PI / 2;
    pool.position.set(-19.4, 0.03, -11.2);
    root.add(pool);
    this.glow(root, -19.6, 2.2, -11.6, 7, 0x3fa8d8, 0.4);

    // cave entrance arch (right side) with light shaft
    const arch = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.85, 10, 24, Math.PI), boulderMat);
    arch.position.set(21.6, 0.4, 6.5);
    arch.rotation.y = -Math.PI / 2.6;
    arch.castShadow = arch.receiveShadow = true;
    root.add(arch);
    this.glow(root, 21.6, 2.6, 6.5, 8, 0xffe9b8, 0.35);
    this.lightCone(root, 20.8, 6.4, 6.5, 6.2, 2.6);

    // dust motes drifting in the light
    const dustCount = 650;
    const dustPos = new Float32Array(dustCount * 3);
    for (let i = 0; i < dustCount; i++) {
      dustPos[i * 3] = (rand() - 0.5) * 42;
      dustPos[i * 3 + 1] = 0.4 + rand() * 11;
      dustPos[i * 3 + 2] = -14 + rand() * 27;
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
    this.buildDisplayCases(root);
    this.buildPods(root);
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
      mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.15, roughness: 0.35, metalness: 0.3 }),
    );
    emblem.rotation.x = -Math.PI / 2;
    emblem.scale.setScalar(1.35);
    emblem.position.set(0, 0.16, 7.6);
    parent.add(emblem);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(4.6, 0.07, 8, 64),
      mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.9 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.set(0, 0.15, 7.6);
    parent.add(ring);
    this.glow(parent, 0, 0.7, 7.6, 9, YELLOW, 0.28);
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
    base.position.set(7.6, 0, 8.6);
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
      g.position.set(-20.4, 0, z);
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
    rack.position.set(20.6, 0, -4.5);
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
        color: 0x8fd0e8, transparent: true, opacity: 0.15, roughness: 0.05,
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
    const posts = Math.max(2, Math.round(len / 2.6));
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
    cyl(parent, 0.03, 0.03, 16.2 - y, x, (16.2 + y) / 2, z, mat(0x0c0f14), 8);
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

  private chair(parent: THREE.Object3D, x: number, z: number, rotY: number, color = 0x1e242e) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const leather = mat(color, { roughness: 0.55, metalness: 0.15 });
    box(g, 0.78, 0.12, 0.72, 0, 0.64, 0, leather);
    const back = box(g, 0.78, 1.05, 0.12, 0, 1.28, 0.4, leather);
    back.rotation.x = 0.1;
    cyl(g, 0.06, 0.06, 0.56, 0, 0.33, 0, mat(0x39424e, { metalness: 0.85, roughness: 0.3 }));
    cyl(g, 0.38, 0.42, 0.06, 0, 0.05, 0, mat(0x39424e, { metalness: 0.85, roughness: 0.3 }));
    parent.add(g);
    return g;
  }

  private desk(parent: THREE.Object3D, x: number, z: number, rotY: number, screen: ScreenKind = "code") {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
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

  private buildPods(root: THREE.Group) {
    // ---- Meeting Room pod (back-left) ----
    this.podFloor(root, -14, -8, 10.4, 8.4, 0x8fa8c8);
    this.glassWall(root, -19.2, -12.2, -19.2, -3.8, "meeting");
    this.glassWall(root, -8.8, -12.2, -8.8, -3.8, "meeting");
    this.glassWall(root, -19.2, -3.8, -15.6, -3.8, "meeting");
    this.glassWall(root, -12.4, -3.8, -8.8, -3.8, "meeting");
    this.roomHitBox(root, "meeting", -14, -8, 10.4, 8.4);
    const mt = new THREE.Group();
    mt.position.copy(MEETING_TABLE);
    box(mt, 6.6, 0.18, 2.7, 0, 1.02, 0, mat(0x14181f, { roughness: 0.22, metalness: 0.8 }));
    box(mt, 6.6, 0.06, 0.1, 0, 0.94, 1.36, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.4 }), { shadow: false });
    box(mt, 6.6, 0.06, 0.1, 0, 0.94, -1.36, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.4 }), { shadow: false });
    box(mt, 0.3, 0.95, 2.1, -2.8, 0.48, 0, mat(0x0e1218, { metalness: 0.7, roughness: 0.4 }));
    box(mt, 0.3, 0.95, 2.1, 2.8, 0.48, 0, mat(0x0e1218, { metalness: 0.7, roughness: 0.4 }));
    // hologram bat floating over the table
    const holoBat = new THREE.Mesh(
      new THREE.ShapeGeometry((() => {
        const s = new THREE.Shape();
        const pts: [number, number][] = [
          [-3, 0.85], [-1.85, 0.15], [-1.25, 0.72], [-0.55, 0.05], [-0.28, 0.58], [0, 0.34],
          [0.28, 0.58], [0.55, 0.05], [1.25, 0.72], [1.85, 0.15], [3, 0.85], [2.25, -0.55],
          [1.25, -0.28], [0.62, -0.95], [0, -0.48], [-0.62, -0.95], [-1.25, -0.28], [-2.25, -0.55],
        ];
        pts.forEach(([x, y], i) => { if (i === 0) s.moveTo(x, y); else s.lineTo(x, y); });
        s.closePath();
        return s;
      })()),
      new THREE.MeshBasicMaterial({
        color: YELLOW, transparent: true, opacity: 0.75, side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending, depthWrite: false,
      }),
    );
    holoBat.scale.setScalar(0.55);
    holoBat.position.y = 2.15;
    mt.add(holoBat);
    this.glow(mt, 0, 2.1, 0, 4.5, YELLOW, 0.4);
    root.add(mt);
    for (const s of MEETING_SEATS) this.chair(root, s.x, s.z, s.facing + Math.PI, 0x24303e);
    this.screen(root, 5.2, 2.6, -14, 2.6, -12.05, "chart");
    this.pendant(root, -16.2, -8);
    this.pendant(root, -11.8, -8);
    const meetingSign = roomSign("MEETING ROOM");
    meetingSign.position.set(-14, 4.35, -3.8);
    meetingSign.userData.room = "meeting";
    root.add(meetingSign);
    this.clickTargets.push(meetingSign);

    // ---- Development Lab pod (back-right) ----
    this.podFloor(root, 14, -8, 10.4, 8.4, 0x7fb8d8);
    this.glassWall(root, 8.8, -12.2, 8.8, -3.8, "development");
    this.glassWall(root, 19.2, -12.2, 19.2, -3.8, "development");
    this.glassWall(root, 8.8, -3.8, 12.4, -3.8, "development");
    this.glassWall(root, 15.6, -3.8, 19.2, -3.8, "development");
    this.roomHitBox(root, "development", 14, -8, 10.4, 8.4);
    this.desk(root, 11.2, -9.6, 0, "code");
    this.desk(root, 14, -9.6, 0, "radar");
    this.desk(root, 16.8, -9.6, 0, "code");
    this.screen(root, 4.6, 2.3, 14, 3.1, -12.05, "code");
    // server racks with blinking lights
    for (const rx of [9.7, 18.3]) {
      box(root, 1.15, 3.1, 0.85, rx, 1.55, -6.2, mat(0x10141b, { metalness: 0.75, roughness: 0.35 }));
      for (let i = 0; i < 7; i++) {
        box(root, 0.9, 0.32, 0.05, rx, 0.42 + i * 0.42, -5.75, mat(0x1c222c), { shadow: false });
        const c = i % 3 === 0 ? YELLOW : i % 3 === 1 ? 0x3fb96b : 0x40c4ff;
        const lampMat = mat(c, { emissive: c, emissiveIntensity: 1.6 });
        this.blinkMats.push(lampMat);
        box(root, 0.1, 0.1, 0.04, rx - 0.3, 0.42 + i * 0.42, -5.71, lampMat, { shadow: false });
        box(root, 0.1, 0.1, 0.04, rx + 0.05, 0.42 + i * 0.42, -5.71, lampMat, { shadow: false });
      }
    }
    this.pendant(root, 14, -7.6, 5.6, 0x9fdcff);
    const devSign = roomSign("DEVELOPMENT LAB");
    devSign.position.set(14, 4.35, -3.8);
    devSign.userData.room = "development";
    root.add(devSign);
    this.clickTargets.push(devSign);

    // ---- Marketing Studio pod (front-left) ----
    this.podFloor(root, -14.5, 6, 9.4, 8.4, 0xd8a8b8);
    this.glassWall(root, -19.2, 1.8, -19.2, 10.2, "marketing");
    this.glassWall(root, -9.8, 1.8, -9.8, 10.2, "marketing");
    this.glassWall(root, -19.2, 1.8, -16.1, 1.8, "marketing");
    this.glassWall(root, -12.9, 1.8, -9.8, 1.8, "marketing");
    this.roomHitBox(root, "marketing", -14.5, 6, 9.4, 8.4);
    this.desk(root, -16.6, 3.6, Math.PI, "chart");
    this.desk(root, -12.4, 3.6, Math.PI, "bars");
    this.screen(root, 4.4, 2.2, -14.5, 2.7, 10.05, "bars", Math.PI);
    // color swatch wall
    const swColors = [0xef476f, 0xffb020, 0x2ec4b6, 0x4cc9f0, 0x9b5de5, 0x80ed99, 0xff8fa3, 0xffde00];
    swColors.forEach((c, i) => {
      box(root, 0.72, 0.72, 0.06, -17.9 + (i % 4) * 0.86, 2.5 - Math.floor(i / 4) * 0.88, 1.95,
        mat(c, { emissive: c, emissiveIntensity: 0.45, roughness: 0.6 }), { shadow: false });
    });
    // ring light + camera tripod (studio)
    cyl(root, 0.045, 0.045, 1.9, -11.6, 0.95, 7.6, mat(0x14181f, { metalness: 0.8 }), 10);
    const ringLight = new THREE.Mesh(
      new THREE.TorusGeometry(0.58, 0.07, 10, 36),
      mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 2.2 }),
    );
    ringLight.position.set(-11.6, 2.35, 7.6);
    ringLight.rotation.y = 0.7;
    root.add(ringLight);
    this.glow(root, -11.6, 2.35, 7.6, 3.4, 0xffffff, 0.45);
    box(root, 0.55, 0.4, 0.8, -11.6, 1.85, 7.6, mat(0x0c0f14, { metalness: 0.6, roughness: 0.35 }));
    this.sofa(root, -16.4, 8.6, 0.5, 0x4a2438);
    this.pendant(root, -14.5, 5.6, 5.6, 0xffd9e8);
    const mktSign = roomSign("MARKETING STUDIO");
    mktSign.position.set(-14.5, 4.35, 1.8);
    mktSign.userData.room = "marketing";
    root.add(mktSign);
    this.clickTargets.push(mktSign);

    // ---- Tasks & Reminders pod (front-right, hologram board) ----
    this.podFloor(root, 15, 6, 8.4, 8.4, 0xd8c88f);
    this.glassWall(root, 10.8, 1.8, 10.8, 10.2, "tasks");
    this.glassWall(root, 19.2, 1.8, 19.2, 10.2, "tasks");
    this.glassWall(root, 10.8, 1.8, 13.4, 1.8, "tasks");
    this.glassWall(root, 16.6, 1.8, 19.2, 1.8, "tasks");
    this.roomHitBox(root, "tasks", 15, 6, 8.4, 8.4);
    const holo = new THREE.Group();
    holo.position.set(15, 2.5, 9.4);
    const boardFace = new THREE.Mesh(
      new THREE.PlaneGeometry(5.8, 3.6),
      new THREE.MeshBasicMaterial({
        map: this.boardTexture, transparent: true, opacity: 0.96,
        side: THREE.DoubleSide, depthWrite: false,
      }),
    );
    boardFace.rotation.y = Math.PI;
    boardFace.userData.room = "tasks";
    holo.add(boardFace);
    this.clickTargets.push(boardFace);
    const edgeMat = mat(0x40c4ff, { emissive: 0x40c4ff, emissiveIntensity: 1.8 });
    box(holo, 6.0, 0.07, 0.07, 0, 1.84, 0, edgeMat, { shadow: false });
    box(holo, 6.0, 0.07, 0.07, 0, -1.84, 0, edgeMat, { shadow: false });
    box(holo, 0.07, 3.7, 0.07, -2.96, 0, 0, edgeMat, { shadow: false });
    box(holo, 0.07, 3.7, 0.07, 2.96, 0, 0, edgeMat, { shadow: false });
    this.glow(holo, 0, 0, -0.4, 8, 0x40c4ff, 0.3);
    root.add(holo);
    this.hologram = holo;
    cyl(root, 0.5, 0.85, 0.5, 15, 0.25, 9.4, mat(0x14181f, { metalness: 0.85, roughness: 0.3 }), 24);
    this.lightCone(root, 15, 4.6, 9.4, 3.9, 2.4, 0x9fdcff);
    // sticky-note table
    box(root, 3.8, 0.14, 1.8, 15, 1.02, 5.6, mat(0x161b23, { metalness: 0.7, roughness: 0.3 }));
    box(root, 0.18, 0.95, 1.5, 13.4, 0.48, 5.6, mat(0x0e1218, { metalness: 0.7 }));
    box(root, 0.18, 0.95, 1.5, 16.6, 0.48, 5.6, mat(0x0e1218, { metalness: 0.7 }));
    const sticky = [YELLOW, 0xff8fa3, 0x80ed99, 0x4cc9f0, 0xffb020];
    sticky.forEach((c, i) => {
      box(root, 0.52, 0.03, 0.52, 13.7 + i * 0.66, 1.12, 5.35 + (i % 2) * 0.52,
        mat(c, { emissive: c, emissiveIntensity: 0.5, roughness: 1 }), { shadow: false, rotY: i * 0.3 });
    });
    this.chair(root, 13.8, 7.3, Math.PI, 0x2e2a1a);
    this.chair(root, 16.2, 7.3, Math.PI, 0x2e2a1a);
    this.pendant(root, 15, 4.6, 5.6, 0xffe9b8);
    const tasksSign = roomSign("TASKS & REMINDERS");
    tasksSign.position.set(15, 4.35, 1.8);
    tasksSign.userData.room = "tasks";
    root.add(tasksSign);
    this.clickTargets.push(tasksSign);

    // ---- Lounge pod (front-center-left, open) ----
    this.podFloor(root, -3.5, 8.2, 10.4, 5.6, 0x9fc8b8);
    this.glassWall(root, -8.7, 5.4, -8.7, 11, "lounge");
    this.glassWall(root, -8.7, 5.4, -5.6, 5.4, "lounge");
    this.glassWall(root, -1.4, 5.4, 1.7, 5.4, "lounge");
    this.roomHitBox(root, "lounge", -3.5, 8.2, 10.4, 5.6);
    this.sofa(root, -6.2, 9.9, Math.PI, 0x1e3a34);
    this.sofa(root, -6.2, 6.9, 0, 0x3a341e);
    box(root, 2.1, 0.12, 1.05, -6.2, 0.56, 8.4, mat(0x14181f, { metalness: 0.7, roughness: 0.3 }));
    box(root, 0.5, 0.06, 0.5, -6.6, 0.66, 8.3, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.4 }), { shadow: false });
    // table tennis, cave style
    const tt = new THREE.Group();
    tt.position.set(-0.6, 0, 8.8);
    tt.rotation.y = 0.3;
    box(tt, 2.9, 0.1, 1.6, 0, 0.94, 0, mat(0x0e2a44, { roughness: 0.35, metalness: 0.4 }));
    box(tt, 2.9, 0.04, 0.08, 0, 1.0, 0, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.8 }), { shadow: false });
    box(tt, 0.04, 0.36, 1.6, 0, 1.14, 0, mat(0xffffff, { transparent: true, opacity: 0.5 }));
    for (const [lx, lz] of [[-1.3, -0.65], [1.3, -0.65], [-1.3, 0.65], [1.3, 0.65]] as const) {
      box(tt, 0.1, 0.9, 0.1, lx, 0.45, lz, mat(0x2a3038, { metalness: 0.8 }));
    }
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10),
      mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.6 }));
    ball.position.set(0.7, 1.08, 0.3);
    tt.add(ball);
    root.add(tt);
    // floor lamp
    cyl(root, 0.04, 0.04, 2.5, -8, 1.25, 10.4, mat(0x14181f, { metalness: 0.8 }), 10);
    const lampBall = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12),
      mat(0xffe9b8, { emissive: 0xffe9b8, emissiveIntensity: 2.2 }));
    lampBall.position.set(-8, 2.65, 10.4);
    root.add(lampBall);
    this.glow(root, -8, 2.65, 10.4, 3.6, 0xffe9b8, 0.5);
    const loungeSign = roomSign("LOUNGE");
    loungeSign.position.set(-3.5, 4.35, 5.4);
    loungeSign.userData.room = "lounge";
    root.add(loungeSign);
    this.clickTargets.push(loungeSign);
  }

  private buildOpenFloor(root: THREE.Group) {
    const screenByZone: Record<Zone, ScreenKind> = {
      marketing: "chart", development: "code", lead: "main", open: "map",
    };
    (Object.keys(DESKS) as Zone[]).forEach((zone) => {
      for (const d of DESKS[zone]) this.desk(root, d.x, d.z, d.rotY, screenByZone[zone]);
    });
    // zone signs over the open floor
    const mktSign = roomSign("MARKETING TEAM");
    mktSign.scale.set(3.8, 0.62, 1);
    mktSign.position.set(-5.35, 3.4, -1.3);
    root.add(mktSign);
    const devSign = roomSign("DEV TEAM");
    devSign.scale.set(3.8, 0.62, 1);
    devSign.position.set(5.35, 3.4, -1.3);
    root.add(devSign);
    // pendants over the desks
    this.pendant(root, -5.35, 2, 6.4);
    this.pendant(root, 5.35, 2, 6.4, 0x9fdcff);
    this.pendant(root, 0, 1.6, 6.8);
    // glowing floor guide strips toward the meeting pod
    const strip = mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.0 });
    box(root, 6.5, 0.04, 0.16, -9.5, 0.16, -2.2, strip, { shadow: false, rotY: 0.5 });
    box(root, 6.5, 0.04, 0.16, 9.5, 0.16, -2.2, strip, { shadow: false, rotY: -0.5 });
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

  setTaskCount(open: number, total: number) {
    this.drawBoard(open, total);
  }

  // ---------- characters ----------
  private makeCharacter(agent: Agent): Character {
    const color = PALETTE[hashCode(agent.id) % PALETTE.length];
    const g = new THREE.Group();
    const body = new THREE.Group();
    g.add(body);

    const skin = mat([0xf2c49b, 0xd9a066, 0x8d5a3b, 0xffdbb4][hashCode(agent.id + "s") % 4], { roughness: 0.65 });
    const legGeo = new THREE.CapsuleGeometry(0.13, 0.42, 4, 10);
    legGeo.translate(0, -0.32, 0);
    const legMat = mat(0x14181f, { roughness: 0.7, metalness: 0.2 });
    const legL = new THREE.Mesh(legGeo, legMat);
    legL.position.set(-0.17, 0.78, 0);
    const legR = new THREE.Mesh(legGeo, legMat);
    legR.position.set(0.17, 0.78, 0);
    legL.castShadow = legR.castShadow = true;
    body.add(legL, legR);
    box(body, 0.24, 0.12, 0.4, -0.17, 0.06, 0.07, mat(0x0c0f14, { roughness: 0.4, metalness: 0.4 }));
    box(body, 0.24, 0.12, 0.4, 0.17, 0.06, 0.07, mat(0x0c0f14, { roughness: 0.4, metalness: 0.4 }));
    // torso: dark suit with agent-color chest + glowing emblem dot
    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.42, 0.5, 6, 16),
      mat(0x1c212a, { roughness: 0.55, metalness: 0.35 }),
    );
    torso.position.y = 1.22;
    torso.scale.set(1, 1, 0.82);
    torso.castShadow = true;
    body.add(torso);
    const chest = new THREE.Mesh(
      new THREE.SphereGeometry(0.3, 18, 12),
      mat(color, { roughness: 0.5, emissive: color, emissiveIntensity: 0.28 }),
    );
    chest.scale.set(1.05, 1.25, 0.55);
    chest.position.set(0, 1.32, 0.2);
    body.add(chest);
    // cape
    const cape = new THREE.Mesh(
      new THREE.ConeGeometry(0.62, 1.5, 18, 1, true),
      mat(0x0a0c10, { roughness: 0.85, side: THREE.DoubleSide }),
    );
    cape.position.set(0, 1.0, -0.3);
    cape.rotation.x = 0.22;
    cape.scale.z = 0.55;
    cape.castShadow = true;
    body.add(cape);
    // utility belt
    const belt = new THREE.Mesh(
      new THREE.TorusGeometry(0.4, 0.07, 8, 24),
      mat(YELLOW, { roughness: 0.45, metalness: 0.5, emissive: YELLOW, emissiveIntensity: 0.25 }),
    );
    belt.rotation.x = Math.PI / 2;
    belt.position.y = 0.92;
    belt.scale.set(1, 0.85, 1);
    body.add(belt);
    // arms
    const armGeo = new THREE.CapsuleGeometry(0.11, 0.4, 4, 10);
    armGeo.translate(0, -0.3, 0);
    const armL = new THREE.Mesh(armGeo, mat(0x1c212a, { roughness: 0.55, metalness: 0.3 }));
    armL.position.set(-0.5, 1.5, 0);
    const armR = new THREE.Mesh(armGeo, mat(0x1c212a, { roughness: 0.55, metalness: 0.3 }));
    armR.position.set(0.5, 1.5, 0);
    armL.castShadow = armR.castShadow = true;
    body.add(armL, armR);
    // head with cowl + bat ears
    const head = new THREE.Group();
    head.position.y = 1.98;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.4, 24, 18), skin);
    skull.castShadow = true;
    head.add(skull);
    const cowl = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.58),
      mat(0x11141a, { roughness: 0.5, metalness: 0.3 }),
    );
    cowl.position.y = 0.04;
    head.add(cowl);
    for (const sx of [-0.24, 0.24]) {
      const ear = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.42, 8), mat(0x11141a, { roughness: 0.5 }));
      ear.position.set(sx, 0.52, 0);
      ear.rotation.z = sx < 0 ? 0.14 : -0.14;
      head.add(ear);
    }
    for (const sx of [-0.14, 0.14]) {
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.05, 10, 8),
        mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 1.6, roughness: 0.3 }),
      );
      eye.position.set(sx, 0.04, 0.37);
      head.add(eye);
    }
    const smile = new THREE.Mesh(
      new THREE.TorusGeometry(0.11, 0.022, 8, 16, Math.PI),
      mat(0x8a4b3a),
    );
    smile.position.set(0, -0.12, 0.36);
    smile.rotation.z = Math.PI;
    head.add(smile);
    const zone = zoneOf(agent);
    if (zone === "development") {
      const band = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.05, 8, 24, Math.PI), mat(0x0c0f14));
      band.position.y = 0.08;
      head.add(band);
      box(head, 0.14, 0.3, 0.3, -0.44, 0, 0, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.4 }));
      box(head, 0.14, 0.3, 0.3, 0.44, 0, 0, mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 0.4 }));
    } else if (zone === "marketing") {
      const capBand = cyl(head, 0.43, 0.45, 0.15, 0, 0.34, 0, mat(0xef476f, { roughness: 0.7 }));
      capBand.scale.z = 0.95;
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
    label.position.y = 3.15;
    g.add(label);

    const bubble = labelSprite([{ text: "💬", bold: true }]);
    bubble.scale.set(0.85, 0.42, 1);
    bubble.position.set(0.8, 2.85, 0);
    bubble.visible = false;
    g.add(bubble);

    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.74, 0.06, 10, 40),
      mat(YELLOW, { emissive: YELLOW, emissiveIntensity: 1.4 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.18;
    ring.visible = false;
    g.add(ring);
    this.glow(g, 0, 0.5, 0, 2.2, color, 0.18);

    g.traverse((o) => { o.userData.agentId = agent.id; });
    this.clickTargets.push(g);
    this.scene.add(g);

    return {
      agent, group: g, body, head, armL, armR, legL, legR, label, bubble,
      home: new THREE.Vector3(), homeRotY: 0,
      seat: new THREE.Vector3(), seatRotY: 0,
      target: new THREE.Vector3(), targetRotY: 0,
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
        ch.label.position.y = 3.15;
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
        ch.target.copy(home);
        ch.targetRotY = homeRotY;
      } else {
        ch.target.copy(seat);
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

  setMeeting(on: boolean) {
    this.meeting = on;
    for (const ch of this.characters.values()) {
      if (on) {
        ch.target.copy(ch.seat);
        ch.targetRotY = ch.seatRotY;
      } else {
        ch.target.copy(ch.home);
        ch.targetRotY = ch.homeRotY;
      }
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

  private onPointerDown = () => { this.pointerDownAt = performance.now(); };

  private onPointerUp = (e: PointerEvent) => {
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
      this.hologram.position.y = 2.5 + Math.sin(t * 1.4) * 0.09;
      this.hologram.rotation.y = Math.sin(t * 0.5) * 0.05;
    }
    if (this.dust) {
      this.dust.rotation.y = t * 0.008;
      this.dust.position.y = Math.sin(t * 0.3) * 0.25;
    }
    this.blinkMats.forEach((m, i) => {
      m.emissiveIntensity = (Math.sin(t * 3.2 + i * 1.7) > 0.1 ? 1.9 : 0.25);
    });

    for (const ch of this.characters.values()) {
      const pos = ch.group.position;
      const dx = ch.target.x - pos.x;
      const dz = ch.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const walking = dist > 0.09;
      if (walking) {
        const speed = 3.6;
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
        ch.body.position.y = Math.abs(Math.sin(t * 11 + ch.phase)) * 0.09;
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
        ch.body.position.y += (-0.34 - ch.body.position.y) * Math.min(1, dt * 6);
        ch.body.rotation.x = Math.sin(t * 1.6 + ch.phase) * 0.03;
      }
      ch.head.rotation.y = Math.sin(t * 0.7 + ch.phase) * (walking ? 0.08 : 0.22);
      ch.head.position.y = 1.98 + Math.sin(t * 2 + ch.phase) * 0.02;
      if (ch.bubble.visible && now > this.bubbleUntil) ch.bubble.visible = false;
      if (ch.bubble.visible) {
        const s = 0.85 + Math.sin(t * 6 + ch.phase) * 0.07;
        ch.bubble.scale.set(s, s * 0.5, 1);
      }
      if (ch.highlightRing.visible) {
        const s = 1 + Math.sin(t * 4) * 0.08;
        ch.highlightRing.scale.set(s, s, 1);
      }
    }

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
