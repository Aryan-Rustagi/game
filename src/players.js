/**
 * players.js
 *
 * Builds a realistic, sculpted 3D sumo wrestler (rikishi) using Three.js
 * LatheGeometry muscle profiles, procedural skin & woven-silk mawashi textures,
 * detailed facial anatomy + oicho-mage hair, articulated hands/toes, and a
 * natural slightly crouched sumo stance. Also provides loadOptionalGlb() for
 * custom .glb models placed in public/assets/.
 */

import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone as cloneSkinned } from "three/examples/jsm/utils/SkeletonUtils.js";

const ASSET_BASE =
  import.meta && import.meta.env && import.meta.env.BASE_URL
    ? import.meta.env.BASE_URL
    : "./";

export const SUMO_GLB_PATHS = [
  ASSET_BASE + "assets/sumo_red.glb",
  ASSET_BASE + "assets/sumo_blue.glb",
  ASSET_BASE + "assets/sumo_yellow.glb",
  ASSET_BASE + "assets/sumo_green.glb"
];

const DEFAULT_WRESTLER_GLB_URL = new URL(
  "../assets/sumo-wrestler-character.glb",
  import.meta.url
).href;

let defaultGlbWrestlerTemplate = null;
const customWrestlerTemplates = [null, null, null, null];

/**
 * Loads a GLTF/GLB URL directly with Three.js GLTFLoader and enables shadows.
 */
function loadGlbDirect(url) {
  return new Promise(function loadPromise(resolve, reject) {
    const loader = new GLTFLoader();
    loader.load(
      url,
      function onLoaded(gltf) {
        const root = gltf.scene;
        root.traverse(function enableShadows(child) {
          if (child.isMesh) {
            child.castShadow = true;
            child.receiveShadow = true;
            child.userData.sharedAsset = true;
            child.userData.sharedWrestlerAsset = true;
          }
        });
        resolve(root);
      },
      undefined,
      function onError(err) {
        reject(err);
      }
    );
  });
}

/**
 * Optional helper for loading custom .glb models from public/assets/.
 * Checks MIME type first so Vite's SPA fallback doesn't feed HTML into GLTFLoader.
 */
export function loadOptionalGlb(url) {
  return fetch(url, { method: "HEAD" })
    .then(function checkHead(res) {
      const contentType = res.headers.get("content-type") || "";
      if (!res.ok || contentType.includes("text/html")) {
        return null;
      }
      return loadGlbDirect(url);
    })
    .catch(function ignoreMissingAsset() {
      return null;
    });
}

function smoothstep01(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Automatically converts an unrigged static wrestler mesh (like sumo-wrestler-character.glb)
 * into a 10-bone Three.js SkinnedMesh so arms, forearms, hands, thighs, shins, and feet
 * animate cleanly without altering any shared assets on disk.
 */
function autoRigStaticWrestler(sceneRoot) {
  let hasExistingSkinned = false;
  const staticMeshes = [];

  sceneRoot.traverse(function inspect(obj) {
    if (obj.isSkinnedMesh && obj.skeleton && obj.skeleton.bones.length > 0) {
      hasExistingSkinned = true;
    } else if (obj.isMesh && obj.geometry && obj.geometry.attributes.position) {
      staticMeshes.push(obj);
    }
  });

  if (hasExistingSkinned || staticMeshes.length !== 1) {
    return;
  }

  const mesh = staticMeshes[0];
  const parent = mesh.parent;
  if (!parent) {
    return;
  }

  const geometry = mesh.geometry;
  const posAttr = geometry.attributes.position;
  if (!geometry.boundingBox) {
    geometry.computeBoundingBox();
  }

  const box = geometry.boundingBox;
  const minY = box.min.y;
  const sizeY = box.max.y - box.min.y;
  if (!Number.isFinite(sizeY) || sizeY <= 0.001) {
    return;
  }

  const cx = (box.min.x + box.max.x) * 0.5;
  const cz = (box.min.z + box.max.z) * 0.5;
  const halfH = sizeY * 0.5;

  // Bone order:
  // 0 pelvis, 1 spine,
  // 2 leftArm (-X shoulder), 3 leftForearm (-X elbow/hand),
  // 4 rightArm (+X shoulder), 5 rightForearm (+X elbow/hand),
  // 6 leftLeg (-X hip), 7 leftShin (-X knee/foot),
  // 8 rightLeg (+X hip), 9 rightShin (+X knee/foot)
  const skinIndices = new Uint16Array(posAttr.count * 4);
  const skinWeights = new Float32Array(posAttr.count * 4);

  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i);
    const y = posAttr.getY(i);
    const z = posAttr.getZ(i);

    const nx = (x - cx) / halfH;
    const ny = (y - minY) / sizeY;
    const nz = (z - cz) / halfH;
    const ax = Math.abs(nx);

    // Legs sit below ny = 0.30 and outside |nx| = 0.32 (leaving center mawashi apron anchored).
    const legY = 1 - smoothstep01(0.24, 0.32, ny);
    const legX = smoothstep01(0.28, 0.38, ax);
    const wLeg = legY * legX;
    const shinFrac = 1 - smoothstep01(0.11, 0.21, ny);

    // Arms & forward hands occupy outer X above ny = 0.31 up to shoulder height ny = 0.79.
    const shoulderT = smoothstep01(0.56, 0.72, ny);
    let innerX = 0.42 - 0.09 * shoulderT;
    if (ny < 0.48 && nz > 0.12) {
      innerX = Math.min(innerX, 0.36);
    }
    const armX = smoothstep01(innerX - 0.04, innerX + 0.05, ax);
    const armTop = 1 - smoothstep01(0.75, 0.83, ny);
    const armBot = smoothstep01(0.30, 0.35, ny);
    const wArm = armX * armTop * armBot * (1 - wLeg);
    const forearmFrac = 1 - smoothstep01(0.47, 0.57, ny);

    const torsoRemain = Math.max(0, 1 - wLeg - wArm);
    const wSpine = torsoRemain * smoothstep01(0.40, 0.54, ny);
    const wPelvis = Math.max(0, torsoRemain - wSpine);

    const armBone = nx < 0 ? 2 : 4;
    const forearmBone = nx < 0 ? 3 : 5;
    const legBone = nx < 0 ? 6 : 8;
    const shinBone = nx < 0 ? 7 : 9;

    const pairs = [];
    if (wPelvis > 0.0001) {
      pairs.push([0, wPelvis]);
    }
    if (wSpine > 0.0001) {
      pairs.push([1, wSpine]);
    }
    if (wArm * (1 - forearmFrac) > 0.0001) {
      pairs.push([armBone, wArm * (1 - forearmFrac)]);
    }
    if (wArm * forearmFrac > 0.0001) {
      pairs.push([forearmBone, wArm * forearmFrac]);
    }
    if (wLeg * (1 - shinFrac) > 0.0001) {
      pairs.push([legBone, wLeg * (1 - shinFrac)]);
    }
    if (wLeg * shinFrac > 0.0001) {
      pairs.push([shinBone, wLeg * shinFrac]);
    }

    pairs.sort(function byWeightDesc(a, b) {
      return b[1] - a[1];
    });

    let sum = 0;
    const base = i * 4;
    for (let k = 0; k < 4 && k < pairs.length; k++) {
      skinIndices[base + k] = pairs[k][0];
      skinWeights[base + k] = pairs[k][1];
      sum += pairs[k][1];
    }
    if (sum > 0) {
      for (let k = 0; k < 4; k++) {
        skinWeights[base + k] /= sum;
      }
    } else {
      skinIndices[base] = 0;
      skinWeights[base] = 1;
    }
  }

  geometry.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(skinIndices, 4));
  geometry.setAttribute("skinWeight", new THREE.Float32BufferAttribute(skinWeights, 4));

  const pelvis = new THREE.Bone();
  pelvis.name = "pelvis";
  pelvis.position.set(cx, minY + 0.36 * sizeY, cz);

  const spine = new THREE.Bone();
  spine.name = "spine";
  spine.position.set(0, 0.18 * sizeY, 0);
  pelvis.add(spine);

  const leftArm = new THREE.Bone();
  leftArm.name = "leftArm";
  leftArm.position.set(-0.37 * halfH, 0.18 * sizeY, 0);
  spine.add(leftArm);

  const leftForearm = new THREE.Bone();
  leftForearm.name = "leftForearm";
  leftForearm.position.set(-0.18 * halfH, -0.18 * sizeY, 0.02 * halfH);
  leftArm.add(leftForearm);

  const rightArm = new THREE.Bone();
  rightArm.name = "rightArm";
  rightArm.position.set(0.37 * halfH, 0.18 * sizeY, 0);
  spine.add(rightArm);

  const rightForearm = new THREE.Bone();
  rightForearm.name = "rightForearm";
  rightForearm.position.set(0.18 * halfH, -0.18 * sizeY, 0.02 * halfH);
  rightArm.add(rightForearm);

  const leftLeg = new THREE.Bone();
  leftLeg.name = "leftLeg";
  leftLeg.position.set(-0.46 * halfH, -0.05 * sizeY, 0.04 * halfH);
  pelvis.add(leftLeg);

  const leftShin = new THREE.Bone();
  leftShin.name = "leftShin";
  leftShin.position.set(0, -0.14 * sizeY, 0.02 * halfH);
  leftLeg.add(leftShin);

  const rightLeg = new THREE.Bone();
  rightLeg.name = "rightLeg";
  rightLeg.position.set(0.46 * halfH, -0.05 * sizeY, 0.04 * halfH);
  pelvis.add(rightLeg);

  const rightShin = new THREE.Bone();
  rightShin.name = "rightShin";
  rightShin.position.set(0, -0.14 * sizeY, 0.02 * halfH);
  rightLeg.add(rightShin);

  const bones = [
    pelvis,
    spine,
    leftArm,
    leftForearm,
    rightArm,
    rightForearm,
    leftLeg,
    leftShin,
    rightLeg,
    rightShin
  ];

  const skinnedMesh = new THREE.SkinnedMesh(geometry, mesh.material);
  skinnedMesh.name = mesh.name;
  skinnedMesh.position.copy(mesh.position);
  skinnedMesh.quaternion.copy(mesh.quaternion);
  skinnedMesh.scale.copy(mesh.scale);
  skinnedMesh.castShadow = true;
  skinnedMesh.receiveShadow = true;
  skinnedMesh.userData.sharedAsset = true;
  skinnedMesh.userData.sharedWrestlerAsset = true;

  skinnedMesh.add(pelvis);
  parent.remove(mesh);
  parent.add(skinnedMesh);

  // Bind at identity so later uniform parent normalization scaling stays exact.
  skinnedMesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  skeleton.calculateInverses();
  skinnedMesh.bind(skeleton, new THREE.Matrix4());
}

