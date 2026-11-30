// @ts-check
/* A bicycle kick, a handball, and being caught having a rest. Used by juggle-ladder.js, which lends its stage directions. */

import { BALL, FIST } from "./juggle-rig.js";

/** @typedef {import("./juggle-rig.js").Point} Point */
/** @typedef {import("./juggle-ladder.js").Actor} Actor */
/** @typedef {import("./juggle-ladder.js").Script} Script */

const STEP = 1 / 120;
/** Where the ball is struck on a bicycle kick, for someone facing right. */
export const BICYCLE = { x: -10, y: -55 };
/** From leaving the ground to the kick, in seconds. */
const RISE = 0.24;

/** How far off the ground someone has to get to put a bent arm to a ball, and how long
 * that takes. @param {number} height of the ball @param {number} gravity */
export function leap(height, gravity) {
  const lift = Math.max(9, height - BALL - FIST + 1);
  return { lift, time: Math.sqrt((2 * lift) / gravity) };
}

/**
 * @template {Actor} P
 * @param {{wait: (s: number) => Script, over: (s: number, run: (k: number) => void) => Script,
 *   together: (...s: Script[]) => Script,
 *   pose: (p: P, pose: Actor["pose"]) => void,
 *   walk: (p: P, x: number, pace?: number) => Script, onPitch: (x: number) => number,
 *   getUp: (p: P, time?: number) => Script, face: (p: P, x: number) => void,
 *   letGo: (p: P) => void, ease: (k: number) => number,
 *   gravity: number, ground: () => number, width: () => number, unpark: (p: P) => void}} stage
 */
