/**
 * game.js
 *
 * Full Sumo Arena engine with realistic physics and authentic sumo moves:
 * - State machine: lobby -> countdown -> playing -> round over -> match over
 * - Moves:
 *   1. Movement (Left Stick / WASD / Arrows) with momentum & spring body lean
 *   2. Dash & Charged Tachiai (Tap or Hold+Release B / Space / Slash)
 *   3. Belt Grab & Throw / Uwatenage (Y / Q / M) — counters Brace!
 *   4. Shiko Ground Stomp (RB / F / N) — radial physics shockwave!
 *   5. Kamae Brace Guard (X or LT / E / Period) — absorbs Dashes!
 * - Realism: hit-stop micro-freeze on heavy slams, stagger & traction loss,
 *   edge-teetering before falling off the cylinder, clay skid dust, Sudden Death
 *   shrinking ring, KO credit feed, Web Audio SFX, and Xbox controller rumble.
 */

import * as THREE from "three";
import * as CANNON from "cannon-es";
import { loadProfile, saveProfile, DEFAULT_BINDINGS } from "./profile.js";
import { createFramePacer } from "./frame-pacer.js";
import {
  createPhysicsWorld,
  playerPhysicsMaterial,
  getPhysicsPreset,
  applyWorldPreset
} from "./physics.js";
import {
  createArena,
  destroyArena,
  updateSuddenDeathVisual,
  updateArenaCrowd,
  preloadArenaAssets,
  getCustomNightBackground,
  getLoadedArenaAssets
} from "./arena.js";
import {
  createSumoWrestler,
  animateSumoWrestler,
  preloadPlayerModels,
  getLoadedWrestlerAssets
} from "./players.js";
import { initInput, pollControllers, rumbleController } from "./input.js";
import {
  unlockAudio,
  setAudioMuted,
  setEffectsVolume,
  setMusicVolume,
  setMusicPaused,
  playCountdownSound,
  playDashSound,
  playCollisionSound,
  playRingOutSound,
  playVictorySound,
  playStompSound,
  playThrowSound,
  playSlapSound,
  playDodgeSound
} from "./audio.js";

// Smaller fixed steps improve fast impacts and help prevent tunneling.
const FIXED_STEP = 1 / 120;
const MAX_HORIZONTAL_SPEED = 11.5;
const MAX_DELTA = 0.05;
const RADIUS = 0.6;
const DASH_COOLDOWN = 1.0;
const MAX_CHARGE_TIME = 0.65;
const THROW_COOLDOWN = 2.2;
const STOMP_COOLDOWN = 2.6;
const DODGE_COOLDOWN = 1.3;
const SLAP_COOLDOWN = 1.8;
const STOMP_RADIUS = 3.4;
const MAX_BRACE_STAMINA = 3.0;
const SUDDEN_DEATH_START = 25.0;
const SUDDEN_DEATH_SHRINK_SPEED = 0.35;
const MAX_POOL_PARTICLES = 48;
const MAX_POOL_SHOCKWAVES = 14;

const colors = [0xe54843, 0x3d8cef, 0xf0c83d, 0x51c77b];
const cssColors = ["#ff6c64", "#73adff", "#f4d66d", "#77e5a1"];
const playerNames = ["Virender", "Piyush", "Aryan", "Prateek"];
const spawnDirs = [
  [0, 1],
  [0, -1],
  [-1, 0],
  [1, 0]
];

const CPU_PROFILES = {
  easy: {
    speedScale: 0.6,
    dashChance: 0.25,
    braceChance: 0.12,
    specialChance: 0.15,
    recoveryMargin: 1.4
  },
  normal: {
    speedScale: 0.8,
    dashChance: 0.58,
    braceChance: 0.38,
    specialChance: 0.45,
    recoveryMargin: 1.9
  },
  ruthless: {
    speedScale: 0.96,
    dashChance: 0.88,
    braceChance: 0.68,
    specialChance: 0.78,
    recoveryMargin: 2.3
  }
};

function createSky(topHex, midHex, bottomHex) {
  const canvas = document.createElement("canvas");
  canvas.width = 16;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  const gradient = ctx.createLinearGradient(0, 0, 0, 512);
  gradient.addColorStop(0, topHex);
  gradient.addColorStop(0.55, midHex);
  gradient.addColorStop(1, bottomHex);
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 16, 512);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createStars(scene) {
  const vertices = [];
  for (let i = 0; i < 180; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = 32 + Math.random() * 28;
    vertices.push(Math.cos(a) * r, 10 + Math.random() * 25, Math.sin(a) * r);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  const stars = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({ color: 0xdbeafe, size: 0.2 })
  );
  scene.add(stars);
  return stars;
}

function createLabel(text, color) {
  const canvas = document.createElement("canvas");
  canvas.width = 320;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "rgba(8,15,29,0.88)";
  ctx.fillRect(16, 26, 288, 68);
  ctx.fillStyle = color;
  ctx.fillRect(16, 26, 10, 68);
  ctx.fillStyle = "white";
  ctx.font = "bold 44px Arial";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, 165, 60);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: texture, depthWrite: false })
  );
  sprite.position.y = 1.9;
  sprite.scale.set(1.9, 0.72, 1);
  return sprite;
}

