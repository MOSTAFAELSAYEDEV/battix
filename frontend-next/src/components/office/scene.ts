import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { Agent } from "@/lib/types";

// BATTIX 3D Office — isometric open-plan office (Mustafa's reference):
// one big open workspace where every agent sits at their own desk,
// glass rooms around it (Meeting, Marketing, Development, Tasks &
// Reminders, Lounge). Agents get up and walk into the Meeting Room
// when a discussion starts, then return to their desks.

export type OfficeRoom = "meeting" | "tasks" | "marketing" | "development" | "lounge";

export interface OfficeCallbacks {
  onAgentClick: (agentId: string) => void;
  onRoomClick: (room: OfficeRoom) => void;
}

const PALETTE = [0xffb020, 0x2ec4b6, 0xef476f, 0x4cc9f0, 0x9b5de5, 0x80ed99, 0xff8fa3, 0xf4a261];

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
  seated: boolean;
  phase: number;
  highlightRing: THREE.Mesh;
}

const mat = (color: number, opts: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
  new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.02, ...opts });

function box(
  parent: THREE.Object3D, w: number, h: number, d: number,
  x: number, y: number, z: number, material: THREE.Material,
  opts: { shadow?: boolean; rotY?: number; name?: string } = {},
): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  if (opts.rotY) m.rotation.y = opts.rotY;
  m.castShadow = opts.shadow !== false;
  m.receiveShadow = true;
  if (opts.name) m.name = opts.name;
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
  ctx.fillStyle = "rgba(12,14,18,0.82)";
  ctx.beginPath();
  ctx.roundRect(6, 6, w - 12, h - 12, 18);
  ctx.fill();
  ctx.strokeStyle = "rgba(255,222,0,0.35)";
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
    ctx.strokeStyle = "#0c0e12";
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }),
  );
  sprite.scale.set(2.5, 2.5 * (h / w), 1);
  sprite.renderOrder = 10;
  return sprite;
}

function roomSign(text: string, color = "#1c2027"): THREE.Sprite {
  const canvas = document.createElement("canvas");
  canvas.width = 512; canvas.height = 96;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "rgba(255,251,240,0.92)";
  ctx.beginPath(); ctx.roundRect(4, 4, 504, 88, 16); ctx.fill();
  ctx.fillStyle = color;
  ctx.font = "700 40px Inter, system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText(text, 256, 62, 480);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  s.scale.set(4.2, 0.79, 1);
  s.renderOrder = 9;
  return s;
}

// Desk home positions on the open floor, grouped by zone.
const DESKS: Record<Zone, { x: number; z: number; rotY: number }[]> = {
  lead: [
    { x: -1.5, z: -1.5, rotY: Math.PI }, { x: 1.5, z: -1.5, rotY: Math.PI },
  ],
  marketing: [
    { x: -10.5, z: 1.5, rotY: Math.PI / 2 }, { x: -10.5, z: 4.5, rotY: Math.PI / 2 },
    { x: -7.5, z: 1.5, rotY: -Math.PI / 2 }, { x: -7.5, z: 4.5, rotY: -Math.PI / 2 },
    { x: -10.5, z: 7.5, rotY: Math.PI / 2 }, { x: -7.5, z: 7.5, rotY: -Math.PI / 2 },
  ],
  development: [
    { x: 7.5, z: 1.5, rotY: Math.PI / 2 }, { x: 7.5, z: 4.5, rotY: Math.PI / 2 },
    { x: 10.5, z: 1.5, rotY: -Math.PI / 2 }, { x: 10.5, z: 4.5, rotY: -Math.PI / 2 },
    { x: 7.5, z: 7.5, rotY: Math.PI / 2 }, { x: 10.5, z: 7.5, rotY: -Math.PI / 2 },
  ],
  open: [
    { x: -3, z: 3, rotY: 0 }, { x: 0, z: 3, rotY: 0 }, { x: 3, z: 3, rotY: 0 },
    { x: -3, z: 6.5, rotY: Math.PI }, { x: 0, z: 6.5, rotY: Math.PI }, { x: 3, z: 6.5, rotY: Math.PI },
    { x: -3, z: -4.5, rotY: 0 }, { x: 3, z: -4.5, rotY: 0 },
  ],
};

// Meeting seats around the table (meeting room top-left).
const MEETING_TABLE = new THREE.Vector3(-11.5, 0, -7.5);
const MEETING_SEATS: { x: number; z: number; rotY: number }[] = [
  { x: -14, z: -9.3, rotY: 0 }, { x: -11.5, z: -9.3, rotY: 0 }, { x: -9, z: -9.3, rotY: 0 },
  { x: -14, z: -5.7, rotY: Math.PI }, { x: -11.5, z: -5.7, rotY: Math.PI }, { x: -9, z: -5.7, rotY: Math.PI },
  { x: -15.3, z: -7.5, rotY: Math.PI / 2 }, { x: -7.7, z: -7.5, rotY: -Math.PI / 2 },
];

