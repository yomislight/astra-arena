// ASTRA BOT ARENA — 3D arena view.
// Metaphor: market = planet in the middle, each bot = a player on its own lane,
// shield ring = risk gate, vault + energy pillar = equity (taller = richer).
// Every number comes from /api/state; ✓ links open the original record.
import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

const $ = (s) => document.querySelector(s);
const ET = new Intl.DateTimeFormat("zh-CN", { timeZone: "America/New_York", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false });
const fmtTime = (ts) => (ts ? ET.format(new Date(ts)).replace(/\//g, "-") : "—");
const fmtU = (n) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtPnl = (n) => (n >= 0 ? "+" : "") + n.toFixed(2);
const esc = (s) => String(s || "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ACT = { no_trade: "不交易", open_long: "买入", close: "卖出", hold: "持有" };
const STORM_RE = /(CPI|PPI|FOMC|联储|美联储|议息|加息|降息|非农|GDP|PMI|就业数据|鲍威尔)/;
const BASE_H = 8;            // pillar height for the 10,000 U starting line
const H_PER_U = 0.16;        // pillar height per U of profit/loss
const R_BOT = 11, R_GATE = 15.5, R_VAULT = 20;

let STATE = null;
let selected = "legacy_astra";
const sim = { i: 0, playing: true, speed: 3, timer: null, lastTs: null, bots: {} };
let directorOn = true;

// ---------------------------------------------------------------- renderer
const canvas = $("#scene");
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x02040a);
scene.fog = new THREE.FogExp2(0x040a16, 0.012);
const camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.1, 600);
camera.position.set(0, 95, 150);
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(1920, 1080), 0.6, 0.45, 0.62);
composer.addPass(bloom);
composer.addPass(new OutputPass());

scene.add(new THREE.HemisphereLight(0x6f8cff, 0x05070c, 0.55));
const keyLight = new THREE.DirectionalLight(0xbfd4ff, 0.9);
keyLight.position.set(20, 40, 25);
scene.add(keyLight);
const stormLight = new THREE.DirectionalLight(0xcfe0ff, 0);
stormLight.position.set(-30, 60, -20);
scene.add(stormLight);
const coreLight = new THREE.PointLight(0x7fe7ff, 60, 40, 2);
coreLight.position.set(0, 6, 0);
scene.add(coreLight);

// ---------------------------------------------------------------- environment
function buildFloor() {
  const floor = new THREE.Mesh(
    new THREE.CircleGeometry(90, 96),
    new THREE.MeshStandardMaterial({ color: 0x060a12, metalness: 0.85, roughness: 0.38 }));
  floor.rotation.x = -Math.PI / 2;
  scene.add(floor);
  const pts = [];
  for (let r = 4; r <= 44; r += 4) {
    for (let k = 0; k < 128; k++) {
      const a = (k / 128) * Math.PI * 2, b = ((k + 1) / 128) * Math.PI * 2;
      pts.push(Math.cos(a) * r, 0.02, Math.sin(a) * r, Math.cos(b) * r, 0.02, Math.sin(b) * r);
    }
  }
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2;
    pts.push(Math.cos(a) * 4, 0.02, Math.sin(a) * 4, Math.cos(a) * 44, 0.02, Math.sin(a) * 44);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  scene.add(new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x2a4a7a, transparent: true, opacity: 0.28 })));
  // outer glowing ring
  const ring = new THREE.Mesh(new THREE.TorusGeometry(44, 0.08, 8, 256), new THREE.MeshBasicMaterial({ color: 0x3b78ff }));
  ring.rotation.x = Math.PI / 2;
  scene.add(ring);
  // stars
  const sp = [];
  for (let k = 0; k < 2200; k++) {
    const v = new THREE.Vector3().randomDirection().multiplyScalar(220 + Math.random() * 160);
    if (v.y < 10) v.y = Math.abs(v.y) + 10;
    sp.push(v.x, v.y, v.z);
  }
  const sg = new THREE.BufferGeometry();
  sg.setAttribute("position", new THREE.Float32BufferAttribute(sp, 3));
  scene.add(new THREE.Points(sg, new THREE.PointsMaterial({ color: 0x9fb8ff, size: 0.9, sizeAttenuation: true, transparent: true, opacity: 0.75, fog: false })));
}

