/**
 * arena.js
 *
 * Builds the detailed sumo ring (dohyo) and surrounding stadium graphics:
 * - Procedural broom-swept clay & bump-mapped textures
 * - Woven golden straw rope border (tawara) + side bales & steps
 * - Suspended Shinto canopy (tsuriyane) with purple/red-white drapes & volumetric
 *   spotlight cones shining down onto the ring
 * - Instanced stadium spectators that gently bob and cheer on heavy hits/KOs
 */

import * as THREE from "three";
import * as CANNON from "cannon-es";
import { ringPhysicsMaterial, bumperPhysicsMaterial } from "./physics.js";
import { loadOptionalGlb } from "./players.js";

export const DEFAULT_RING_RADIUS = 8;
export const RING_HEIGHT = 1;

const RING_CENTER_Y = -RING_HEIGHT / 2;
const STADIUM_FLOOR_Y = -1.55;

let customDohyoTemplate = null;
let customNightBgTexture = null;

function loadOptionalTexture(url) {
  return fetch(url, { method: "HEAD" })
    .then(function checkHead(res) {
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || contentType.includes("text/html")) {
        return null;
      }
      return new Promise(function loadPromise(resolve, reject) {
        const loader = new THREE.TextureLoader();
        loader.load(
          url,
          function onLoaded(texture) {
            texture.colorSpace = THREE.SRGBColorSpace;
            resolve(texture);
          },
          undefined,
          function onError(err) {
            reject(err);
          }
        );
      });
    })
    .catch(function ignoreMissingTexture() {
      return null;
    });
}

const ASSET_BASE =
  import.meta && import.meta.env && import.meta.env.BASE_URL
    ? import.meta.env.BASE_URL
    : "./";

/**
 * Preloads optional assets/dohyo.glb and assets/background_night.jpg from public/assets/.
 */
export function preloadArenaAssets(onStepComplete) {
  const dohyoTask = loadOptionalGlb(ASSET_BASE + "assets/dohyo.glb").then(function onDohyo(sceneRoot) {
    if (sceneRoot) {
      customDohyoTemplate = sceneRoot;
    }
    if (onStepComplete) {
      onStepComplete("dohyo.glb", Boolean(sceneRoot));
    }
    return Boolean(sceneRoot);
  });

  const bgTask = loadOptionalTexture(ASSET_BASE + "assets/background_night.jpg").then(function onBg(tex) {
    if (tex) {
      customNightBgTexture = tex;
    }
    if (onStepComplete) {
      onStepComplete("background_night.jpg", Boolean(tex));
    }
    return Boolean(tex);
  });

  return Promise.all([dohyoTask, bgTask]);
}

export function getCustomNightBackground() {
  return customNightBgTexture;
}

export function getLoadedArenaAssets() {
  const list = [];
  if (customDohyoTemplate) {
    list.push("dohyo.glb");
  }
  if (customNightBgTexture) {
    list.push("background_night.jpg");
  }
  return list;
}

/**
 * Generates a broom-swept sandy-clay diffuse texture and matching bump texture.
 */
