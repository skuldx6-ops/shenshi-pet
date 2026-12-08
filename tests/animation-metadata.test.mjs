import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function animationMetadata(path) {
  const buffer = readFileSync(new URL(path, import.meta.url));
  assert.equal(buffer.toString("ascii", 0, 4), "RIFF");
  assert.equal(buffer.toString("ascii", 8, 12), "WEBP");
  const result = { width: 0, height: 0, loop: 0, durations: [] };
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const kind = buffer.toString("ascii", offset, offset + 4);
    const length = buffer.readUInt32LE(offset + 4);
    const content = offset + 8;
    if (kind === "VP8X") {
      result.width = buffer.readUIntLE(content + 4, 3) + 1;
      result.height = buffer.readUIntLE(content + 7, 3) + 1;
    }
    if (kind === "ANIM") result.loop = buffer.readUInt16LE(content + 4);
    if (kind === "ANMF") result.durations.push(buffer.readUIntLE(content + 12, 3));
    offset = content + length + (length & 1);
  }
  return result;
}

test("material-only eye and drink keep every original frame and timing", () => {
  for (const name of ["eye", "drink"]) {
    const source = animationMetadata(`../src/assets/animations/${name}.webp`);
    const refined = animationMetadata(`../src/assets/animations/material/${name}.webp`);
    assert.deepEqual(refined, source, `${name} must retain its original dimensions, loop count, and frame durations`);
  }
});

test("runtime reminder animations retain the source rhythm at desktop size", () => {
  for (const name of ["eye", "drink", "lunch", "daka", "custom"]) {
    const sourcePath = ["eye", "drink"].includes(name)
      ? `../src/assets/animations/material/${name}.webp`
      : `../src/assets/animations/${name}.webp`;
    const source = animationMetadata(sourcePath);
    const runtime = animationMetadata(`../src/assets/animations/runtime/${name}.webp`);
    assert.equal(runtime.width, 384);
    assert.equal(runtime.height, 384);
    assert.equal(runtime.loop, source.loop);
    assert.deepEqual(runtime.durations, source.durations, `${name} must preserve every frame delay`);
  }
});

test("sleep and sunglasses remain single-frame poses", () => {
  const sleep = animationMetadata("../src/assets/idle/sleep.webp");
  const sunglasses = animationMetadata("../src/assets/idle/sunglasses.webp");
  assert.equal(sleep.width, 384);
  assert.equal(sleep.height, 384);
  assert.equal(sleep.durations.length, 0);
  assert.equal(sunglasses.width, 384);
  assert.equal(sunglasses.height, 384);
  assert.equal(sunglasses.durations.length, 0);
});

test("idle transitions match the static canvas and preserve their playback length", () => {
  const glassesOn = animationMetadata("../src/assets/idle/sunglasses-on.webp");
  const glassesOff = animationMetadata("../src/assets/idle/sunglasses-off.webp");
  const sleepOff = animationMetadata("../src/assets/idle/sleep-off.webp");
  for (const animation of [glassesOn, glassesOff, sleepOff]) {
    assert.equal(animation.width, 384);
    assert.equal(animation.height, 384);
    assert.equal(animation.loop, 1, "A transition should hold its last frame rather than loop");
  }
  assert.equal(glassesOn.durations.length, 21);
  assert.deepEqual(glassesOff.durations, glassesOn.durations);
  assert.equal(glassesOn.durations.reduce((total, duration) => total + duration, 0), 1722);
  assert.equal(sleepOff.durations.length, 39);
  assert.equal(sleepOff.durations.reduce((total, duration) => total + duration, 0), 3237);
});