// ---------------------------------------------------------------- market planet
const planet = new THREE.Group();
const satellites = [];
function buildPlanet() {
  const core = new THREE.Mesh(new THREE.SphereGeometry(3.1, 64, 64), new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uHeat: { value: 0 } },
    vertexShader: `varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){ vec4 mv = modelViewMatrix*vec4(position,1.); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); vP = position; gl_Position = projectionMatrix*mv; }`,
    fragmentShader: `uniform float uTime; uniform float uHeat; varying vec3 vN; varying vec3 vV; varying vec3 vP;
      void main(){
        float f = pow(1.0 - max(dot(vN, vV), 0.0), 2.4);
        float bands = 0.5 + 0.5*sin(vP.y*5.0 + uTime*0.8 + sin(vP.x*2.0+uTime*0.3)*1.5);
        vec3 deep = vec3(0.01,0.04,0.09);
        vec3 c1 = mix(vec3(0.2,0.75,1.0), vec3(1.0,0.55,0.35), uHeat);
        vec3 col = deep + c1*(0.10*bands) + c1*f*1.9;
        gl_FragColor = vec4(col, 1.0);
      }`,
  }));
  planet.add(core);
  planet.userData.core = core;
  const wire = new THREE.Mesh(new THREE.IcosahedronGeometry(3.7, 2), new THREE.MeshBasicMaterial({ color: 0x5fd0ff, wireframe: true, transparent: true, opacity: 0.18 }));
  planet.add(wire);
  planet.userData.wire = wire;
  [4.6, 5.4].forEach((r, k) => {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, 0.025, 6, 160), new THREE.MeshBasicMaterial({ color: 0x7fe7ff, transparent: true, opacity: 0.55 }));
    ring.rotation.x = Math.PI / 2 + (k ? 0.35 : -0.2);
    planet.add(ring);
  });
  planet.position.set(0, 6.5, 0);
  scene.add(planet);
  // pedestal beam
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 1.6, 6.5, 32, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x3fa9ff, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }));
  beam.position.y = 3.25;
  scene.add(beam);
  const syms = ["SPY", "QQQ", "DIA", "IWM", "AAPL", "NVDA", "XOM", "JPM"];
  syms.forEach((s, k) => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.32, 20, 20), new THREE.MeshBasicMaterial({ color: 0xbfe9ff }));
    const sat = { sym: s, mesh: m, r: 6.2 + (k % 2) * 1.1, speed: 0.12 + (k % 3) * 0.03, phase: (k / syms.length) * Math.PI * 2, tilt: (k % 4 - 1.5) * 0.18, hot: 0 };
    sat.label = makeLabel("sym", s);
    scene.add(m);
    satellites.push(sat);
  });
}

// ---------------------------------------------------------------- lanes / bots
const lanes = {};
const ANGLES = [-135, -45, 45, 135].map((d) => (d * Math.PI) / 180); // X layout, all visible from front-high camera

function edgeMesh(geo, color, opacity = 1) {
  return new THREE.LineSegments(new THREE.EdgesGeometry(geo, 20), new THREE.LineBasicMaterial({ color, transparent: true, opacity }));
}

function avatarFor(bot, color) {
  const g = new THREE.Group();
  const body = (geo, opts = {}) => {
    const mat = new THREE.MeshStandardMaterial({ color: 0x0b1220, metalness: 0.9, roughness: 0.25, emissive: color, emissiveIntensity: 0.08, transparent: !!opts.ghost, opacity: opts.ghost ? 0.28 : 1 });
    const m = new THREE.Mesh(geo, mat);
    g.add(m, edgeMesh(geo, color, opts.ghost ? 0.45 : 0.95));
    return m;
  };
  if (bot.id === "momentum") {
    const hull = new THREE.ConeGeometry(0.9, 3.6, 4);
    hull.rotateX(Math.PI / 2);
    body(hull);
    const wing = new THREE.BoxGeometry(4.2, 0.12, 1.1);
    wing.translate(0, 0, 0.6);
    body(wing);
    const fin = new THREE.BoxGeometry(0.12, 1.0, 0.9);
    fin.translate(0, 0.5, 1.2);
    body(fin);
  } else if (bot.id === "conservative") {
    body(new THREE.BoxGeometry(1.8, 2.2, 1.4));
    const head = new THREE.BoxGeometry(1.1, 0.7, 1.0);
    head.translate(0, 1.5, 0);
    body(head);
    const shield = new THREE.CylinderGeometry(1.6, 1.6, 0.18, 6);
    shield.rotateX(Math.PI / 2);
    shield.translate(0, 0.2, -1.1);
    body(shield);
  } else if (bot.id === "baseline") {
    body(new THREE.BoxGeometry(1.2, 4.2, 0.5));
  } else {
    const cap = new THREE.CapsuleGeometry(0.9, 1.6, 8, 20);
    body(cap, { ghost: true });
    const visor = new THREE.BoxGeometry(1.2, 0.22, 0.2);
    visor.translate(0, 0.5, -0.85);
    body(visor, { ghost: true });
  }
  return g;
}