/**
 * Normalizes a loaded GLB scene so its height is 2.65 units (1.80 after outer 0.68 scale)
 * with its feet centered at x = 0, z = 0 and grounded at y = 0.
 */
function normalizeWrestlerGlbTemplate(sceneRoot) {
  autoRigStaticWrestler(sceneRoot);

  const box = new THREE.Box3().setFromObject(sceneRoot);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  if (!Number.isFinite(size.y) || size.y <= 0.001) {
    return null;
  }

  const targetHeight = 2.65;
  const scale = targetHeight / size.y;
  const wrapper = new THREE.Group();
  sceneRoot.scale.multiplyScalar(scale);
  sceneRoot.position.set(
    -center.x * scale,
    -box.min.y * scale,
    -center.z * scale
  );
  wrapper.add(sceneRoot);
  return wrapper;
}

/**
 * Preloads the bundled sumo-wrestler-character.glb plus optional per-slot overrides
 * (sumo_red/blue/yellow/green.glb from public/assets/) in parallel.
 */
export function preloadPlayerModels(onStepComplete) {
  const tasks = [];

  tasks.push(
    loadGlbDirect(DEFAULT_WRESTLER_GLB_URL)
      .then(function onDefaultLoaded(sceneRoot) {
        defaultGlbWrestlerTemplate = normalizeWrestlerGlbTemplate(sceneRoot);
        if (onStepComplete) {
          onStepComplete("sumo-wrestler-character.glb", Boolean(defaultGlbWrestlerTemplate));
        }
        return Boolean(defaultGlbWrestlerTemplate);
      })
      .catch(function onDefaultFailed(err) {
        console.warn("Could not load bundled wrestler model; using procedural fallback.", err);
        defaultGlbWrestlerTemplate = null;
        if (onStepComplete) {
          onStepComplete("sumo-wrestler-character.glb", false);
        }
        return false;
      })
  );

  for (let i = 0; i < SUMO_GLB_PATHS.length; i++) {
    tasks.push(
      (function loadSlot(slotIndex) {
        return loadOptionalGlb(SUMO_GLB_PATHS[slotIndex]).then(function onTemplate(sceneRoot) {
          if (sceneRoot) {
            customWrestlerTemplates[slotIndex] = normalizeWrestlerGlbTemplate(sceneRoot);
          }
          if (onStepComplete) {
            onStepComplete(SUMO_GLB_PATHS[slotIndex], Boolean(sceneRoot));
          }
          return Boolean(sceneRoot);
        });
      })(i)
    );
  }
  return Promise.all(tasks);
}

/**
 * Returns the filenames of any custom/bundled wrestler .glb models currently loaded.
 */