function lerpAngle(current, target, t) {
  let diff = ((target - current + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (diff < -Math.PI) {
    diff += Math.PI * 2;
  }
  return current + diff * t;
}

export function startGame() {
  initInput();

  const players = [];
  const keys = new Set();
  const particlePool = [];
  const shockwavePool = [];
  const koToasts = [];

  const profile = loadProfile();
  let gameMode = "local";
  let tournamentStage = 0;
  let tournamentStageWon = false;
  let trainingStep = 0;
  let slowMotionTimer = 0;
  let state = "lobby";
  let assetsLoaded = false;
  let paused = false;
  let round = 0;
  let countdown = 0;
  let lastCountdownBeep = 0;
  let roundElapsed = 0;
  let activeRingRadius = 8;
  let suddenDeath = false;
  let resultText = "";
  let accumulator = 0;
  let lastTime = null;
  let totalTime = 0;
  let shake = 0;
  let cheerBoost = 0;
  let confettiTimer = 0;
  let hitStopTimer = 0;
  let snapshots = [];
  let hudSignature = "";
  let scoreRosterSignature = "";
  const framePacer = createFramePacer(60);
  let visualDelta = 0;
  const scoreCardRefs = [];

  const settings = {
    theme: "night",
    ringRadius: 8,
    physicsPreset: "classic",
    roundsToWin: 3,
    cpuDifficulty: "normal",
    muted: false,
    highQuality: true,
    surfaceMode: "clay",
    pickupsEnabled: true,
    fpsLimit: 60
  };

  const pickups = [];
  let pickupSpawnTimer = 6.0;

  const stage = document.getElementById("stage");
  const menu = document.getElementById("main-menu");
  const trainingPanel = document.getElementById("training-panel");
  const trainingText = document.getElementById("training-text");
  const menuProgress = document.getElementById("menu-progress");
  const optionIds = [
    "setting-background",
    "setting-ring-size",
    "setting-physics",
    "setting-rounds",
    "setting-cpu",
    "setting-sound",
    "setting-graphics",
    "setting-surface",
    "setting-pickups",
    "setting-fps",
    "setting-music",
    "setting-sfx",
    "setting-shake",
    "setting-slow",
    "setting-player-name",
    "setting-player-color",
    "setting-hat",
    "setting-celebration"
  ];
  for (let oi = 0; oi < optionIds.length; oi++) {
    const id = optionIds[oi];
    const el = document.getElementById(id);
    if (el && typeof profile.options[id] === "string") {
      const candidate = profile.options[id];
      if (
        el.tagName !== "SELECT" ||
        Array.from(el.options).some(function hasOpt(option) {
          return option.value === candidate;
        })
      ) {
        el.value = candidate;
      }
    }
  }
  const announcement = document.getElementById("announcement");
  const stateText = document.getElementById("state");
  const message = document.getElementById("message");
  const statsLine = document.getElementById("stats-line");
  const eyebrow = document.getElementById("eyebrow");
  const scores = document.getElementById("scores");
  const koFeedEl = document.getElementById("ko-feed");
  const quickPlayButton = document.getElementById("quick-play");
  const padsJoinButton = document.getElementById("pads-join");
  const keyboardButton = document.getElementById("keyboard");
  const keyboard2Button = document.getElementById("keyboard2");
  const botButton = document.getElementById("bot");
  const nextButton = document.getElementById("next");
  const resetButton = document.getElementById("reset");
  const settingsToggle = document.getElementById("settings-toggle");
  const settingsPanel = document.getElementById("settings-panel");
  const bgSelect = document.getElementById("setting-background");
  const ringSelect = document.getElementById("setting-ring-size");
  const physicsSelect = document.getElementById("setting-physics");
  const roundsSelect = document.getElementById("setting-rounds");
  const cpuSelect = document.getElementById("setting-cpu");
  const soundSelect = document.getElementById("setting-sound");
  const graphicsSelect = document.getElementById("setting-graphics");
  const surfaceSelect = document.getElementById("setting-surface");
  const pickupsSelect = document.getElementById("setting-pickups");
  const fpsSelect = document.getElementById("setting-fps");
  const fpsIndicator = document.getElementById("fps-indicator");
  const musicSlider = document.getElementById("setting-music");
  const musicValue = document.getElementById("music-value");
  const roundsTargetEl = document.getElementById("rounds-target");
  const themeTagEl = document.getElementById("theme-tag");
  const pauseButton = document.getElementById("pause-button");
  const pauseOverlay = document.getElementById("pause-overlay");
  const resumeButton = document.getElementById("resume-button");
  const restartRoundButton = document.getElementById("restart-round-button");
  const quitLobbyButton = document.getElementById("quit-lobby-button");
  const controlsPanel = document.getElementById("controls");
  const controlsBody = document.getElementById("controls-body");
  const controlsToggle = document.getElementById("controls-toggle");
  const controlTabs = document.querySelectorAll("[data-ctrl-tab]");
  const controlPanes = document.querySelectorAll("[data-ctrl-pane]");

  const scene = new THREE.Scene();
  const nightSky = createSky("#030616", "#131c38", "#4a3141");
  const daySky = createSky("#2e86de", "#74b9ff", "#dff1ff");
  const minimalSky = new THREE.Color(0x0b1120);
  const sakuraSky = createSky("#6489b2", "#c9c9d6", "#f9d0cc");
  const sunsetSky = createSky("#382d64", "#d46b61", "#f5b874");

  const camera = new THREE.PerspectiveCamera(
    50,
    window.innerWidth / window.innerHeight,
    0.1,
    140
  );
  const cameraBase = new THREE.Vector3(0, 13.5, 19.5);
  camera.position.copy(cameraBase);
  camera.lookAt(0, 0, 0);

  let renderer = null;
  try {
    renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance"
    });
  } catch (firstError) {
    console.warn("Antialiased WebGL failed, retrying without antialias:", firstError);
    renderer = new THREE.WebGLRenderer({ antialias: false });
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.2;
  stage.appendChild(renderer.domElement);

  const hemiLight = new THREE.HemisphereLight(0x91ade8, 0x67442d, 1.1);
  scene.add(hemiLight);

  const sunlight = new THREE.DirectionalLight(0xffdfb0, 2);
  sunlight.position.set(6, 16, 9);
  sunlight.castShadow = true;
  sunlight.shadow.mapSize.set(1536, 1536);
  sunlight.shadow.camera.left = -14;
  sunlight.shadow.camera.right = 14;
  sunlight.shadow.camera.top = 14;
  sunlight.shadow.camera.bottom = -14;
  sunlight.shadow.camera.near = 1;
  sunlight.shadow.camera.far = 50;
  sunlight.shadow.normalBias = 0.03;
  scene.add(sunlight);

  // Overhead warm arena spotlight shining onto the center of the dohyo.
  const centerSpot = new THREE.SpotLight(0xffdca8, 85, 36, Math.PI / 4, 0.55, 1.3);
  centerSpot.position.set(0, 14, -1.5);
  centerSpot.target.position.set(0, 0, 0);
  scene.add(centerSpot);
  scene.add(centerSpot.target);

  // Subtle cool rim light from behind so wrestler silhouettes pop clearly.
  const rimLight = new THREE.DirectionalLight(0x7aa2f7, 0.65);
  rimLight.position.set(0, 8, -16);
  scene.add(rimLight);

  const stars = createStars(scene);
  const world = createPhysicsWorld();
  // Reuse the central application point to avoid allocations during physics steps.
  const forceOrigin = new CANNON.Vec3(0, 0, 0);
  let arena = createArena(scene, world, {
    radius: settings.ringRadius,
    theme: settings.theme,
    highQuality: settings.highQuality
  });

  const dustGeom = new THREE.SphereGeometry(0.16, 6, 5);
  const waveGeom = new THREE.RingGeometry(0.35, 0.52, 24);

  // Pre-allocate pooled particles and shockwaves to eliminate GC stutters.
  for (let i = 0; i < MAX_POOL_PARTICLES; i++) {
    const mesh = new THREE.Mesh(
      dustGeom,
      new THREE.MeshBasicMaterial({
        color: 0xe6ccb2,
        transparent: true,
        opacity: 0
      })
    );
    mesh.visible = false;
    scene.add(mesh);
    particlePool.push({
      mesh: mesh,
      active: false,
      vx: 0,
      vy: 0,
      vz: 0,
      life: 0,
      maxLife: 0.5
    });
  }

  for (let i = 0; i < MAX_POOL_SHOCKWAVES; i++) {
    const mesh = new THREE.Mesh(
      waveGeom,
      new THREE.MeshBasicMaterial({
        color: 0xffd166,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0
      })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.visible = false;
    scene.add(mesh);
    shockwavePool.push({
      mesh: mesh,
      active: false,
      life: 0,
      maxLife: 0.34,
      maxScale: 3.8
    });
  }

  function spawnDustBurst(x, y, z, count, colorHex) {
    let spawned = 0;
    for (let i = 0; i < particlePool.length && spawned < count; i++) {
      const p = particlePool[i];
      if (p.active) {
        continue;
      }
      p.active = true;
      p.mesh.visible = true;
      p.mesh.position.set(x, y, z);
      p.mesh.scale.setScalar(0.6);
      p.mesh.material.color.setHex(colorHex !== undefined ? colorHex : 0xe6ccb2);
      p.mesh.material.opacity = 0.75;

      const angle = Math.random() * Math.PI * 2;
      const speed = 1.5 + Math.random() * 3.5;
      p.vx = Math.cos(angle) * speed;
      p.vy = 1.0 + Math.random() * 2.5;
      p.vz = Math.sin(angle) * speed;
      p.life = 0.35 + Math.random() * 0.22;
      p.maxLife = p.life;
      spawned += 1;
    }
  }

  function spawnShockwave(x, y, z, colorHex, maxScale) {
    for (let i = 0; i < shockwavePool.length; i++) {
      const w = shockwavePool[i];
      if (w.active) {
        continue;
      }
      w.active = true;
      w.mesh.visible = true;
      w.mesh.position.set(x, y, z);
      w.mesh.scale.setScalar(1);
      w.mesh.material.color.setHex(colorHex !== undefined ? colorHex : 0xffd166);
      w.mesh.material.opacity = 0.85;
      w.life = 0.34;
      w.maxLife = 0.34;
      w.maxScale = maxScale || 3.8;
      return;
    }
  }

  function updateEffects(dt) {
    for (let i = 0; i < particlePool.length; i++) {
      const p = particlePool[i];
      if (!p.active) {
        continue;
      }
      p.life -= dt;
      if (p.life <= 0) {
        p.active = false;
        p.mesh.visible = false;
        continue;
      }
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.vy -= 5 * dt;
      const ratio = p.life / p.maxLife;
      p.mesh.scale.setScalar(0.5 + (1 - ratio) * 1.1);
      p.mesh.material.opacity = ratio * 0.75;
    }

    for (let i = 0; i < shockwavePool.length; i++) {
      const w = shockwavePool[i];
      if (!w.active) {
        continue;
      }
      w.life -= dt;
      if (w.life <= 0) {
        w.active = false;
        w.mesh.visible = false;
        continue;
      }
      const progress = 1 - w.life / w.maxLife;
      w.mesh.scale.setScalar(1 + progress * w.maxScale);
      w.mesh.material.opacity = (1 - progress) * 0.8;
    }

    for (let i = koToasts.length - 1; i >= 0; i--) {
      koToasts[i].life -= dt;
      if (koToasts[i].life <= 0) {
        koToasts.splice(i, 1);
        renderKoFeed();
      }
    }
  }

  function pushKoToast(text, isCallout) {
    koToasts.unshift({ text: text, life: isCallout ? 2.4 : 3.5, isCallout: Boolean(isCallout) });
    if (koToasts.length > 5) {
      koToasts.pop();
    }
    renderKoFeed();
  }

  function renderKoFeed() {
    if (!koFeedEl) {
      return;
    }
    koFeedEl.replaceChildren();
    for (let i = 0; i < koToasts.length; i++) {
      const item = document.createElement("div");
      item.className = koToasts[i].isCallout
        ? "ko-toast callout-toast"
        : "ko-toast";
      item.textContent = koToasts[i].text;
      koFeedEl.appendChild(item);
    }
  }

  function applyTheme(theme) {
    if (theme === "day" || theme === "sakura" || theme === "sunset") {
      scene.background =
        theme === "sakura"
          ? sakuraSky
          : theme === "sunset"
            ? sunsetSky
            : daySky;
      scene.fog = new THREE.FogExp2(
        theme === "sunset"
          ? 0xe99777
          : theme === "sakura"
            ? 0xe5cad1
            : 0xa5d8ff,
        0.007
      );
      stars.visible = false;
      hemiLight.color.setHex(0xdbeafe);
      hemiLight.groundColor.setHex(0x8c6d46);
      hemiLight.intensity = 1.25;
      sunlight.color.setHex(0xfff6e5);
      sunlight.intensity = 2.2;
      centerSpot.intensity = 35;
      rimLight.color.setHex(0xffffff);
      rimLight.intensity = 0.45;
      if (themeTagEl) {
        themeTagEl.textContent =
          theme === "sakura"
            ? "SAKURA COURTYARD"
            : theme === "sunset"
              ? "SUNSET FESTIVAL"
              : "THE DAYTIME DOJO";
      }
    } else if (theme === "minimal") {
      scene.background = minimalSky;
      scene.fog = null;
      stars.visible = false;
      hemiLight.color.setHex(0xcbd5e1);
      hemiLight.groundColor.setHex(0x27272a);
      hemiLight.intensity = 1.0;
      sunlight.color.setHex(0xffffff);
      sunlight.intensity = 1.8;
      centerSpot.intensity = 45;
      rimLight.color.setHex(0x94a3b8);
      rimLight.intensity = 0.6;
      if (themeTagEl) {
        themeTagEl.textContent = "MINIMAL ARENA";
      }
    } else {
      const customBg = getCustomNightBackground();
      scene.background = customBg || nightSky;
      scene.fog = customBg ? null : new THREE.FogExp2(0x0b132b, 0.013);
      stars.visible = !customBg;
      hemiLight.color.setHex(0x91ade8);
      hemiLight.groundColor.setHex(0x67442d);
      hemiLight.intensity = 1.1;
      sunlight.color.setHex(0xffdfb0);
      sunlight.intensity = 1.9;
      centerSpot.intensity = 90;
      rimLight.color.setHex(0x7aa2f7);
      rimLight.intensity = 0.7;
      if (themeTagEl) {
        themeTagEl.textContent = "THE NIGHT TOURNAMENT";
      }
    }
  }

  function syncCameraBase() {
    const scale = Math.max(0.85, settings.ringRadius / 8);
    cameraBase.set(0, 13.5 * scale, 19.5 * scale);
  }

  function applySettingsFromUI() {
    const prevRadius = settings.ringRadius;
    const prevTheme = settings.theme;
    const prevQuality = settings.highQuality;
    const prevPhysics = settings.physicsPreset;
    const prevSurface = settings.surfaceMode;
    const prevFps = settings.fpsLimit;

    settings.theme = bgSelect ? bgSelect.value : "night";
    settings.ringRadius = ringSelect ? Number(ringSelect.value) : 8;
    settings.physicsPreset = physicsSelect ? physicsSelect.value : "classic";
    settings.roundsToWin = roundsSelect ? Number(roundsSelect.value) : 3;
    settings.cpuDifficulty = cpuSelect ? cpuSelect.value : "normal";
    settings.muted = soundSelect ? soundSelect.value === "muted" : false;
    settings.highQuality = graphicsSelect ? graphicsSelect.value === "high" : true;
    settings.surfaceMode = surfaceSelect ? surfaceSelect.value : "clay";
    settings.pickupsEnabled = pickupsSelect ? pickupsSelect.value === "on" : true;
    settings.fpsLimit = fpsSelect ? Number(fpsSelect.value) : 60;

    if (settings.fpsLimit !== prevFps) {
      framePacer.setLimit(settings.fpsLimit);
    }
    if (fpsIndicator) {
      fpsIndicator.textContent = settings.fpsLimit
        ? settings.fpsLimit + " FPS CAP"
        : "UNCAPPED";
    }
    if (musicSlider) {
      setMusicVolume(Number(musicSlider.value) / 100);
    }
    if (musicValue && musicSlider) {
      musicValue.textContent = musicSlider.value + "%";
    }

    renderer.setPixelRatio(
      settings.highQuality ? Math.min(window.devicePixelRatio, 1.5) : 1
    );

    setAudioMuted(settings.muted);
    activeRingRadius = settings.ringRadius;

    if (roundsTargetEl) {
      roundsTargetEl.textContent = String(settings.roundsToWin);
    }

    applyTheme(settings.theme);
    applyWorldPreset(world, settings.physicsPreset, settings.surfaceMode);
    syncCameraBase();

    if (
      prevRadius !== settings.ringRadius ||
      prevTheme !== settings.theme ||
      prevQuality !== settings.highQuality ||
      prevSurface !== settings.surfaceMode
    ) {
      destroyArena(scene, world, arena);
      arena = createArena(scene, world, {
        radius: settings.ringRadius,
        theme: settings.theme,
        highQuality: settings.highQuality,
        surfaceMode: settings.surfaceMode
      });
    }

    const preset = getPhysicsPreset(settings.physicsPreset);
    for (let i = 0; i < players.length; i++) {
      players[i].body.mass = preset.mass;
      players[i].body.updateMassProperties();
      players[i].body.linearDamping = preset.linearDamping;
      if (prevRadius !== settings.ringRadius || prevPhysics !== settings.physicsPreset) {
        resetPosition(players[i]);
      }
    }

    updateHud(true);
  }

  function findPlayerByBody(body) {
    for (let i = 0; i < players.length; i++) {
      if (players[i].body === body) {
        return players[i];
      }
    }
    return null;
  }

  function addPlayer(kind, padIndex) {
    if (!assetsLoaded || state !== "lobby" || players.length >= 4) {
      return;
    }
    if (
      (kind === "keyboard" || kind === "keyboard2") &&
      players.some(function isSameKb(p) {
        return p.kind === kind;
      })
    ) {
      return;
    }
    if (
      kind === "gamepad" &&
      players.some(function isSamePad(p) {
        return p.kind === "gamepad" && p.padIndex === padIndex;
      })
    ) {
      return;
    }

    const index = players.length;
    const beltColors = {
      red: 0xe54843,
      blue: 0x3d8cef,
      gold: 0xf0c83d,
      green: 0x51c77b,
      purple: 0xb66de3
    };
    if (index === 0) {
      const colorEl = document.getElementById("setting-player-color");
      const chosen = colorEl ? colorEl.value : "red";
      colors[0] = beltColors[chosen] || beltColors.red;
      cssColors[0] = "#" + colors[0].toString(16).padStart(6, "0");
      const nameEl = document.getElementById("setting-player-name");
      const chosenName = nameEl ? nameEl.value.trim().slice(0, 14) : "";
      playerNames[0] = chosenName || "Virender";
    }
    const preset = getPhysicsPreset(settings.physicsPreset);
    const body = new CANNON.Body({
      mass: preset.mass,
      shape: new CANNON.Sphere(RADIUS),
      material: playerPhysicsMaterial,
      linearDamping: preset.linearDamping,
      angularDamping: 0.9
    });

    const visual = new THREE.Group();
    const model = createSumoWrestler(colors[index], index);
    model.scale.setScalar(0.68);
    model.position.y = -RADIUS;
    visual.add(model);
    visual.add(createLabel(playerNames[index], cssColors[index]));

    // Colored waist band & optional Player 1 headwear make fighters easy to spot on shared GLBs.
    const band = new THREE.Mesh(
      new THREE.TorusGeometry(0.66, 0.065, 8, 32),
      new THREE.MeshStandardMaterial({ color: colors[index], roughness: 0.8 })
    );
    band.rotation.x = Math.PI / 2;
    band.position.y = -0.02;
    visual.add(band);

    if (index === 0) {
      const hatEl = document.getElementById("setting-hat");
      const style = hatEl ? hatEl.value : "none";
      if (style !== "none") {
        const headwear = new THREE.Mesh(
          style === "crown"
            ? new THREE.CylinderGeometry(0.21, 0.25, 0.16, 6)
            : new THREE.TorusGeometry(0.22, 0.035, 6, 20),
          new THREE.MeshStandardMaterial({
            color: style === "crown" ? 0xffca56 : colors[index],
            roughness: 0.7
          })
        );
        if (style === "headband") {
          headwear.rotation.x = Math.PI / 2;
        }
        headwear.position.y = 1.25;
        visual.add(headwear);
      }
    }

    const indicator = new THREE.Mesh(
      new THREE.RingGeometry(0.74, 0.84, 48),
      new THREE.MeshBasicMaterial({
        color: colors[index],
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9
      })
    );
    indicator.rotation.x = -Math.PI / 2;
    indicator.position.y = -RADIUS + 0.08;
    visual.add(indicator);

    const player = {
      index: index,
      name: playerNames[index],
      kind: kind,
      padIndex: padIndex,
      body: body,
      movementForce: new CANNON.Vec3(0, 0, 0),
      visual: visual,
      model: model,
      indicator: indicator,
      score: 0,
      kos: 0,
      dashesUsed: 0,
      out: false,
      cooldown: 0,
      throwCooldown: 0,
      stompCooldown: 0,
      dodgeCooldown: 0,
      slapCooldown: 0,
      dashFlash: 0,
      throwAnim: 0,
      stompAnim: 0,
      dodgeAnim: 0,
      dodgeDir: 1,
      dodgeTimer: 0,
      tsuppariTimer: 0,
      tsuppariTick: 0,
      charging: false,
      chargeTime: 0,
      bracing: false,
      braceStamina: MAX_BRACE_STAMINA,
      stagger: 0,
      knockbackTimer: 0,
      leanPitch: 0,
      leanRoll: 0,
      prevVx: 0,
      prevVz: 0,
      renderPrevX: 0,
      renderPrevY: RADIUS + 0.05,
      renderPrevZ: 0,
      visualYaw: 0,
      dustTimer: 0,
      chankoTimer: 0,
      saltTimer: 0,
      lastHitBy: null,
      lastHitTime: 0,
      walkPhase: 0,
      disconnectTimer: 0,
      facingX: 0,
      facingZ: -1,
      moveX: 0,
      moveZ: 0,
      botTimer: 0,
      reactionTimer: 0,
      cachedBrace: false
    };

    body.addEventListener("collide", function onCollide(event) {
      if (
        state === "playing" &&
        !player.out &&
        event.body.material === playerPhysicsMaterial
      ) {
        const other = findPlayerByBody(event.body);
        if (other && !other.out) {
          player.lastHitBy = other;
          player.lastHitTime = totalTime;
        }

        const speed = Math.abs(event.contact.getImpactVelocityAlongNormal());
        if (speed > 2.6) {
          shake = Math.max(shake, Math.min(0.28, speed * 0.025));
          playCollisionSound(speed / 11);

          const midX = (player.body.position.x + event.body.position.x) * 0.5;
          const midZ = (player.body.position.z + event.body.position.z) * 0.5;
          spawnDustBurst(midX, 0.35, midZ, 6, 0xf4e3c8);

          // Heavy slams trigger a micro hit-stop, shockwave, stagger, and slight lift.
          if (speed > 4.8) {
            cheerBoost = Math.max(cheerBoost, 0.7);
            spawnShockwave(midX, 0.08, midZ, 0xffd166, 4.2);
            if (!player.bracing) {
              player.stagger = Math.max(player.stagger, Math.min(0.45, speed * 0.045));
              player.knockbackTimer = Math.max(player.knockbackTimer, 0.42);
              player.charging = false;
              player.chargeTime = 0;
              // Small vertical bounce makes heavy sumo collisions pop off the clay.
              player.body.velocity.y = Math.max(player.body.velocity.y, 0.4);
            }
          }
          if (speed > 7.0) {
            hitStopTimer = Math.max(hitStopTimer, 0.025);
          }

          if (player.kind === "gamepad") {
            rumbleController(player.padIndex, 130, 0.4, Math.min(1, speed / 11));
          }
        }
      }
    });

    players.push(player);
    world.addBody(body);
    scene.add(visual);
    resetPosition(player);
    updateHud(true);
  }

  function resetPosition(player) {
    const dir = spawnDirs[player.index];
    const spawnDist = 4.2 * (settings.ringRadius / 8);
    const sx = dir[0] * spawnDist;
    const sz = dir[1] * spawnDist;
    const preset = getPhysicsPreset(settings.physicsPreset);

    player.body.mass = preset.mass;
    player.body.updateMassProperties();
    player.body.linearDamping = preset.linearDamping;
    player.body.position.set(sx, RADIUS + 0.05, sz);
    player.body.previousPosition.copy(player.body.position);
    player.body.interpolatedPosition.copy(player.body.position);
    player.body.velocity.setZero();
    player.body.angularVelocity.setZero();
    player.body.force.setZero();
    player.body.torque.setZero();
    player.body.quaternion.set(0, 0, 0, 1);
    player.body.collisionResponse = true;
    player.body.wakeUp();

    const length = Math.hypot(sx, sz) || 1;
    player.facingX = -sx / length;
    player.facingZ = -sz / length;
    player.visualYaw = Math.atan2(player.facingX, player.facingZ);
    player.renderPrevX = sx;
    player.renderPrevY = RADIUS + 0.05;
    player.renderPrevZ = sz;
    player.moveX = 0;
    player.moveZ = 0;
    player.cooldown = 0;
    player.throwCooldown = 0;
    player.stompCooldown = 0;
    player.dodgeCooldown = 0;
    player.slapCooldown = 0;
    player.dashFlash = 0;
    player.throwAnim = 0;
    player.stompAnim = 0;
    player.dodgeAnim = 0;
    player.dodgeTimer = 0;
    player.tsuppariTimer = 0;
    player.tsuppariTick = 0;
    player.charging = false;
    player.chargeTime = 0;
    player.bracing = false;
    player.braceStamina = MAX_BRACE_STAMINA;
    player.stagger = 0;
    player.knockbackTimer = 0;
    player.leanPitch = 0;
    player.leanRoll = 0;
    player.disconnectTimer = 0;
    player.prevVx = 0;
    player.prevVz = 0;
    player.dustTimer = 0;
    player.chankoTimer = 0;
    player.saltTimer = 0;
    player.visual.scale.setScalar(1);
    player.lastHitBy = null;
    player.lastHitTime = 0;
    player.out = false;
    player.visual.visible = true;
  }

  function clearPickups() {
    for (let i = 0; i < pickups.length; i++) {
      scene.remove(pickups[i].mesh);
      pickups[i].mesh.traverse(function disposePickup(obj) {
        if (obj.geometry) {
          obj.geometry.dispose();
        }
        if (obj.material) {
          obj.material.dispose();
        }
      });
    }
    pickups.length = 0;
    pickupSpawnTimer = 6.0;
  }

  function spawnRingPickup() {
    if (!settings.pickupsEnabled || pickups.length >= 2) {
      return;
    }
    const kind = Math.random() < 0.5 ? "chanko" : "salt";
    const angle = Math.random() * Math.PI * 2;
    const dist = Math.random() * Math.max(1.5, activeRingRadius - 2.2);
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist;

    const group = new THREE.Group();
    if (kind === "chanko") {
      const bowl = new THREE.Mesh(
        new THREE.CylinderGeometry(0.44, 0.24, 0.34, 14),
        new THREE.MeshStandardMaterial({
          color: 0xf59e0b,
          emissive: 0xd97706,
          emissiveIntensity: 0.45,
          roughness: 0.35
        })
      );
      const stew = new THREE.Mesh(
        new THREE.SphereGeometry(0.36, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.5),
        new THREE.MeshStandardMaterial({ color: 0xfef3c7, roughness: 0.5 })
      );
      stew.position.y = 0.08;
      group.add(bowl);
      group.add(stew);
    } else {
      const pile = new THREE.Mesh(
        new THREE.ConeGeometry(0.38, 0.55, 8),
        new THREE.MeshStandardMaterial({
          color: 0xe0f2fe,
          emissive: 0x38bdf8,
          emissiveIntensity: 0.55,
          roughness: 0.25
        })
      );
      group.add(pile);
    }

    group.position.set(x, 0.55, z);
    scene.add(group);
    pickups.push({ kind: kind, mesh: group, x: x, z: z });
  }

  function updatePickups(dt) {
    if (state !== "playing" || !settings.pickupsEnabled) {
      return;
    }

    pickupSpawnTimer -= dt;
    if (pickupSpawnTimer <= 0) {
      pickupSpawnTimer = 8.5 + Math.random() * 4.0;
      spawnRingPickup();
    }

    for (let i = pickups.length - 1; i >= 0; i--) {
      const pk = pickups[i];
      pk.mesh.rotation.y += dt * 2.4;
      pk.mesh.position.y = 0.52 + Math.sin(totalTime * 4 + i) * 0.1;

      for (let j = 0; j < players.length; j++) {
        const player = players[j];
        if (player.out) {
          continue;
        }
        const d = Math.hypot(
          player.body.position.x - pk.x,
          player.body.position.z - pk.z
        );
        if (d < 1.1) {
          if (pk.kind === "chanko") {
            player.chankoTimer = 6.0;
            pushKoToast(player.name + " · CHANKO WEIGHT BOOST!", true);
          } else {
            player.saltTimer = 6.0;
            player.cooldown = 0;
            player.throwCooldown = 0;
            player.stompCooldown = 0;
            player.dodgeCooldown = 0;
            player.slapCooldown = 0;
            pushKoToast(player.name + " THUNDER SALT!", true);
          }
          playVictorySound(false);
          spawnShockwave(pk.x, 0.1, pk.z, pk.kind === "chanko" ? 0xf59e0b : 0x38bdf8, 4.0);
          scene.remove(pk.mesh);
          pk.mesh.traverse(function disposeCollected(obj) {
            if (obj.geometry) {
              obj.geometry.dispose();
            }
            if (obj.material) {
              obj.material.dispose();
            }
          });
          pickups.splice(i, 1);
          break;
        }
      }
    }
  }

  function resetLobby() {
    clearPickups();
    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      world.removeBody(player.body);
      scene.remove(player.visual);
      player.visual.traverse(function disposeObject(object) {
        if (object.isSkinnedMesh && object.skeleton) {
          object.skeleton.dispose();
        }
        if (object.userData && object.userData.sharedAsset) {
          return;
        }
        if (object.geometry) {
          object.geometry.dispose();
        }
        if (object.material) {
          const materials = Array.isArray(object.material)
            ? object.material
            : [object.material];
          for (let m = 0; m < materials.length; m++) {
            if (materials[m].map && (!materials[m].map.userData || !materials[m].map.userData.shared)) {
              materials[m].map.dispose();
            }
            if (materials[m].bumpMap && (!materials[m].bumpMap.userData || !materials[m].bumpMap.userData.shared)) {
              materials[m].bumpMap.dispose();
            }
            materials[m].dispose();
          }
        }
      });
    }
    players.length = 0;
    round = 0;
    state = "lobby";
    accumulator = 0;
    suddenDeath = false;
    activeRingRadius = settings.ringRadius;
    updateSuddenDeathVisual(arena, activeRingRadius, false, totalTime);
    updateHud(true);
  }

  function startRound() {
    clearPickups();
    for (let i = 0; i < players.length; i++) {
      resetPosition(players[i]);
    }
    round += 1;
    countdown = 3;
    lastCountdownBeep = 4;
    roundElapsed = 0;
    hitStopTimer = 0;
    suddenDeath = false;
    activeRingRadius = settings.ringRadius;
    updateSuddenDeathVisual(arena, activeRingRadius, false, totalTime);
    accumulator = 0;
    state = "countdown";
    if (settingsPanel) {
      settingsPanel.hidden = true;
    }
    updateHud(true);
  }

  function advance() {
    if (state === "lobby" && players.length >= 2) {
      for (let i = 0; i < players.length; i++) {
        players[i].score = 0;
        players[i].kos = 0;
        players[i].dashesUsed = 0;
      }
      round = 0;
      startRound();
    } else if (state === "round over") {
      if (gameMode === "tournament" && tournamentStageWon) {
        tournamentStageWon = false;
        tournamentStage += 1;
        settings.cpuDifficulty = tournamentStage === 2 ? "normal" : "ruthless";
        for (let i = 0; i < players.length; i++) {
          players[i].score = 0;
        }
      }
      startRound();
    } else if (state === "match over") {
      for (let i = 0; i < players.length; i++) {
        players[i].score = 0;
        players[i].kos = 0;
        players[i].dashesUsed = 0;
      }
      round = 0;
      state = "lobby";
      if (gameMode === "tournament") {
        gameMode = "local";
        applySettingsFromUI();
      }
      suddenDeath = false;
      activeRingRadius = settings.ringRadius;
      updateSuddenDeathVisual(arena, activeRingRadius, false, totalTime);
      for (let i = 0; i < players.length; i++) {
        resetPosition(players[i]);
      }
      updateHud(true);
    }
  }

  function eliminate(player) {
    if (player.out) {
      return;
    }
    player.out = true;
    const closeFinish = players.some(function isCloseFinish(other) {
      return (
        other !== player &&
        !other.out &&
        Math.hypot(other.body.position.x, other.body.position.z) > activeRingRadius - 2.5
      );
    });
    const slowEl = document.getElementById("setting-slow");
    if (closeFinish && (!slowEl || slowEl.value === "on")) {
      slowMotionTimer = 0.32;
    }
    player.bracing = false;
    player.charging = false;
    player.body.collisionResponse = false;
    player.moveX = 0;
    player.moveZ = 0;
    shake = Math.max(shake, 0.28);
    cheerBoost = 1.0;

    playRingOutSound();
    spawnDustBurst(
      player.body.position.x,
      0.2,
      player.body.position.z,
      10,
      colors[player.index]
    );
    spawnShockwave(
      player.body.position.x,
      0.08,
      player.body.position.z,
      colors[player.index],
      4.2
    );

    if (player.kind === "gamepad") {
      rumbleController(player.padIndex, 280, 0.7, 1.0);
    }

    if (player.lastHitBy && totalTime - player.lastHitTime <= 4.0) {
      player.lastHitBy.kos += 1;
      pushKoToast(
        player.lastHitBy.name + " knocked out " + player.name + "!"
      );
    } else {
      pushKoToast(player.name + " fell out of the ring!");
    }
  }

  function finishRound() {
    suddenDeath = false;
    updateSuddenDeathVisual(arena, activeRingRadius, false, totalTime);

    const remaining = players.filter(function isAlive(player) {
      return !player.out;
    });

    if (remaining.length === 1) {
      const winner = remaining[0];
      winner.score += 1;
      if (winner.score >= settings.roundsToWin) {
        if (gameMode === "tournament" && winner.index === 0 && tournamentStage < 3) {
          tournamentStageWon = true;
          resultText = "STAGE " + tournamentStage + " COMPLETE!";
          state = "round over";
          playVictorySound(false);
        } else {
          resultText =
            gameMode === "tournament" && winner.index === 0
              ? "TOURNAMENT CHAMPION!"
              : winner.name.toUpperCase() + " WINS THE MATCH!";
          state = "match over";
          const human = players.find(function findHumanStat(p) {
            return p.kind === "keyboard" || p.kind === "gamepad";
          });
          if (human) {
            profile.stats.matches += 1;
            profile.stats.knockouts += human.kos;
            if (human === winner) {
              profile.stats.wins += 1;
              if (gameMode === "tournament") {
                profile.stats.trophies += 1;
              }
            }
            saveProfile(profile);
            updateMenuProgress();
          }
          playVictorySound(true);
        }
      } else {
        resultText = winner.name.toUpperCase() + " TAKES THE ROUND!";
        state = "round over";
        playVictorySound(false);
      }
    } else {
      resultText = "IT'S A DRAW!";
      state = "round over";
    }
    updateHud(true);
  }

  /**
   * Executes a Tsuppari Dash or Charged Tachiai Rush scaled by chargeRatio (0..1).
   */
  function releaseDash(player, chargeRatio) {
    if (state !== "playing" || player.out || player.cooldown > 0 || player.bracing) {
      player.charging = false;
      player.chargeTime = 0;
      return;
    }

    const preset = getPhysicsPreset(settings.physicsPreset);
    const powerScale = 1.0 + Math.min(1, Math.max(0, chargeRatio)) * 0.75;
    const impulseMag = preset.dashImpulse * powerScale;

    player.body.applyImpulse(
      new CANNON.Vec3(player.facingX * impulseMag, 0, player.facingZ * impulseMag),
      new CANNON.Vec3(0, 0, 0)
    );
    player.cooldown = DASH_COOLDOWN;
    player.dashFlash = 1.0;
    player.charging = false;
    player.chargeTime = 0;
    player.dashesUsed += 1;
    trainingComplete(player, "dash");

    if (chargeRatio > 0.55) {
      pushKoToast(player.name + " CHARGED TACHIAI!", true);
    }

    playDashSound();
    spawnDustBurst(
      player.body.position.x,
      0.18,
      player.body.position.z,
      chargeRatio > 0.5 ? 10 : 6,
      chargeRatio > 0.5 ? 0xffb703 : 0xf4e3c8
    );
    spawnShockwave(
      player.body.position.x,
      0.06,
      player.body.position.z,
      chargeRatio > 0.5 ? 0xffb703 : colors[player.index],
      chargeRatio > 0.5 ? 5.0 : 3.5
    );
  }

  /**
   * Belt Grab & Throw (Uwatenage): grabs a close opponent in front (especially
   * punishing Bracing players) and heaves them in an upward arc outward.
   */
  function performGrabThrow(player) {
    if (
      state !== "playing" ||
      player.out ||
      player.throwCooldown > 0 ||
      player.stagger > 0
    ) {
      return;
    }

    let bestTarget = null;
    let bestScore = Infinity;

    for (let i = 0; i < players.length; i++) {
      const other = players[i];
      if (other === player || other.out) {
        continue;
      }

      const dx = other.body.position.x - player.body.position.x;
      const dz = other.body.position.z - player.body.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist > 2.1) {
        continue;
      }

      const dirDot = (dx * player.facingX + dz * player.facingZ) / (dist || 1);
      if (dist > 1.35 && dirDot < 0.15) {
        continue;
      }

      if (dist < bestScore) {
        bestScore = dist;
        bestTarget = other;
      }
    }

    player.throwCooldown = THROW_COOLDOWN;
    player.throwAnim = 1.0;
    player.charging = false;
    player.chargeTime = 0;
    playThrowSound();

    if (!bestTarget) {
      return;
    }
    trainingComplete(player, "throw");

    const preset = getPhysicsPreset(settings.physicsPreset);
    const dx = bestTarget.body.position.x - player.body.position.x;
    const dz = bestTarget.body.position.z - player.body.position.z;
    const dist = Math.hypot(dx, dz) || 1;
    const dirX = dx / dist;
    const dirZ = dz / dist;

    // Throwing breaks a Bracing wrestler's stance (unless mid-Henka dodge)!
    if (bestTarget.dodgeTimer > 0) {
      pushKoToast(bestTarget.name + " HENKA DODGE!", true);
      return;
    }
    if (bestTarget.bracing) {
      pushKoToast(player.name + " GUARD BREAK!", true);
    }
    bestTarget.bracing = false;
    bestTarget.braceStamina = Math.max(0, bestTarget.braceStamina - 1.2);
    bestTarget.charging = false;
    bestTarget.chargeTime = 0;
    bestTarget.stagger = 0.55;
    bestTarget.knockbackTimer = Math.max(bestTarget.knockbackTimer, 0.55);
    bestTarget.lastHitBy = player;
    bestTarget.lastHitTime = totalTime;

    const throwHoriz = preset.dashImpulse * 1.18;
    bestTarget.body.applyImpulse(
      new CANNON.Vec3(dirX * throwHoriz, 6.2, dirZ * throwHoriz),
      new CANNON.Vec3(0, 0, 0)
    );

    hitStopTimer = Math.max(hitStopTimer, 0.04);
    shake = Math.max(shake, 0.22);
    spawnShockwave(
      bestTarget.body.position.x,
      0.15,
      bestTarget.body.position.z,
      0xffd166,
      4.5
    );
    spawnDustBurst(
      bestTarget.body.position.x,
      0.3,
      bestTarget.body.position.z,
      8,
      0xf4e3c8
    );

    if (player.kind === "gamepad") {
      rumbleController(player.padIndex, 140, 0.4, 0.8);
    }
    if (bestTarget.kind === "gamepad") {
      rumbleController(bestTarget.padIndex, 200, 0.6, 1.0);
    }
  }

  /**
   * Shiko Ground Stomp: slams the clay ring, creating a radial physics shockwave
   * that knocks back and staggers nearby opponents.
   */
  function performShikoStomp(player) {
    if (
      state !== "playing" ||
      player.out ||
      player.stompCooldown > 0 ||
      player.stagger > 0
    ) {
      return;
    }

    player.stompCooldown = STOMP_COOLDOWN;
    player.stompAnim = 1.0;
    trainingComplete(player, "stomp");
    player.charging = false;
    player.chargeTime = 0;

    playStompSound();
    shake = Math.max(shake, 0.2);
    spawnShockwave(
      player.body.position.x,
      0.08,
      player.body.position.z,
      colors[player.index],
      6.0
    );
    spawnDustBurst(
      player.body.position.x,
      0.15,
      player.body.position.z,
      10,
      0xd9a441
    );

    const preset = getPhysicsPreset(settings.physicsPreset);

    for (let i = 0; i < players.length; i++) {
      const other = players[i];
      if (other === player || other.out) {
        continue;
      }

      const dx = other.body.position.x - player.body.position.x;
      const dz = other.body.position.z - player.body.position.z;
      const dist = Math.hypot(dx, dz);

      if (dist <= STOMP_RADIUS && Math.abs(other.body.position.y - player.body.position.y) < 1.2) {
        const falloff = 1 - dist / STOMP_RADIUS;
        const dirX = dist > 0.01 ? dx / dist : player.facingX;
        const dirZ = dist > 0.01 ? dz / dist : player.facingZ;
        const strength = preset.dashImpulse * (0.65 + falloff * 0.65);

        other.body.applyImpulse(
          new CANNON.Vec3(dirX * strength, 3.2 * (0.5 + falloff), dirZ * strength),
          new CANNON.Vec3(0, 0, 0)
        );
        other.charging = false;
        other.chargeTime = 0;
        if (!other.bracing) {
          other.stagger = Math.max(other.stagger, 0.35);
          other.knockbackTimer = Math.max(other.knockbackTimer, 0.42);
        }
        other.lastHitBy = player;
        other.lastHitTime = totalTime;

        if (other.kind === "gamepad") {
          rumbleController(other.padIndex, 160, 0.5, 0.85);
        }
      }
    }

    if (player.kind === "gamepad") {
      rumbleController(player.padIndex, 110, 0.3, 0.6);
    }
  }

  /**
   * Henka Sidestep Dodge (LB / C / K): instant lateral burst perpendicular to
   * facing (or along stick input) with brief dodge frames to juke charging foes.
   */
  function performHenkaDodge(player) {
    if (
      state !== "playing" ||
      player.out ||
      player.dodgeCooldown > 0 ||
      player.stagger > 0
    ) {
      return;
    }

    const preset = getPhysicsPreset(settings.physicsPreset);
    trainingComplete(player, "dodge");
    let sideX = -player.facingZ;
    let sideZ = player.facingX;
    let dirSign = 1;

    if (Math.hypot(player.moveX, player.moveZ) > 0.15) {
      const len = Math.hypot(player.moveX, player.moveZ);
      const cross = player.facingX * player.moveZ - player.facingZ * player.moveX;
      dirSign = cross >= 0 ? 1 : -1;
      sideX = player.moveX / len;
      sideZ = player.moveZ / len;
    } else if (Math.random() < 0.5) {
      dirSign = -1;
      sideX = -sideX;
      sideZ = -sideZ;
    }

    player.charging = false;
    player.chargeTime = 0;
    player.bracing = false;
    player.dodgeCooldown = DODGE_COOLDOWN;
    player.dodgeTimer = 0.24;
    player.dodgeAnim = 1.0;
    player.dodgeDir = dirSign;

    const zipImpulse = preset.dashImpulse * 0.92;
    player.body.applyImpulse(
      new CANNON.Vec3(sideX * zipImpulse, 0.9, sideZ * zipImpulse),
      new CANNON.Vec3(0, 0, 0)
    );

    playDodgeSound();
    spawnDustBurst(
      player.body.position.x,
      0.15,
      player.body.position.z,
      5,
      0x38bdf8
    );
  }

  /**
   * Tsuppari Rapid Palm Flurry (RT / R / L): launches a 3-hit rapid alternating
   * slap combo that drives close opponents backward toward the straw edge.
   */
  function performTsuppariFlurry(player) {
    if (
      state !== "playing" ||
      player.out ||
      player.slapCooldown > 0 ||
      player.stagger > 0
    ) {
      return;
    }

    player.charging = false;
    player.chargeTime = 0;
    player.bracing = false;
    player.slapCooldown = SLAP_COOLDOWN;
    player.tsuppariTimer = 0.36;
    player.tsuppariTick = 0;
  }

  function applyTsuppariHit(player) {
    const preset = getPhysicsPreset(settings.physicsPreset);
    playSlapSound();

    // Small forward lunge step with each palm thrust.
    player.body.applyImpulse(
      new CANNON.Vec3(player.facingX * 1.4, 0, player.facingZ * 1.4),
      new CANNON.Vec3(0, 0, 0)
    );

    for (let i = 0; i < players.length; i++) {
      const other = players[i];
      if (other === player || other.out || other.dodgeTimer > 0) {
        continue;
      }

      const dx = other.body.position.x - player.body.position.x;
      const dz = other.body.position.z - player.body.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 2.0) {
        continue;
      }

      const dot = (dx * player.facingX + dz * player.facingZ) / (dist || 1);
      if (dist > 1.25 && dot < 0.25) {
        continue;
      }

      const slapForce = preset.dashImpulse * 0.45 * (other.bracing ? 0.4 : 1.0);
      other.body.applyImpulse(
        new CANNON.Vec3(player.facingX * slapForce, 0.8, player.facingZ * slapForce),
        new CANNON.Vec3(0, 0, 0)
      );
      other.charging = false;
      other.chargeTime = 0;
      other.stagger = Math.max(other.stagger, 0.16);
      other.knockbackTimer = Math.max(other.knockbackTimer, 0.28);
      other.lastHitBy = player;
      other.lastHitTime = totalTime;

      spawnDustBurst(
        (player.body.position.x + other.body.position.x) * 0.5,
        0.9,
        (player.body.position.z + other.body.position.z) * 0.5,
        3,
        0xffd166
      );
      if (other.kind === "gamepad") {
        rumbleController(other.padIndex, 70, 0.3, 0.55);
      }
    }
  }

  function getPad(index) {
    for (let i = 0; i < snapshots.length; i++) {
      if (snapshots[i].index === index) {
        return snapshots[i];
      }
    }
    return null;
  }

  function updateInputs(dt) {
    const menuOpen = Boolean(menu && !menu.hidden);
    for (let i = 0; i < snapshots.length; i++) {
      const pad = snapshots[i];
      if (pad.a || pad.joinPressed || pad.bPressed || pad.grab || pad.stomp || pad.start) {
        unlockAudio();
      }
      if (menuOpen) {
        if (pad.a || pad.start) {
          beginMode("local");
        }
        continue;
      }
      const existingPlayer = players.find(function findGamepadPlayer(p) {
        return p.kind === "gamepad" && p.padIndex === pad.index;
      });
      if (state === "lobby" && !existingPlayer && (pad.a || pad.joinPressed || pad.start)) {
        addPlayer("gamepad", pad.index);
        setControlsTab("pad");
        continue;
      }
      if (!existingPlayer) {
        if ((state === "round over" || state === "match over") && (pad.a || pad.start)) {
          advance();
        }
        continue;
      }
      const player = existingPlayer;
      if (pad.start && state === "lobby") {
        advance();
      } else if ((pad.a || pad.start) && (state === "round over" || state === "match over")) {
        advance();
      }

      if (pad.bPressed && player.cooldown <= 0 && !player.bracing && !player.stagger) {
        player.charging = true;
        player.chargeTime = 0;
      }
      if (pad.bReleased && player.charging) {
        releaseDash(player, player.chargeTime / MAX_CHARGE_TIME);
      }
      if (pad.grab) {
        performGrabThrow(player);
      }
      if (pad.dodge) {
        performHenkaDodge(player);
      }
      if (pad.stomp) {
        performShikoStomp(player);
      }
      if (pad.slap) {
        performTsuppariFlurry(player);
      }
    }

    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      if (player.out) {
        continue;
      }

      let wantsBrace = false;

      if (player.kind === "gamepad") {
        const pad = getPad(player.padIndex);
        if (!pad) {
          player.moveX = 0;
          player.moveZ = 0;
          if (state === "playing") {
            player.disconnectTimer += dt || 0.016;
            if (player.disconnectTimer >= 2.0) {
              eliminate(player);
            }
          }
        } else {
          player.disconnectTimer = 0;
          player.moveX = pad.x;
          player.moveZ = pad.z;
          wantsBrace = pad.brace;
          if (!pad.bHeld && player.charging) {
            releaseDash(player, player.chargeTime / MAX_CHARGE_TIME);
          }
        }
      } else if (player.kind === "keyboard") {
        const x = (keys.has("KeyD") ? 1 : 0) - (keys.has("KeyA") ? 1 : 0);
        const z = (keys.has("KeyS") ? 1 : 0) - (keys.has("KeyW") ? 1 : 0);
        const len = Math.hypot(x, z) || 1;
        player.moveX = x / len;
        player.moveZ = z / len;
        wantsBrace = keys.has("KeyE");
        if (player.charging && !keys.has("Space") && !keys.has("ShiftLeft")) {
          releaseDash(player, player.chargeTime / MAX_CHARGE_TIME);
        }
      } else if (player.kind === "keyboard2") {
        const x = (keys.has("ArrowRight") ? 1 : 0) - (keys.has("ArrowLeft") ? 1 : 0);
        const z = (keys.has("ArrowDown") ? 1 : 0) - (keys.has("ArrowUp") ? 1 : 0);
        const len = Math.hypot(x, z) || 1;
        player.moveX = x / len;
        player.moveZ = z / len;
        wantsBrace = keys.has("Period") || keys.has("ControlRight");
        if (player.charging && !keys.has("Slash") && !keys.has("ShiftRight")) {
          releaseDash(player, player.chargeTime / MAX_CHARGE_TIME);
        }
      }

      if (player.kind !== "cpu") {
        player.bracing =
          state === "playing" &&
          !player.charging &&
          player.stagger <= 0 &&
          wantsBrace &&
          player.braceStamina > 0.1;

        if (Math.hypot(player.moveX, player.moveZ) > 0.01) {
          const len = Math.hypot(player.moveX, player.moveZ);
          player.facingX = player.moveX / len;
          player.facingZ = player.moveZ / len;
        }
      }
    }
  }

  function updateCpu(player, dt) {
    const profile = CPU_PROFILES[settings.cpuDifficulty] || CPU_PROFILES.normal;
    let target = null;
    let bestDistance = Infinity;

    for (let i = 0; i < players.length; i++) {
      const other = players[i];
      if (other === player || other.out) {
        continue;
      }
      const d = Math.hypot(
        other.body.position.x - player.body.position.x,
        other.body.position.z - player.body.position.z
      );
      if (d < bestDistance) {
        bestDistance = d;
        target = other;
      }
    }

    if (!target) {
      player.moveX = 0;
      player.moveZ = 0;
      player.bracing = false;
      return;
    }

    let dx = target.body.position.x - player.body.position.x;
    let dz = target.body.position.z - player.body.position.z;

    const radius = Math.hypot(player.body.position.x, player.body.position.z);
    const dangerRadius = Math.max(2.0, activeRingRadius - profile.recoveryMargin);
    if (radius > dangerRadius) {
      dx -= player.body.position.x * 1.35;
      dz -= player.body.position.z * 1.35;
    }

    const len = Math.hypot(dx, dz) || 1;
    player.moveX = (dx / len) * profile.speedScale;
    player.moveZ = (dz / len) * profile.speedScale;
    player.facingX = dx / len;
    player.facingZ = dz / len;

    const opponentDashingNear =
      (target.dashFlash > 0.35 || target.charging) &&
      bestDistance < 2.8 &&
      radius > dangerRadius * 0.75 &&
      player.braceStamina > 0.6;
    player.reactionTimer -= dt;
    const decideDefense = player.reactionTimer <= 0;
    if (decideDefense) {
      player.reactionTimer =
        settings.cpuDifficulty === "easy"
          ? 0.35
          : settings.cpuDifficulty === "ruthless"
            ? 0.12
            : 0.22;
      player.cachedBrace = opponentDashingNear && Math.random() < profile.braceChance;
    }
    player.bracing = opponentDashingNear && player.cachedBrace;

    // Sidestep juke when an opponent charges head-on!
    if (
      decideDefense &&
      target.dashFlash > 0.5 &&
      bestDistance < 2.6 &&
      player.dodgeCooldown <= 0 &&
      Math.random() < profile.specialChance * 0.55
    ) {
      performHenkaDodge(player);
    }

    player.botTimer -= dt;
    if (player.botTimer <= 0) {
      player.botTimer = 0.52 + Math.random() * 0.55;
      if (player.bracing || player.stagger > 0) {
        return;
      }

      if (
        bestDistance < 1.95 &&
        player.throwCooldown <= 0 &&
        (target.bracing || Math.random() < profile.specialChance * 0.8)
      ) {
        performGrabThrow(player);
        return;
      }

      if (
        bestDistance < 1.95 &&
        player.slapCooldown <= 0 &&
        Math.random() < profile.specialChance * 0.9
      ) {
        performTsuppariFlurry(player);
        return;
      }

      if (
        bestDistance < 2.9 &&
        player.stompCooldown <= 0 &&
        Math.random() < profile.specialChance * 0.65
      ) {
        performShikoStomp(player);
        return;
      }

      // Otherwise dash (with occasional charged Tachiai on harder difficulties).
      if (
        bestDistance < 3.8 &&
        bestDistance > 1.1 &&
        radius < dangerRadius &&
        player.cooldown <= 0 &&
        Math.random() < profile.dashChance
      ) {
        const cpuCharge =
          settings.cpuDifficulty === "ruthless" && Math.random() < 0.45 ? 0.6 : 0;
        releaseDash(player, cpuCharge);
      }
    }
  }

  function fixedUpdate(dt) {
    // Capture previous physics positions for smooth frame-rate-independent interpolation.
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      p.renderPrevX = p.body.position.x;
      p.renderPrevY = p.body.position.y;
      p.renderPrevZ = p.body.position.z;
    }

    if (state === "countdown") {
      countdown -= dt;
      const ceilVal = Math.max(1, Math.ceil(countdown));
      if (ceilVal < lastCountdownBeep && countdown > 0) {
        lastCountdownBeep = ceilVal;
        playCountdownSound(false);
      }
      if (countdown <= 0) {
        countdown = 0;
        state = "playing";
        playCountdownSound(true);
      }
    }

    const preset = getPhysicsPreset(settings.physicsPreset);

    if (state === "playing") {
      if (gameMode === "training" && players[0]) {
        if (Math.hypot(players[0].moveX, players[0].moveZ) > 0.3) {
          trainingComplete(players[0], "move");
        }
        if (players[0].bracing) {
          trainingComplete(players[0], "brace");
        }
      }
      roundElapsed += dt;
      if (gameMode !== "training" && roundElapsed >= SUDDEN_DEATH_START) {
        suddenDeath = true;
        const minRadius = Math.max(2.6, settings.ringRadius * 0.35);
        activeRingRadius = Math.max(
          minRadius,
          activeRingRadius - SUDDEN_DEATH_SHRINK_SPEED * dt
        );
      }

      for (let i = 0; i < players.length; i++) {
        const player = players[i];
        if (player.out) {
          continue;
        }

        player.cooldown = Math.max(0, player.cooldown - dt);
        player.throwCooldown = Math.max(0, player.throwCooldown - dt);
        player.stompCooldown = Math.max(0, player.stompCooldown - dt);
        player.dodgeCooldown = Math.max(0, player.dodgeCooldown - dt);
        player.slapCooldown = Math.max(0, player.slapCooldown - dt);
        player.dashFlash = Math.max(0, player.dashFlash - dt * 3.5);
        player.throwAnim = Math.max(0, player.throwAnim - dt * 3.2);
        player.stompAnim = Math.max(0, player.stompAnim - dt * 2.8);
        player.dodgeAnim = Math.max(0, player.dodgeAnim - dt * 4.2);
        player.dodgeTimer = Math.max(0, player.dodgeTimer - dt);
        player.stagger = Math.max(0, player.stagger - dt);
        player.knockbackTimer = Math.max(0, player.knockbackTimer - dt);
        player.chankoTimer = Math.max(0, player.chankoTimer - dt);
        player.saltTimer = Math.max(0, player.saltTimer - dt);

        if (player.saltTimer > 0) {
          player.cooldown = Math.max(0, player.cooldown - dt * 0.6);
        }

        if (player.tsuppariTimer > 0) {
          player.tsuppariTimer = Math.max(0, player.tsuppariTimer - dt);
          player.tsuppariTick -= dt;
          if (player.tsuppariTick <= 0) {
            player.tsuppariTick = 0.115;
            applyTsuppariHit(player);
          }
        }

        if (player.charging) {
          player.chargeTime = Math.min(MAX_CHARGE_TIME, player.chargeTime + dt);
        }

        if (player.kind === "cpu") {
          updateCpu(player, dt);
        }

        if (player.bracing && player.braceStamina > 0) {
          player.braceStamina = Math.max(0, player.braceStamina - dt);
          if (player.braceStamina <= 0) {
            player.bracing = false;
          }
        } else {
          player.braceStamina = Math.min(
            MAX_BRACE_STAMINA,
            player.braceStamina + dt * 0.75
          );
        }

        const chankoMult = player.chankoTimer > 0 ? 1.4 : 1.0;
        const desiredMass = (player.bracing ? preset.mass * 2.3 : preset.mass) * chankoMult;
        if (player.body.mass !== desiredMass) {
          player.body.mass = desiredMass;
          player.body.updateMassProperties();
        }
        // Chanko increases mass, not collision radius; keep the visible size honest.
        player.visual.scale.setScalar(1);
        player.body.linearDamping = player.bracing
          ? 0.85
          : player.stagger > 0
            ? 0.18
            : preset.linearDamping;

        const saltSpeedMult = player.saltTimer > 0 ? 1.25 : 1.0;
        const forceScale = (player.stagger > 0
          ? 0.25
          : player.bracing || player.charging
            ? 0.32
            : 1.0) * saltSpeedMult;

        // Limit extreme accumulated impulses. At 120 Hz this also limits how
        // far a body can travel per step, reducing missed player collisions.
        const horizontalSpeed = Math.hypot(player.body.velocity.x, player.body.velocity.z);
        if (horizontalSpeed > MAX_HORIZONTAL_SPEED) {
          const speedScale = MAX_HORIZONTAL_SPEED / horizontalSpeed;
          player.body.velocity.x *= speedScale;
          player.body.velocity.z *= speedScale;
        }

        // Wrestlers can steer slightly in the air, but get real planted footing on clay.
        const grounded = player.body.position.y <= RADIUS + 0.24;
        const traction = grounded ? 1 : 0.35;
        const inputMag = Math.min(1, Math.hypot(player.moveX, player.moveZ));
        const surging =
          player.dashFlash > 0.38 ||
          player.dodgeTimer > 0 ||
          player.knockbackTimer > 0 ||
          player.stagger > 0;

        let driveScale = 1.0;
        if (grounded && settings.surfaceMode !== "ice") {
          const vx = player.body.velocity.x;
          const vz = player.body.velocity.z;
          const cpuScale =
            player.kind === "cpu" ? CPU_PROFILES[settings.cpuDifficulty].speedScale : 1.0;
          const targetWalk =
            preset.maxWalkSpeed *
            saltSpeedMult *
            (player.bracing || player.charging ? 0.38 : 1.0) *
            cpuScale;

          if (!surging) {
            if (inputMag < 0.12) {
              // Plant bare feet firmly into packed clay instead of coasting across the ring.
              const stopRate = player.bracing ? 14.0 : preset.footGrip;
              const damp = Math.exp(-stopRate * dt);
              player.body.velocity.x *= damp;
              player.body.velocity.z *= damp;
            } else {
              const dirX = player.moveX / inputMag;
              const dirZ = player.moveZ / inputMag;
              const vParallel = vx * dirX + vz * dirZ;
              const perpX = vx - vParallel * dirX;
              const perpZ = vz - vParallel * dirZ;

              // Suppress sideways ice-like drift so footwork pivots sharply on clay.
              const perpDamp = Math.exp(-(preset.footGrip * 0.85) * dt);
              const cappedParallel =
                vParallel > targetWalk * inputMag
                  ? vParallel * Math.exp(-(preset.footGrip * 0.45) * dt)
                  : vParallel;

              player.body.velocity.x = cappedParallel * dirX + perpX * perpDamp;
              player.body.velocity.z = cappedParallel * dirZ + perpZ * perpDamp;

              if (vParallel >= targetWalk * inputMag) {
                driveScale = 0;
              }
            }
          } else if (player.knockbackTimer > 0 || player.stagger > 0) {
            // Heavy impacts still slide backward on clay with realistic drag.
            const skidDamp = Math.exp(-2.2 * dt);
            player.body.velocity.x *= skidDamp;
            player.body.velocity.z *= skidDamp;
          }
        }

        player.movementForce.set(
          player.moveX * preset.moveForce * forceScale * traction * driveScale,
          0,
          player.moveZ * preset.moveForce * forceScale * traction * driveScale
        );
        player.body.applyForce(player.movementForce, forceOrigin);

        // Compute physical acceleration for spring-driven body tilt & clay skid dust.
        const ax = (player.body.velocity.x - player.prevVx) / dt;
        const az = (player.body.velocity.z - player.prevVz) / dt;
        player.prevVx = player.body.velocity.x;
        player.prevVz = player.body.velocity.z;

        const forwardAccel = ax * player.facingX + az * player.facingZ;
        const sideAccel = ax * player.facingZ - az * player.facingX;
        const targetPitch = Math.max(-0.35, Math.min(0.35, forwardAccel * 0.012));
        const targetRoll = Math.max(-0.35, Math.min(0.35, sideAccel * 0.012));
        player.leanPitch += (targetPitch - player.leanPitch) * Math.min(1, dt * 10);
        player.leanRoll += (targetRoll - player.leanRoll) * Math.min(1, dt * 10);

        // Emit clay skid dust when pushed fast or teetering near the straw border.
        const distFromCenter = Math.hypot(
          player.body.position.x,
          player.body.position.z
        );
        const speed = Math.hypot(player.body.velocity.x, player.body.velocity.z);
        player.dustTimer -= dt;
        if (
          player.dustTimer <= 0 &&
          player.body.position.y < RADIUS + 0.25 &&
          (speed > 3.6 || distFromCenter > activeRingRadius - 0.55)
        ) {
          player.dustTimer = 0.12;
          spawnDustBurst(
            player.body.position.x,
            0.08,
            player.body.position.z,
            1,
            0xd9a441
          );
        }
      }
    }

    world.step(dt);

    if (state === "playing") {
      // Edge-teetering ring-out: players actually tip/drop off the ring lip (y < -0.55)
      // or pass far beyond the active boundary (+0.55m), making edge saves possible!
      for (let i = 0; i < players.length; i++) {
        const player = players[i];
        if (player.out) {
          continue;
        }
        const radialDist = Math.hypot(
          player.body.position.x,
          player.body.position.z
        );
        const fellOffRing = player.body.position.y < -0.55;
        const crossedSuddenDeath =
          suddenDeath && radialDist > activeRingRadius + 0.2;
        const farOutOfBounds = radialDist > settings.ringRadius + 0.65;

        if (fellOffRing || crossedSuddenDeath || farOutOfBounds) {
          if (gameMode === "training") {
            resetPosition(player);
          } else {
            eliminate(player);
          }
        }
      }

      const alive = players.filter(function isStillIn(player) {
        return !player.out;
      });
      if (gameMode !== "training" && alive.length <= 1) {
        finishRound();
      }
    }
  }

  function syncVisuals(dt, alpha) {
    updateSuddenDeathVisual(arena, activeRingRadius, suddenDeath, totalTime);

    cheerBoost = Math.max(0, cheerBoost - dt * 0.6);
    if (state === "match over") {
      cheerBoost = 1.0;
    }
    updateArenaCrowd(arena, totalTime, cheerBoost);

    let champion = null;
    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      if (!player.out) {
        champion = player;
      }

      // Interpolate between previous and current physics step for buttery 60-144Hz motion.
      const ix =
        player.renderPrevX + (player.body.position.x - player.renderPrevX) * alpha;
      const iy =
        player.renderPrevY + (player.body.position.y - player.renderPrevY) * alpha;
      const iz =
        player.renderPrevZ + (player.body.position.z - player.renderPrevZ) * alpha;
      player.visual.position.set(ix, iy, iz);

      // Smoothly turn facing yaw instead of snapping abruptly.
      const targetYaw = Math.atan2(player.facingX, player.facingZ);
      player.visualYaw = lerpAngle(player.visualYaw, targetYaw, 1 - Math.exp(-dt * 16));
      player.visual.rotation.y = player.visualYaw;

      const size = Math.max(0.05, 1 - player.cooldown / DASH_COOLDOWN);
      player.indicator.scale.set(size, size, 1);
      player.indicator.visible = !player.out;

      const speed = Math.hypot(player.body.velocity.x, player.body.velocity.z);
      player.walkPhase += speed * dt * 2.9;

      animateSumoWrestler(player.model, {
        speed: speed,
        walkPhase: player.walkPhase,
        dashFlash: player.dashFlash,
        chargeRatio: player.charging ? player.chargeTime / MAX_CHARGE_TIME : 0,
        throwAnim: player.throwAnim,
        stompAnim: player.stompAnim,
        dodgeAnim: player.dodgeAnim,
        dodgeDir: player.dodgeDir,
        tsuppariAnim: player.tsuppariTimer > 0 ? 1 : 0,
        stagger: player.stagger,
        bracing: player.bracing,
        leanPitch: player.leanPitch,
        leanRoll: player.leanRoll,
        out: player.out,
        time: totalTime,
        dt: dt
      });
    }

    // Celebrate match winner with confetti bursts and a closer camera spotlight.
    if (state === "match over" && champion) {
      const celEl = document.getElementById("setting-celebration");
      const celebration = celEl ? celEl.value : "confetti";
      if (celebration === "bounce") {
        champion.visual.position.y += Math.abs(Math.sin(totalTime * 6)) * 0.16;
      }
      confettiTimer -= dt;
      if (celebration === "confetti" && confettiTimer <= 0) {
        confettiTimer = 0.22;
        const cHex = colors[Math.floor(Math.random() * colors.length)];
        spawnDustBurst(
          champion.body.position.x + (Math.random() - 0.5) * 1.6,
          champion.body.position.y + 2.5,
          champion.body.position.z + (Math.random() - 0.5) * 1.6,
          4,
          cHex
        );
      }

      const targetCamX = champion.body.position.x * 0.55;
      const targetCamY = 8.2;
      const targetCamZ = champion.body.position.z * 0.55 + 11.5;
      camera.position.lerp(
        new THREE.Vector3(targetCamX, targetCamY, targetCamZ),
        1 - Math.exp(-dt * 3)
      );
      camera.lookAt(champion.body.position.x, 1.0, champion.body.position.z);
      return;
    }

    shake = Math.max(0, shake - dt * 1.3);
    const shakeEl = document.getElementById("setting-shake");
    const shakeAmount = shakeEl && shakeEl.value === "off" ? 0 : shake;
    camera.position.set(
      cameraBase.x + (Math.random() - 0.5) * shakeAmount,
      cameraBase.y + (Math.random() - 0.5) * shakeAmount,
      cameraBase.z + (Math.random() - 0.5) * shakeAmount
    );
    camera.lookAt(0, 0, 0);
  }

  function buildMatchStatsText() {
    if (players.length === 0) {
      return "";
    }
    let topKoPlayer = players[0];
    let totalDashes = 0;
    for (let i = 0; i < players.length; i++) {
      totalDashes += players[i].dashesUsed;
      if (players[i].kos > topKoPlayer.kos) {
        topKoPlayer = players[i];
      }
    }
    return (
      "Top KO: " +
      topKoPlayer.name +
      " (" +
      topKoPlayer.kos +
      ") · Total Dashes: " +
      totalDashes
    );
  }

  function buildScoreboardCard(player) {
    const card = document.createElement("div");
    card.className = "player";
    card.style.setProperty("--color", cssColors[player.index]);

    const topRow = document.createElement("div");
    topRow.className = "player-top";

    const idGroup = document.createElement("div");
    idGroup.className = "player-id";

    const badge = document.createElement("span");
    badge.className = "player-badge";
    badge.textContent = player.name.charAt(0).toUpperCase();

    const meta = document.createElement("div");
    meta.className = "player-meta";

    const nameEl = document.createElement("span");
    nameEl.className = "player-name";
    nameEl.textContent = player.name;

    const kindEl = document.createElement("span");
    kindEl.className = "player-kind";

    const statusEl = document.createElement("span");
    statusEl.className = "player-status";

    meta.append(nameEl, kindEl, statusEl);
    idGroup.append(badge, meta);

    const points = document.createElement("span");
    points.className = "score";

    topRow.append(idGroup, points);

    const barsWrap = document.createElement("div");
    barsWrap.className = "resource-bars";

    const guardRow = document.createElement("div");
    guardRow.className = "resource-row";
    const guardLabel = document.createElement("span");
    guardLabel.className = "resource-label";
    guardLabel.textContent = "GUARD";
    const staminaBar = document.createElement("div");
    staminaBar.className = "stamina-bar";
    const staminaFill = document.createElement("div");
    staminaFill.className = "stamina-fill";
    staminaBar.appendChild(staminaFill);
    guardRow.append(guardLabel, staminaBar);

    const dashRow = document.createElement("div");
    dashRow.className = "resource-row";
    const dashLabel = document.createElement("span");
    dashLabel.className = "resource-label";
    dashLabel.textContent = "DASH";
    const dashBar = document.createElement("div");
    dashBar.className = "stamina-bar";
    const dashFill = document.createElement("div");
    dashFill.className = "dash-fill";
    dashBar.appendChild(dashFill);
    dashRow.append(dashLabel, dashBar);

    barsWrap.append(guardRow, dashRow);

    const pipsRow = document.createElement("div");
    pipsRow.className = "move-pips";
    const pipLabels = [
      { text: "T·Throw", title: "Belt Throw (Y / Q)" },
      { text: "S·Stomp", title: "Shiko Stomp (RB / F)" },
      { text: "H·Dodge", title: "Henka Sidestep (LB / C)" },
      { text: "F·Slap", title: "Tsuppari Flurry (RT / R)" }
    ];
    const pipEls = [];
    for (let m = 0; m < pipLabels.length; m++) {
      const pip = document.createElement("span");
      pip.className = "move-pip pip-ready";
      pip.textContent = pipLabels[m].text;
      pip.title = pipLabels[m].title;
      pipsRow.appendChild(pip);
      pipEls.push(pip);
    }

    card.append(topRow, barsWrap, pipsRow);
    return {
      card: card,
      kindEl: kindEl,
      statusEl: statusEl,
      points: points,
      staminaFill: staminaFill,
      dashFill: dashFill,
      pipEls: pipEls
    };
  }

  function updateHud(force) {
    // Only rebuild #scores DOM nodes when the player list itself changes.
    const rosterSig = players
      .map(function mapRoster(p) {
        return p.index + ":" + p.kind;
      })
      .join("|");

    if (force || rosterSig !== scoreRosterSignature) {
      scoreRosterSignature = rosterSig;
      scoreCardRefs.length = 0;
      scores.replaceChildren();
      for (let i = 0; i < players.length; i++) {
        const ref = buildScoreboardCard(players[i]);
        scoreCardRefs.push(ref);
        scores.appendChild(ref.card);
      }
    }

    // Update resource bars and pips in-place using GPU transform (zero DOM thrashing).
    for (let i = 0; i < players.length; i++) {
      const player = players[i];
      const ref = scoreCardRefs[i];
      if (!ref) {
        continue;
      }

      ref.card.classList.toggle("is-out", player.out);

      const kindLabel =
        player.kind === "dummy"
          ? "PRACTICE DUMMY"
          : player.kind === "cpu"
            ? "CPU"
            : player.kind === "keyboard"
              ? "KB1"
              : player.kind === "keyboard2"
                ? "KB2"
                : "PAD " + (player.padIndex + 1);
      const buffText =
        player.chankoTimer > 0
          ? " · CHANKO"
          : player.saltTimer > 0
            ? " · SALT"
            : "";
      if (ref.kindEl.textContent !== kindLabel + buffText) {
        ref.kindEl.textContent = kindLabel + buffText;
      }

      let statusText = "READY";
      let statusClass = "player-status";
      if (player.out) {
        statusText = "OUT";
        statusClass = "player-status is-out";
      } else if (player.stagger > 0) {
        statusText = "STAGGERED";
        statusClass = "player-status is-staggered";
      } else if (player.charging) {
        statusText = "CHARGING";
        statusClass = "player-status is-charging";
      } else if (player.bracing) {
        statusText = "BRACING";
        statusClass = "player-status is-bracing";
      }
      if (ref.statusEl.textContent !== statusText) {
        ref.statusEl.textContent = statusText;
      }
      if (ref.statusEl.className !== statusClass) {
        ref.statusEl.className = statusClass;
      }

      const won = Math.min(player.score, settings.roundsToWin);
      const left = Math.max(0, settings.roundsToWin - won);
      const orbs = "●".repeat(won) + "○".repeat(left);
      if (ref.points.textContent !== orbs) {
        ref.points.textContent = orbs;
      }

      const guardScale = Math.max(0, Math.min(1, player.braceStamina / MAX_BRACE_STAMINA));
      ref.staminaFill.style.transform = "scaleX(" + guardScale.toFixed(3) + ")";

      const dashScale = Math.max(0, Math.min(1, 1 - player.cooldown / DASH_COOLDOWN));
      ref.dashFill.style.transform = "scaleX(" + dashScale.toFixed(3) + ")";

      const readies = [
        player.throwCooldown <= 0,
        player.stompCooldown <= 0,
        player.dodgeCooldown <= 0,
        player.slapCooldown <= 0
      ];
      for (let m = 0; m < 4; m++) {
        const nextClass = "move-pip " + (readies[m] ? "pip-ready" : "pip-cooling");
        if (ref.pipEls[m].className !== nextClass) {
          ref.pipEls[m].className = nextClass;
        }
      }
    }

    const sdSecondsLeft =
      state === "playing" && !suddenDeath && roundElapsed >= SUDDEN_DEATH_START - 10
        ? Math.max(1, Math.ceil(SUDDEN_DEATH_START - roundElapsed))
        : 0;

    const unjoinedPads = snapshots.filter(function isUnjoinedPad(pad) {
      return !players.some(function isJoined(p) {
        return p.kind === "gamepad" && p.padIndex === pad.index;
      });
    });

    const signature =
      state +
      ":" +
      Math.ceil(countdown) +
      ":" +
      String(suddenDeath) +
      ":" +
      sdSecondsLeft +
      ":" +
      resultText +
      ":" +
      settings.roundsToWin +
      ":" +
      (state === "lobby" ? snapshots.length + ":" + unjoinedPads.length : "") +
      ":" +
      rosterSig;

    if (!force && signature === hudSignature) {
      return;
    }
    hudSignature = signature;

    if (pauseButton) {
      pauseButton.hidden = state !== "playing" && state !== "countdown";
    }
    announcement.classList.toggle("playing", state === "playing");
    announcement.classList.toggle("sudden-death", state === "playing" && suddenDeath);

    if (quickPlayButton) {
      quickPlayButton.hidden = state !== "lobby";
      quickPlayButton.disabled = players.length > 0;
      quickPlayButton.textContent =
        snapshots.length >= 2
          ? "Quick play · " + Math.min(4, snapshots.length) + " Controllers"
          : snapshots.length === 1
            ? "Quick play · PAD + CPU"
            : "Quick play · 1 player";
    }
    if (padsJoinButton) {
      padsJoinButton.hidden = state !== "lobby" || unjoinedPads.length === 0;
      padsJoinButton.disabled = players.length >= 4 || unjoinedPads.length === 0;
      padsJoinButton.textContent =
        unjoinedPads.length === 1
          ? "Join PAD " + (unjoinedPads[0].index + 1)
          : "Join " + unjoinedPads.length + " controllers";
    }
    keyboardButton.hidden = state !== "lobby";
    if (keyboard2Button) {
      keyboard2Button.hidden = state !== "lobby";
    }
    botButton.hidden = state !== "lobby";
    resetButton.hidden = state !== "lobby";
    if (settingsToggle) {
      settingsToggle.hidden = state !== "lobby";
    }
    if (settingsPanel && state !== "lobby") {
      settingsPanel.hidden = true;
    }
    nextButton.hidden = state === "countdown" || state === "playing";

    keyboardButton.disabled =
      players.length >= 4 ||
      players.some(function hasKb1(p) {
        return p.kind === "keyboard";
      });
    if (keyboard2Button) {
      keyboard2Button.disabled =
        players.length >= 4 ||
        players.some(function hasKb2(p) {
          return p.kind === "keyboard2";
        });
    }
    botButton.disabled = players.length >= 4;
    nextButton.disabled = state === "lobby" && players.length < 2;

    if (statsLine) {
      statsLine.hidden = state !== "match over";
      if (state === "match over") {
        statsLine.textContent = buildMatchStatsText();
      }
    }

    if (state === "lobby") {
      eyebrow.textContent = "WELCOME TO THE DOHYO";
      stateText.textContent = "LOBBY";
      if (snapshots.length >= 2) {
        message.textContent =
          snapshots.length +
          " controllers active — press A (or any face button) on each pad to join, then Start!";
      } else if (snapshots.length === 1) {
        message.textContent =
          "1 controller active — press any button on Controller 2 so the browser detects it (or add KB/CPU).";
      } else {
        message.textContent =
          "Press A (or any face button) on each controller to join. Add 2–4 players, then press Start.";
      }
      nextButton.textContent = "Start match";
    } else if (state === "countdown") {
      eyebrow.textContent = "ROUND " + round;
      stateText.textContent = String(Math.max(1, Math.ceil(countdown)));
      message.textContent = "Get ready to rumble!";
    } else if (state === "playing") {
      if (gameMode === "training") {
        stateText.textContent = "PRACTICE ARENA";
      } else if (gameMode === "tournament" && !suddenDeath) {
        stateText.textContent = "TOURNAMENT · STAGE " + tournamentStage + "/3";
      } else if (suddenDeath) {
        stateText.textContent = "ROUND " + round + " · SUDDEN DEATH";
      } else if (sdSecondsLeft > 0) {
        stateText.textContent = "ROUND " + round + " · SD IN " + sdSecondsLeft + "s";
      } else {
        stateText.textContent = "ROUND " + round;
      }
    } else {
      eyebrow.textContent =
        state === "match over" ? "TOURNAMENT COMPLETE" : "ROUND " + round;
      stateText.textContent = resultText;
      message.textContent =
        state === "match over"
          ? buildMatchStatsText() + " · A / Enter returns to lobby."
          : tournamentStageWon
            ? "Next opponent awaits. Press A or Enter."
            : "Press A or Enter to continue.";
      nextButton.textContent =
        state === "match over" ? "Back to lobby" : "Next round";
    }
  }

  function setControlsTab(tabName) {
    for (let i = 0; i < controlTabs.length; i++) {
      const btn = controlTabs[i];
      const active = btn.getAttribute("data-ctrl-tab") === tabName;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    }
    for (let i = 0; i < controlPanes.length; i++) {
      const pane = controlPanes[i];
      pane.hidden = pane.getAttribute("data-ctrl-pane") !== tabName;
    }
  }

  for (let i = 0; i < controlTabs.length; i++) {
    controlTabs[i].addEventListener("click", function onControlTabClick(event) {
      const tab = event.currentTarget.getAttribute("data-ctrl-tab");
      setControlsTab(tab);
      event.currentTarget.blur();
    });
  }

  if (controlsToggle && controlsBody && controlsPanel) {
    controlsToggle.addEventListener("click", function onControlsToggle() {
      const nextHidden = !controlsBody.hidden;
      controlsBody.hidden = nextHidden;
      controlsPanel.classList.toggle("is-collapsed", nextHidden);
      controlsToggle.textContent = nextHidden ? "Show" : "Hide";
      controlsToggle.setAttribute("aria-expanded", String(!nextHidden));
      controlsToggle.blur();
    });
  }

  if (quickPlayButton) {
    quickPlayButton.addEventListener("click", function onQuickPlayClick() {
      unlockAudio();
      if (state !== "lobby" || players.length > 0) {
        return;
      }
      if (snapshots.length >= 2) {
        const count = Math.min(4, snapshots.length);
        for (let i = 0; i < count; i++) {
          addPlayer("gamepad", snapshots[i].index);
        }
        setControlsTab("pad");
      } else if (snapshots.length === 1) {
        addPlayer("gamepad", snapshots[0].index);
        addPlayer("cpu", null);
        setControlsTab("pad");
      } else {
        addPlayer("keyboard", null);
        addPlayer("cpu", null);
        setControlsTab("kb1");
      }
      advance();
      quickPlayButton.blur();
    });
  }

  if (padsJoinButton) {
    padsJoinButton.addEventListener("click", function onPadsJoinClick() {
      unlockAudio();
      if (state !== "lobby") {
        return;
      }
      for (let i = 0; i < snapshots.length && players.length < 4; i++) {
        addPlayer("gamepad", snapshots[i].index);
      }
      setControlsTab("pad");
      padsJoinButton.blur();
    });
  }

  function updateMenuProgress() {
    if (!menuProgress) {
      return;
    }
    menuProgress.textContent =
      "MATCHES " +
      profile.stats.matches +
      "  ·  WINS " +
      profile.stats.wins +
      "  ·  KOs " +
      profile.stats.knockouts +
      "  ·  TROPHIES " +
      profile.stats.trophies +
      (profile.stats.training ? "  ·  TRAINING ✓" : "");
  }

  const lessonNames = ["move", "dash", "brace", "throw", "stomp", "dodge"];

  function lessonHint() {
    if (!trainingText) {
      return;
    }
    const b = profile.bindings;
    function cleanKey(x) {
      return x.replace("Key", "").replace("Space", "SPACE");
    }
    const hints = [
      "Move with " + [b.up, b.left, b.down, b.right].map(cleanKey).join(" / "),
      "Tap " + cleanKey(b.dash) + " to dash",
      "Hold " + cleanKey(b.brace) + " to brace",
      "Get close, face the dummy and press " + cleanKey(b.throw) + " to throw",
      "Press " + cleanKey(b.stomp) + " to stomp",
      "Press " + cleanKey(b.dodge) + " to sidestep"
    ];
    trainingText.textContent =
      trainingStep < hints.length
        ? trainingStep + 1 + "/6  " + hints[trainingStep]
        : "Training complete! Practice freely or exit.";
  }

  function trainingComplete(player, move) {
    if (
      gameMode !== "training" ||
      player !== players[0] ||
      lessonNames[trainingStep] !== move
    ) {
      return;
    }
    trainingStep += 1;
    lessonHint();
    if (trainingStep >= lessonNames.length) {
      profile.stats.training = true;
      saveProfile(profile);
      updateMenuProgress();
    }
  }

  function showMenu() {
    if (state !== "lobby" || !menu) {
      return;
    }
    menu.hidden = false;
    if (trainingPanel) {
      trainingPanel.hidden = true;
    }
    updateMenuProgress();
  }

  function beginMode(mode) {
    if (!assetsLoaded) {
      return;
    }
    resetLobby();
    gameMode = mode;
    tournamentStage = 0;
    tournamentStageWon = false;
    trainingStep = 0;
    if (menu) {
      menu.hidden = true;
    }
    if (trainingPanel) {
      trainingPanel.hidden = true;
    }
    if (mode === "training") {
      addPlayer("keyboard", null);
      addPlayer("dummy", null);
      for (let i = 0; i < players.length; i++) {
        resetPosition(players[i]);
      }
      players[1].body.position.set(0, RADIUS + 0.05, -1.5);
      players[0].body.position.set(0, RADIUS + 0.05, 1.5);
      players[0].renderPrevZ = 1.5;
      players[1].renderPrevZ = -1.5;
      state = "playing";
      round = 1;
      roundElapsed = 0;
      if (trainingPanel) {
        trainingPanel.hidden = false;
      }
      lessonHint();
      setControlsTab("kb1");
      updateHud(true);
    } else if (mode === "tournament") {
      tournamentStage = 1;
      settings.roundsToWin = 1;
      settings.cpuDifficulty = "easy";
      if (roundsTargetEl) {
        roundsTargetEl.textContent = "1";
      }
      addPlayer("keyboard", null);
      addPlayer("cpu", null);
      setControlsTab("kb1");
      advance();
    } else if (mode === "quick") {
      if (snapshots.length >= 2) {
        const count = Math.min(4, snapshots.length);
        for (let i = 0; i < count; i++) {
          addPlayer("gamepad", snapshots[i].index);
        }
        setControlsTab("pad");
      } else if (snapshots.length === 1) {
        addPlayer("gamepad", snapshots[0].index);
        addPlayer("cpu", null);
        setControlsTab("pad");
      } else {
        addPlayer("keyboard", null);
        addPlayer("cpu", null);
        setControlsTab("kb1");
      }
      advance();
    } else if (mode === "settings") {
      if (settingsPanel && settingsToggle) {
        settingsPanel.hidden = false;
        settingsToggle.setAttribute("aria-expanded", "true");
      }
    }
  }

  const menuBindings = [
    ["menu-quick", "quick"],
    ["menu-local", "local"],
    ["menu-training", "training"],
    ["menu-tournament", "tournament"],
    ["menu-settings", "settings"]
  ];
  for (let mi = 0; mi < menuBindings.length; mi++) {
    const btnId = menuBindings[mi][0];
    const modeName = menuBindings[mi][1];
    const btn = document.getElementById(btnId);
    if (btn) {
      btn.addEventListener("click", function onMenuClick(event) {
        unlockAudio();
        beginMode(modeName);
        event.currentTarget.blur();
      });
    }
  }

  const menuOpenBtn = document.getElementById("menu-open");
  if (menuOpenBtn) {
    menuOpenBtn.addEventListener("click", showMenu);
  }
  const trainingExitBtn = document.getElementById("training-exit");
  if (trainingExitBtn) {
    trainingExitBtn.addEventListener("click", function onTrainingExit() {
      if (trainingPanel) {
        trainingPanel.hidden = true;
      }
      resetLobby();
      gameMode = "local";
      applySettingsFromUI();
      showMenu();
    });
  }

  const bindingList = document.getElementById("bindings-list");
  const bindingStatus = document.getElementById("binding-status");
  const bindActions = {
    up: "Move up",
    left: "Move left",
    down: "Move down",
    right: "Move right",
    dash: "Dash",
    brace: "Brace",
    throw: "Throw",
    stomp: "Stomp",
    dodge: "Dodge",
    flurry: "Flurry"
  };
  const allowedKeys = [
    "KeyW", "KeyA", "KeyS", "KeyD", "KeyE", "KeyQ", "KeyF", "KeyC", "KeyR",
    "KeyZ", "KeyX", "KeyT", "KeyG", "KeyV", "KeyB", "KeyY", "KeyU", "KeyI",
    "KeyO", "KeyP", "KeyH", "Space", "ShiftLeft"
  ];

  function renderBindings() {
    if (!bindingList) {
      return;
    }
    bindingList.replaceChildren();
    const actionKeys = Object.keys(bindActions);
    for (let ai = 0; ai < actionKeys.length; ai++) {
      (function makeBindingRow(action) {
        const group = document.createElement("div");
        group.className = "setting-group";
        const label = document.createElement("label");
        label.textContent = bindActions[action];
        label.htmlFor = "bind-" + action;
        const select = document.createElement("select");
        select.id = label.htmlFor;
        for (let ki = 0; ki < allowedKeys.length; ki++) {
          const opt = document.createElement("option");
          opt.value = allowedKeys[ki];
          opt.textContent = allowedKeys[ki]
            .replace("Key", "")
            .replace("ShiftLeft", "Left Shift");
          select.appendChild(opt);
        }
        select.value = profile.bindings[action];
        select.addEventListener("change", function onBindChange() {
          const duplicate = Object.keys(profile.bindings).some(function checkDup(other) {
            return other !== action && profile.bindings[other] === select.value;
          });
          if (duplicate) {
            if (bindingStatus) {
              bindingStatus.textContent = "That key is already assigned. Choose another.";
            }
            select.value = profile.bindings[action];
            return;
          }
          profile.bindings[action] = select.value;
          if (bindingStatus) {
            bindingStatus.textContent = "Controls saved.";
          }
          saveProfile(profile);
          updateControlLabels();
        });
        group.append(label, select);
        bindingList.appendChild(group);
      })(actionKeys[ai]);
    }
  }

  function updateControlLabels() {
    const labels = document.querySelectorAll('[data-ctrl-pane="kb1"] .ctrl-row kbd');
    const b = profile.bindings;
    function pretty(key) {
      return key.replace("Key", "").replace("ShiftLeft", "L-Shift");
    }
    const names = [
      [b.up, b.left, b.down, b.right].map(pretty).join(" "),
      b.dash,
      b.brace,
      b.throw,
      b.stomp,
      b.dodge,
      b.flurry
    ];
    for (let i = 0; i < names.length && i < labels.length; i++) {
      labels[i].textContent = i === 0 ? names[i] : pretty(names[i]);
    }
  }

  const bindingsResetBtn = document.getElementById("bindings-reset");
  if (bindingsResetBtn) {
    bindingsResetBtn.addEventListener("click", function onBindingsReset() {
      profile.bindings = Object.assign({}, DEFAULT_BINDINGS);
      saveProfile(profile);
      if (bindingStatus) {
        bindingStatus.textContent = "Default controls restored.";
      }
      renderBindings();
      updateControlLabels();
    });
  }

  function canonicalKey(code) {
    const actionKeys = Object.keys(DEFAULT_BINDINGS);
    for (let i = 0; i < actionKeys.length; i++) {
      const action = actionKeys[i];
      if (profile.bindings[action] === code) {
        return DEFAULT_BINDINGS[action];
      }
    }
    if (Object.values(DEFAULT_BINDINGS).includes(code)) {
      return "Unassigned";
    }
    return code;
  }

  function saveOptions() {
    for (let i = 0; i < optionIds.length; i++) {
      const el = document.getElementById(optionIds[i]);
      if (el) {
        profile.options[optionIds[i]] = el.value;
      }
    }
    saveProfile(profile);
  }

  for (let oi = 0; oi < optionIds.length; oi++) {
    const optEl = document.getElementById(optionIds[oi]);
    if (optEl) {
      optEl.addEventListener("change", saveOptions);
    }
  }

  const effectsSlider = document.getElementById("setting-sfx");
  function applyEffectsVolume() {
    if (!effectsSlider) {
      return;
    }
    setEffectsVolume(Number(effectsSlider.value) / 100);
    const sfxValEl = document.getElementById("sfx-value");
    if (sfxValEl) {
      sfxValEl.textContent = effectsSlider.value + "%";
    }
  }
  if (effectsSlider) {
    effectsSlider.addEventListener("input", function onSfxInput() {
      applyEffectsVolume();
      saveOptions();
    });
  }
  if (musicSlider) {
    musicSlider.addEventListener("input", saveOptions);
  }
  renderBindings();
  updateControlLabels();
  applyEffectsVolume();
  updateMenuProgress();

  keyboardButton.addEventListener("click", function onKeyboardClick() {
    unlockAudio();
    addPlayer("keyboard", null);
    setControlsTab("kb1");
    keyboardButton.blur();
  });

  if (keyboard2Button) {
    keyboard2Button.addEventListener("click", function onKeyboard2Click() {
      unlockAudio();
      addPlayer("keyboard2", null);
      setControlsTab("kb2");
      keyboard2Button.blur();
    });
  }

  botButton.addEventListener("click", function onBotClick() {
    unlockAudio();
    addPlayer("cpu", null);
    botButton.blur();
  });

  nextButton.addEventListener("click", function onNextClick() {
    unlockAudio();
    advance();
    nextButton.blur();
  });

  resetButton.addEventListener("click", function onResetClick() {
    unlockAudio();
    resetLobby();
    resetButton.blur();
  });

  if (settingsToggle && settingsPanel) {
    settingsToggle.addEventListener("click", function onSettingsToggle() {
      unlockAudio();
      settingsPanel.hidden = !settingsPanel.hidden;
      settingsToggle.setAttribute("aria-expanded", String(!settingsPanel.hidden));
      settingsToggle.blur();
    });
  }

  if (bgSelect) {
    bgSelect.addEventListener("change", applySettingsFromUI);
  }
  if (ringSelect) {
    ringSelect.addEventListener("change", applySettingsFromUI);
  }
  if (physicsSelect) {
    physicsSelect.addEventListener("change", applySettingsFromUI);
  }
  if (roundsSelect) {
    roundsSelect.addEventListener("change", applySettingsFromUI);
  }
  if (cpuSelect) {
    cpuSelect.addEventListener("change", applySettingsFromUI);
  }
  if (soundSelect) {
    soundSelect.addEventListener("change", function onSoundChange() {
      applySettingsFromUI();
      unlockAudio();
    });
  }
  if (graphicsSelect) {
    graphicsSelect.addEventListener("change", applySettingsFromUI);
  }
  if (surfaceSelect) {
    surfaceSelect.addEventListener("change", applySettingsFromUI);
  }
  if (pickupsSelect) {
    pickupsSelect.addEventListener("change", applySettingsFromUI);
  }
  if (fpsSelect) {
    fpsSelect.addEventListener("change", applySettingsFromUI);
  }
  if (musicSlider) {
    musicSlider.addEventListener("input", function onMusicInput() {
      setMusicVolume(Number(musicSlider.value) / 100);
      if (musicValue) {
        musicValue.textContent = musicSlider.value + "%";
      }
      unlockAudio();
    });
  }

  function setPaused(value) {
    if (state !== "playing" && state !== "countdown") {
      return;
    }
    paused = value;
    setMusicPaused(paused);
    framePacer.reset();
    if (pauseOverlay) {
      pauseOverlay.hidden = !paused;
    }
    if (pauseButton) {
      pauseButton.hidden = paused;
    }
    keys.clear();
    for (let i = 0; i < players.length; i++) {
      players[i].charging = false;
      players[i].chargeTime = 0;
    }
    lastTime = null;
    if (paused && resumeButton) {
      resumeButton.focus();
    }
  }

  function restartCurrentRound() {
    paused = false;
    setMusicPaused(false);
    if (pauseOverlay) {
      pauseOverlay.hidden = true;
    }
    round = Math.max(0, round - 1);
    startRound();
  }

  function quitToLobby() {
    if (trainingPanel) {
      trainingPanel.hidden = true;
    }
    gameMode = "local";
    paused = false;
    setMusicPaused(false);
    if (pauseOverlay) {
      pauseOverlay.hidden = true;
    }
    clearPickups();
    for (let i = 0; i < players.length; i++) {
      players[i].score = 0;
      players[i].kos = 0;
      players[i].dashesUsed = 0;
      resetPosition(players[i]);
    }
    round = 0;
    state = "lobby";
    applySettingsFromUI();
    suddenDeath = false;
    activeRingRadius = settings.ringRadius;
    updateSuddenDeathVisual(arena, activeRingRadius, false, totalTime);
    updateHud(true);
    showMenu();
  }

  if (pauseButton) {
    pauseButton.addEventListener("click", function onPauseClick() {
      setPaused(true);
    });
  }
  if (resumeButton) {
    resumeButton.addEventListener("click", function onResumeClick() {
      setPaused(false);
      resumeButton.blur();
    });
  }
  if (restartRoundButton) {
    restartRoundButton.addEventListener("click", function onRestartRoundClick() {
      restartCurrentRound();
      restartRoundButton.blur();
    });
  }
  if (quitLobbyButton) {
    quitLobbyButton.addEventListener("click", function onQuitLobbyClick() {
      quitToLobby();
      quitLobbyButton.blur();
    });
  }

  window.addEventListener("keydown", function onKeyDown(event) {
    if (menu && !menu.hidden) {
      return;
    }
    const code = canonicalKey(event.code);
    if (code === "Escape" && !event.repeat) {
      event.preventDefault();
      setPaused(!paused);
      return;
    }
    if (paused) {
      return;
    }
    const activeTag = document.activeElement && document.activeElement.tagName;
    if (
      activeTag === "SELECT" ||
      activeTag === "INPUT" ||
      (activeTag === "BUTTON" && (code === "Enter" || code === "Space"))
    ) {
      return;
    }
    unlockAudio();
    if (
      [
        "KeyW",
        "KeyA",
        "KeyS",
        "KeyD",
        "KeyE",
        "KeyQ",
        "KeyF",
        "KeyC",
        "KeyR",
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Slash",
        "Period",
        "Comma",
        "KeyM",
        "KeyN",
        "KeyK",
        "KeyL",
        "Semicolon",
        "ShiftLeft",
        "ShiftRight",
        "Enter",
        "Space"
      ].includes(code)
    ) {
      event.preventDefault();
    }
    if (event.repeat) {
      return;
    }
    keys.add(code);

    if (code === "Enter") {
      if (!document.activeElement || document.activeElement.tagName !== "SELECT") {
        advance();
      }
    }

    const kb1 = players.find(function findKb1(p) {
      return p.kind === "keyboard";
    });
    if (kb1) {
      if (code === "ShiftLeft" || code === "Space") {
        if (kb1.cooldown <= 0 && !kb1.bracing && !kb1.stagger) {
          kb1.charging = true;
          kb1.chargeTime = 0;
        }
      } else if (code === "KeyQ") {
        performGrabThrow(kb1);
      } else if (code === "KeyF") {
        performShikoStomp(kb1);
      } else if (code === "KeyC") {
        performHenkaDodge(kb1);
      } else if (code === "KeyR") {
        performTsuppariFlurry(kb1);
      }
    }

    const kb2 = players.find(function findKb2(p) {
      return p.kind === "keyboard2";
    });
    if (kb2) {
      if (code === "ShiftRight" || code === "Slash") {
        if (kb2.cooldown <= 0 && !kb2.bracing && !kb2.stagger) {
          kb2.charging = true;
          kb2.chargeTime = 0;
        }
      } else if (code === "KeyM" || code === "Comma") {
        performGrabThrow(kb2);
      } else if (code === "KeyN" || code === "Semicolon") {
        performShikoStomp(kb2);
      } else if (code === "KeyK") {
        performHenkaDodge(kb2);
      } else if (code === "KeyL") {
        performTsuppariFlurry(kb2);
      }
    }
  });

  window.addEventListener("keyup", function onKeyUp(event) {
    const code = canonicalKey(event.code);
    keys.delete(code);

    if (code === "ShiftLeft" || code === "Space") {
      const kb1 = players.find(function findKb1Rel(p) {
        return p.kind === "keyboard";
      });
      if (kb1 && kb1.charging && !keys.has("ShiftLeft") && !keys.has("Space")) {
        releaseDash(kb1, kb1.chargeTime / MAX_CHARGE_TIME);
      }
    }

    if (code === "ShiftRight" || code === "Slash") {
      const kb2 = players.find(function findKb2Rel(p) {
        return p.kind === "keyboard2";
      });
      if (kb2 && kb2.charging && !keys.has("ShiftRight") && !keys.has("Slash")) {
        releaseDash(kb2, kb2.chargeTime / MAX_CHARGE_TIME);
      }
    }
  });

  window.addEventListener("blur", function onBlur() {
    keys.clear();
    for (let i = 0; i < players.length; i++) {
      players[i].charging = false;
      players[i].chargeTime = 0;
    }
  });

  window.addEventListener("resize", function onResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  document.addEventListener("visibilitychange", function onVisibilityChange() {
    if (document.hidden) {
      if (!paused && (state === "playing" || state === "countdown")) {
        setPaused(true);
      }
      setMusicPaused(true);
    } else {
      setMusicPaused(paused);
      framePacer.reset();
      lastTime = null;
      accumulator = 0;
    }
  });

  applySettingsFromUI();
  if (musicValue && musicSlider) {
    musicValue.textContent = musicSlider.value + "%";
  }
  syncCameraBase();
  updateHud(true);

  const loadingOverlay = document.getElementById("loading-overlay");
  const loadingProgress = document.getElementById("loading-progress");
  const assetNote = document.getElementById("asset-note");
  let loadedStepCount = 0;
  const totalAssetSteps = 7;

  function onAssetStep() {
    loadedStepCount += 1;
    if (loadingProgress) {
      loadingProgress.textContent =
        "Loading 3D wrestler & arena assets (" + loadedStepCount + "/" + totalAssetSteps + ")";
    }
  }

  Promise.all([
    preloadArenaAssets(onAssetStep),
    preloadPlayerModels(onAssetStep)
  ])
    .then(function onAssetsReady() {
      const customArenaFiles = getLoadedArenaAssets();
      const customWrestlers = getLoadedWrestlerAssets();

      if (customArenaFiles.includes("dohyo.glb")) {
        destroyArena(scene, world, arena);
        arena = createArena(scene, world, {
          radius: settings.ringRadius,
          theme: settings.theme,
          highQuality: settings.highQuality,
          surfaceMode: settings.surfaceMode
        });
      }

      if (customArenaFiles.includes("background_night.jpg")) {
        applyTheme(settings.theme);
      }

      const allCustom = customArenaFiles.concat(customWrestlers);
      if (assetNote) {
        assetNote.textContent =
          allCustom.length > 0
            ? "3D Models active: " + allCustom.join(", ")
            : "3D Models: Procedural (drop .glb into public/assets/ to customize)";
      }
    })
    .finally(function hideLoadingOverlay() {
      assetsLoaded = true;
      showMenu();
      if (loadingOverlay) {
        loadingOverlay.hidden = true;
      }
    });

  function animate(time) {
    requestAnimationFrame(animate);
    if (lastTime === null) {
      lastTime = time;
    }
    const delta = Math.min((time - lastTime) / 1000, MAX_DELTA);
    lastTime = time;
    totalTime += delta;

    snapshots = pollControllers();
    for (let i = 0; i < snapshots.length; i++) {
      const pad = snapshots[i];
      if (
        pad.start &&
        (state === "playing" || state === "countdown") &&
        players.some(function isJoinedPad(p) {
          return p.kind === "gamepad" && p.padIndex === pad.index;
        })
      ) {
        setPaused(!paused);
        break;
      }
    }
    if (paused) {
      if (framePacer.shouldRender(time)) {
        renderer.render(scene, camera);
      }
      return;
    }
    updateInputs(delta);

    // Hit-stop briefly freezes physics on massive slams while camera shake continues.
    if (hitStopTimer > 0) {
      hitStopTimer = Math.max(0, hitStopTimer - delta);
    } else {
      const speedFactor = slowMotionTimer > 0 ? 0.42 : 1;
      slowMotionTimer = Math.max(0, slowMotionTimer - delta);
      accumulator += delta * speedFactor;
      while (accumulator >= FIXED_STEP) {
        fixedUpdate(FIXED_STEP);
        accumulator -= FIXED_STEP;
        if (hitStopTimer > 0) {
          break;
        }
      }
    }

    updatePickups(delta);
    updateEffects(delta);
    visualDelta += delta;
    if (framePacer.shouldRender(time)) {
      const alpha = hitStopTimer > 0 ? 1 : Math.min(1, accumulator / FIXED_STEP);
      syncVisuals(Math.min(visualDelta, 0.1), alpha);
      visualDelta = 0;
      updateHud(false);
      renderer.render(scene, camera);
    }
  }

  requestAnimationFrame(animate);
}