function buildLane(bot, k) {
  const a = ANGLES[k] ?? 0;
  const dir = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)).normalize();
  const color = new THREE.Color(bot.color);
  const at = (r, y = 0) => dir.clone().multiplyScalar(r).setY(y);
  const lane = { bot, dir, color, k };

  // lane strip on the floor
  const strip = new THREE.Mesh(new THREE.PlaneGeometry(0.12, R_VAULT - 4), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.35 }));
  strip.rotation.x = -Math.PI / 2;
  strip.rotation.z = -a;
  strip.position.copy(at((R_VAULT + 4) / 2, 0.03));
  scene.add(strip);

  // platform
  const plat = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(2.5, 2.8, 0.5, 48), new THREE.MeshStandardMaterial({ color: 0x0a0f18, metalness: 0.9, roughness: 0.3 }));
  disc.position.y = 0.25;
  const rim = new THREE.Mesh(new THREE.TorusGeometry(2.6, 0.06, 8, 96), new THREE.MeshBasicMaterial({ color }));
  rim.rotation.x = Math.PI / 2;
  rim.position.y = 0.52;
  const halo = new THREE.Mesh(new THREE.TorusGeometry(1.7, 0.035, 6, 64, Math.PI * 1.4), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.0 }));
  halo.rotation.x = Math.PI / 2;
  halo.position.y = 6.6;
  plat.add(disc, rim, halo);
  plat.position.copy(at(R_BOT));
  scene.add(plat);
  const avatar = avatarFor(bot, color);
  avatar.scale.setScalar(1.55);
  avatar.position.copy(at(R_BOT, 2.6));
  avatar.lookAt(0, 2.6, 0);
  scene.add(avatar);
  const light = new THREE.PointLight(color, 18, 12, 2);
  light.position.copy(at(R_BOT, 3));
  scene.add(light);

  // shield gate
  const gate = new THREE.Group();
  const gRing = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.09, 10, 96), new THREE.MeshBasicMaterial({ color: 0x9fd2ff }));
  const gDisc = new THREE.Mesh(new THREE.CircleGeometry(2.05, 64), new THREE.MeshBasicMaterial({ color: 0x5aa8ff, transparent: true, opacity: 0.06, side: THREE.DoubleSide, depthWrite: false }));
  gate.add(gRing, gDisc);
  gate.position.copy(at(R_GATE, 2.6));
  gate.lookAt(0, 2.6, 0);
  scene.add(gate);

  // vault + energy pillar
  const vault = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 1.9, 1.2, 6), new THREE.MeshStandardMaterial({ color: 0x0b111b, metalness: 0.9, roughness: 0.3, emissive: color, emissiveIntensity: 0.05 }));
  vault.position.copy(at(R_VAULT, 0.6));
  scene.add(vault, edgeMesh(vault.geometry, color, 0.7).translateX(vault.position.x).translateY(0.6).translateZ(vault.position.z));
  const pillarGeo = new THREE.CylinderGeometry(0.55, 0.55, 1, 32, 1, true);
  pillarGeo.translate(0, 0.5, 0);
  const pillar = new THREE.Mesh(pillarGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.32, side: THREE.DoubleSide, depthWrite: false }));
  const coreGeo = new THREE.CylinderGeometry(0.16, 0.16, 1, 16);
  coreGeo.translate(0, 0.5, 0);
  const pcore = new THREE.Mesh(coreGeo, new THREE.MeshBasicMaterial({ color }));
  pillar.position.copy(at(R_VAULT, 1.2));
  pcore.position.copy(pillar.position);
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.42, 20, 20), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const base = new THREE.Mesh(new THREE.TorusGeometry(1.05, 0.04, 8, 64), new THREE.MeshBasicMaterial({ color: 0xf5c26b }));
  base.rotation.x = Math.PI / 2;
  base.position.copy(at(R_VAULT, 1.2 + BASE_H));
  scene.add(pillar, pcore, cap, base);

  Object.assign(lane, {
    plat, rim, halo, avatar, light, gate, gRing, gDisc, vault, pillar, pcore, cap, base,
    pos: { bot: at(R_BOT, 2.6), gate: at(R_GATE, 2.6), vault: at(R_VAULT, 1.6) },
    h: BASE_H, hTarget: BASE_H, dim: 1, dimTarget: 1, gateFlash: 0, gateColor: new THREE.Color(0x9fd2ff), haloOn: 0,
    label: makeLabel("bot", `<div class="n">${esc(bot.name)}</div><div class="s">待命 STANDBY</div>`, bot.color),
    pillarLabel: makeLabel("pillar", "", bot.color),
    
    think: makeLabel("think", "", bot.color),
  });
  lane.think.el.style.opacity = 0;
  lanes[bot.id] = lane;
}

