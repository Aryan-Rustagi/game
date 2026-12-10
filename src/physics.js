/**
 * physics.js
 *
 * Sets up the cannon-es physics world, gravity (-20 m/s^2), contact materials
 * (clay vs ice vs bumper pillars), and physics presets.
 */

import * as CANNON from "cannon-es";

export const ringPhysicsMaterial = new CANNON.Material("ring");
export const playerPhysicsMaterial = new CANNON.Material("player");
export const bumperPhysicsMaterial = new CANNON.Material("bumper");

const PHYSICS_PRESETS = {
  classic: {
    mass: 1.4,
    linearDamping: 0.58,
    moveForce: 22,
    maxWalkSpeed: 4.8,
    footGrip: 9.5,
    dashImpulse: 6.2,
    bounceRestitution: 0.3
  },
  heavy: {
    mass: 2.1,
    linearDamping: 0.64,
    moveForce: 29,
    maxWalkSpeed: 4.0,
    footGrip: 11.5,
    dashImpulse: 8.6,
    bounceRestitution: 0.24
  },
  turbo: {
    mass: 1.0,
    linearDamping: 0.38,
    moveForce: 32,
    maxWalkSpeed: 7.4,
    footGrip: 5.5,
    dashImpulse: 8.8,
    bounceRestitution: 0.56
  }
};

export function getPhysicsPreset(presetName) {
  return PHYSICS_PRESETS[presetName] || PHYSICS_PRESETS.classic;
}

export function createPhysicsWorld() {
  const world = new CANNON.World();
  world.gravity.set(0, -20, 0);
  world.broadphase = new CANNON.SAPBroadphase(world);
  world.solver.iterations = 12;
  world.solver.tolerance = 0.0001;

  const playerRingContact = new CANNON.ContactMaterial(
    playerPhysicsMaterial,
    ringPhysicsMaterial,
    {
      friction: 0.52,
      restitution: 0.02
    }
  );
  world.addContactMaterial(playerRingContact);
  world._playerRingContact = playerRingContact;

  const playerPlayerContact = new CANNON.ContactMaterial(
    playerPhysicsMaterial,
    playerPhysicsMaterial,
    {
      friction: 0.14,
      restitution: 0.3
    }
  );
  world.addContactMaterial(playerPlayerContact);
  world._playerPlayerContact = playerPlayerContact;

  // High-bounce contact material for Bumper Pillars surface mode.
  world.addContactMaterial(
    new CANNON.ContactMaterial(playerPhysicsMaterial, bumperPhysicsMaterial, {
      friction: 0.05,
      restitution: 0.9
    })
  );

  return world;
}

export function applyWorldPreset(world, presetName, surfaceMode) {
  const preset = getPhysicsPreset(presetName);
  if (world && world._playerPlayerContact) {
    world._playerPlayerContact.restitution = preset.bounceRestitution;
  }
  if (world && world._playerRingContact) {
    world._playerRingContact.friction = surfaceMode === "ice" ? 0.025 : 0.52;
  }
}