function createClayTextures() {
  const colorCanvas = document.createElement("canvas");
  colorCanvas.width = 512;
  colorCanvas.height = 512;
  const cCtx = colorCanvas.getContext("2d");

  const bumpCanvas = document.createElement("canvas");
  bumpCanvas.width = 512;
  bumpCanvas.height = 512;
  const bCtx = bumpCanvas.getContext("2d");

  // Warm radial clay gradient (slightly brighter under center spotlight).
  const grad = cCtx.createRadialGradient(256, 256, 20, 256, 256, 256);
  grad.addColorStop(0, "#d49b62");
  grad.addColorStop(0.7, "#c58950");
  grad.addColorStop(1, "#a96e3b");
  cCtx.fillStyle = grad;
  cCtx.fillRect(0, 0, 512, 512);

  bCtx.fillStyle = "#808080";
  bCtx.fillRect(0, 0, 512, 512);

  // Concentric swept-sand broom lines.
  for (let r = 18; r < 250; r += 6) {
    cCtx.strokeStyle =
      r % 12 === 0 ? "rgba(240, 198, 145, 0.14)" : "rgba(130, 78, 38, 0.12)";
    cCtx.lineWidth = 2;
    cCtx.beginPath();
    cCtx.arc(256, 256, r, 0, Math.PI * 2);
    cCtx.stroke();

    bCtx.strokeStyle = r % 12 === 0 ? "rgba(180,180,180,0.22)" : "rgba(90,90,90,0.22)";
    bCtx.lineWidth = 2;
    bCtx.beginPath();
    bCtx.arc(256, 256, r, 0, Math.PI * 2);
    bCtx.stroke();
  }

  // Organic clay grain speckles.
  for (let i = 0; i < 2400; i++) {
    const x = Math.random() * 512;
    const y = Math.random() * 512;
    const rad = 0.8 + Math.random() * 3.5;
    cCtx.fillStyle =
      Math.random() > 0.5 ? "rgba(138, 86, 42, 0.16)" : "rgba(235, 188, 134, 0.14)";
    cCtx.beginPath();
    cCtx.arc(x, y, rad, 0, Math.PI * 2);
    cCtx.fill();

    bCtx.fillStyle = Math.random() > 0.5 ? "rgba(200,200,200,0.25)" : "rgba(65,65,65,0.25)";
    bCtx.beginPath();
    bCtx.arc(x, y, rad, 0, Math.PI * 2);
    bCtx.fill();
  }

  const colorMap = new THREE.CanvasTexture(colorCanvas);
  colorMap.colorSpace = THREE.SRGBColorSpace;
  const bumpMap = new THREE.CanvasTexture(bumpCanvas);

  return { colorMap: colorMap, bumpMap: bumpMap };
}

/**
 * Generates a woven golden straw fiber texture for the tawara border & bales.
 */
function createStrawTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#d9a441";
  ctx.fillRect(0, 0, 256, 128);

  for (let i = 0; i < 160; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 128;
    ctx.strokeStyle =
      Math.random() > 0.5 ? "rgba(160, 108, 24, 0.38)" : "rgba(255, 224, 138, 0.35)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 22, y + 6);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Adds the traditional two white starting lines (shikiri-sen) in the ring center.
 */
function addShikiriLines(ringGroup) {
  const lineMaterial = new THREE.MeshStandardMaterial({
    color: 0xf4efe6,
    roughness: 0.9
  });

  const lineGeom = new THREE.BoxGeometry(0.14, 0.02, 1.45);
  const offsets = [-0.85, 0.85];

  for (let i = 0; i < offsets.length; i++) {
    const line = new THREE.Mesh(lineGeom, lineMaterial);
    line.position.set(offsets[i], RING_HEIGHT / 2 + 0.01, 0);
    line.receiveShadow = true;
    ringGroup.add(line);
  }
}

/**
 * Adds the woven circular straw rope border (tawara) and binding bands.
 */
function addStrawBorder(ringGroup, ringRadius, strawTex) {
  const strawMaterial = new THREE.MeshStandardMaterial({
    map: strawTex,
    roughness: 0.82
  });

  const bindingMaterial = new THREE.MeshStandardMaterial({
    color: 0x99651c,
    roughness: 0.9
  });

  const ropeRadius = ringRadius - 0.14;
  const ropeGeometry = new THREE.TorusGeometry(ropeRadius, 0.22, 12, 56);
  const ropeMesh = new THREE.Mesh(ropeGeometry, strawMaterial);
  ropeMesh.rotation.x = Math.PI / 2;
  ropeMesh.position.y = RING_HEIGHT / 2 + 0.05;
  ropeMesh.castShadow = true;
  ropeMesh.receiveShadow = true;
  ringGroup.add(ropeMesh);

  const wrapCount = Math.max(12, Math.round(ringRadius * 2));
  const wrapGeometry = new THREE.TorusGeometry(0.24, 0.05, 8, 12);

  for (let i = 0; i < wrapCount; i++) {
    const angle = (i / wrapCount) * Math.PI * 2;
    const wrap = new THREE.Mesh(wrapGeometry, bindingMaterial);
    wrap.position.set(
      Math.cos(angle) * ropeRadius,
      RING_HEIGHT / 2 + 0.05,
      Math.sin(angle) * ropeRadius
    );
    wrap.rotation.y = -angle;
    wrap.castShadow = true;
    ringGroup.add(wrap);
  }
}

/**
 * Adds the sloped clay mound skirt, embedded straw bale tabs, and side steps.
 */
function addClayMoundDetails(ringGroup, ringRadius, strawTex) {
  const moundMaterial = new THREE.MeshStandardMaterial({
    color: 0xa66d3f,
    roughness: 0.9,
    flatShading: true
  });

  const strawMaterial = new THREE.MeshStandardMaterial({
    map: strawTex,
    roughness: 0.85
  });

  const moundGeometry = new THREE.CylinderGeometry(
    ringRadius + 0.25,
    ringRadius + 2.6,
    1.35,
    8
  );
  const moundMesh = new THREE.Mesh(moundGeometry, moundMaterial);
  moundMesh.position.y = -0.38;
  moundMesh.rotation.y = Math.PI / 8;
  moundMesh.receiveShadow = true;
  moundMesh.castShadow = true;
  ringGroup.add(moundMesh);

  const baleGeometry = new THREE.BoxGeometry(0.9, 0.95, 0.45);
  const baleOffsets = [-ringRadius * 0.4, 0, ringRadius * 0.4];
  const baleZ = ringRadius + 1.2;

  for (let i = 0; i < baleOffsets.length; i++) {
    const offset = baleOffsets[i];

    const frontBale = new THREE.Mesh(baleGeometry, strawMaterial);
    frontBale.position.set(offset, -0.58, baleZ);
    frontBale.rotation.x = -0.62;
    frontBale.castShadow = true;
    frontBale.receiveShadow = true;
    ringGroup.add(frontBale);

    const backBale = new THREE.Mesh(baleGeometry, strawMaterial);
    backBale.position.set(offset, -0.58, -baleZ);
    backBale.rotation.x = 0.62;
    backBale.castShadow = true;
    backBale.receiveShadow = true;
    ringGroup.add(backBale);
  }

  const stepSides = [-1, 1];
  for (let s = 0; s < stepSides.length; s++) {
    const dir = stepSides[s];
    for (let stepIndex = 0; stepIndex < 3; stepIndex++) {
      const stepGeom = new THREE.BoxGeometry(1.0, 0.34, 1.8);
      const stepMesh = new THREE.Mesh(stepGeom, moundMaterial);
      stepMesh.position.set(
        dir * (ringRadius + 0.7 + stepIndex * 0.65),
        -0.1 - stepIndex * 0.35,
        0
      );
      stepMesh.castShadow = true;
      stepMesh.receiveShadow = true;
      ringGroup.add(stepMesh);
    }
  }
}

/**
 * Adds the iconic overhead Shinto roof canopy (tsuriyane) behind center high
 * enough to frame the upper screen without blocking the ring, plus volumetric
 * spotlight beams shining down onto the clay.
 */
function addCanopyAndSpotlights(backdrop, theme) {
  const isDay = theme === "day" || theme === "sakura" || theme === "sunset";
  const canopy = new THREE.Group();
  canopy.position.set(0, 8.6, -6.2);

  const woodMat = new THREE.MeshStandardMaterial({
    color: 0x3b2214,
    roughness: 0.85,
    flatShading: true
  });

  const roofMat = new THREE.MeshStandardMaterial({
    color: 0x261a16,
    roughness: 0.8,
    flatShading: true
  });

  const drapeColor =
    theme === "sakura"
      ? 0xe879a7
      : theme === "sunset"
        ? 0xd95d39
        : theme === "day"
          ? 0xb91c1c
          : 0x4c2473;

  const drapeMat = new THREE.MeshStandardMaterial({
    color: drapeColor,
    roughness: 0.82
  });

  const goldMat = new THREE.MeshStandardMaterial({
    color: 0xe6af2e,
    roughness: 0.35,
    metalness: 0.45
  });

  // Sloped pyramid temple roof.
  const roof = new THREE.Mesh(new THREE.ConeGeometry(6.8, 2.5, 4), roofMat);
  roof.rotation.y = Math.PI / 4;
  roof.position.y = 1.65;
  canopy.add(roof);

  // Wooden base beam frame.
  const beam = new THREE.Mesh(new THREE.BoxGeometry(8.8, 0.45, 8.8), woodMat);
  beam.position.y = 0.25;
  canopy.add(beam);

  // Front ceremonial curtain & golden tassels hanging beneath the eave.
  const curtain = new THREE.Mesh(new THREE.BoxGeometry(8.2, 1.05, 0.25), drapeMat);
  curtain.position.set(0, -0.42, 4.25);
  canopy.add(curtain);

  const centerTassel = new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.8, 8), goldMat);
  centerTassel.position.set(0, -0.82, 4.4);
  canopy.add(centerTassel);

  const cornerOffsets = [-4.15, 4.15];
  for (let i = 0; i < cornerOffsets.length; i++) {
    const cornerTassel = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.7, 8), goldMat);
    cornerTassel.position.set(cornerOffsets[i], -0.75, 4.35);
    canopy.add(cornerTassel);
  }

  backdrop.add(canopy);

  // Two translucent volumetric spotlight cones beaming down onto the ring.
  const beamMat = new THREE.MeshBasicMaterial({
    color: isDay ? 0xfff8dc : 0xffcc70,
    transparent: true,
    opacity: isDay ? 0.035 : 0.085,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide
  });

  const beamGeom = new THREE.ConeGeometry(4.2, 11.5, 24, 1, true);

  const leftBeam = new THREE.Mesh(beamGeom, beamMat);
  leftBeam.position.set(-2.2, 4.4, -1.8);
  leftBeam.rotation.z = -0.22;
  leftBeam.rotation.x = 0.16;
  backdrop.add(leftBeam);

  const rightBeam = new THREE.Mesh(beamGeom, beamMat);
  rightBeam.position.set(2.2, 4.4, -1.8);
  rightBeam.rotation.z = 0.22;
  rightBeam.rotation.x = 0.16;
  backdrop.add(rightBeam);
}