// ---------------------------------------------------------------- HTML labels pinned to 3D points
const labels = [];
function makeLabel(kind, html, color) {
  const el = document.createElement("div");
  el.className = "lbl " + kind;
  el.innerHTML = html;
  if (color) el.style.setProperty("--c", color);
  $("#labels").appendChild(el);
  const l = { el, pos: new THREE.Vector3(), visible: true };
  labels.push(l);
  return l;
}
const tmpV = new THREE.Vector3();
function placeLabels() {
  const w = innerWidth, h = innerHeight;
  labels.forEach((l) => {
    tmpV.copy(l.pos).project(camera);
    const on = l.visible && tmpV.z < 1 && Math.abs(tmpV.x) < 1.2 && Math.abs(tmpV.y) < 1.2;
    l.el.style.display = on ? "" : "none";
    if (on) l.el.style.transform = `translate(${(tmpV.x * 0.5 + 0.5) * w}px, ${(-tmpV.y * 0.5 + 0.5) * h}px) translate(-50%, -100%)`;
  });
}

// ---------------------------------------------------------------- moving things: beams, order cubes, floating text
const fx = [];
function beam(from, to, color, dur = 1.1, n = 14) {
  for (let k = 0; k < n; k++) {
    const m = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), new THREE.MeshBasicMaterial({ color }));
    scene.add(m);
    fx.push({ kind: "beam", m, from: from.clone(), to: to.clone(), t: -k * 0.045, dur, arc: 2.5 });
  }
}
function orderCube(lane, pass, onArrive) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 0.7), new THREE.MeshBasicMaterial({ color: lane.color }));
  m.add(edgeMesh(m.geometry, 0xffffff, 0.9));
  scene.add(m);
  fx.push({ kind: "cube", m, lane, pass, t: 0, onArrive });
}
const floaters = [];
function floatText(pos, text, color) {
  const l = makeLabel("float", text);
  l.el.style.color = color;
  l.pos.copy(pos);
  floaters.push({ l, base: pos.clone(), life: 1 });
}

function bez(a, b, arc, t) {
  const mid = a.clone().lerp(b, 0.5);
  mid.y += arc;
  const u = 1 - t;
  return new THREE.Vector3(
    u * u * a.x + 2 * u * t * mid.x + t * t * b.x,
    u * u * a.y + 2 * u * t * mid.y + t * t * b.y,
    u * u * a.z + 2 * u * t * mid.z + t * t * b.z);
}

function updateFx(dt) {
  for (let k = fx.length - 1; k >= 0; k--) {
    const f = fx[k];
    if (f.kind === "beam") {
      f.t += dt / f.dur;
      if (f.t >= 1) { scene.remove(f.m); fx.splice(k, 1); continue; }
      f.m.visible = f.t > 0;
      if (f.t > 0) f.m.position.copy(bez(f.from, f.to, f.arc, f.t));
    } else if (f.kind === "cube") {
      const L = f.lane;
      f.t += dt;
      f.m.rotation.x += dt * 3; f.m.rotation.y += dt * 2;
      if (f.pass) {
        if (f.t < 0.9) f.m.position.copy(bez(L.pos.bot, L.pos.gate, 1.2, f.t / 0.9));
        else if (f.t < 1.8) {
          if (!f.hit) { f.hit = true; flashGate(L, 0x3ddc97); }
          f.m.position.copy(bez(L.pos.gate, L.pos.vault, 2.0, (f.t - 0.9) / 0.9));
        } else { scene.remove(f.m); fx.splice(k, 1); f.onArrive && f.onArrive(); }
      } else {
        if (f.t < 0.9) f.m.position.copy(bez(L.pos.bot, L.pos.gate, 1.2, f.t / 0.9));
        else if (f.t < 2.0) {
          if (!f.hit) { f.hit = true; flashGate(L, 0xff5d6c); }
          const u = (f.t - 0.9) / 1.1;
          f.m.position.copy(bez(L.pos.gate, L.pos.bot, 3.0, u * 0.55));
          f.m.material.opacity = 1 - u; f.m.material.transparent = true;
          f.m.scale.setScalar(1 - u * 0.6);
        } else { scene.remove(f.m); fx.splice(k, 1); }
      }
    }
  }
  for (let k = floaters.length - 1; k >= 0; k--) {
    const f = floaters[k];
    f.life -= dt * 0.35;
    f.l.pos.copy(f.base).setY(f.base.y + (1 - f.life) * 4);
    f.l.el.style.opacity = Math.max(0, f.life);
    if (f.life <= 0) { f.l.el.remove(); labels.splice(labels.indexOf(f.l), 1); floaters.splice(k, 1); }
  }
}

function flashGate(lane, hex) { lane.gateFlash = 1; lane.gateColor.setHex(hex); }