export function getLoadedWrestlerAssets() {
  const loaded = [];
  if (defaultGlbWrestlerTemplate) {
    loaded.push("sumo-wrestler-character.glb");
  }
  for (let i = 0; i < customWrestlerTemplates.length; i++) {
    if (customWrestlerTemplates[i]) {
      loaded.push(SUMO_GLB_PATHS[i].split("/").pop());
    }
  }
  return loaded;
}

let cachedSkinTexture = null;
let cachedSilkBump = null;

/**
 * Generates a subtle organic skin texture with warm tone variation so skin
 * highlights naturally under arena spotlights instead of looking like plastic.
 */
function getSkinTexture() {
  if (cachedSkinTexture) {
    return cachedSkinTexture;
  }

  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext("2d");

  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, "#ebaa7e");
  grad.addColorStop(0.5, "#e29869");
  grad.addColorStop(1, "#d58657");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * 256;
    const y = Math.random() * 256;
    const r = 0.6 + Math.random() * 2.2;
    ctx.fillStyle =
      Math.random() > 0.5 ? "rgba(255, 224, 200, 0.09)" : "rgba(170, 92, 52, 0.08)";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.shared = true;
  cachedSkinTexture = tex;
  return tex;
}

/**
 * Generates a woven heavy silk twill bump map for the sumo mawashi belt.
 */
function getSilkBumpTexture() {
  if (cachedSilkBump) {
    return cachedSilkBump;
  }

  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, 128, 128);

  ctx.strokeStyle = "#b8b8b8";
  ctx.lineWidth = 2;
  for (let i = -128; i < 256; i += 6) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + 128, 128);
    ctx.stroke();
  }

  ctx.strokeStyle = "#5a5a5a";
  ctx.lineWidth = 1.5;
  for (let i = -128; i < 256; i += 6) {
    ctx.beginPath();
    ctx.moveTo(i + 128, 0);
    ctx.lineTo(i, 128);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 2);
  tex.userData.shared = true;
  cachedSilkBump = tex;
  return tex;
}