/**
 * Adds two tiered rows of low-poly stadium spectators using InstancedMesh
 * (only 2 draw calls total) that bob and cheer during action.
 */
function addStadiumCrowd(backdrop, stadiumRadius) {
  const crowdSlots = [];
  const rows = [
    { r: stadiumRadius - 2.3, y: STADIUM_FLOOR_Y + 0.95, count: 36 },
    { r: stadiumRadius - 1.3, y: STADIUM_FLOOR_Y + 2.05, count: 44 }
  ];

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx++) {
    const row = rows[rowIdx];
    for (let i = 0; i < row.count; i++) {
      const angle = (i / row.count) * Math.PI * 2;
      const z = Math.sin(angle) * row.r;
      // Keep the front camera corridor clear.
      if (z > stadiumRadius * 0.45) {
        continue;
      }
      crowdSlots.push({
        x: Math.cos(angle) * row.r,
        y: row.y,
        z: z,
        angle: angle,
        phase: Math.random() * Math.PI * 2
      });
    }
  }

  const torsoGeom = new THREE.CylinderGeometry(0.28, 0.34, 0.72, 7);
  const headGeom = new THREE.SphereGeometry(0.2, 7, 6);

  const torsoMat = new THREE.MeshStandardMaterial({
    color: 0x3b4252,
    roughness: 0.9,
    flatShading: true
  });
  const headMat = new THREE.MeshStandardMaterial({
    color: 0xc49a76,
    roughness: 0.85,
    flatShading: true
  });

  const torsoInst = new THREE.InstancedMesh(torsoGeom, torsoMat, crowdSlots.length);
  const headInst = new THREE.InstancedMesh(headGeom, headMat, crowdSlots.length);

  const palette = [
    new THREE.Color(0x334155),
    new THREE.Color(0x475569),
    new THREE.Color(0x4c1d95),
    new THREE.Color(0x7c2d12),
    new THREE.Color(0x1e3a8a)
  ];

  const dummy = new THREE.Object3D();
  for (let i = 0; i < crowdSlots.length; i++) {
    const slot = crowdSlots[i];
    dummy.position.set(slot.x, slot.y, slot.z);
    dummy.rotation.y = -slot.angle - Math.PI / 2;
    dummy.updateMatrix();
    torsoInst.setMatrixAt(i, dummy.matrix);
    torsoInst.setColorAt(i, palette[i % palette.length]);

    dummy.position.set(slot.x, slot.y + 0.54, slot.z);
    dummy.updateMatrix();
    headInst.setMatrixAt(i, dummy.matrix);
  }

  torsoInst.instanceMatrix.needsUpdate = true;
  if (torsoInst.instanceColor) {
    torsoInst.instanceColor.needsUpdate = true;
  }
  headInst.instanceMatrix.needsUpdate = true;

  backdrop.add(torsoInst);
  backdrop.add(headInst);

  return {
    slots: crowdSlots,
    torsoInst: torsoInst,
    headInst: headInst,
    dummy: dummy
  };
}

/**
 * Builds the surrounding stadium backdrop for "night" or "day" themes.
 */