// ---------------------------------------------------------------- camera director
const camState = { mode: "intro", t: 0, focus: null, hold: 0, orbitA: 0.0 };
const camTarget = new THREE.Vector3(0, 4, 0);
const camWant = new THREE.Vector3();
const lookWant = new THREE.Vector3();
function directorFocus(lane) {
  if (!directorOn || sim.speed > 3) return;
  camState.focus = lane; camState.hold = 3.6 / Math.max(1, sim.speed * 0.6);
}
function updateCamera(dt) {
  if (camState.mode === "intro") {
    camState.t += dt / 5.5;
    const t = Math.min(1, camState.t), e = 1 - Math.pow(1 - t, 3);
    const end = orbitPos(camState.orbitA);
    camera.position.lerpVectors(new THREE.Vector3(0, 95, 150), end, e);
    camTarget.set(0, 4, 0);
    camera.lookAt(camTarget);
    if (t >= 1) camState.mode = "orbit";
    return;
  }
  if (document.body.classList.contains("research")) {
    camWant.set(0, 72, 26); lookWant.set(0, 0, 2);
  } else if (camState.focus && camState.hold > 0) {
    const L = camState.focus;
    const side = new THREE.Vector3(-L.dir.z, 0, L.dir.x);
    camWant.copy(L.pos.bot).addScaledVector(L.dir, -4).addScaledVector(side, 14).setY(11);
    lookWant.copy(L.pos.gate).lerp(L.pos.bot, 0.5).setY(4);
    camState.hold -= dt;
    if (camState.hold <= 0) camState.focus = null;
  } else {
    camState.orbitA += dt * 0.035;
    camWant.copy(orbitPos(camState.orbitA)); lookWant.set(0, 4, 0);
  }
  const k = 1 - Math.pow(0.0015, dt);
  camera.position.lerp(camWant, k * 0.6);
  camTarget.lerp(lookWant, k * 0.6);
  camera.lookAt(camTarget);
}
function orbitPos(a) { return new THREE.Vector3(Math.sin(a) * 31, 19 + Math.sin(a * 0.7) * 2.5, Math.cos(a) * 31); }

// ---------------------------------------------------------------- weather
let storm = 0, stormTarget = 0.1, nextBolt = 0;
function updateWeather(dt, now) {
  storm += (stormTarget - storm) * Math.min(1, dt * 0.8);
  stormTarget = Math.max(0.1, stormTarget - dt * 0.03);
  scene.fog.color.setRGB(0.016 + storm * 0.018, 0.04 - storm * 0.012, 0.086 - storm * 0.035);
  scene.background.copy(scene.fog.color).multiplyScalar(0.5);
  planet.userData.core.material.uniforms.uHeat.value = Math.min(1, storm * 1.1);
  if (storm > 0.55 && now > nextBolt) {
    nextBolt = now + 1.5 + Math.random() * 4;
    stormLight.intensity = 6;
    $("#flash").style.opacity = 0.9;
  }
  stormLight.intensity *= 0.86;
  $("#flash").style.opacity = String(Math.max(0, parseFloat($("#flash").style.opacity || 0) - dt * 3));
  const w = $("#weather");
  w.classList.toggle("storm", storm > 0.55);
  $("#weather-text").textContent = storm > 0.55 ? "市场天气：风暴 · 有重大数据或联储事件" : "市场天气：平静";
}

// ---------------------------------------------------------------- state from events
function botState(id) {
  if (!sim.bots[id]) {
    const b = STATE.bots.find((x) => x.id === id) || {};
    sim.bots[id] = { active: false, equity: b.start_equity || 10000, decisions: 0, noTrade: 0, trades: 0, missed: 0, last: null, history: [] };
  }
  return sim.bots[id];
}