function makePart(geometry, material, x, y, z) {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.position.set(x, y, z);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

/**
 * Helper to create an organic LatheGeometry muscle segment from [radius, y] pairs.
 */
function makeLatheSegment(profilePairs, radialSegments) {
  const points = [];
  for (let i = 0; i < profilePairs.length; i++) {
    points.push(new THREE.Vector2(profilePairs[i][0], profilePairs[i][1]));
  }
  return new THREE.LatheGeometry(points, radialSegments || 18);
}

/**
 * Builds an articulated, sculpted 3D sumo wrestler facing +Z with feet at y = 0.
 */
export function createSumoWrestler(color, slotIndex) {
  const wrestler = new THREE.Group();
  const bodyGroup = new THREE.Group();
  wrestler.add(bodyGroup);

  // Use a slot override from public/assets/ if present, otherwise the bundled GLB character.
  const activeGlbTemplate =
    slotIndex !== undefined &&
    customWrestlerTemplates[slotIndex] !== null &&
    customWrestlerTemplates[slotIndex] !== undefined
      ? customWrestlerTemplates[slotIndex]
      : defaultGlbWrestlerTemplate;

  if (activeGlbTemplate) {
    const customClone = cloneSkinned(activeGlbTemplate);
    const rigBones = {};
    customClone.traverse(function markSharedAndCollectBones(obj) {
      obj.userData.sharedAsset = true;
      obj.userData.sharedWrestlerAsset = true;
      if (obj.isBone && obj.name) {
        rigBones[obj.name] = obj;
      }
    });
    bodyGroup.add(customClone);

    const braceAura = new THREE.Mesh(
      new THREE.SphereGeometry(1.36, 16, 12),
      new THREE.MeshBasicMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.24,
        wireframe: true
      })
    );
    braceAura.position.set(0, 1.25, 0);
    braceAura.visible = false;
    wrestler.add(braceAura);

    const chargeAura = new THREE.Mesh(
      new THREE.TorusGeometry(1.15, 0.1, 10, 28),
      new THREE.MeshBasicMaterial({
        color: 0xffb703,
        transparent: true,
        opacity: 0.75
      })
    );
    chargeAura.rotation.x = Math.PI / 2;
    chargeAura.position.set(0, 0.2, 0);
    chargeAura.visible = false;
    wrestler.add(chargeAura);

    wrestler.userData.parts = {
      bodyGroup: bodyGroup,
      braceAura: braceAura,
      chargeAura: chargeAura,
      rigBones: rigBones,
      isCustomGlb: true
    };
    return wrestler;
  }

  const mawashiHex = color !== undefined ? color : 0xd62828;
  const skinTex = getSkinTexture();
  const silkBump = getSilkBumpTexture();

  const skinMaterial = new THREE.MeshStandardMaterial({
    map: skinTex,
    roughness: 0.52,
    metalness: 0.03
  });

  const skinWarmMaterial = new THREE.MeshStandardMaterial({
    color: 0xd68456,
    roughness: 0.56,
    metalness: 0.03
  });

  const blushMaterial = new THREE.MeshStandardMaterial({
    color: 0xe27e68,
    roughness: 0.6
  });

  const hairMaterial = new THREE.MeshStandardMaterial({
    color: 0x151519,
    roughness: 0.24,
    metalness: 0.12
  });

  const hairTieMaterial = new THREE.MeshStandardMaterial({
    color: 0xf4efe6,
    roughness: 0.55
  });

  const eyeWhiteMaterial = new THREE.MeshStandardMaterial({
    color: 0xf8fafc,
    roughness: 0.22
  });

  const eyeGlintMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff
  });

  const lipMaterial = new THREE.MeshStandardMaterial({
    color: 0xad5d47,
    roughness: 0.6
  });

  const mawashiMaterial = new THREE.MeshStandardMaterial({
    color: mawashiHex,
    bumpMap: silkBump,
    bumpScale: 0.025,
    roughness: 0.55,
    metalness: 0.08
  });

  // --- Sculpted Organic Torso & Heavy Sumo Belly ---
  const torsoGeom = makeLatheSegment(
    [
      [0.01, 0.66],
      [0.6, 0.69],
      [0.78, 0.86],
      [0.85, 1.06],
      [0.86, 1.28],
      [0.84, 1.48],
      [0.87, 1.62],
      [0.64, 1.76],
      [0.36, 1.86],
      [0.32, 1.98],
      [0.01, 2.02]
    ],
    22
  );
  const torso = makePart(torsoGeom, skinMaterial, 0, 0, 0);
  torso.scale.set(1.08, 1.0, 0.92);
  bodyGroup.add(torso);

  // Broad upper-back trapezius & deltoid fullness.
  const traps = makePart(
    new THREE.SphereGeometry(0.74, 18, 12),
    skinMaterial,
    0,
    1.68,
    -0.06
  );
  traps.scale.set(1.18, 0.45, 0.82);
  bodyGroup.add(traps);

  // Sculpted pectoral muscles.
  const pecGeom = new THREE.SphereGeometry(0.38, 16, 12);
  const leftPec = makePart(pecGeom, skinMaterial, -0.34, 1.51, 0.45);
  leftPec.scale.set(1.05, 0.72, 0.68);
  bodyGroup.add(leftPec);

  const rightPec = makePart(pecGeom, skinMaterial, 0.34, 1.51, 0.45);
  rightPec.scale.set(1.05, 0.72, 0.68);
  bodyGroup.add(rightPec);

  // Heavy overhanging sumo belly + deep navel fold.
  const belly = makePart(
    new THREE.SphereGeometry(0.83, 22, 16),
    skinMaterial,
    0,
    1.13,
    0.18
  );
  belly.scale.set(1.06, 0.84, 0.98);
  bodyGroup.add(belly);

  const navel = makePart(
    new THREE.SphereGeometry(0.055, 10, 8),
    skinWarmMaterial,
    0,
    1.07,
    0.98
  );
  navel.scale.set(1.1, 0.75, 0.3);
  bodyGroup.add(navel);

  // --- Detailed Silk Mawashi Belt, Rope Waistband, Sagari Cords & Back Knot ---
  const beltGeom = makeLatheSegment(
    [
      [0.77, 0.68],
      [0.86, 0.78],
      [0.89, 0.92],
      [0.86, 1.03],
      [0.8, 1.04]
    ],
    24
  );
  const belt = makePart(beltGeom, mawashiMaterial, 0, 0, 0.04);
  belt.scale.set(1.05, 1.0, 0.98);
  bodyGroup.add(belt);

  // Thick upper rolled waist band.
  const beltRim = makePart(
    new THREE.TorusGeometry(0.86, 0.085, 12, 28),
    mawashiMaterial,
    0,
    1.0,
    0.04
  );
  beltRim.rotation.x = Math.PI / 2;
  beltRim.scale.set(1.05, 0.98, 1.0);
  bodyGroup.add(beltRim);

  // Sculpted front loincloth panel tucked beneath the belly.
  const frontFlap = makePart(
    new THREE.BoxGeometry(0.32, 0.46, 0.24),
    mawashiMaterial,
    0,
    0.66,
    0.72
  );
  bodyGroup.add(frontFlap);

  // Seven stiffened ceremonial sagari apron cords with tapered tips.
  const cordGeom = new THREE.CylinderGeometry(0.032, 0.022, 0.36, 8);
  for (let c = -3; c <= 3; c++) {
    const angle = c * 0.14;
    const cord = makePart(
      cordGeom,
      mawashiMaterial,
      Math.sin(angle) * 0.86,
      0.66,
      Math.cos(angle) * 0.84 + 0.04
    );
    cord.rotation.x = -0.1;
    cord.rotation.z = -angle * 0.25;
    bodyGroup.add(cord);
  }

  // Three-part folded mawashi knot on the lower back.
  const backKnotCenter = makePart(
    new THREE.CylinderGeometry(0.14, 0.14, 0.36, 10),
    mawashiMaterial,
    0,
    0.88,
    -0.82
  );
  bodyGroup.add(backKnotCenter);

  const backWingGeom = new THREE.BoxGeometry(0.22, 0.32, 0.14);
  const leftWing = makePart(backWingGeom, mawashiMaterial, -0.18, 0.88, -0.8);
  leftWing.rotation.y = 0.35;
  leftWing.rotation.z = 0.2;
  bodyGroup.add(leftWing);

  const rightWing = makePart(backWingGeom, mawashiMaterial, 0.18, 0.88, -0.8);
  rightWing.rotation.y = -0.35;
  rightWing.rotation.z = -0.2;
  bodyGroup.add(rightWing);

  // --- Sculpted Head, Facial Features & Oicho-mage Hairstyle ---
  const head = makePart(
    new THREE.SphereGeometry(0.43, 22, 16),
    skinMaterial,
    0,
    2.12,
    0.04
  );
  head.scale.set(0.98, 1.04, 0.96);
  bodyGroup.add(head);

  // Heavy lower jaw / jowls and subtle flushed cheeks.
  const jaw = makePart(
    new THREE.SphereGeometry(0.35, 16, 12),
    skinMaterial,
    0,
    1.98,
    0.09
  );
  jaw.scale.set(1.06, 0.72, 0.95);
  bodyGroup.add(jaw);

  const cheekGeom = new THREE.SphereGeometry(0.15, 12, 10);
  const leftCheek = makePart(cheekGeom, blushMaterial, -0.22, 2.04, 0.28);
  leftCheek.scale.set(1.05, 0.8, 0.7);
  bodyGroup.add(leftCheek);

  const rightCheek = makePart(cheekGeom, blushMaterial, 0.22, 2.04, 0.28);
  rightCheek.scale.set(1.05, 0.8, 0.7);
  bodyGroup.add(rightCheek);

  // Swept-back oiled hair cap + sideburns + rear bun + fanned oicho-mage topknot.
  const hairCap = makePart(
    new THREE.SphereGeometry(0.445, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.58),
    hairMaterial,
    0,
    2.16,
    0.01
  );
  hairCap.rotation.x = -0.24;
  bodyGroup.add(hairCap);

  const sideburnGeom = new THREE.BoxGeometry(0.06, 0.18, 0.1);
  bodyGroup.add(makePart(sideburnGeom, hairMaterial, -0.4, 2.09, 0.08));
  bodyGroup.add(makePart(sideburnGeom, hairMaterial, 0.4, 2.09, 0.08));

  const hairBun = makePart(
    new THREE.SphereGeometry(0.22, 14, 10),
    hairMaterial,
    0,
    2.24,
    -0.36
  );
  bodyGroup.add(hairBun);

  const hairTie = makePart(
    new THREE.CylinderGeometry(0.105, 0.105, 0.06, 14),
    hairTieMaterial,
    0,
    2.54,
    0.01
  );
  bodyGroup.add(hairTie);

  const topknotBase = makePart(
    new THREE.CylinderGeometry(0.1, 0.135, 0.18, 14),
    hairMaterial,
    0,
    2.62,
    0.01
  );
  bodyGroup.add(topknotBase);

  const topknotFan = makePart(
    new THREE.ConeGeometry(0.17, 0.26, 12),
    hairMaterial,
    0,
    2.7,
    0.11
  );
  topknotFan.rotation.x = Math.PI * 0.52;
  topknotFan.scale.set(1.25, 1.0, 0.5);
  bodyGroup.add(topknotFan);

  // Sculpted ears
  const earGeom = new THREE.SphereGeometry(0.105, 12, 10);
  const leftEar = makePart(earGeom, skinMaterial, -0.43, 2.1, 0.02);
  leftEar.scale.set(0.5, 1.2, 0.85);
  bodyGroup.add(leftEar);

  const rightEar = makePart(earGeom, skinMaterial, 0.43, 2.1, 0.02);
  rightEar.scale.set(0.5, 1.2, 0.85);
  bodyGroup.add(rightEar);

  // Nose bridge & tip
  const noseBridge = makePart(
    new THREE.BoxGeometry(0.08, 0.14, 0.1),
    skinMaterial,
    0,
    2.12,
    0.42
  );
  noseBridge.rotation.x = -0.18;
  bodyGroup.add(noseBridge);

  const noseTip = makePart(
    new THREE.SphereGeometry(0.082, 12, 10),
    skinWarmMaterial,
    0,
    2.04,
    0.46
  );
  noseTip.scale.set(1.2, 0.85, 0.95);
  bodyGroup.add(noseTip);

  // Stern clenched mouth
  const mouth = makePart(
    new THREE.BoxGeometry(0.18, 0.03, 0.05),
    lipMaterial,
    0,
    1.93,
    0.42
  );
  bodyGroup.add(mouth);

  // Furrowed brow ridge, sclera, pupils, and eye glints
  const browGeom = new THREE.BoxGeometry(0.17, 0.055, 0.07);
  const leftBrow = makePart(browGeom, hairMaterial, -0.14, 2.21, 0.41);
  leftBrow.rotation.z = -0.24;
  bodyGroup.add(leftBrow);

  const rightBrow = makePart(browGeom, hairMaterial, 0.14, 2.21, 0.41);
  rightBrow.rotation.z = 0.24;
  bodyGroup.add(rightBrow);

  const eyeGeom = new THREE.SphereGeometry(0.058, 12, 10);
  const leftEye = makePart(eyeGeom, eyeWhiteMaterial, -0.14, 2.14, 0.41);
  leftEye.scale.set(1.25, 0.72, 0.6);
  bodyGroup.add(leftEye);

  const rightEye = makePart(eyeGeom, eyeWhiteMaterial, 0.14, 2.14, 0.41);
  rightEye.scale.set(1.25, 0.72, 0.6);
  bodyGroup.add(rightEye);

  const pupilGeom = new THREE.SphereGeometry(0.03, 10, 10);
  bodyGroup.add(makePart(pupilGeom, hairMaterial, -0.14, 2.14, 0.435));
  bodyGroup.add(makePart(pupilGeom, hairMaterial, 0.14, 2.14, 0.435));

  const glintGeom = new THREE.SphereGeometry(0.012, 6, 6);
  bodyGroup.add(makePart(glintGeom, eyeGlintMaterial, -0.125, 2.155, 0.458));
  bodyGroup.add(makePart(glintGeom, eyeGlintMaterial, 0.155, 2.155, 0.458));

  // --- Sculpted Arms with Bent Elbows & Open-Palm Fingers ---
  function buildArm(sideSign) {
    const armGroup = new THREE.Group();
    armGroup.position.set(sideSign * 0.88, 1.66, 0.02);
    armGroup.rotation.z = -sideSign * 1.05;

    const shoulder = makePart(
      new THREE.SphereGeometry(0.29, 14, 12),
      skinMaterial,
      0,
      -0.02,
      0
    );
    armGroup.add(shoulder);

    const upperArmGeom = makeLatheSegment(
      [
        [0.24, 0.0],
        [0.26, -0.18],
        [0.23, -0.34],
        [0.18, -0.46]
      ],
      14
    );
    armGroup.add(makePart(upperArmGeom, skinMaterial, 0, 0, 0));

    // Forearm angled slightly forward in a ready sumo guard.
    const forearmGroup = new THREE.Group();
    forearmGroup.position.set(0, -0.45, 0);
    forearmGroup.rotation.x = -0.35;

    const elbow = makePart(
      new THREE.SphereGeometry(0.18, 12, 10),
      skinWarmMaterial,
      0,
      0,
      0
    );
    forearmGroup.add(elbow);

    const forearmGeom = makeLatheSegment(
      [
        [0.18, 0.0],
        [0.21, -0.14],
        [0.17, -0.34],
        [0.13, -0.46]
      ],
      14
    );
    forearmGroup.add(makePart(forearmGeom, skinMaterial, 0, 0, 0));

    // Sculpted palm + 4 fingers + thumb.
    const handGroup = new THREE.Group();
    handGroup.position.set(0, -0.49, 0);
    const palm = makePart(
      new THREE.SphereGeometry(0.13, 12, 10),
      skinMaterial,
      0,
      -0.02,
      0
    );
    palm.scale.set(1.0, 1.05, 0.65);
    handGroup.add(palm);

    const fingerGeom = new THREE.CapsuleGeometry(0.028, 0.075, 4, 6);
    for (let f = -1.5; f <= 1.5; f += 1) {
      handGroup.add(makePart(fingerGeom, skinMaterial, 0, -0.14, f * 0.042));
    }
    const thumb = makePart(
      new THREE.CapsuleGeometry(0.032, 0.075, 4, 6),
      skinMaterial,
      0,
      -0.05,
      0.11
    );
    thumb.rotation.x = 0.6;
    handGroup.add(thumb);

    forearmGroup.add(handGroup);
    armGroup.add(forearmGroup);
    return armGroup;
  }

  const leftArmGroup = buildArm(-1);
  const rightArmGroup = buildArm(1);
  bodyGroup.add(leftArmGroup);
  bodyGroup.add(rightArmGroup);

  // --- Sculpted Sumo Thighs, Calves & Planted Feet with Toes ---
  function buildLeg(sideSign) {
    const legGroup = new THREE.Group();
    legGroup.position.set(sideSign * 0.44, 0.72, 0.02);

    const thighGeom = makeLatheSegment(
      [
        [0.35, 0.04],
        [0.36, -0.12],
        [0.31, -0.28],
        [0.24, -0.39]
      ],
      16
    );
    legGroup.add(makePart(thighGeom, skinMaterial, 0, 0, 0));

    const knee = makePart(
      new THREE.SphereGeometry(0.23, 12, 10),
      skinWarmMaterial,
      sideSign * 0.02,
      -0.38,
      0.03
    );
    legGroup.add(knee);

    const calfGeom = makeLatheSegment(
      [
        [0.22, -0.38],
        [0.25, -0.49],
        [0.21, -0.59],
        [0.15, -0.66]
      ],
      16
    );
    legGroup.add(makePart(calfGeom, skinMaterial, sideSign * 0.02, 0, 0));

    // Sculpted foot base + 5 rounded toe tips gripping the clay at y = 0.
    const footPad = makePart(
      new THREE.SphereGeometry(0.19, 12, 10),
      skinWarmMaterial,
      sideSign * 0.02,
      -0.66,
      0.07
    );
    footPad.scale.set(0.82, 0.36, 1.28);
    legGroup.add(footPad);

    const toeGeom = new THREE.SphereGeometry(0.036, 8, 6);
    for (let t = -2; t <= 2; t++) {
      const toe = makePart(
        toeGeom,
        skinMaterial,
        sideSign * 0.02 + t * 0.05,
        -0.69,
        0.27 - Math.abs(t) * 0.015
      );
      toe.scale.set(0.95, 0.8, 1.25);
      legGroup.add(toe);
    }

    return legGroup;
  }

  const leftLegGroup = buildLeg(-1);
  const rightLegGroup = buildLeg(1);
  wrestler.add(leftLegGroup);
  wrestler.add(rightLegGroup);

  // --- Brace Guard Wireframe Aura ---
  const braceAura = new THREE.Mesh(
    new THREE.SphereGeometry(1.36, 16, 12),
    new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.24,
      wireframe: true
    })
  );
  braceAura.position.set(0, 1.25, 0);
  braceAura.visible = false;
  wrestler.add(braceAura);

  // --- Charged Tachiai Amber Aura ---
  const chargeAura = new THREE.Mesh(
    new THREE.TorusGeometry(1.15, 0.1, 10, 28),
    new THREE.MeshBasicMaterial({
      color: 0xffb703,
      transparent: true,
      opacity: 0.75
    })
  );
  chargeAura.rotation.x = Math.PI / 2;
  chargeAura.position.set(0, 0.2, 0);
  chargeAura.visible = false;
  wrestler.add(chargeAura);

  wrestler.userData.parts = {
    bodyGroup: bodyGroup,
    leftArm: leftArmGroup,
    rightArm: rightArmGroup,
    leftLeg: leftLegGroup,
    rightLeg: rightLegGroup,
    braceAura: braceAura,
    chargeAura: chargeAura
  };

  return wrestler;
}