export class OfficeScene {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.OrthographicCamera;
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

  constructor(private canvas: HTMLCanvasElement, private cb: OfficeCallbacks) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;

    this.scene.background = new THREE.Color(0xbfd9e8);
    this.scene.fog = new THREE.Fog(0xbfd9e8, 70, 140);

    const aspect = 16 / 10;
    const frustum = 30;
    this.camera = new THREE.OrthographicCamera(
      (-frustum * aspect) / 2, (frustum * aspect) / 2, frustum / 2, -frustum / 2, 0.1, 200,
    );
    this.camera.position.set(26, 30, 26);
    this.camera.lookAt(0, 0, 0);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI / 2.25;
    this.controls.minPolarAngle = Math.PI / 6;
    this.controls.minZoom = 0.55;
    this.controls.maxZoom = 2.6;
    this.controls.target.set(0, 0, 0);

    this.boardCanvas = document.createElement("canvas");
    this.boardCanvas.width = 512;
    this.boardCanvas.height = 320;
    this.boardTexture = new THREE.CanvasTexture(this.boardCanvas);
    this.boardTexture.colorSpace = THREE.SRGBColorSpace;
    this.drawBoard(0, 0);

    this.buildLights();
    this.buildOffice();

    this.resizeObs = new ResizeObserver(() => this.resize());
    if (canvas.parentElement) this.resizeObs.observe(canvas.parentElement);
    this.resize();