function createStadiumBackdrop(scene, theme, ringRadius, highQuality) {
  if (theme === "minimal") {
    return null;
  }

  const isDay = theme === "day" || theme === "sakura" || theme === "sunset";
  const backdrop = new THREE.Group();

  const floorGeom = new THREE.CircleGeometry(44, 48);
  const floorMat = new THREE.MeshStandardMaterial({
    color:
      theme === "sakura"
        ? 0x9aaf90
        : theme === "sunset"
          ? 0x9f6250
          : isDay
            ? 0xd2be9e
            : 0x5c3d28,
    roughness: 0.94
  });
  const floor = new THREE.Mesh(floorGeom, floorMat);
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = STADIUM_FLOOR_Y;
  floor.receiveShadow = true;
  backdrop.add(floor);

  const woodMaterial = new THREE.MeshStandardMaterial({
    color: isDay ? 0x704528 : 0x3b2416,
    roughness: 0.88,
    flatShading: true
  });

  const primaryDrapeMaterial = new THREE.MeshStandardMaterial({
    color:
      theme === "sakura"
        ? 0xe879a7
        : theme === "sunset"
          ? 0xd95d39
          : isDay
            ? 0xb91c1c
            : 0x4c2473,
    roughness: 0.85,
    flatShading: true
  });

  const secondaryDrapeMaterial = new THREE.MeshStandardMaterial({
    color: isDay ? 0xf8fafc : 0x4c2473,
    roughness: 0.85,
    flatShading: true
  });

  const goldMaterial = new THREE.MeshStandardMaterial({
    color: 0xe6af2e,
    roughness: 0.45,
    metalness: 0.3,
    flatShading: true
  });

  const lanternMaterial = new THREE.MeshStandardMaterial({
    color: isDay ? 0xfaf0dc : 0xffb347,
    emissive: isDay ? 0x000000 : 0xff7b00,
    emissiveIntensity: isDay ? 0 : 1.7,
    roughness: 0.35
  });

  const stadiumRadius = Math.max(23, ringRadius + 15);
  const wallGeom = new THREE.CylinderGeometry(
    stadiumRadius,
    stadiumRadius,
    8.2,
    24,
    1,
    true
  );
  const wallMat = new THREE.MeshStandardMaterial({
    color: isDay ? 0x5c3a22 : 0x24160f,
    roughness: 0.95,
    side: THREE.BackSide,
    flatShading: true
  });
  const stadiumWall = new THREE.Mesh(wallGeom, wallMat);
  stadiumWall.position.y = STADIUM_FLOOR_Y + 4.1;
  backdrop.add(stadiumWall);

  const eaveGeom = new THREE.TorusGeometry(stadiumRadius - 1.2, 0.45, 6, 24);
  const eaveMesh = new THREE.Mesh(eaveGeom, woodMaterial);
  eaveMesh.rotation.x = Math.PI / 2;
  eaveMesh.position.y = STADIUM_FLOOR_Y + 7.6;
  backdrop.add(eaveMesh);

  const segmentCount = 16;
  const pillarGeom = new THREE.BoxGeometry(0.55, 8.2, 0.55);
  const lanternBodyGeom = new THREE.SphereGeometry(0.52, 8, 6);
  const lanternCapGeom = new THREE.CylinderGeometry(0.28, 0.28, 0.14, 8);
  const drapeGeom = new THREE.BoxGeometry(3.2, 1.15, 0.25);
  const tasselGeom = new THREE.ConeGeometry(0.16, 0.45, 6);

  for (let i = 0; i < segmentCount; i++) {
    const angle = (i / segmentCount) * Math.PI * 2;
    const px = Math.cos(angle) * (stadiumRadius - 0.6);
    const pz = Math.sin(angle) * (stadiumRadius - 0.6);

    const pillar = new THREE.Mesh(pillarGeom, woodMaterial);
    pillar.position.set(px, STADIUM_FLOOR_Y + 4.1, pz);
    pillar.rotation.y = -angle;
    backdrop.add(pillar);

    const lx = Math.cos(angle) * (stadiumRadius - 1.7);
    const lz = Math.sin(angle) * (stadiumRadius - 1.7);

    const lantern = new THREE.Mesh(lanternBodyGeom, lanternMaterial);
    lantern.scale.set(0.85, 1.15, 0.85);
    lantern.position.set(lx, STADIUM_FLOOR_Y + 6.4, lz);
    backdrop.add(lantern);

    const topCap = new THREE.Mesh(lanternCapGeom, woodMaterial);
    topCap.position.set(lx, STADIUM_FLOOR_Y + 7.02, lz);
    backdrop.add(topCap);

    const midAngle = angle + Math.PI / segmentCount;
    const mz = Math.sin(midAngle) * (stadiumRadius - 1.1);
    if (mz < stadiumRadius * 0.62) {
      const mx = Math.cos(midAngle) * (stadiumRadius - 1.1);
      const drapeMat = i % 2 === 0 ? primaryDrapeMaterial : secondaryDrapeMaterial;
      const drape = new THREE.Mesh(drapeGeom, drapeMat);
      drape.position.set(mx, STADIUM_FLOOR_Y + 3.4, mz);
      drape.rotation.y = -midAngle + Math.PI / 2;
      backdrop.add(drape);

      if (!isDay) {
        const tassel = new THREE.Mesh(tasselGeom, goldMaterial);
        tassel.position.set(mx, STADIUM_FLOOR_Y + 2.7, mz);
        backdrop.add(tassel);
      }
    }
  }

  if (!isDay) {
    const leftLanternLight = new THREE.PointLight(0xff8c24, 38, 40, 1.5);
    leftLanternLight.position.set(-14, 4.8, -10);
    backdrop.add(leftLanternLight);

    const rightLanternLight = new THREE.PointLight(0xff8c24, 38, 40, 1.5);
    rightLanternLight.position.set(14, 4.8, -10);
    backdrop.add(rightLanternLight);
  }

  // Extra landmarks distinguish the Sakura Courtyard and Sunset Festival arenas.
  if (theme === "sakura" || theme === "sunset") {
    const postMat = new THREE.MeshStandardMaterial({
      color: theme === "sakura" ? 0xa52f2d : 0x743429,
      flatShading: true
    });
    const gate = new THREE.Group();
    const postGeometry = new THREE.BoxGeometry(0.55, 5, 0.55);
    const sides = [-1, 1];
    for (let s = 0; s < sides.length; s++) {
      const post = new THREE.Mesh(postGeometry, postMat);
      post.position.set(sides[s] * 2.8, 1, 0);
      post.castShadow = true;
      post.receiveShadow = true;
      gate.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(7, 0.55, 0.75), postMat);
    beam.position.y = 3.5;
    beam.castShadow = true;
    beam.receiveShadow = true;
    gate.add(beam);
    gate.position.set(0, 0, -stadiumRadius + 2.6);
    backdrop.add(gate);

    if (theme === "sakura") {
      const trunkMat = new THREE.MeshStandardMaterial({
        color: 0x59403d,
        flatShading: true
      });
      const bloomMat = new THREE.MeshStandardMaterial({
        color: 0xf4a9c6,
        flatShading: true,
        roughness: 0.9
      });
      const trunkGeometry = new THREE.CylinderGeometry(0.22, 0.42, 4.8, 6);
      const bloomGeometry = new THREE.IcosahedronGeometry(2.1, 1);

      for (let s = 0; s < sides.length; s++) {
        const tree = new THREE.Group();
        const trunk = new THREE.Mesh(trunkGeometry, trunkMat);
        trunk.position.y = 0.9;
        trunk.castShadow = true;
        trunk.receiveShadow = true;
        tree.add(trunk);

        const bloom = new THREE.Mesh(bloomGeometry, bloomMat);
        bloom.position.y = 3.7;
        bloom.scale.set(1.5, 0.8, 1);
        bloom.castShadow = true;
        bloom.receiveShadow = true;
        tree.add(bloom);

        tree.position.set(sides[s] * (ringRadius + 5), 0, -ringRadius - 3);
        backdrop.add(tree);
      }
    }
  }

  let crowd = null;
  if (highQuality) {
    addCanopyAndSpotlights(backdrop, theme);
    crowd = addStadiumCrowd(backdrop, stadiumRadius);
  }

  scene.add(backdrop);
  return {
    group: backdrop,
    crowd: crowd
  };
}