function lerpBone(bone, rx, ry, rz, alpha) {
  if (!bone) {
    return;
  }
  bone.rotation.x += (rx - bone.rotation.x) * alpha;
  bone.rotation.y += (ry - bone.rotation.y) * alpha;
  bone.rotation.z += (rz - bone.rotation.z) * alpha;
}

/**
 * Animates the auto-rigged SkinnedMesh hands, forearms, shoulders, legs, shins, and spine.
 */
function animateGlbRig(parts, anim) {
  const b = parts.rigBones;
  if (!b || !b.leftArm) {
    return;
  }

  const alpha = Math.min(1, (anim.dt || 0.025) * 16);

  let spineRx = 0;
  let spineRy = 0;
  let spineRz = 0;
  let lArmRx = 0;
  let lArmRz = -0.04;
  let lForeRx = -0.12;
  let lForeRy = 0;
  let rArmRx = 0;
  let rArmRz = 0.04;
  let rForeRx = -0.12;
  let rForeRy = 0;
  let lLegRx = 0;
  let lLegRz = 0;
  let lShinRx = 0;
  let rLegRx = 0;
  let rLegRz = 0;
  let rShinRx = 0;

  if (anim.out) {
    const flail = Math.sin(anim.time * 16);
    spineRx = 0.2;
    lArmRx = -0.45 + flail * 0.55;
    lArmRz = -0.52;
    lForeRx = -0.35;
    rArmRx = -0.45 - flail * 0.55;
    rArmRz = 0.52;
    rForeRx = -0.35;
    lLegRx = flail * 0.46;
    rLegRx = -flail * 0.46;
    lShinRx = 0.35 + Math.abs(flail) * 0.3;
    rShinRx = 0.35 + Math.abs(flail) * 0.3;
  } else if (anim.dodgeAnim > 0) {
    const bank = Math.sin(anim.dodgeAnim * Math.PI);
    spineRz = -0.18 * anim.dodgeDir * bank;
    spineRy = 0.22 * anim.dodgeDir * bank;
    lArmRx = -0.48 * bank;
    lArmRz = -0.28 * bank;
    lForeRx = -0.45 * bank;
    rArmRx = -0.48 * bank;
    rArmRz = 0.28 * bank;
    rForeRx = -0.45 * bank;
    lLegRx = -0.22 * bank;
    rLegRx = 0.22 * bank;
  } else if (anim.tsuppariAnim > 0) {
    const slapCycle = Math.sin(anim.time * 44);
    spineRx = 0.14;
    spineRy = slapCycle * 0.16;
    lArmRx = -0.92 + slapCycle * 0.42;
    lArmRz = -0.14;
    lForeRx = -0.42 - slapCycle * 0.34;
    rArmRx = -0.92 - slapCycle * 0.42;
    rArmRz = 0.14;
    rForeRx = -0.42 + slapCycle * 0.34;
    lLegRx = -0.16;
    rLegRx = 0.16;
    lShinRx = 0.22;
    rShinRx = 0.22;
  } else if (anim.stompAnim > 0) {
    const lift = Math.sin(anim.stompAnim * Math.PI);
    spineRz = -0.1 * lift;
    lArmRx = -0.18 * lift;
    lArmRz = -0.56 * lift;
    lForeRx = -0.28 * lift;
    rArmRx = -0.18 * lift;
    rArmRz = 0.56 * lift;
    rForeRx = -0.28 * lift;
    rLegRx = -0.56 * lift;
    rLegRz = 0.38 * lift;
    rShinRx = 0.58 * lift;
    lLegRx = -0.12 * lift;
    lShinRx = 0.18 * lift;
  } else if (anim.throwAnim > 0) {
    const swing = Math.sin(anim.throwAnim * Math.PI);
    spineRx = -0.14 * swing;
    spineRy = 0.28 * swing;
    lArmRx = -1.02 * swing;
    lArmRz = -0.14;
    lForeRx = -0.52 * swing;
    rArmRx = -1.02 * swing;
    rArmRz = 0.14;
    rForeRx = -0.52 * swing;
    lLegRx = -0.2 * swing;
    rLegRx = 0.2 * swing;
  } else if (anim.stagger > 0) {
    spineRx = -0.22 * anim.stagger;
    spineRz = Math.sin(anim.time * 24) * 0.12 * anim.stagger;
    lArmRx = -0.18;
    lArmRz = -0.6 * anim.stagger;
    rArmRx = -0.18;
    rArmRz = 0.6 * anim.stagger;
    lLegRx = 0.16 * anim.stagger;
    rLegRx = -0.16 * anim.stagger;
  } else if (anim.bracing) {
    spineRx = 0.14;
    lArmRx = -0.76;
    lArmRz = -0.12;
    lForeRx = -0.72;
    lForeRy = 0.32;
    rArmRx = -0.76;
    rArmRz = 0.12;
    rForeRx = -0.72;
    rForeRy = -0.32;
    lLegRx = -0.24;
    lLegRz = -0.1;
    lShinRx = 0.38;
    rLegRx = -0.24;
    rLegRz = 0.1;
    rShinRx = 0.38;
  } else if (anim.chargeRatio > 0) {
    const c = anim.chargeRatio;
    spineRx = 0.22 * c;
    lArmRx = 0.32 * c;
    lArmRz = -0.24 * c;
    lForeRx = -0.52 * c;
    rArmRx = 0.32 * c;
    rArmRz = 0.24 * c;
    rForeRx = -0.52 * c;
    lLegRx = -0.24 * c;
    lShinRx = 0.4 * c;
    rLegRx = -0.24 * c;
    rShinRx = 0.4 * c;
  } else if (anim.dashFlash > 0) {
    const d = anim.dashFlash;
    spineRx = 0.2 * d;
    lArmRx = -0.84 * d;
    lArmRz = -0.14;
    lForeRx = -0.34;
    rArmRx = -0.84 * d;
    rArmRz = 0.14;
    rForeRx = -0.34;
    lLegRx = -0.34 * d;
    lShinRx = 0.34 * d;
    rLegRx = 0.4 * d;
  } else {
    const speedRatio = Math.min(1, anim.speed / 5.2);
    const step = Math.sin(anim.walkPhase);
    const breath = Math.sin(anim.time * 2.4);

    spineRx = 0.06 * speedRatio + 0.015 * breath;
    spineRy = step * 0.08 * speedRatio;

    lArmRx = step * 0.44 * speedRatio - 0.12 * speedRatio;
    lArmRz = -0.05 - 0.025 * breath;
    lForeRx = -0.16 - 0.26 * speedRatio + Math.max(0, -step) * 0.16 * speedRatio;

    rArmRx = -step * 0.44 * speedRatio - 0.12 * speedRatio;
    rArmRz = 0.05 + 0.025 * breath;
    rForeRx = -0.16 - 0.26 * speedRatio + Math.max(0, step) * 0.16 * speedRatio;

    lLegRx = -step * 0.42 * speedRatio;
    lLegRz = -0.03 * speedRatio;
    lShinRx = Math.max(0, step) * 0.48 * speedRatio;

    rLegRx = step * 0.42 * speedRatio;
    rLegRz = 0.03 * speedRatio;
    rShinRx = Math.max(0, -step) * 0.48 * speedRatio;
  }

  lerpBone(b.spine, spineRx, spineRy, spineRz, alpha);
  lerpBone(b.leftArm, lArmRx, 0, lArmRz, alpha);
  lerpBone(b.leftForearm, lForeRx, lForeRy, 0, alpha);
  lerpBone(b.rightArm, rArmRx, 0, rArmRz, alpha);
  lerpBone(b.rightForearm, rForeRx, rForeRy, 0, alpha);
  lerpBone(b.leftLeg, lLegRx, 0, lLegRz, alpha);
  lerpBone(b.leftShin, lShinRx, 0, 0, alpha);
  lerpBone(b.rightLeg, rLegRx, 0, rLegRz, alpha);
  lerpBone(b.rightShin, rShinRx, 0, 0, alpha);
}