function apply(e, animate) {
  const s = botState(e.bot), L = lanes[e.bot];
  if (!L) return;
  s.active = true; s.last = e; s.history.unshift(e);
  if (e.type === "decision") { s.decisions++; if (e.action === "no_trade") s.noTrade++; }
  if (e.type === "fill") { s.trades++; if (e.pnl != null) s.equity += e.pnl; }
  if (e.type === "missed") s.missed++;
  L.dimTarget = e.type === "missed" ? 0.25 : 1;
  L.hTarget = Math.max(0.6, BASE_H + (s.equity - (L.bot.start_equity || 10000)) * H_PER_U);
  if (e.text && STORM_RE.test(e.text) && e.type === "decision") stormTarget = Math.max(stormTarget, 0.85);
  if (!animate) return;

  const color = "#" + L.color.getHexString();
  if (e.type === "decision") {
    const sat = satellites.find((x) => x.sym === e.symbol);
    if (sat) sat.hot = 1;
    beam(planet.position.clone().setY(6.5), L.pos.bot.clone().setY(4), color, 1.0);
    L.haloOn = 1;
    const verb = e.action === "no_trade" ? "不交易" : (ACT[e.action] || e.action);
    L.think.el.innerHTML = `<b>${verb}${e.symbol ? " " + esc(e.symbol) : ""}</b> · ${esc((e.text || "").slice(0, 46))}…`;
    L.think.el.style.opacity = 1;
    setTimeout(() => { L.think.el.style.opacity = 0; }, 4200 / Math.max(1, sim.speed * 0.5));
    setTimeout(() => orderCube(L, e.action !== "no_trade"), 1100 / sim.speed + 300);
  } else if (e.type === "fill") {
    orderCube(L, true, () => {
      if (e.pnl != null) floatText(L.pos.vault.clone().setY(L.h + 3), (e.pnl >= 0 ? "+" : "") + e.pnl.toFixed(2) + " U", e.pnl >= 0 ? "#3ddc97" : "#ff5d6c");
      else floatText(L.pos.vault.clone().setY(L.h + 3), "开仓 " + e.symbol, color);
    });
  } else if (e.type === "missed") {
    floatText(L.pos.bot.clone().setY(7), "掉线 · 不补造", "#ff5d6c");
  }
  directorFocus(L);
  showCaption(e);
}

function showCaption(e) {
  const b = STATE.bots.find((x) => x.id === e.bot);
  const kind = e.type === "missed" ? "miss" : e.type === "fill" ? (e.action === "close" ? "sell" : "buy") : e.action === "no_trade" ? "no" : "buy";
  const verb = e.type === "missed" ? "漏跑" : (ACT[e.action] || e.action) + (e.type === "fill" ? " · 成交" : "");
  $("#cap-tag").style.setProperty("--c", b.color);
  $("#cap-tag").innerHTML = `${esc(b.name)}<small>${esc(b.name_en)}</small>`;
  $("#cap-head").innerHTML = `<span class="act ${kind}">${verb}${e.symbol ? " " + esc(e.symbol) : ""}</span>${fmtTime(e.ts)} 美东`;
  $("#cap-text").innerHTML = esc(e.text) + refLink(e.ref);
  $("#caption").classList.remove("hidden");
  clearTimeout(showCaption.t);
  showCaption.t = setTimeout(() => $("#caption").classList.add("hidden"), 9000);
}

function refLink(ref) {
  if (!ref || !ref.file) return "";
  return `<span class="ref" data-file="${encodeURIComponent(ref.file)}" data-key="${encodeURIComponent(ref.key || "")}">✓ 出处</span>`;
}

// ---------------------------------------------------------------- HUD
function renderHud() {
  const rows = STATE.bots.map((b) => {
    const s = botState(b.id);
    return { b, s, pnl: s.equity - (b.start_equity || 10000) };
  }).sort((x, y) => (y.s.active - x.s.active) || (y.s.equity - x.s.equity));
  $("#scoreboard").innerHTML = rows.map(({ b, s, pnl }, k) => `
    <div class="score ${s.active ? "" : "standby"} ${b.id === selected ? "sel" : ""}" style="--c:${b.color}" data-id="${b.id}">
      <span class="rank">${s.active ? "#" + (k + 1) : "—"}</span><span class="nm">${esc(b.name)}</span>
      <div class="eq">${s.active ? fmtU(s.equity) : "待命"}</div>
      <div class="pl ${!s.active ? "flat" : pnl > 0 ? "up" : pnl < 0 ? "down" : "flat"}">${s.active ? fmtPnl(pnl) + " U · 交易 " + s.trades + " 次" : "24 小时开跑后上场"}</div>
    </div>`).join("");
  Object.values(lanes).forEach((L) => {
    const s = botState(L.bot.id);
    const status = !s.active ? "待命 STANDBY" : s.last && s.last.type === "missed" ? "⚠ 掉线" : `决策 ${s.decisions} · 交易 ${s.trades}`;
    L.label.el.innerHTML = `<div class="n">${esc(L.bot.name)}</div><div class="s">${status}</div>`;
    L.label.el.classList.toggle("standby", !s.active);
    L.pillarLabel.el.textContent = s.active ? fmtU(s.equity) + " U" : "";
  });
  const ev = STATE.mode === "replay" ? STATE.replay_events : STATE.events;
  $("#progress").textContent = `${sim.i} / ${ev.length}`;
  $("#scrub").max = ev.length; $("#scrub").value = sim.i;
  if (STATE.mode === "live" && STATE.heartbeat && STATE.heartbeat.started_at) {
    const sec = Math.max(0, (Date.now() - new Date(STATE.heartbeat.started_at)) / 1000);
    const p = (n) => String(Math.floor(n)).padStart(2, "0");
    $("#clock-label").textContent = "已运行 / 24 小时";
    $("#clock").textContent = `${p(sec / 3600)}:${p((sec / 60) % 60)}:${p(sec % 60)}`;
  } else {
    $("#clock").textContent = sim.lastTs ? fmtTime(sim.lastTs) : "—";
  }
  renderResearch();
}