/**
 * Creates the visual ring group, stadium backdrop, and static physics body.
 */
export function createArena(scene, world, options) {
  const settings = options || {};
  const ringRadius = settings.radius !== undefined ? settings.radius : DEFAULT_RING_RADIUS;
  const theme = settings.theme || "night";
  const highQuality = settings.highQuality !== undefined ? settings.highQuality : true;
  const surfaceMode = settings.surfaceMode || "clay";

  const ringGroup = new THREE.Group();

  if (customDohyoTemplate && surfaceMode !== "ice") {
    const dohyoClone = customDohyoTemplate.clone();
    const box = new THREE.Box3().setFromObject(dohyoClone);
    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    const footprint = Math.max(size.x, size.z) || 1;
    const scale = (ringRadius * 2.1) / footprint;
    dohyoClone.scale.multiplyScalar(scale);
    dohyoClone.position.set(
      -center.x * scale,
      RING_HEIGHT / 2 - box.max.y * scale,
      -center.z * scale
    );
    dohyoClone.traverse(function markShared(obj) {
      obj.userData.sharedAsset = true;
    });
    ringGroup.add(dohyoClone);
  } else {
    const ringGeometry = new THREE.CylinderGeometry(
      ringRadius,
      ringRadius,
      RING_HEIGHT,
      56
    );

    const clay = createClayTextures();
    const strawTex = createStrawTexture();

    const ringMaterial =
      surfaceMode === "ice"
        ? new THREE.MeshStandardMaterial({
            color: 0xa6e1fa,
            bumpMap: clay.bumpMap,
            bumpScale: 0.015,
            roughness: 0.14,
            metalness: 0.18
          })
        : new THREE.MeshStandardMaterial({
            map: clay.colorMap,
            bumpMap: clay.bumpMap,
            bumpScale: 0.04,
            roughness: 0.88,
            metalness: 0.03
          });

    const ringSurface = new THREE.Mesh(ringGeometry, ringMaterial);
    ringSurface.receiveShadow = true;
    ringSurface.castShadow = false;
    ringGroup.add(ringSurface);

    addShikiriLines(ringGroup);
    addStrawBorder(ringGroup, ringRadius, strawTex);
    addClayMoundDetails(ringGroup, ringRadius, strawTex);
  }

  const dangerGeom = new THREE.RingGeometry(
    Math.max(0.5, ringRadius - 0.25),
    ringRadius,
    64
  );
  const dangerMat = new THREE.MeshBasicMaterial({
    color: 0xff3b30,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.75
  });
  const dangerRing = new THREE.Mesh(dangerGeom, dangerMat);
  dangerRing.rotation.x = -Math.PI / 2;
  dangerRing.position.y = RING_HEIGHT / 2 + 0.025;
  dangerRing.visible = false;
  ringGroup.add(dangerRing);

  // Optional Bumper Pillars arena modifier.
  const bumperBodies = [];
  if (surfaceMode === "pillars") {
    const pillarRadius = 0.55;
    const pillarHeight = 1.6;
    const pillarDist = ringRadius * 0.42;
    const pillarGeom = new THREE.CylinderGeometry(pillarRadius, pillarRadius, pillarHeight, 16);
    const pillarMat = new THREE.MeshStandardMaterial({
      color: 0xd97706,
      roughness: 0.45,
      metalness: 0.25
    });
    const capMat = new THREE.MeshStandardMaterial({
      color: 0xfef3c7,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.35
    });
    const capGeom = new THREE.TorusGeometry(pillarRadius + 0.04, 0.08, 8, 18);

    for (let i = 0; i < 3; i++) {
      const angle = (i / 3) * Math.PI * 2 + Math.PI / 6;
      const px = Math.cos(angle) * pillarDist;
      const pz = Math.sin(angle) * pillarDist;

      const pMesh = new THREE.Mesh(pillarGeom, pillarMat);
      pMesh.position.set(px, RING_HEIGHT / 2 + pillarHeight / 2, pz);
      pMesh.castShadow = true;
      pMesh.receiveShadow = true;
      ringGroup.add(pMesh);

      const cMesh = new THREE.Mesh(capGeom, capMat);
      cMesh.rotation.x = Math.PI / 2;
      cMesh.position.set(px, RING_HEIGHT / 2 + pillarHeight * 0.75, pz);
      ringGroup.add(cMesh);

      const pBody = new CANNON.Body({
        mass: 0,
        shape: new CANNON.Cylinder(pillarRadius, pillarRadius, pillarHeight, 16),
        material: bumperPhysicsMaterial,
        position: new CANNON.Vec3(px, pillarHeight / 2, pz)
      });
      world.addBody(pBody);
      bumperBodies.push(pBody);
    }
  }

  scene.add(ringGroup);

  const backdropData = createStadiumBackdrop(scene, theme, ringRadius, highQuality);

  const ringShape = new CANNON.Cylinder(
    ringRadius,
    ringRadius,
    RING_HEIGHT,
    64
  );

  const ringBody = new CANNON.Body({
    mass: 0,
    shape: ringShape,
    material: ringPhysicsMaterial,
    position: new CANNON.Vec3(0, RING_CENTER_Y, 0)
  });

  world.addBody(ringBody);
  syncArena(ringGroup, ringBody);

  return {
    mesh: ringGroup,
    backdrop: backdropData ? backdropData.group : null,
    crowd: backdropData ? backdropData.crowd : null,
    dangerRing: dangerRing,
    body: ringBody,
    bumperBodies: bumperBodies,
    radius: ringRadius,
    height: RING_HEIGHT,
    theme: theme,
    surfaceMode: surfaceMode
  };
}