    canvas.addEventListener("pointerdown", this.onPointerDown);
    canvas.addEventListener("pointerup", this.onPointerUp);
    this.tick();
  }

  // ---------- construction ----------

  private buildLights() {
    const hemi = new THREE.HemisphereLight(0xfff4e0, 0x8a97a5, 1.15);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffe3b3, 2.4);
    sun.position.set(24, 34, 14);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.left = -30; sun.shadow.camera.right = 30;
    sun.shadow.camera.top = 30; sun.shadow.camera.bottom = -30;
    sun.shadow.camera.far = 90;
    sun.shadow.bias = -0.0004;
    this.scene.add(sun);
    const fill = new THREE.DirectionalLight(0xd6e8ff, 0.5);
    fill.position.set(-20, 18, -16);
    this.scene.add(fill);
  }

  private glassWall(
    parent: THREE.Object3D, x1: number, z1: number, x2: number, z2: number, room?: OfficeRoom,
  ) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const angle = Math.atan2(z2 - z1, x2 - x1);
    const g = new THREE.Group();
    g.position.set((x1 + x2) / 2, 0, (z1 + z2) / 2);
    g.rotation.y = -angle;
    const glass = new THREE.Mesh(
      new THREE.BoxGeometry(len, 2.5, 0.08),
      new THREE.MeshPhysicalMaterial({
        color: 0xbfe3f2, transparent: true, opacity: 0.28, roughness: 0.08,
        metalness: 0, side: THREE.DoubleSide,
      }),
    );
    glass.position.y = 1.45;
    if (room) glass.userData.room = room;
    g.add(glass);
    this.clickTargets.push(glass);
    const frame = mat(0x2b2f36, { roughness: 0.5, metalness: 0.4 });
    box(g, len, 0.14, 0.16, 0, 2.76, 0, frame);
    box(g, len, 0.2, 0.16, 0, 0.1, 0, frame);
    const posts = Math.max(2, Math.round(len / 2.4));
    for (let i = 0; i <= posts; i++) {
      box(g, 0.12, 2.7, 0.14, -len / 2 + (len / posts) * i, 1.4, 0, frame);
    }
    parent.add(g);
  }

  private solidWall(
    parent: THREE.Object3D, x1: number, z1: number, x2: number, z2: number,
    color = 0xf3ead9, h = 2.9,
  ) {
    const len = Math.hypot(x2 - x1, z2 - z1);
    const angle = Math.atan2(z2 - z1, x2 - x1);
    const m = box(parent, len, h, 0.28, (x1 + x2) / 2, h / 2, (z1 + z2) / 2, mat(color));
    m.rotation.y = -angle;
    return m;
  }

  private plant(parent: THREE.Object3D, x: number, z: number, s = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.scale.setScalar(s);
    cyl(g, 0.32, 0.26, 0.55, 0, 0.28, 0, mat(0xc96f4a));
    cyl(g, 0.05, 0.07, 0.8, 0, 0.9, 0, mat(0x6b4a2f));
    const greens = [0x3e8914, 0x55a630, 0x2d6a4f];
    for (let i = 0; i < 5; i++) {
      const leaf = new THREE.Mesh(
        new THREE.SphereGeometry(0.42 - i * 0.04, 10, 8),
        mat(greens[i % 3], { roughness: 1 }),
      );
      leaf.position.set(
        Math.sin(i * 2.4) * 0.34, 1.35 + i * 0.22, Math.cos(i * 2.4) * 0.34,
      );
      leaf.scale.y = 0.75;
      leaf.castShadow = true;
      g.add(leaf);
    }
    parent.add(g);
  }

  private palm(parent: THREE.Object3D, x: number, z: number, s = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.scale.setScalar(s);
    const trunk = cyl(g, 0.14, 0.22, 4.6, 0, 2.3, 0, mat(0x9a7b5a));
    trunk.rotation.z = 0.06;
    for (let i = 0; i < 8; i++) {
      const frond = new THREE.Mesh(
        new THREE.ConeGeometry(0.34, 3.2, 6),
        mat(i % 2 ? 0x40916c : 0x52b788, { roughness: 1 }),
      );
      const a = (i / 8) * Math.PI * 2;
      frond.position.set(Math.cos(a) * 1.35, 5.1, Math.sin(a) * 1.35);
      frond.rotation.z = Math.cos(a) * 1.15;
      frond.rotation.x = -Math.sin(a) * 1.15;
      frond.castShadow = true;
      g.add(frond);
    }
    parent.add(g);
  }

  private desk(parent: THREE.Object3D, x: number, z: number, rotY: number, screenColor = 0x22304a) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const top = mat(0xf7f3ea, { roughness: 0.55 });
    const leg = mat(0x3a3f47, { metalness: 0.35, roughness: 0.45 });
    box(g, 2.3, 0.1, 1.05, 0, 0.95, 0, top);
    box(g, 0.09, 0.9, 0.09, -1.05, 0.45, -0.42, leg);
    box(g, 0.09, 0.9, 0.09, 1.05, 0.45, -0.42, leg);
    box(g, 0.09, 0.9, 0.09, -1.05, 0.45, 0.42, leg);
    box(g, 0.09, 0.9, 0.09, 1.05, 0.45, 0.42, leg);
    // monitor with glowing screen
    box(g, 0.12, 0.5, 0.12, 0, 1.25, -0.32, leg);
    box(g, 1.25, 0.78, 0.06, 0, 1.62, -0.34, mat(0x14171c, { roughness: 0.4 }));
    const screen = box(
      g, 1.13, 0.66, 0.02, 0, 1.62, -0.3,
      mat(screenColor, { emissive: screenColor, emissiveIntensity: 0.85, roughness: 0.3 }),
      { shadow: false },
    );
    screen.castShadow = false;
    box(g, 0.95, 0.045, 0.34, 0, 1.02, 0.12, mat(0xe8e4da)); // keyboard
    box(g, 0.16, 0.05, 0.26, 0.72, 1.02, 0.14, mat(0xe8e4da)); // mouse pad area
    cyl(g, 0.09, 0.075, 0.16, -0.85, 1.08, 0.25, mat(0xffde00)); // mug
    // chair (behind desk, +z side)
    const chairMat = mat(0x39424e, { roughness: 0.7 });
    box(g, 0.72, 0.1, 0.68, 0, 0.62, 1.05, chairMat);
    box(g, 0.72, 0.95, 0.1, 0, 1.18, 1.38, chairMat);
    cyl(g, 0.06, 0.06, 0.55, 0, 0.32, 1.05, leg);
    cyl(g, 0.36, 0.4, 0.06, 0, 0.05, 1.05, leg);
    parent.add(g);
    return g;
  }

  private sofa(parent: THREE.Object3D, x: number, z: number, rotY: number, color: number) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    g.rotation.y = rotY;
    const m = mat(color, { roughness: 0.95 });
    box(g, 2.6, 0.55, 1.05, 0, 0.45, 0, m);
    box(g, 2.6, 0.85, 0.28, 0, 0.95, -0.42, m);
    box(g, 0.32, 0.75, 1.05, -1.32, 0.68, 0, m);
    box(g, 0.32, 0.75, 1.05, 1.32, 0.68, 0, m);
    box(g, 1.1, 0.18, 0.85, -0.6, 0.8, 0.05, mat(0xffffff, { roughness: 1 }));
    box(g, 1.1, 0.18, 0.85, 0.6, 0.8, 0.05, mat(0xfff3d6, { roughness: 1 }));
    parent.add(g);
  }

  private rug(parent: THREE.Object3D, x: number, z: number, w: number, d: number, color: number) {
    const m = box(parent, w, 0.035, d, x, 0.02, z, mat(color, { roughness: 1 }), { shadow: false });
    m.receiveShadow = true;
    return m;
  }

  private buildOffice() {
    const root = new THREE.Group();
    this.scene.add(root);

    // Ground: grass + pavement around the building
    const grass = new THREE.Mesh(new THREE.PlaneGeometry(150, 110), mat(0x7fb069, { roughness: 1 }));
    grass.rotation.x = -Math.PI / 2;
    grass.position.y = -0.32;
    grass.receiveShadow = true;
    root.add(grass);
    box(root, 42, 0.3, 30, 0, -0.16, 0, mat(0xcbb9a0), { shadow: false }); // slab/pavement

    // Office floor (warm wood) 36 x 24
    const floor = box(root, 36, 0.18, 24, 0, -0.02, 0, mat(0xe6d3b3, { roughness: 0.7 }), { shadow: false });
    floor.receiveShadow = true;
    // floor plank stripes
    for (let i = -8; i <= 8; i++) {
      box(root, 36, 0.012, 0.06, 0, 0.075, i * 1.45, mat(0xd8bf9c), { shadow: false });
    }

    // Outer walls (back + sides low, front open for the isometric view)
    this.solidWall(root, -18, -12, 18, -12, 0xf3ead9, 3.1);
    this.solidWall(root, -18, -12, -18, 12, 0xefe3cf, 3.1);
    this.solidWall(root, 18, -12, 18, 12, 0xefe3cf, 3.1);
    // front low parapet
    box(root, 36, 0.55, 0.3, 0, 0.28, 12, mat(0xe9dcc4));

    // ---- Meeting room (top-left, glass) ----
    this.rug(root, -11.5, -7.5, 10.5, 7.5, 0x39536b);
    this.glassWall(root, -6, -12, -6, -3.2, "meeting");
    this.glassWall(root, -18, -3.2, -8.6, -3.2, "meeting");
    this.glassWall(root, -5.2, -3.2, -6, -3.2, "meeting"); // door gap -8.6..-5.2 open-ish
    // meeting table
    const mt = new THREE.Group();
    mt.position.copy(MEETING_TABLE);
    box(mt, 6.4, 0.16, 2.6, 0, 1.0, 0, mat(0x8a5a3b, { roughness: 0.5 }));
    box(mt, 0.24, 0.95, 2.0, -2.7, 0.48, 0, mat(0x5d4030));
    box(mt, 0.24, 0.95, 2.0, 2.7, 0.48, 0, mat(0x5d4030));
    for (let i = -2; i <= 2; i++) {
      cyl(mt, 0.09, 0.075, 0.16, i * 1.25, 1.16, (i % 2 ? 0.75 : -0.75), mat(0xffffff));
      box(mt, 0.55, 0.04, 0.4, i * 1.25, 1.1, (i % 2 ? -0.7 : 0.7), mat(0xf7f3ea));
    }
    root.add(mt);
    for (const s of MEETING_SEATS) {
      const g = new THREE.Group();
      g.position.set(s.x, 0, s.z);
      g.rotation.y = s.rotY;
      const cm = mat(0x2f6f6a, { roughness: 0.75 });
      box(g, 0.78, 0.1, 0.72, 0, 0.62, 0, cm);
      box(g, 0.78, 0.95, 0.1, 0, 1.2, 0.38, cm);
      cyl(g, 0.06, 0.06, 0.55, 0, 0.32, 0, mat(0x3a3f47));
      cyl(g, 0.36, 0.4, 0.06, 0, 0.05, 0, mat(0x3a3f47));
      root.add(g);
    }
    // presentation screen on back wall
    box(root, 4.6, 2.0, 0.1, -11.5, 1.85, -11.75, mat(0x14171c));
    box(root, 4.35, 1.78, 0.04, -11.5, 1.85, -11.68,
      mat(0x1d4e5f, { emissive: 0x2a9d8f, emissiveIntensity: 0.55 }), { shadow: false });
    const meetingSign = roomSign("MEETING ROOM");
    meetingSign.position.set(-11.5, 3.6, -3.2);
    root.add(meetingSign);
    this.plant(root, -17, -4.2, 1.1);
    this.plant(root, -6.8, -11.2, 1);

    // ---- Marketing studio (top-middle, glass) ----
    this.rug(root, 0.5, -7.5, 11, 7.5, 0xf2d8c9);
    this.glassWall(root, 6, -12, 6, -3.2, "marketing");
    this.glassWall(root, -6, -3.2, -1.2, -3.2, "marketing");
    this.glassWall(root, 2.2, -3.2, 6, -3.2, "marketing");
    this.desk(root, -3.4, -8.6, 0, 0x5f2a6e);
    this.desk(root, -0.2, -8.6, 0, 0x6e2a4a);
    this.desk(root, 3.0, -8.6, 0, 0x2a4a6e);
    // color swatch board + ring light (studio vibe)
    const swatch = box(root, 3.4, 1.7, 0.08, 0.5, 1.9, -11.7, mat(0xffffff));
    swatch.castShadow = false;
    const swColors = [0xef476f, 0xffb020, 0x2ec4b6, 0x4cc9f0, 0x9b5de5, 0x80ed99, 0xff8fa3, 0xf4a261];
    swColors.forEach((c, i) => {
      box(root, 0.68, 0.68, 0.03, -0.85 + (i % 4) * 0.82, 2.28 - Math.floor(i / 4) * 0.8, -11.63,
        mat(c, { roughness: 0.6 }), { shadow: false });
    });
    cyl(root, 0.05, 0.05, 1.7, 4.8, 0.85, -6, mat(0x2b2f36));
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.55, 0.07, 10, 32),
      mat(0xffffff, { emissive: 0xffffff, emissiveIntensity: 0.9 }),
    );
    ring.position.set(4.8, 2.1, -6);
    root.add(ring);
    const mktSign = roomSign("MARKETING");
    mktSign.position.set(0.5, 3.6, -3.2);
    root.add(mktSign);
    this.plant(root, 5.2, -11.2, 1);

    // ---- Development lab (top-right, glass, darker) ----
    this.rug(root, 12, -7.5, 11, 7.5, 0x2e3440);
    this.glassWall(root, 6, -3.2, 10.4, -3.2, "development");
    this.glassWall(root, 13.8, -3.2, 18, -3.2, "development");
    this.desk(root, 8.6, -8.6, 0, 0x123524);
    this.desk(root, 11.8, -8.6, 0, 0x12283a);
    this.desk(root, 15.0, -8.6, 0, 0x2a1235);
    // server rack with blinking-ish lights
    box(root, 1.1, 2.5, 0.8, 17.2, 1.25, -6.5, mat(0x1a1e26, { roughness: 0.5 }));
    for (let i = 0; i < 6; i++) {
      box(root, 0.85, 0.3, 0.04, 17.2, 0.45 + i * 0.38, -6.08, mat(0x252b36), { shadow: false });
      box(root, 0.09, 0.09, 0.03, 16.92, 0.45 + i * 0.38, -6.05,
        mat(i % 2 ? 0x3fb96b : 0xffde00, { emissive: i % 2 ? 0x3fb96b : 0xffde00, emissiveIntensity: 1.4 }),
        { shadow: false });
    }
    const devSign = roomSign("DEVELOPMENT");
    devSign.position.set(12, 3.6, -3.2);
    root.add(devSign);

    // ---- Open workspace desks (home seats) ----
    this.rug(root, -9, 4.5, 8.5, 10, 0xe8e0cf);
    this.rug(root, 9, 4.5, 8.5, 10, 0xdfe7ea);
    this.rug(root, 0, 2.2, 10, 11, 0xf3ead9);
    const screenByZone: Record<Zone, number> = {
      marketing: 0x5f2a6e, development: 0x123524, lead: 0x4a3a10, open: 0x22304a,
    };
    (Object.keys(DESKS) as Zone[]).forEach((zone) => {
      for (const d of DESKS[zone]) this.desk(root, d.x, d.z, d.rotY, screenByZone[zone]);
    });
    // zone floor labels
    const mktFloor = roomSign("Marketing team", "#8a3b12");
    mktFloor.scale.set(3.4, 0.64, 1);
    mktFloor.position.set(-9, 0.4, -0.6);
    root.add(mktFloor);
    const devFloor = roomSign("Dev team", "#14424a");
    devFloor.scale.set(3.4, 0.64, 1);
    devFloor.position.set(9, 0.4, -0.6);
    root.add(devFloor);

    // ---- Tasks & Reminders room (bottom-right, glass + big board) ----
    this.rug(root, 13.5, 8.6, 8.2, 6, 0xf6e3b4);
    this.glassWall(root, 9.2, 5.4, 9.2, 12, "tasks");
    this.glassWall(root, 9.2, 5.4, 13.4, 5.4, "tasks");
    this.glassWall(root, 16.2, 5.4, 18, 5.4, "tasks");
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(5.6, 3.0, 0.14),
      [
        mat(0x8a5a3b), mat(0x8a5a3b), mat(0x8a5a3b), mat(0x8a5a3b),
        new THREE.MeshStandardMaterial({ map: this.boardTexture, roughness: 0.6 }),
        mat(0x8a5a3b),
      ],
    );
    board.position.set(13.5, 1.85, 11.55);
    board.rotation.y = Math.PI;
    board.castShadow = true;
    board.userData.room = "tasks";
    root.add(board);
    this.clickTargets.push(board);
    // sticky-note table
    box(root, 3.6, 0.14, 1.7, 13.5, 1.0, 8.4, mat(0xf7f3ea));
    box(root, 0.16, 0.95, 1.4, 12.0, 0.48, 8.4, mat(0x3a3f47));
    box(root, 0.16, 0.95, 1.4, 15.0, 0.48, 8.4, mat(0x3a3f47));
    const sticky = [0xffde00, 0xff8fa3, 0x80ed99, 0x4cc9f0, 0xffb020];
    sticky.forEach((c, i) => {
      box(root, 0.5, 0.03, 0.5, 12.3 + i * 0.62, 1.1, 8.15 + (i % 2) * 0.5,
        mat(c, { roughness: 1 }), { shadow: false, rotY: i * 0.3 });
    });
    const tasksSign = roomSign("TASKS & REMINDERS");
    tasksSign.position.set(13.5, 3.6, 5.4);
    root.add(tasksSign);

    // ---- Lounge (bottom-left) ----
    this.rug(root, -13, 8.4, 9, 6.4, 0xd8e2dc);
    this.glassWall(root, -8.6, 5.4, -8.6, 12, "lounge");
    this.glassWall(root, -18, 5.4, -14.6, 5.4, "lounge");
    this.glassWall(root, -11.4, 5.4, -8.6, 5.4, "lounge");
    this.sofa(root, -14.5, 10.6, Math.PI, 0x5f8d7a);
    this.sofa(root, -14.5, 7.2, 0, 0xe9c46a);
    box(root, 2.0, 0.12, 1.0, -14.5, 0.55, 8.9, mat(0x8a5a3b));
    box(root, 0.14, 0.5, 0.8, -15.3, 0.26, 8.9, mat(0x5d4030));
    box(root, 0.14, 0.5, 0.8, -13.7, 0.26, 8.9, mat(0x5d4030));
    // table tennis
    const tt = new THREE.Group();
    tt.position.set(-10.6, 0, 9.6);
    tt.rotation.y = 0.35;
    box(tt, 2.9, 0.1, 1.6, 0, 0.92, 0, mat(0x1d6fb8, { roughness: 0.45 }));
    box(tt, 0.04, 0.34, 1.6, 0, 1.12, 0, mat(0xffffff, { transparent: true, opacity: 0.65 }));
    box(tt, 0.1, 0.88, 0.1, -1.3, 0.44, -0.65, mat(0x3a3f47));
    box(tt, 0.1, 0.88, 0.1, 1.3, 0.44, -0.65, mat(0x3a3f47));
    box(tt, 0.1, 0.88, 0.1, -1.3, 0.44, 0.65, mat(0x3a3f47));
    box(tt, 0.1, 0.88, 0.1, 1.3, 0.44, 0.65, mat(0x3a3f47));
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.09, 12, 10), mat(0xffffff));
    ball.position.set(0.7, 1.06, 0.3);
    tt.add(ball);
    root.add(tt);
    const loungeSign = roomSign("LOUNGE");
    loungeSign.position.set(-13, 3.6, 5.4);
    root.add(loungeSign);
    this.plant(root, -17.2, 6.2, 1.2);
    this.plant(root, -9.4, 11.2, 1);

    // center lounge cluster + plants on open floor
    this.plant(root, -5.6, -1.8, 1.15);
    this.plant(root, 5.6, -1.8, 1.15);
    this.plant(root, -5.6, 9.8, 1);
    this.plant(root, 5.6, 9.8, 1);
    this.plant(root, 0, 10.6, 1.25);

    // outside palms + planters
    this.palm(root, -22, -8, 1.1);
    this.palm(root, 22, -6, 1.25);
    this.palm(root, -21, 8, 0.95);
    this.palm(root, 21.5, 9, 1.05);
    this.palm(root, -8, 16.5, 1.15);
    this.palm(root, 9, 16.5, 1);
    this.palm(root, 0, -16.5, 1.2);
  }

  private drawBoard(open: number, total: number) {
    const ctx = this.boardCanvas.getContext("2d")!;
    ctx.fillStyle = "#fffdf4";
    ctx.fillRect(0, 0, 512, 320);
    ctx.fillStyle = "#1c2027";
    ctx.font = "800 44px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("TASKS & REMINDERS", 256, 64);
    ctx.fillStyle = "#b58900";
    ctx.font = "800 110px Inter, system-ui, sans-serif";
    ctx.fillText(String(open), 256, 200);
    ctx.fillStyle = "#5b6470";
    ctx.font = "600 34px Inter, system-ui, sans-serif";
    ctx.fillText(`open tickets · ${total} total`, 256, 262);
    const cols = ["#ffde00", "#ff8fa3", "#80ed99", "#4cc9f0", "#ffb020"];
    cols.forEach((c, i) => {
      ctx.fillStyle = c;
      ctx.fillRect(56 + i * 84, 282, 64, 26);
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
    // legs (pivot at hip for walking swing)
    const legGeo = new THREE.CapsuleGeometry(0.13, 0.42, 4, 10);
    legGeo.translate(0, -0.32, 0);
    const legMat = mat(0x2e3440, { roughness: 0.8 });
    const legL = new THREE.Mesh(legGeo, legMat);
    legL.position.set(-0.17, 0.78, 0);
    const legR = new THREE.Mesh(legGeo, legMat);
    legR.position.set(0.17, 0.78, 0);
    legL.castShadow = legR.castShadow = true;
    body.add(legL, legR);
    // shoes
    box(body, 0.24, 0.12, 0.4, -0.17, 0.06, 0.07, mat(0xffffff));
    box(body, 0.24, 0.12, 0.4, 0.17, 0.06, 0.07, mat(0xffffff));
    // torso (hoodie in agent color)
    const torso = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.42, 0.5, 6, 16),
      mat(color, { roughness: 0.75 }),
    );
    torso.position.y = 1.22;
    torso.scale.set(1, 1, 0.82);
    torso.castShadow = true;
    body.add(torso);
    // arms (pivot at shoulder)
    const armGeo = new THREE.CapsuleGeometry(0.11, 0.4, 4, 10);
    armGeo.translate(0, -0.3, 0);
    const armL = new THREE.Mesh(armGeo, mat(color, { roughness: 0.75 }));
    armL.position.set(-0.5, 1.5, 0);
    const armR = new THREE.Mesh(armGeo, mat(color, { roughness: 0.75 }));
    armR.position.set(0.5, 1.5, 0);
    armL.castShadow = armR.castShadow = true;
    body.add(armL, armR);
    // head
    const head = new THREE.Group();
    head.position.y = 1.98;
    const skull = new THREE.Mesh(new THREE.SphereGeometry(0.4, 24, 18), skin);
    skull.castShadow = true;
    head.add(skull);
    // hair cap
    const hair = new THREE.Mesh(
      new THREE.SphereGeometry(0.415, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.52),
      mat([0x2b2118, 0x4a3220, 0x141414, 0x7a5a34][hashCode(agent.id + "h") % 4], { roughness: 0.95 }),
    );
    hair.position.y = 0.045;
    head.add(hair);
    // eyes + smile
    for (const sx of [-0.14, 0.14]) {
      const eye = new THREE.Mesh(
        new THREE.SphereGeometry(0.045, 10, 8),
        mat(0x14171c, { roughness: 0.3 }),
      );
      eye.position.set(sx, 0.02, 0.37);
      head.add(eye);
    }
    const smile = new THREE.Mesh(
      new THREE.TorusGeometry(0.11, 0.022, 8, 16, Math.PI),
      mat(0x8a4b3a),
    );
    smile.position.set(0, -0.1, 0.36);
    smile.rotation.z = Math.PI;
    head.add(smile);
    // headphones for devs, cap for marketing — personality by zone
    const zone = zoneOf(agent);
    if (zone === "development") {
      const band = new THREE.Mesh(
        new THREE.TorusGeometry(0.43, 0.05, 8, 24, Math.PI),
        mat(0x1c2027),
      );
      band.position.y = 0.05;
      head.add(band);
      box(head, 0.14, 0.3, 0.3, -0.42, 0, 0, mat(0xffde00));
      box(head, 0.14, 0.3, 0.3, 0.42, 0, 0, mat(0xffde00));
    } else if (zone === "marketing") {
      cyl(head, 0.42, 0.44, 0.16, 0, 0.3, 0, mat(0xef476f));
      box(head, 0.5, 0.05, 0.42, 0, 0.24, 0.5, mat(0xef476f));
    }
    body.add(head);

    // name + title label
    const title = agent.title || agent.role || "";
    const label = labelSprite(
      [
        { text: agent.name, bold: true },
        ...(title ? [{ text: title, color: "#ffde00" }] : []),
      ],
      isOnline(agent) ? "#3fb96b" : "#6b7280",
    );
    label.position.y = 3.05;
    g.add(label);

    // speech bubble (hidden unless talking)
    const bubble = labelSprite([{ text: "💬", bold: true }]);
    bubble.scale.set(0.85, 0.42, 1);
    bubble.position.set(0.75, 2.75, 0);
    bubble.visible = false;
    g.add(bubble);

    // highlight ring (mentioned / selected)
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(0.72, 0.06, 10, 40),
      mat(0xffde00, { emissive: 0xffde00, emissiveIntensity: 0.9 }),
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.06;
    ring.visible = false;
    g.add(ring);

    g.traverse((o) => { o.userData.agentId = agent.id; });
    this.clickTargets.push(g);
    this.scene.add(g);

    return {
      agent, group: g, body, head, armL, armR, legL, legR, label, bubble,
      home: new THREE.Vector3(), homeRotY: 0,
      seat: new THREE.Vector3(), seatRotY: 0,
      target: new THREE.Vector3(), targetRotY: 0,
      seated: true, phase: Math.random() * Math.PI * 2,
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
      // seated position: chair is +z of desk in desk-local space
      const home = new THREE.Vector3(
        desk.x + Math.sin(desk.rotY) * 1.05, 0, desk.z + Math.cos(desk.rotY) * 1.05,
      );
      const homeRotY = desk.rotY + Math.PI;
      const seatDef = MEETING_SEATS[idx % MEETING_SEATS.length];
      const seat = new THREE.Vector3(seatDef.x, 0, seatDef.z);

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
        // refresh label
        const old = ch.label;
        const title = agent.title || agent.role || "";
        ch.label = labelSprite(
          [{ text: agent.name, bold: true }, ...(title ? [{ text: title, color: "#ffde00" }] : [])],
          isOnline(agent) ? "#3fb96b" : "#6b7280",
        );
        ch.label.position.y = 3.05;
        ch.group.remove(old);
        ch.group.add(ch.label);
        (old.material as THREE.SpriteMaterial).map?.dispose();
        (old.material as THREE.Material).dispose();
      }
      ch.agent = agent;
      ch.home.copy(home);
      ch.homeRotY = homeRotY;
      ch.seat.copy(seat);
      ch.seatRotY = seatDef.rotY + Math.PI;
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

  /** Show speech bubbles (discussion activity) for a few seconds. */
  pokeBubbles(agentIds?: string[]) {
    this.bubbleUntil = performance.now() + 6000;
    for (const ch of this.characters.values()) {
      ch.bubble.visible = !agentIds || agentIds.includes(ch.agent.id);
    }
  }

  // ---------- interaction / loop ----------

  private onPointerDown = () => { this.pointerDownAt = performance.now(); };

  private onPointerUp = (e: PointerEvent) => {
    if (performance.now() - this.pointerDownAt > 260) return; // drag, not click
    const rect = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.clickTargets, true);
    for (const hit of hits) {
      let obj: THREE.Object3D | null = hit.object;
      while (obj) {
        if (obj.userData.agentId) { this.cb.onAgentClick(obj.userData.agentId); return; }
        if (obj.userData.room) { this.cb.onRoomClick(obj.userData.room); return; }
        obj = obj.parent;
      }
    }
  };

  private resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth || 800;
    const h = parent.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    const aspect = w / h;
    const frustum = aspect < 1 ? 38 : 30;
    this.camera.left = (-frustum * aspect) / 2;
    this.camera.right = (frustum * aspect) / 2;
    this.camera.top = frustum / 2;
    this.camera.bottom = -frustum / 2;
    this.camera.updateProjectionMatrix();
  }

  private tick = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.tick);
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    const now = performance.now();

    for (const ch of this.characters.values()) {
      const pos = ch.group.position;
      const dx = ch.target.x - pos.x;
      const dz = ch.target.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const walking = dist > 0.08;
      if (walking) {
        ch.seated = false;
        const speed = 3.4;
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
        ch.body.rotation.x = 0.06;
      } else {
        // arrived: settle into chair / seat
        ch.seated = true;
        let diff = ch.targetRotY - ch.group.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        ch.group.rotation.y += diff * Math.min(1, dt * 6);
        ch.legL.rotation.x += (-1.35 - ch.legL.rotation.x) * Math.min(1, dt * 8);
        ch.legR.rotation.x += (-1.35 - ch.legR.rotation.x) * Math.min(1, dt * 8);
        // typing arms at desk, resting in meeting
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
    this.controls.dispose();
    this.scene.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
      const material = (mesh as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(material)) material.forEach((m) => m.dispose());
      else if (material) material.dispose();
    });
    this.boardTexture.dispose();
    this.renderer.dispose();
  }
}