let filter = "all";
function renderResearch() {
  const b = STATE.bots.find((x) => x.id === selected), s = botState(selected);
  const pnl = s.equity - (b.start_equity || 10000);
  $("#inspector").innerHTML = `<div class="in-n" style="color:${b.color}">${esc(b.name)} <span style="color:var(--dim);font-weight:400;font-size:12px">${esc(b.name_en)} · ${esc(b.model || "不用 AI")}</span></div>
    <div class="in-s">${esc(b.style)}</div>
    ${s.active ? `<div class="in-eq">${fmtU(s.equity)} U ${sim.done && b.ledger && b.ledger.ref ? refLink(b.ledger.ref) : ""}</div>
    <div class="${pnl >= 0 ? "up" : "down"}" style="font-family:var(--mono)">${fmtPnl(pnl)} U · 决策 ${s.decisions} · 不交易 ${s.noTrade} · 成交 ${s.trades} · 漏跑 ${s.missed}</div>` : `<div class="in-s">待命：24 小时正式开跑后才有纪录。</div>`}`;
  const list = (s.history || []).filter((e) => filter === "all" || e.type === filter).slice(0, 80);
  $("#events").innerHTML = list.map((e) => `<li class="${e.type}" style="--c:${b.color}"><div class="m"><span>${fmtTime(e.ts)}</span><b>${e.type === "missed" ? "漏跑" : (ACT[e.action] || e.action)}${e.symbol ? " " + esc(e.symbol) : ""}</b></div><div class="t">${esc(e.text)}${refLink(e.ref)}</div></li>`).join("");
}

// ---------------------------------------------------------------- replay controls
function step() {
  const ev = STATE.replay_events;
  if (sim.i >= ev.length) { sim.done = true; renderHud(); return stopTimer(); }
  const e = ev[sim.i++];
  sim.lastTs = e.ts;
  apply(e, true);
  renderHud();
}
function startTimer() { stopTimer(); sim.timer = setInterval(step, 4200 / sim.speed); }
function stopTimer() { clearInterval(sim.timer); sim.timer = null; }
function seek(n) {
  stopTimer(); sim.i = 0; sim.bots = {}; sim.done = false;
  const ev = STATE.replay_events;
  while (sim.i < n && sim.i < ev.length) { const e = ev[sim.i++]; sim.lastTs = e.ts; apply(e, false); }
  sim.done = sim.i >= ev.length;
  renderHud();
  if (sim.playing) startTimer();
}
$("#play").onclick = () => { sim.playing = !sim.playing; $("#play").textContent = sim.playing ? "❚❚" : "▶"; sim.playing ? startTimer() : stopTimer(); };
document.querySelectorAll(".speed").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".speed").forEach((x) => x.classList.remove("on")); b.classList.add("on");
  sim.speed = +b.dataset.speed; if (sim.playing) startTimer();
}));
$("#scrub").oninput = (ev) => seek(+ev.target.value);
$("#m-director").onclick = () => { document.body.classList.remove("research"); $("#m-director").classList.add("on"); $("#m-research").classList.remove("on"); directorOn = true; };
$("#m-research").onclick = () => { document.body.classList.add("research"); $("#m-research").classList.add("on"); $("#m-director").classList.remove("on"); directorOn = false; renderResearch(); };
document.querySelectorAll(".r-tabs button").forEach((b) => (b.onclick = () => {
  document.querySelectorAll(".r-tabs button").forEach((x) => x.classList.remove("on")); b.classList.add("on");
  filter = b.dataset.f; renderResearch();
}));
$("#scoreboard").onclick = (ev) => {
  const c = ev.target.closest(".score"); if (!c) return;
  selected = c.dataset.id; renderHud();
  if (lanes[selected]) { camState.focus = lanes[selected]; camState.hold = 4; }
};

// source modal
document.addEventListener("click", async (ev) => {
  const el = ev.target.closest(".ref"); if (!el) return;
  const file = decodeURIComponent(el.dataset.file), key = decodeURIComponent(el.dataset.key);
  $("#modal-file").textContent = file + (key ? "  →  " + key : "");
  $("#modal-body").textContent = "读取中…"; $("#modal").hidden = false;
  const j = await (await fetch(`/api/source?file=${encodeURIComponent(file)}&key=${encodeURIComponent(key)}`)).json();
  $("#modal-body").textContent = j.content || j.error;
});
$("#modal-close").onclick = () => ($("#modal").hidden = true);
$("#modal").onclick = (ev) => { if (ev.target.id === "modal") $("#modal").hidden = true; };