/**
 * Animates stadium spectators gently cheering (faster during intense hits/KOs).
 */
export function updateArenaCrowd(arena, timeSec, cheerBoost) {
  if (!arena || !arena.crowd) {
    return;
  }

  const crowd = arena.crowd;
  const speed = 2.5 + cheerBoost * 8.0;
  const amp = 0.04 + cheerBoost * 0.14;

  for (let i = 0; i < crowd.slots.length; i++) {
    const slot = crowd.slots[i];
    const bob = Math.abs(Math.sin(timeSec * speed + slot.phase)) * amp;

    crowd.dummy.position.set(slot.x, slot.y + bob, slot.z);
    crowd.dummy.rotation.y = -slot.angle - Math.PI / 2;
    crowd.dummy.updateMatrix();
    crowd.torsoInst.setMatrixAt(i, crowd.dummy.matrix);

    crowd.dummy.position.set(slot.x, slot.y + 0.54 + bob * 1.15, slot.z);
    crowd.dummy.updateMatrix();
    crowd.headInst.setMatrixAt(i, crowd.dummy.matrix);
  }

  crowd.torsoInst.instanceMatrix.needsUpdate = true;
  crowd.headInst.instanceMatrix.needsUpdate = true;
}

/**
 * Updates the pulsing Sudden Death safe-zone ring on top of the dohyo.
 */