/**
 * Updates procedural limb/torso animation based on physical state and moves.
 */
export function animateSumoWrestler(wrestler, anim) {
  const parts = wrestler && wrestler.userData ? wrestler.userData.parts : null;
  if (!parts) {
    return;
  }

  parts.braceAura.visible = false;
  parts.chargeAura.visible = false;

  // Custom/bundled .glb models: drive auto-rigged limbs + whole-body lean/bounce & auras.
  if (parts.isCustomGlb) {
    animateGlbRig(parts, anim);

    if (anim.out) {
      parts.bodyGroup.rotation.set(0.32, anim.time * 5, Math.sin(anim.time * 16) * 0.22);
      parts.bodyGroup.position.y = 0;
      return;
    }
    if (anim.dodgeAnim > 0) {
      const bank = Math.sin(anim.dodgeAnim * Math.PI);
      parts.bodyGroup.position.y = 0.08 * bank;
      parts.bodyGroup.rotation.set(0.16, 0.3 * anim.dodgeDir, -0.4 * anim.dodgeDir * bank);
      return;
    }
    if (anim.tsuppariAnim > 0) {
      parts.bodyGroup.position.y = -0.05;
      parts.bodyGroup.rotation.set(0.18, Math.sin(anim.time * 40) * 0.14, 0);
      return;
    }
    if (anim.stompAnim > 0) {
      const lift = Math.sin(anim.stompAnim * Math.PI);
      parts.bodyGroup.position.y = lift * 0.2;
      parts.bodyGroup.rotation.set(-0.08 * lift, 0, -0.1 * lift);
      return;
    }
    if (anim.throwAnim > 0) {
      const swing = Math.sin(anim.throwAnim * Math.PI);
      parts.bodyGroup.position.y = 0.07 * swing;
      parts.bodyGroup.rotation.set(-0.18 * swing, 0.25 * swing, 0);
      return;
    }
    if (anim.stagger > 0) {
      parts.bodyGroup.position.y = -0.04;
      parts.bodyGroup.rotation.set(-0.28 * anim.stagger, 0, Math.sin(anim.time * 24) * 0.14);
      return;
    }
    if (anim.bracing) {
      parts.braceAura.visible = true;
      parts.braceAura.rotation.y = anim.time * 2.5;
      parts.bodyGroup.position.y = -0.12;
      parts.bodyGroup.rotation.set(0.12, 0, 0);
      return;
    }
    if (anim.chargeRatio > 0) {
      parts.chargeAura.visible = true;
      const pulse = 0.8 + anim.chargeRatio * 0.55 + Math.sin(anim.time * 18) * 0.08;
      parts.chargeAura.scale.set(pulse, pulse, 1);
      parts.bodyGroup.position.y = -0.18 * anim.chargeRatio;
      parts.bodyGroup.rotation.set(0.24 * anim.chargeRatio, 0, 0);
      return;
    }
    if (anim.dashFlash > 0) {
      parts.bodyGroup.position.y = -0.05;
      parts.bodyGroup.rotation.set(0.28 * anim.dashFlash, 0, 0);
      return;
    }

    const speedRatio = Math.min(1, anim.speed / 5.2);
    const tiltPitch = (anim.leanPitch || 0) + 0.1 * speedRatio;
    const tiltRoll = (anim.leanRoll || 0) + Math.cos(anim.walkPhase) * 0.045 * speedRatio;
    parts.bodyGroup.position.y =
      Math.abs(Math.sin(anim.walkPhase)) * 0.055 * speedRatio +
      Math.sin(anim.time * 2.3) * 0.008;
    parts.bodyGroup.rotation.set(tiltPitch, 0, tiltRoll);
    return;
  }

  if (anim.out) {
    const flail = Math.sin(anim.time * 16) * 0.75;
    parts.bodyGroup.rotation.set(0.3, 0, 0);
    parts.bodyGroup.position.y = 0;
    parts.leftArm.rotation.set(0, 0, 2.2 + flail);
    parts.rightArm.rotation.set(0, 0, -2.2 + flail);
    parts.leftLeg.rotation.set(flail * 0.6, 0, 0);
    parts.rightLeg.rotation.set(-flail * 0.6, 0, 0);
    return;
  }

  if (anim.dodgeAnim > 0) {
    const bank = Math.sin(anim.dodgeAnim * Math.PI);
    parts.bodyGroup.position.y = 0.06 * bank;
    parts.bodyGroup.rotation.set(0.18, 0.35 * anim.dodgeDir, -0.45 * anim.dodgeDir * bank);
    parts.leftArm.rotation.set(-0.4, 0, 1.3);
    parts.rightArm.rotation.set(-0.4, 0, -1.3);
    parts.leftLeg.rotation.set(0.25, 0, 0);
    parts.rightLeg.rotation.set(-0.25, 0, 0);
    return;
  }

  if (anim.tsuppariAnim > 0) {
    const slapCycle = Math.sin(anim.time * 44);
    parts.bodyGroup.position.y = -0.06;
    parts.bodyGroup.rotation.set(0.22, slapCycle * 0.22, 0);
    parts.leftArm.rotation.set(-1.35 + slapCycle * 0.55, 0, 0.65);
    parts.rightArm.rotation.set(-1.35 - slapCycle * 0.55, 0, -0.65);
    parts.leftLeg.rotation.set(0.22, 0, 0);
    parts.rightLeg.rotation.set(-0.22, 0, 0);
    return;
  }

  if (anim.stompAnim > 0) {
    const lift = Math.sin(anim.stompAnim * Math.PI);
    parts.bodyGroup.position.y = lift * 0.18 - 0.08;
    parts.bodyGroup.rotation.set(-0.1 * lift, 0, -0.15 * lift);
    parts.rightLeg.rotation.set(-1.15 * lift, 0, -0.35 * lift);
    parts.leftLeg.rotation.set(0.15 * lift, 0, 0);
    parts.leftArm.rotation.set(0, 0, 1.35);
    parts.rightArm.rotation.set(0, 0, -1.35);
    return;
  }

  if (anim.throwAnim > 0) {
    const swing = Math.sin(anim.throwAnim * Math.PI);
    parts.bodyGroup.position.y = 0.08 * swing;
    parts.bodyGroup.rotation.set(-0.25 * swing, 0.35 * swing, 0);
    parts.leftArm.rotation.set(-1.6 * swing, 0, 0.55);
    parts.rightArm.rotation.set(-1.6 * swing, 0, -0.55);
    parts.leftLeg.rotation.set(0.2, 0, 0);
    parts.rightLeg.rotation.set(-0.2, 0, 0);
    return;
  }

  if (anim.stagger > 0) {
    parts.bodyGroup.position.y = -0.05;
    parts.bodyGroup.rotation.set(-0.38 * anim.stagger, 0, Math.sin(anim.time * 24) * 0.18);
    parts.leftArm.rotation.set(0, 0, 1.85);
    parts.rightArm.rotation.set(0, 0, -1.85);
    parts.leftLeg.rotation.set(-0.25, 0, 0);
    parts.rightLeg.rotation.set(0.25, 0, 0);
    return;
  }

  if (anim.bracing) {
    parts.braceAura.visible = true;
    parts.braceAura.rotation.y = anim.time * 2.5;
    parts.bodyGroup.position.y = -0.16;
    parts.bodyGroup.rotation.set(0.15, 0, 0);
    parts.leftArm.rotation.set(-0.85, 0, 0.55);
    parts.rightArm.rotation.set(-0.85, 0, -0.55);
    parts.leftLeg.rotation.set(-0.28, 0, 0);
    parts.rightLeg.rotation.set(0.28, 0, 0);
    return;
  }

  if (anim.chargeRatio > 0) {
    parts.chargeAura.visible = true;
    const pulse = 0.8 + anim.chargeRatio * 0.55 + Math.sin(anim.time * 18) * 0.08;
    parts.chargeAura.scale.set(pulse, pulse, 1);
    parts.bodyGroup.position.y = -0.22 * anim.chargeRatio;
    parts.bodyGroup.rotation.set(0.32 * anim.chargeRatio, 0, 0);
    parts.leftArm.rotation.set(0.4 * anim.chargeRatio, 0, 0.85);
    parts.rightArm.rotation.set(0.4 * anim.chargeRatio, 0, -0.85);
    parts.leftLeg.rotation.set(-0.35 * anim.chargeRatio, 0, 0);
    parts.rightLeg.rotation.set(0.35 * anim.chargeRatio, 0, 0);
    return;
  }

  if (anim.dashFlash > 0) {
    parts.bodyGroup.position.y = -0.05;
    parts.bodyGroup.rotation.set(0.38 * anim.dashFlash, 0, 0);
    parts.leftArm.rotation.set(-1.35 * anim.dashFlash, 0, 0.65);
    parts.rightArm.rotation.set(-1.35 * anim.dashFlash, 0, -0.65);
    parts.leftLeg.rotation.set(0.32, 0, 0);
    parts.rightLeg.rotation.set(-0.32, 0, 0);
    return;
  }

  const speedRatio = Math.min(1, anim.speed / 5.2);
  const stepAngle = Math.sin(anim.walkPhase) * 0.55 * speedRatio;
  const tiltPitch = (anim.leanPitch || 0) + 0.14 * speedRatio + 0.06;
  const tiltRoll = (anim.leanRoll || 0) + Math.cos(anim.walkPhase) * 0.06 * speedRatio;

  parts.bodyGroup.position.y =
    Math.abs(Math.sin(anim.walkPhase)) * 0.06 * speedRatio - 0.02;
  parts.bodyGroup.rotation.set(tiltPitch, 0, tiltRoll);

  parts.leftLeg.rotation.set(stepAngle, 0, 0);
  parts.rightLeg.rotation.set(-stepAngle, 0, 0);

  parts.leftArm.rotation.set(-stepAngle * 0.5, 0, 1.05);
  parts.rightArm.rotation.set(stepAngle * 0.5, 0, -1.05);
}