// ---------------------------------------------------------------- main loop
function resize() {
  const w = innerWidth, h = innerHeight;
  renderer.setSize(w, h, false); composer.setSize(w, h); bloom.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
addEventListener("resize", resize);

const clock = new THREE.Clock();
function tick() {
  const dt = Math.min(0.05, clock.getDelta()), now = clock.elapsedTime;
  planet.userData.core.material.uniforms.uTime.value = now;
  planet.rotation.y += dt * 0.15;
  planet.userData.wire.rotation.y -= dt * 0.25;
  planet.position.y = 6.5 + Math.sin(now * 0.8) * 0.25;
  satellites.forEach((s) => {
    const a = s.phase + now * s.speed;
    s.mesh.position.set(Math.cos(a) * s.r, planet.position.y + Math.sin(a) * s.r * s.tilt, Math.sin(a) * s.r);
    s.hot = Math.max(0, s.hot - dt * 0.4);
    s.mesh.scale.setScalar(1 + s.hot * 1.6);
    s.mesh.material.color.setRGB(0.75 + s.hot * 0.25, 0.9, 1);
    s.label.pos.copy(s.mesh.position).setY(s.mesh.position.y + 0.9);
    s.label.el.classList.toggle("hot", s.hot > 0.3);
  });
  Object.values(lanes).forEach((L) => {
    const active = botState(L.bot.id).active;
    L.dim += (L.dimTarget * (active ? 1 : 0.35) - L.dim) * Math.min(1, dt * 2);
    L.h += (L.hTarget - L.h) * Math.min(1, dt * 1.5);
    L.pillar.scale.y = L.h; L.pcore.scale.y = L.h;
    L.cap.position.copy(L.pillar.position).setY(L.pillar.position.y + L.h);
    L.pillar.material.opacity = 0.32 * L.dim; L.pcore.material.opacity = L.dim; L.pcore.material.transparent = true;
    L.cap.material.opacity = L.dim; L.cap.material.transparent = true; L.base.material.opacity = 0.3 + 0.7 * L.dim; L.base.material.transparent = true;
    L.rim.material.color.copy(L.color).multiplyScalar(0.4 + L.dim * 0.8 + Math.sin(now * 2 + L.k) * 0.1);
    L.light.intensity = 18 * L.dim;
    L.avatar.position.y = 2.6 + Math.sin(now * 1.4 + L.k) * 0.18;
    L.avatar.rotation.y += 0;
    L.haloOn = Math.max(0, L.haloOn - dt * 0.35);
    L.halo.material.opacity = L.haloOn; L.halo.rotation.z += dt * 4;
    L.gateFlash = Math.max(0, L.gateFlash - dt * 1.2);
    L.gRing.material.color.copy(new THREE.Color(0x9fd2ff)).lerp(L.gateColor, L.gateFlash);
    L.gDisc.material.color.copy(new THREE.Color(0x5aa8ff)).lerp(L.gateColor, L.gateFlash);
    L.gDisc.material.opacity = 0.06 + L.gateFlash * 0.4;
    L.label.pos.copy(L.pos.bot).setY(8.2);
    L.think.pos.copy(L.pos.bot).setY(10.6);
    L.pillarLabel.pos.copy(L.pillar.position).setY(L.pillar.position.y + L.h + 1.3);
  });
  updateFx(dt);
  updateWeather(dt, now);
  updateCamera(dt);
  composer.render();
  placeLabels();
  requestAnimationFrame(tick);
}

// ---------------------------------------------------------------- boot
async function pollLive() {
  const s = await (await fetch("/api/state")).json();
  const fresh = s.events.slice(sim.i);
  STATE = s;
  fresh.forEach((e) => { sim.i++; sim.lastTs = e.ts; apply(e, true); });
  renderHud();
}

async function boot() {
  STATE = await (await fetch("/api/state")).json();
  buildFloor();
  buildPlanet();
  STATE.bots.forEach((b, k) => buildLane(b, k));
  resize();
  renderHud();
  requestAnimationFrame(tick);
  if (STATE.mode === "live") {
    document.body.classList.add("live");
    $("#mode").textContent = "LIVE 实时"; $("#mode").classList.add("live");
    setInterval(pollLive, 5000);
  } else {
    $("#mode").textContent = "REPLAY 回放 · 旧版真实纪录";
    setTimeout(startTimer, 5200);
  }
  setInterval(renderHud, 1000);
}
boot();