export function updateSuddenDeathVisual(arena, activeRadius, isActive, timeSec) {
  if (!arena || !arena.dangerRing) {
    return;
  }

  arena.dangerRing.visible = Boolean(isActive);
  if (!isActive) {
    return;
  }

  const ratio = Math.max(0.2, activeRadius / arena.radius);
  arena.dangerRing.scale.set(ratio, ratio, 1);
  arena.dangerRing.material.opacity = 0.55 + Math.sin(timeSec * 8) * 0.25;
}

/**
 * Removes an existing arena's meshes and physics body.
 */
export function destroyArena(scene, world, arena) {
  if (!arena) {
    return;
  }

  // Rebuilding a scene must release geometries, materials, and canvas textures.
  const geometries = new Set();
  const materials = new Set();
  const textures = new Set();

  function collect(object) {
    if (object.userData && object.userData.sharedAsset) {
      return;
    }
    if (object.geometry) {
      geometries.add(object.geometry);
    }
    if (object.material) {
      const list = Array.isArray(object.material)
        ? object.material
        : [object.material];
      for (let i = 0; i < list.length; i++) {
        const material = list[i];
        materials.add(material);
        const values = Object.values(material);
        for (let v = 0; v < values.length; v++) {
          if (values[v] && values[v].isTexture) {
            textures.add(values[v]);
          }
        }
      }
    }
  }

  if (arena.mesh) {
    arena.mesh.traverse(collect);
    scene.remove(arena.mesh);
  }
  if (arena.backdrop) {
    arena.backdrop.traverse(collect);
    scene.remove(arena.backdrop);
  }
  for (const texture of textures) {
    texture.dispose();
  }
  for (const material of materials) {
    material.dispose();
  }
  for (const geometry of geometries) {
    geometry.dispose();
  }
  if (arena.body) {
    world.removeBody(arena.body);
  }
  if (arena.bumperBodies) {
    for (let i = 0; i < arena.bumperBodies.length; i++) {
      world.removeBody(arena.bumperBodies[i]);
    }
  }
}

/**
 * Copies the physics body's position and rotation onto the Three.js ring group.
 */
export function syncArena(ringMesh, ringBody) {
  ringMesh.position.copy(ringBody.position);
  ringMesh.quaternion.copy(ringBody.quaternion);
}