export function createMoves(stage) {
  const { wait, over, together, pose, walk, onPitch, getUp, face, letGo, ease } = stage;

  /** Up, over, and down on the back.
   * @param {P} p facing away from where it's going
   * @param {Point} at where the ball will be struck
   * @param {() => number} due seconds until then
   * @param {number} facing @returns {Script} */
  function* bicycle(p, at, due, facing) {
    p.goal = p.x;
    p.pace = 0;
    p.facing = facing;
    const x = p.x;
    // Turn under it, and sink
    while (due() > RISE + 0.16) {
      p.facing = facing;
      yield;
    }
    pose(p, "crouch");
    while (due() > RISE) yield;
    pose(p, "bicycle");
    const speed = Math.sqrt(2 * stage.gravity * 24);
    let t = 0;
    // The free leg goes first and drags the body over; the other scissors past it
    const kick = { x: at.x + facing * 6.9, y: at.y + 3.6 };
    for (; due() > STEP; t += STEP) {
      const k = Math.min(1, t / RISE);
      p.facing = facing;
      p.lift = Math.max(0, speed * t - (stage.gravity * t * t) / 2);
      p.lie = Math.min(1, k * 1.5);
      p.recline = 1.4 * ease(k);
      const floor = stage.ground() - p.lift;
      const swing = ease(Math.max(0, (k - 0.35) / 0.65));
      const low = { x: x + facing * 13, y: floor - 4 };
      p.reach = [
        {
          x: low.x + (kick.x - low.x) * swing + facing * Math.sin(swing * Math.PI) * 7,
          y: low.y + (kick.y - low.y) * swing,
          pitch: 0.2 + 1.37 * swing,
        },
        {
          x: x + facing * (14 + 4 * Math.sin(k * 3)),
          y: floor - 6 - 24 * Math.sin(Math.min(1, k * 1.15) * Math.PI * 0.72),
          pitch: 0.4,
        },
      ];
      yield;
    }
    p.reach = [{ ...kick, pitch: Math.PI / 2 }, p.reach[1]];
    yield;
    // Through it, and down
    for (let f = 0; p.lift > 0; f += STEP) {
      p.lift = Math.max(0, p.lift + (speed - stage.gravity * (t + f)) * STEP);
      const k = Math.min(1, f / 0.2);
      const floor = stage.ground() - p.lift;
      const from = kick;
      p.reach = [
        {
          x: from.x + (x + facing * 11 - from.x) * ease(k) - facing * Math.sin(k * Math.PI) * 5,
          y: from.y + (floor - 12 - from.y) * ease(k),
          pitch: Math.PI / 2 - 1.2 * k,
        },
        { x: x + facing * 16, y: floor - 5 - 8 * (1 - k), pitch: 0.2 },
      ];
      p.recline = 1.4 + 0.08 * k;
      yield;
    }
    p.lift = 0;
    p.reach = [null, null];
    pose(p, "sit");
    // Lands on the shoulders and rocks
    yield* over(0.4, (k) => (p.recline = 1.48 - Math.sin(k * Math.PI) * 0.22));
    yield* wait(0.15);
    pose(p, "");
    yield* getUp(p, 0.42);
    pose(p, "pump");
    yield* wait(0.45);
    pose(p, "");
    p.busy = false;
  }

  /** Up for a header, with a fist beside it. Nobody's supposed to notice.
   * @param {P} p @param {P} other
   * @param {() => Point} target where the ball is, or will be
   * @param {() => number} due seconds until it's struck
   * @param {() => boolean} hit whether it was, when the time comes @returns {Script} */
  function* fist(p, other, target, due, hit) {
    const way = Math.sign(other.x - p.x) || p.facing;
    for (const q of [p, other]) {
      letGo(q);
      pose(q, "ready");
      q.goal = q.x;
      q.pace = 0;
    }
    // Out of the way, if there's room
    other.goal = onPitch(p.x + way * Math.max(38, Math.abs(other.x - p.x)));
    other.pace = 120;
    const jump = leap(stage.ground() - target().y, stage.gravity);
    const under = () => onPitch(target().x - way * 6);
    // Get under it, and sink
    while (due() > jump.time) {
      p.goal = under();
      p.pace = 110;
      p.facing = way;
      if (due() < jump.time + 0.12) pose(p, "crouch");
      face(other, p.x);
      yield;
    }
    pose(p, "");
    const speed = stage.gravity * jump.time;
    const from = p.x;
    let t = 0;
    /** @param {number} k how far through the swing */
    const swing = (k) => {
      const s = p.rig.joints.shoulders[0];
      const at = target();
      // From beside the ear, up and through
      const cocked = { x: s.x - way * 3, y: s.y - 9 };
      const end = { x: at.x - way, y: at.y + BALL + 1 };
      p.grips = [{ x: cocked.x + (end.x - cocked.x) * k, y: cocked.y + (end.y - cocked.y) * k }, null];
    };
    for (; due() > STEP; t += STEP) {
      const k = Math.min(1, t / jump.time);
      p.facing = way;
      p.lift = Math.max(0, speed * t - (stage.gravity * t * t) / 2);
      p.x = p.goal = from + (under() - from) * k;
      swing(ease(Math.max(0, (k - 0.45) / 0.55)));
      yield;
    }
    swing(1);
    const got = hit();
    const end = p.grips[0] ?? target();
    const above = { x: end.x - p.x, y: end.y - (stage.ground() - p.lift) };
    yield;
    // Down, with the arm still up there
    for (let v = speed - stage.gravity * t; p.lift > 0; v -= stage.gravity * STEP) {
      p.lift = Math.max(0, p.lift + v * STEP);
      p.grips = [{ x: p.x + above.x, y: stage.ground() - p.lift + above.y }, null];
      yield;
    }
    p.lift = 0;
    if (!got) {
      letGo(p);
      pose(p, "oops");
      yield* wait(0.5);
      pose(p, "");
      pose(other, "");
      p.busy = other.busy = false;
      return;
    }
    yield* together(
      (function* () {
        yield* wait(0.16);
        letGo(p);
        // Off they go: what a goal
        yield* walk(p, onPitch(p.x - way * 46), 170);
        face(p, other.x);
        pose(p, "cheer");
        yield* wait(0.7);
        // With the head. Obviously.
        pose(p, "header");
        yield* wait(1.3);
      })(),
      (function* () {
        yield* wait(0.2);
        pose(other, "oops");
        yield* wait(0.4);
        face(other, p.x);
        pose(other, "handball");
        yield* wait(1.4);
        pose(other, "");
        other.facing = way; // to the referee, who isn't there
        yield* wait(0.12);
        pose(other, "wave");
        yield* wait(0.65);
      })(),
    );
    face(other, p.x);
    pose(other, "shrug");
    pose(p, "shrug");
    yield* wait(0.55);
    pose(p, "");
    pose(other, "");
    p.busy = other.busy = false;
  }

  /** One leg up over the other knee. @param {P} p @param {number} wag of the foot */
  function crossLegs(p, wag) {
    p.reach = [{ x: p.x + p.facing * 8, y: stage.ground() - 14.5, pitch: 0.75 + wag }, null];
  }

  /** Not expecting anyone: one flat out, the other sitting by the ball.
   * @param {P} p has the ball @param {P} other */
  function lounge(p, other) {
    for (const q of [p, other]) {
      letGo(q);
      q.goal = q.x;
      q.pace = 0;
      q.lie = 1;
      q.squat = q.tilt = q.lift = 0;
    }
    face(p, other.x);
    face(other, p.x);
    p.recline = 0.42;
    other.recline = 1.36;
    pose(p, "sit");
    pose(other, "lounge");
    crossLegs(other, 0);
  }

  /** Caught: up in a scramble, then as if nothing had happened.
   * @param {P} p has the ball @param {P} other @returns {Script} */
  function* caught(p, other) {
    const sky = { x: other.x, y: -300 };
    other.watch = sky;
    p.watch = { x: other.x, y: stage.ground() - 10 };
    // One foot going, in time to something
    yield* over(1.1, (k) => {
      crossLegs(other, Math.sin(k * 19) * 0.22);
      p.recline = 0.42 + Math.sin(k * 7) * 0.03;
    });
    // The one sitting up notices first
    p.watch = { x: stage.width() / 2, y: -120 };
    yield* over(0.14, (k) => (p.recline = 0.42 - 0.34 * ease(k)));
    yield* wait(0.3);
    p.watch = { ...other.rig.joints.head };
    pose(p, "nudge");
    yield* wait(0.32);
    // Then the other, all at once
    other.watch = { x: stage.width() / 2, y: -120 };
    pose(other, "sit");
    yield* over(0.13, (k) => {
      other.recline = 1.36 - 1.1 * ease(k);
      other.reach = [null, null];
    });
    pose(p, "");
    yield* together(
      getUp(p, 0.3),
      (function* () {
        yield* wait(0.1);
        pose(other, "");
        yield* getUp(other, 0.3);
      })(),
    );
    // Nothing to see here
    p.watch = other.watch = sky;
    pose(p, "hips");
    yield* wait(0.08);
    pose(other, "hips");
    yield* wait(0.65);
    p.watch = other.watch = null;
    pose(p, "");
    pose(other, "");
    p.busy = other.busy = false;
    stage.unpark(p);
  }

  return {
    bicycle,
    fist,
    lounge,
    caught,
  };
}
