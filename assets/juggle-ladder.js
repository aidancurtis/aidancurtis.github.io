// @ts-check
import { createMoves } from "./juggle-moves.js";
import { createScenes } from "./juggle-scenes.js";
import { createRig, FIST, HEAD, SHOULDER } from "./juggle-rig.js";

/* What the two players do when the ball gets stuck on a word: try and fail to get
   it down, then fetch a ladder together. Used by juggle.js.

   Each scene is written as a generator that runs a little every step and yields
   until the next one, so it reads top to bottom like a script. */

/** @typedef {import("./juggle-rig.js").Pose} Pose */
/** @typedef {import("./juggle-rig.js").Point} Point */
/** @typedef {{x: number, facing: number, goal: number, pace: number, lift: number,
 *   pose: Pose, poseFor: number, tilt: number, barefoot: boolean, busy: boolean,
 *   home: number, lie: number, recline: number, squat: number,
 *   reach: ({x: number, y: number, pitch: number} | null)[], watch: Point | null, grips: (Point | null)[], plants: (Point | null)[],
 *   rig: ReturnType<typeof createRig>}} Actor */
/** @typedef {{left: number, right: number, top: number, bottom: number}} Box */
/** @typedef {Generator<void, void, void>} Script */

/**
 * @template {Actor} P
 * @template {Box} W
 * @param {{players: P[], words: () => W[],
 *   nudge: (word: W, at: Point, vx: number, vy: number) => void, step: number, gravity: number, run: number,
 *   ground: () => number, width: () => number, colors: () => {ink: string},
 *   inRally: () => boolean, shun: (p: P | null) => void, overhead: (p: P) => void,
 *   kicked: () => boolean, setMood: (p: P, mood: "" | "clap" | "oops", seconds: number) => void,
 *   free: (delay: number) => void, playing: () => P | null,
 *   unpark: (p: P) => void}} world
 */
export function createCrew(world) {
  const { players, step: STEP, gravity, run } = world;
  const CLIMB = 46; // px per second
  const SLIDE = 150;
  const RUNG = 11; // px between rungs
  const HALF = 5; // half the ladder's width
  const REST = 0.13; // how far from upright it's leant
  const CARRY = 17; // height of the hands when carrying at arm's length
  const OVERHEAD = 50; // and when walking it up
  const LYING = 3; // height of a ladder lying on the ground

  /** @type {Script | null} */ let script = null;
  /** Putting the ladder away, after play has restarted. @type {Script | null} */
  let errand = null;
  /** `foot` is its bottom end. `angle` is its tilt from upright: positive leans
   * right, and a quarter turn is flat.
   * @type {{foot: Point, angle: number, length: number, sway: number,
   *   swaySpeed: number, dropped: boolean, lying: boolean, spin: number, fall: number,
   *   up: boolean} | null} */
  let ladder = null;
  /** @type {{x: number, y: number, vx: number, vy: number, turn: number} | null} */
  let boot = null;
  /** Where things were a step ago, for drawing in between.
   * @type {{foot: Point | null, lean: number, boot: Point | null, stretcher: [Point, Point] | null}} */
  let before = { foot: null, lean: 0, boot: null, stretcher: null };
  let part = 1;
  let shaken = 0;
  let slips = 0;
  let climbing = false;
  /** Things one or both players are doing on the side. @type {Script[]} */
  let acts = [];
  let lastGag = "";
  /** Whether the ball has just been handled, and nobody saw a thing. */
  let handled = false;
  let lastHandled = false;
  /** The visitor wants the ball back in play, so never mind the argument. */
  let hurry = false;
  let lastCarried = false;
  /** The medics, while they're on. @type {Actor[]} */
  let medics = [];
  /** The two ends of the stretcher. @type {[Point, Point] | null} */
  let stretcher = null;

  // ---------- Stage directions ----------

  /** @param {number} seconds @returns {Script} */
  function* wait(seconds) {
    for (let t = 0; t < seconds; t += STEP) yield;
  }

  /** Runs a function every step for a while, with progress from 0 to 1.
   * @param {number} seconds @param {(k: number) => void} run @returns {Script} */
  function* over(seconds, run) {
    for (let t = STEP; t < seconds; t += STEP) {
      run(t / seconds);
      yield;
    }
    run(1);
  }

  /** @param {number} k */
  const ease = (k) => k * k * (3 - 2 * k);

  /** @param {Actor} p @param {number} x @param {number} [pace] @returns {Script} */
  function* walk(p, x, pace = run * 0.62) {
    p.goal = x;
    p.pace = pace;
    while (Math.abs(p.x - x) > 0.6) yield;
  }

  /** Runs scripts side by side until all are done.
   * @param {Script[]} scripts @returns {Script} */
  function* together(...scripts) {
    let left = scripts;
    while (left.length) {
      left = left.filter((s) => !s.next().done);
      if (left.length) yield;
    }
  }

  /** @param {Actor} p @param {Pose} pose */
  function pose(p, pose) {
    p.pose = pose;
    p.poseFor = 0;
  }

  /** Crouch, spring, and land somewhere.
   * @param {P} p @param {number} x @param {number} lift @returns {Script} */
  function* hop(p, x, lift) {
    const was = p.pose;
    pose(p, "crouch");
    yield* wait(0.16);
    pose(p, was);
    const from = { x: p.x, lift: p.lift };
    const peak = Math.max(from.lift, lift) + 7;
    const up = Math.sqrt(2 * gravity * (peak - from.lift));
    const time = up / gravity + Math.sqrt((2 * (peak - lift)) / gravity);
    yield* over(time, (k) => {
      const t = k * time;
      p.x = p.goal = from.x + (x - from.x) * k;
      p.lift = Math.max(0, from.lift + up * t - (gravity * t * t) / 2);
    });
    p.lift = lift;
  }

  /** @param {Actor} p @param {number} x */
  const face = (p, x) => {
    if (Math.abs(x - p.x) > 2) p.facing = Math.sign(x - p.x);
  };

  /** @param {number} x */
  const onPitch = (x) => Math.max(16, Math.min(world.width() - 16, x));

  /** @param {Actor} p */
  const letGo = (p) => {
    p.grips = [null, null];
    p.plants = [null, null];
  };

  /** A ladder nobody is holding: it comes down, and clatters.
   * @param {NonNullable<typeof ladder>} l */
  function topple(l) {
    const way = Math.sign(l.angle) || 1;
    const floor = world.ground() - LYING;
    l.fall += gravity * STEP;
    l.foot.y = Math.min(floor, l.foot.y + l.fall * STEP);
    if (l.foot.y === floor) l.fall = 0;
    // It tips over faster the further it has gone
    l.spin += (0.5 + 7.5 * Math.sin(Math.min(Math.PI / 2, Math.abs(l.angle)))) * STEP;
    let lean = Math.abs(l.angle) + l.spin * STEP;
    if (lean >= Math.PI / 2) {
      lean = Math.PI / 2;
      l.spin = l.spin > 0.9 ? -l.spin * 0.22 : 0;
    }
    l.angle = way * lean;
    if (l.spin === 0 && l.fall === 0) {
      l.dropped = false;
      l.lying = true;
    }
  }

  // ---------- Failed attempts ----------

  /** @param {P} a @param {P} b @param {Point} ball @returns {Script} */
  function* jump(a, b, ball) {
    yield* walk(a, onPitch(ball.x - Math.sign(ball.x - a.x) * 3));
    face(b, a.x);
    for (let i = 0; i < 2; i++) {
      pose(a, "crouch");
      yield* wait(0.26);
      pose(a, "reach");
      let up = 190 + i * 18;
      do {
        a.lift = Math.max(0, a.lift + up * STEP);
        up -= gravity * STEP;
        yield;
      } while (a.lift > 0);
      yield* wait(0.1);
      pose(a, "");
      yield* wait(0.35);
    }
  }

  /** @param {P} a @param {P} b @param {Point} ball @returns {Script} */
  function* throwBoot(a, b, ball) {
    const side = ball.x > world.width() / 2 ? -1 : 1;
    yield* walk(a, onPitch(ball.x + side * 34));
    face(a, ball.x);
    pose(a, "crouch"); // taking it off
    yield* wait(0.5);
    a.barefoot = true;
    pose(a, "windup");
    yield* wait(0.4);
    pose(a, "throw");
    yield* wait(0.06);
    const hand = a.rig.joints.hands[0];
    const rise = Math.max(20, hand.y - ball.y + 4); // high enough, but the word's in the way
    boot = {
      x: hand.x, y: hand.y, turn: 0,
      vx: -side * 62, vy: -Math.sqrt(2 * gravity * rise),
    };
    while (boot && boot.y < world.ground() - 2) {
      boot.vy += gravity * STEP;
      boot.x += boot.vx * STEP;
      boot.y += boot.vy * STEP;
      boot.turn += STEP * 10;
      for (const w of world.words()) {
        const inX = boot.x > w.left - 3 && boot.x < w.right + 3;
        if (inX && boot.vy < 0 && boot.y < w.bottom + 3 && boot.y > w.top) {
          world.nudge(w, boot, boot.vx, boot.vy * 0.9);
          boot.y = w.bottom + 3;
          boot.vy *= -0.35;
        }
      }
      yield;
    }
    pose(a, "");
    if (boot) {
      boot.y = world.ground() - 2;
      boot.turn = 0;
      yield* wait(0.2);
      yield* walk(a, onPitch(boot.x - a.facing * 4));
    }
    pose(a, "crouch");
    yield* wait(0.5);
    boot = null;
    a.barefoot = false;
    pose(a, "");
    yield* wait(0.15);
  }

  /** @param {P} a @param {P} b @param {Point} ball @returns {Script} */
  function* shoulders(a, b, ball) {
    const x = onPitch(ball.x);
    const side = a.x < b.x ? -1 : 1;
    yield* together(walk(b, x), walk(a, onPitch(x + side * 24)));
    face(a, b.x);
    face(b, a.x);
    yield* wait(0.2);
    yield* hop(a, x, SHOULDER + 1);
    // Feet on the shoulders, ankles held
    pose(a, "reach");
    const stand = (/** @type {number} */ lean) => {
      const [s0, s1] = b.rig.joints.shoulders;
      a.x = a.goal = b.x + Math.sin(lean) * 9;
      a.lift = world.ground() - Math.min(s0.y, s1.y) + 1;
      a.plants = [{ x: s0.x + 2, y: s0.y - 1 }, { x: s1.x - 2, y: s1.y - 1 }];
      b.grips = [{ x: s0.x + 4, y: s0.y - 4 }, { x: s1.x - 4, y: s1.y - 4 }];
      a.tilt = lean;
      b.tilt = -lean * 0.35;
    };
    yield* over(1.25, (k) => stand(Math.sin(k * 13) * 0.13 * (0.3 + k)));
    a.tilt = b.tilt = 0;
    letGo(a);
    letGo(b);
    pose(a, "");
    yield* hop(a, onPitch(x + side * 28), 0);
    yield* wait(0.2);
  }

  // ---------- The ladder ----------

  /** A point on the ladder, some way up from its foot.
   * @param {number} s @param {number} [across] */
  function rung(s, across = 0) {
    if (!ladder) return { x: 0, y: 0 };
    const a = ladder.angle + ladder.sway;
    return {
      x: ladder.foot.x + Math.sin(a) * s + Math.cos(a) * across,
      y: ladder.foot.y - Math.cos(a) * s + Math.sin(a) * across,
    };
  }

  /** Holds the ladder so that it passes through two points `gap` apart along it.
   * @param {Point} low @param {Point} high @param {number} s how far up `low` is */
  function hang(low, high, s) {
    if (!ladder) return;
    const angle = Math.atan2(high.x - low.x, low.y - high.y);
    ladder.angle = angle;
    ladder.foot = { x: low.x - Math.sin(angle) * s, y: low.y + Math.cos(angle) * s };
  }

  /** Where hand or foot `i` of a climber holds on, `c` along the ladder: each stays
   * put on its rung, then moves up two.
   * @param {number} c @param {number} offset @param {number} beat */
  function hold(c, offset, beat) {
    const cycle = RUNG * 2;
    const n = (c + offset) / cycle + beat;
    const k = n - Math.floor(n);
    const moved = ease(Math.max(0, Math.min(1, (k - 0.55) / 0.45)));
    return (Math.floor(n) - beat + moved) * cycle;
  }

  /** Puts a climber on the ladder with hands and feet on the rungs.
   * @param {P} p @param {number} c how far up their feet are */
  function climbAt(p, c) {
    const body = rung(c);
    p.x = p.goal = body.x;
    p.lift = world.ground() - body.y;
    p.tilt = ladder ? (ladder.angle + ladder.sway) * 0.8 : 0;
    p.plants = [0, 1].map((i) => {
      const s = Math.max(i ? 0.1 : 0, hold(c, 10, i * 0.5));
      return s < 2 ? { x: rung(0, i ? -3 : 3).x, y: world.ground() } : rung(s, i ? -2.8 : 2.8);
    });
    p.grips = [0, 1].map((i) => rung(hold(c, 50, i ? 0 : 0.5), i ? -HALF : HALF));
  }

  /** Walks the ladder up or down, hand over hand, as a player moves under it.
   * @param {P} p @param {number} height of their hands */
  function push(p, height) {
    if (!ladder) return;
    const dx = p.x - ladder.foot.x;
    const dir = Math.sign(dx) || 1;
    const reach = Math.max(6, Math.abs(dx) + 4);
    ladder.angle = dir * Math.atan2(reach, height);
    const s = Math.hypot(reach, height);
    p.grips = [0, 1].map((i) => {
      const at = hold(-s, i * 4, i * 0.5);
      return rung(Math.max(s - 5, Math.min(s + 4, -at)), i ? -2 : 2);
    });
  }

  // ---------- The scene ----------

  /** @param {{x: number, y: number, word: W}} ball @returns {Script} */
  function* scene(ball) {
    const [p0, p1] = players;
    const [a, b] =
      Math.abs(p0.x - ball.x) <= Math.abs(p1.x - ball.x) ? [p0, p1] : [p1, p0];

    yield* wait(0.5);
    pose(b, "scratch");
    yield* wait(1);
    pose(b, "");

    const wrong = wrongWord(ball);
    /** @type {("" | "wrong" | "bonk")[]} */
    const gags = wrong ? ["wrong", "bonk"] : ["bonk"];
    let gag = Math.random() < 0.65 ? gags[Math.floor(Math.random() * gags.length)] : "";
    if (gag && gag === lastGag) gag = gags.find((g) => g !== lastGag) ?? "";
    lastGag = gag;

    // Often straight to the ladder; otherwise they try something that won't work
    // first, or two things if there's no gag to come
    const luck = Math.random();
    const tries = luck < 0.45 ? 0 : luck < 0.8 || gag ? 1 : 2;
    const attempts = [jump, throwBoot, shoulders];
    while (attempts.length > tries) {
      attempts.splice(Math.floor(Math.random() * attempts.length), 1);
    }
    if (Math.random() < 0.5) attempts.reverse();
    for (const attempt of attempts) yield* attempt(a, b, ball);

    if (Math.abs(a.x - b.x) < 30) {
      const away = a.x < b.x ? -1 : 1;
      const x = onPitch(a.x + away * 22);
      yield* Math.abs(x - b.x) > 24 ? walk(a, x) : walk(b, onPitch(b.x - away * 30));
    }
    face(a, b.x);
    face(b, a.x);
    if (tries > 0) {
      pose(a, "shrug");
      yield* wait(0.15);
      pose(b, "shrug");
      yield* wait(0.7);
      pose(a, "");
      pose(b, "");
    }

    const length = (world.ground() - ball.word.bottom - 3) / Math.cos(REST);
    if (gag === "bonk") {
      const { base, lies } = yield* bonk(a, b, ball, length);
      yield* finish(b, a, ball, base, lies, length);
      return;
    }
    const target = gag === "wrong" && wrong ? wrong : ball;
    let { base, lies } = yield* carryIn(a, b, target, length);
    yield* raise(a, b, base, lies, true);
    if (gag === "wrong") base = yield* wrongOne(a, b, ball, base, lies, length);
    yield* finish(a, b, ball, base, lies, length);
  }

  /** A word to put the ladder under by mistake: not the right one, and no lower, so
   * the ladder fits beneath it.
   * @param {{x: number, word: W}} ball */
  function wrongWord(ball) {
    const others = world.words().filter(
      (w) => w !== ball.word && w.bottom <= ball.word.bottom + 1,
    );
    if (!others.length) return null;
    const w = others[Math.floor(Math.random() * others.length)];
    return { x: (w.left + w.right) / 2, word: w };
  }

  /** Where a ladder goes for a ball, and which way it lies first.
   * @param {number} x @param {number} length */
  function plan(x, length) {
    const edge = x < world.width() / 2 ? -1 : 1; // the side it comes from
    const room = edge < 0 ? x : world.width() - x;
    const leads = room > length + 8; // whether the foot of it comes in first
    const lies = leads ? edge : -edge; // which way it lies from its foot
    return { edge, leads, lies, base: x - lies * Math.sin(REST) * length };
  }

  /** @param {number} length */
  const newLadder = (length) => ({
    foot: { x: -999, y: 0 }, angle: Math.PI / 2, length, sway: 0, swaySpeed: 0,
    dropped: false, lying: false, spin: 0, fall: 0, up: false,
  });

  /** Off to fetch it, and back with one at each end; then its foot goes down.
   * @param {P} a takes the top end @param {P} b @param {{x: number}} target
   * @param {number} length @returns {Generator<void, {base: number, lies: number}, void>} */
  function* carryIn(a, b, target, length) {
    const { edge, leads, lies, base } = plan(target.x, length);
    const near = 14; // where each holds it, from the foot
    const far = length - 30;
    const start = edge < 0 ? -20 : world.width() + 20;
    const aOff = start + edge * (leads ? far - near : 0);
    const bOff = start + edge * (leads ? 0 : far - near);
    yield* together(walk(a, aOff, run * 0.9), walk(b, bOff, run * 0.9));
    ladder = newLadder(length);
    const carry = () => {
      // Hands at arm's length by the hip, rising and falling with each stride
      const grip = (/** @type {P} */ p) => {
        const s = p.rig.joints.shoulders[0];
        return { x: p.x - edge * 1, y: s.y + 17.2 };
      };
      const low = grip(b);
      const high = grip(a);
      hang(low, high, near);
      b.grips = [rung(near), null];
      a.grips = [rung(Math.hypot(high.x - low.x, high.y - low.y) + near), null];
    };
    const pace = run * 0.5;
    const arrive = together(
      walk(a, base + lies * far, pace),
      walk(b, base + lies * near, pace),
    );
    while (!arrive.next().done) {
      carry();
      yield;
    }
    yield* over(0.25, carry);

    face(a, base);
    face(b, base + lies * 40);
    const set = { ...ladder.foot };
    pose(b, "crouch");
    const highAt = () => ({ x: a.x, y: world.ground() - CARRY - 5 });
    yield* over(0.5, (k) => {
      if (!ladder) return;
      const e = ease(k);
      ladder.foot = {
        x: set.x + (base - set.x) * e,
        y: set.y + (world.ground() - set.y) * e,
      };
      const h = highAt();
      ladder.angle = Math.atan2(h.x - ladder.foot.x, ladder.foot.y - h.y);
      b.grips = [rung(near + 4, 2), rung(near, -2)];
      a.grips = [rung(Math.hypot(h.x - ladder.foot.x, h.y - ladder.foot.y)), null];
    });
    return { base, lies };
  }

  /** Holding it steady, near the foot. @param {P} b */
  const brace = (b) => {
    if (!ladder) return;
    // Hands move up the rails as it rises, and the brace comes up with it
    const up = 1 - Math.abs(ladder.angle) / (Math.PI / 2);
    pose(b, up < 0.45 ? "crouch" : "ready");
    const s = 9 + 25 * up;
    b.grips = [rung(s + 3, 2), rung(s - 3, -2)];
  };

  /** One steps round to foot it, while the other gets under it and walks it up.
   * @param {P} a @param {P} b @param {number} base @param {number} lies
   * @param {boolean} fromLow whether it still has to be lifted overhead
   * @returns {Script} */
  function* raise(a, b, base, lies, fromLow) {
    b.grips = [null, null];
    pose(b, "");
    const lift = together(
      (function* () {
        yield* walk(b, onPitch(base - lies * 11), run * 0.4);
        face(b, base + lies * 40);
        pose(b, "crouch");
        yield* wait(0.15);
      })(),
      (function* () {
        if (!fromLow) return;
        yield* wait(0.35);
        // Dip, then heave it overhead
        pose(a, "crouch");
        yield* over(0.22, () => push(a, CARRY + 5));
        pose(a, "");
        yield* over(0.6, (k) => push(a, CARRY + 5 + (OVERHEAD - CARRY - 5) * ease(k)));
      })(),
    );
    while (!lift.next().done) {
      if (!a.grips[1]) push(a, fromLow ? CARRY + 5 : OVERHEAD);
      yield;
    }
    a.goal = base + lies * (OVERHEAD * Math.tan(REST) - 4);
    while (Math.abs(a.x - a.goal) > 0.6) {
      // Slower as it comes upright, where each step swings it further
      a.pace = 18 + Math.min(40, Math.abs(a.x - a.goal) * 0.9);
      push(a, OVERHEAD);
      brace(b);
      yield;
    }
    if (!ladder) return;
    ladder.angle = lies * REST;
    ladder.up = true;
    ladder.swaySpeed = 0.25;
    letGo(a);
    yield* wait(0.25);
  }

  // ---------- Gag: the wrong word ----------

  /** @param {P} p */
  const headOf = (p) => ({ ...p.rig.joints.head });

  /** Up the ladder, and the ball isn't there. Returns the ladder's new base.
   * @param {P} a @param {P} b @param {{x: number, word: W}} ball
   * @param {number} base @param {number} lies @param {number} length
   * @returns {Generator<void, number, void>} */
  function* wrongOne(a, b, ball, base, lies, length) {
    const top = length - FIST - 4;
    yield* walk(a, base, 60);
    climbing = true;
    for (let c = 0; c < top; c += CLIMB * 1.3 * STEP) {
      climbAt(a, Math.min(top, c));
      brace(b);
      yield;
    }
    /** @param {number} seconds @returns {Script} */
    const stay = (seconds) =>
      over(seconds, () => {
        climbAt(a, top);
        brace(b);
      });
    // Reach up, and find nothing. Look along at the ball. Look down at each other.
    pose(a, "punch");
    yield* over(0.6, () => {
      climbAt(a, top);
      a.grips[0] = null;
      a.watch = rung(length + 30);
      brace(b);
    });
    pose(a, "");
    a.watch = null;
    yield* stay(0.5);
    yield* over(0.8, () => {
      climbAt(a, top);
      brace(b);
      a.watch = headOf(b);
      b.watch = headOf(a);
    });
    // Nobody says anything
    b.watch = null;
    for (let c = top; c > 0; c -= 70 * STEP) {
      climbAt(a, Math.max(0, c));
      brace(b);
      yield;
    }
    climbing = false;
    letGo(a);
    a.lift = 0;
    a.tilt = 0;
    a.watch = null;
    face(a, base);
    pose(a, "facepalm");
    yield* over(0.9, () => brace(b));
    pose(a, "");

    // Shuffle it over, upright, one on each side
    if (!ladder) return base;
    const next = ball.x - lies * Math.sin(REST) * length;
    ladder.up = false;
    yield* walk(a, base + lies * 12, 60);
    const grip = () => {
      if (!ladder) return;
      a.grips = [rung(33, lies * 4), rung(25, lies * 4)];
      b.grips = [rung(33, -lies * 4), rung(25, -lies * 4)];
    };
    pose(b, "");
    yield* over(0.4, (k) => {
      if (!ladder) return;
      ladder.angle = lies * REST * (1 - ease(k));
      ladder.foot.y = world.ground() - 4 * ease(k);
      face(a, base);
      face(b, base + lies);
      grip();
    });
    a.goal = next + lies * 12;
    b.goal = next - lies * 12;
    a.pace = b.pace = 62;
    let t = 0;
    while (Math.abs(a.x - a.goal) > 0.6 || Math.abs(b.x - b.goal) > 0.6) {
      t += STEP;
      ladder.foot.x = (a.x + b.x) / 2;
      ladder.angle = Math.sin(t * 5) * 0.035; // it doesn't want to stay upright
      a.facing = -lies;
      b.facing = lies;
      grip();
      // Brushing past a word that hangs lower than the ladder's top
      const tip = rung(length);
      for (const w of world.words()) {
        if (w.bottom > tip.y && tip.x > w.left - 6 && tip.x < w.right + 6) {
          world.nudge(w, { x: tip.x, y: w.bottom }, Math.sign(next - base) * 9, -5);
        }
      }
      yield;
    }
    const from = { x: ladder.foot.x, angle: ladder.angle };
    yield* over(0.4, (k) => {
      if (!ladder) return;
      const e = ease(k);
      ladder.foot.x = from.x + (next - from.x) * e;
      ladder.foot.y = world.ground() - 4 * (1 - e);
      ladder.angle = from.angle + (lies * REST - from.angle) * e;
      grip();
    });
    ladder.up = true;
    letGo(a);
    return next;
  }

  // ---------- Gag: mind the ladder ----------

  /** Down onto the ground.
   * @param {P} p @param {number} recline @param {number} [time] @returns {Script} */
  function* fall(p, recline, time = 0.34) {
    p.recline = recline;
    // Falling, not lowering: slow to start, stopped by the ground
    yield* over(time, (k) => (p.lie = k * k));
  }

  /** @param {P} p @param {number} [time] @returns {Script} */
  function* getUp(p, time = 0.5) {
    const from = p.lie;
    yield* over(time, (k) => (p.lie = from * (1 - ease(k))));
    p.lie = 0;
  }

  /** One brings it alone, balanced on a shoulder, where it see-saws every time they
   * look up. The other comes to help, and stands under the end of it.
   * @param {P} a @param {P} b does the carrying @param {Point} ball
   * @param {number} length
   * @returns {Generator<void, {base: number, lies: number}, void>} */
  function* bonk(a, b, ball, length) {
    const { edge, lies, base } = plan(ball.x, length);
    const middle = length / 2;
    const stop = base + lies * Math.sqrt(middle * middle - SHOULDER * SHOULDER);
    const under = stop - lies * (middle - 9); // beneath the front end
    const clear = stop - lies * (middle + 18);
    const off = edge < 0 ? -length : world.width() + length;
    yield* together(walk(b, off, run * 0.9), walk(a, onPitch(clear)));
    face(a, stop);
    ladder = newLadder(length);

    // As high as it goes before the back end hits the ground
    const high = Math.min(0.6, Math.asin((SHOULDER - 7) / middle));
    // How far the front end is tipped up, and how fast it's moving
    let tip = 0;
    let turn = 0;
    const balance = () => {
      if (!ladder) return;
      const s = b.rig.joints.shoulders[0];
      ladder.angle = lies * (Math.PI / 2 + tip);
      ladder.foot = {
        x: s.x - Math.sin(ladder.angle) * middle,
        y: s.y + 1 + Math.cos(ladder.angle) * middle,
      };
      b.grips = [rung(middle - 11, 1), rung(middle - 6, -1)];
      b.tilt = lies * tip * 0.35; // leaning back as it goes up
    };
    /** Holds the ladder while something else happens. @param {Script} script @returns {Script} */
    const during = function* (script) {
      while (!script.next().done) {
        balance();
        yield;
      }
    };
    /** Looking up tips it up. @param {number} to @param {number} seconds */
    const tipUp = function* (to, seconds) {
      const from = tip;
      turn = 0;
      yield* over(seconds, (k) => {
        tip = from + (to - from) * ease(k);
        balance();
      });
    };
    /** The tip at which the underside rests on the other's head. */
    const onHead = () => {
      const s = b.rig.joints.shoulders[0];
      const head = a.rig.joints.head;
      const rise = s.y + 1 - (head.y - HEAD - HALF * 0.7);
      return Math.asin(Math.max(-0.9, Math.min(0.9, rise / Math.max(10, Math.abs(head.x - s.x)))));
    };

    b.watch = { x: base, y: world.ground() - 30 };
    yield* during(walk(b, stop, run * 0.5));
    b.facing = -lies;
    yield* during(wait(0.25));

    // Looks up for the ball, and the front end goes up. The other comes in to help.
    b.watch = ball;
    yield* tipUp(high * 0.8, 0.6);
    yield* during(walk(a, under, 95));
    face(a, stop);
    a.watch = ball;
    yield* during(wait(0.35));

    // Looks back down. Duck!
    b.watch = { x: base, y: world.ground() - 20 };
    a.watch = null;
    for (let t = 0; tip > 0; t += STEP) {
      turn -= 6.5 * STEP;
      tip += turn * STEP;
      if (t > 0.03 && a.pose !== "duck") pose(a, "duck");
      balance();
      yield;
    }
    // Caught, with a bit of a bounce
    const hard = turn;
    yield* over(0.4, (k) => {
      tip = Math.abs(hard * 0.06 * Math.sin(k * 9)) * (1 - k);
      balance();
    });
    tip = 0;
    yield* during(wait(0.35));

    // Where was it again? Up it goes. Safe now: the other gets up for a look as well.
    b.watch = ball;
    yield* tipUp(high, 0.7);
    pose(a, "");
    a.watch = ball;
    yield* during(wait(0.75));

    // Looks down again
    b.watch = { x: base, y: world.ground() - 20 };
    turn = 0;
    while (tip > onHead()) {
      turn -= 9 * STEP;
      tip = Math.max(onHead(), tip + turn * STEP);
      balance();
      yield;
    }

    // Bonk. It kicks back up off the head, whose owner's knees give way.
    const blow = -turn;
    turn = blow * 0.38;
    pose(a, "dazed");
    a.watch = null;
    b.watch = headOf(a);
    const lean = -lies; // away from the ladder
    for (let t = 0; t < 0.85; t += STEP) {
      turn -= 5 * STEP;
      tip += turn * STEP;
      const rest = Math.max(0.12, onHead());
      if (tip < rest) {
        tip = rest;
        turn = turn < -0.25 ? -turn * 0.25 : 0;
      }
      // The carrier feels the knock and holds it there; the other is seeing stars
      if (t > 0.3) {
        tip += (0.34 - tip) * STEP * 7;
        turn = 0;
      }
      a.tilt = Math.sin(t * 11) * 0.16 * Math.min(1, t * 4);
      balance();
      yield;
    }
    // Over they go, backwards, stiff at first
    const swayed = a.tilt;
    yield* over(0.16, (k) => {
      a.tilt = swayed + (lean * 0.3 - swayed) * k * k;
      balance();
    });
    pose(a, "sit");
    yield* together(
      fall(a, 0.8, 0.3),
      over(0.3, (k) => {
        a.tilt = lean * 0.3 * (1 - k);
        balance();
      }),
    );
    a.tilt = 0;
    b.watch = headOf(a);
    yield* during(wait(0.7));
    pose(a, "scratch");
    yield* during(wait(0.9));

    // Up, keeping a hand over the head and an eye on it, and well out of the way
    b.watch = ball;
    yield* tipUp(high, 0.45);
    pose(a, "");
    yield* during(getUp(a, 0.6));
    pose(a, "duck");
    yield* during(wait(0.2));
    yield* during(walk(a, onPitch(clear), 85));
    pose(a, "");
    face(a, stop);
    b.watch = null;
    a.watch = null;
    b.tilt = 0;

    // Off the shoulder, foot to the ground, ready to walk it up
    if (!ladder) return { base, lies };
    const from = { foot: { ...ladder.foot }, angle: ladder.angle };
    const bx = b.x;
    const reach = Math.abs(bx - base) + 4;
    const to = lies * Math.atan2(reach, OVERHEAD);
    b.facing = -lies;
    yield* over(0.9, (k) => {
      if (!ladder) return;
      const e = ease(k);
      ladder.angle = from.angle + (to - from.angle) * e;
      ladder.foot = {
        x: from.foot.x + (base - from.foot.x) * e,
        y: from.foot.y + (world.ground() - from.foot.y) * e,
      };
      const s = b.rig.joints.shoulders[0];
      const at = Math.hypot(s.x - ladder.foot.x, s.y - 10 - ladder.foot.y);
      b.grips = [rung(at + 3, 2), rung(at - 3, -2)];
    });
    yield* raise(b, a, base, lies, false);
    return { base, lies };
  }

  // ---------- Getting the ball ----------

  /** Up the ladder, pop the ball off, and back to play.
   * @param {P} a climbs @param {P} b @param {{x: number, word: W}} ball
   * @param {number} base @param {number} lies @param {number} length
   * @returns {Script} */
  function* finish(a, b, ball, base, lies, length) {
    world.nudge(ball.word, rung(length), 0, -70); // it knocks against the word
    // Up it, with the other holding it steady
    const need = length - FIST + 3;
    yield* walk(a, base, 60);
    climbing = true;
    let c = 0;
    while (c < need) {
      c = Math.min(need, c + CLIMB * STEP);
      climbAt(a, c);
      brace(b);
      if (shaken > 1.2 && slips < 2) {
        slips++;
        shaken = 0;
        while (c > 0) {
          c = Math.max(0, c - SLIDE * STEP);
          climbAt(a, c);
          a.grips = [rung(c + 40, HALF), rung(c + 37, -HALF)];
          a.plants = [rung(c, HALF), rung(c, -HALF)];
          brace(b);
          yield;
        }
        letGo(a);
        a.lift = 0;
        a.tilt = 0;
        pose(a, "scratch");
        yield* wait(0.8);
        pose(a, "");
      }
      yield;
    }

    const sly = !lastHandled && Math.random() < 0.6;
    lastHandled = sly;
    if (sly) yield* glance(a, b, need);

    // A punch up into the word knocks the ball off it
    pose(a, "punch");
    yield* over(0.34, () => {
      climbAt(a, need);
      a.grips[0] = null;
      brace(b);
    });
    climbing = false;
    if (sly) {
      yield* handball(a, b, base, need);
      a.busy = false;
      script = null;
      errand = putAway(a, b, base, lies, 0);
      return;
    }
    const down = need / SLIDE + 0.25;
    a.busy = false; // free to play as soon as they're down
    script = null;
    errand = putAway(a, b, base, lies, need);
    world.free(down + 0.2);
  }

  /** Leaning out from the ladder to see if anyone's looking, one way and then the other.
   * @param {P} a @param {P} b @param {number} c how far up they are @returns {Script} */
  function* glance(a, b, c) {
    /** @param {number} way @param {number} k */
    const lean = (way, k) => {
      climbAt(a, c);
      a.tilt += way * 0.42 * k;
      // Hanging on with the other hand
      a.grips[way > 0 ? 0 : 1] = null;
      a.watch = { x: a.x + way * 120, y: world.ground() - a.lift - 30 };
      brace(b);
    };
    pose(a, "peer");
    for (const way of [-1, 1]) {
      yield* over(0.28, (k) => lean(way, ease(k)));
      yield* over(0.3, () => lean(way, 1));
      yield* over(0.22, (k) => lean(way, 1 - ease(k)));
    }
    a.watch = null;
    pose(a, "");
    yield* over(0.12, () => {
      climbAt(a, c);
      brace(b);
    });
  }

  /** The ball's down, by way of a fist. One appeals for it, and the other says it came
   * off their head. @param {P} a @param {P} b @param {number} base
   * @param {number} top how far up the climber is @returns {Script} */
  function* handball(a, b, base, top) {
    handled = true;
    hurry = false;
    world.free(0.1);
    const away = Math.sign(b.x - base) || 1;
    // Either side of the ladder, unless it's up against the edge
    const room = base - away * 30 === onPitch(base - away * 30);
    const spot = onPitch(base + away * (room ? -30 : 24));
    const apart = onPitch(room ? base + away * 34 : spot + away * 36);
    /** @param {number} seconds @returns {Script} */
    const beat = function* (seconds) {
      for (let t = 0; t < seconds && !hurry; t += STEP) yield;
    };
    const slide = function* () {
      // Caught with a fist in the air
      for (let t = 0; t < 0.4; t += STEP) {
        climbAt(a, top);
        a.grips[0] = null;
        yield;
      }
      pose(a, "");
      for (let c = top; c > 0; ) {
        c = Math.max(0, c - SLIDE * 0.8 * STEP);
        climbAt(a, c);
        a.grips = [rung(c + 40, HALF), rung(c + 37, -HALF)];
        a.plants = [rung(c, HALF), rung(c, -HALF)];
        yield;
      }
      letGo(a);
      a.lift = 0;
      a.tilt = 0;
      // Well clear of the evidence
      if (!hurry) yield* walk(a, spot, 150);
      face(a, b.x);
      pose(a, "header");
    };
    // It's a moment before it sinks in
    const appeal = function* () {
      yield* beat(0.3);
      letGo(b);
      pose(b, "oops");
      yield* beat(0.35);
      pose(b, "");
      if (!hurry) yield* walk(b, apart, 130);
      face(b, base);
      pose(b, "handball");
    };
    yield* together(slide(), appeal());
    face(a, b.x);
    face(b, a.x);
    yield* beat(0.9);
    // To the referee, who isn't there
    pose(b, "");
    b.facing = away;
    yield* beat(0.12);
    pose(b, "wave");
    yield* beat(0.65);
    face(b, a.x);
    pose(b, "shrug");
    pose(a, "shrug");
    yield* beat(0.7);
    pose(a, "");
    pose(b, "");
    handled = false;
  }

  /** Down the ladder and back into play, while the other takes it away.
   * @param {P} a @param {P} b @param {number} base @param {number} lies
   * @param {number} top how far up the climber is @returns {Script} */
  function* putAway(a, b, base, lies, top) {
    pose(a, "");
    let c = top;
    while (c > 0) {
      c = Math.max(0, c - SLIDE * STEP);
      climbAt(a, c);
      a.grips = [rung(c + 40, HALF), rung(c + 37, -HALF)];
      a.plants = [rung(c, HALF), rung(c, -HALF)];
      yield;
    }
    letGo(a);
    a.lift = 0;
    a.tilt = 0;

    // Round to the other side, and walk it down
    pose(b, "");
    b.grips = [null, null];
    yield* wait(0.2);
    yield* walk(b, base + lies * 4, run * 0.4);
    face(b, base);
    if (!ladder) return;
    ladder.up = false;
    const middle = ladder.length / 2;
    b.goal = base + lies * Math.sqrt(Math.max(0, middle * middle - SHOULDER * SHOULDER));
    b.facing = -lies;
    while (Math.abs(b.x - b.goal) > 0.6) {
      b.pace = 22 + Math.min(36, Math.abs(b.x - base) * 0.8);
      push(b, OVERHEAD);
      b.facing = -lies;
      yield;
    }
    // Onto the shoulder at its balance point, and off with it
    const from = { foot: { ...ladder.foot }, angle: ladder.angle };
    const rest = () => {
      const s = b.rig.joints.shoulders[0];
      return { x: s.x, y: s.y + 1 };
    };
    const onShoulder = (/** @type {number} */ k) => {
      if (!ladder) return;
      const s = rest();
      const angle = from.angle + (lies * (Math.PI / 2) - from.angle) * k;
      const goal = {
        x: s.x - Math.sin(angle) * middle,
        y: s.y + Math.cos(angle) * middle,
      };
      ladder.angle = angle;
      ladder.foot = {
        x: from.foot.x + (goal.x - from.foot.x) * k,
        y: from.foot.y + (goal.y - from.foot.y) * k,
      };
      b.grips = [rung(middle + b.facing * lies * 9, 1), rung(middle + b.facing * lies * 5, -1)];
    };
    b.grips = [null, null];
    yield* over(1, (k) => onShoulder(ease(k)));
    const side = base < world.width() / 2 ? -1 : 1;
    const off = side < 0 ? -ladder.length : world.width() + ladder.length;
    b.goal = off;
    b.pace = run * 0.55;
    while (Math.abs(b.x - off) > 1) {
      onShoulder(1);
      yield;
    }
    ladder = null;
    letGo(b);
    b.x = b.goal = side < 0 ? -20 : world.width() + 20;
    b.rig.reset(b.x, -side);
    yield* walk(b, onPitch(side < 0 ? 20 : world.width() - 20));
    b.busy = false;
  }

  // ---------- Gag: injuries ----------

  /** Out of nowhere, something goes. @param {P} p @param {P} other @returns {Script} */
  function* injury(p, other) {
    p.goal = p.x;
    p.pace = 0;
    letGo(p);
    // Pulls up, hand to the back of the leg, a hop or two to test it. No.
    pose(p, "hurt");
    yield* wait(0.45);
    yield* hop(p, onPitch(p.x - p.facing * 5), 0);
    pose(p, "hurt");
    yield* wait(0.3);
    pose(p, "cheer"); // arms flung up
    yield* wait(0.14);
    const x = p.x;
    const land = Math.max(36, Math.min(world.width() - 36, x - p.facing * 9));
    yield* together(
      fall(p, 1.25, 0.42),
      over(0.42, (k) => (p.x = p.goal = x + (land - x) * k)),
    );
    pose(p, "clutch");
    // Agony
    yield* over(1.5, (k) => (p.recline = 1.25 + Math.sin(k * 22) * 0.12));
    // Sometimes it's serious
    const carried = !lastCarried && Math.random() < 0.4;
    lastCarried = carried;
    if (carried) {
      // Up on one elbow, with a hand in the air for the medics
      yield* over(0.35, (k) => (p.recline = 1.25 - 0.4 * ease(k)));
      pose(p, "call");
      const edge = p.x < world.width() / 2 ? -100 : world.width() + 100;
      p.watch = { x: edge, y: world.ground() - 40 };
      yield* wait(1.5);
      p.watch = null;
      pose(p, "clutch");
      yield* over(0.3, (k) => (p.recline = 0.85 + 0.4 * ease(k)));
      yield* stretcherOff(p, other);
      return;
    }
    // A peek, to see if anyone's fallen for it
    p.watch = headOf(other);
    yield* over(0.35, (k) => (p.recline = 1.25 - 0.65 * ease(k)));
    yield* over(0.7, () => (p.watch = headOf(other)));
    // Agony again, with less conviction
    yield* over(0.25, (k) => (p.recline = 0.6 + 0.6 * ease(k)));
    p.watch = null;
    yield* over(0.6, (k) => (p.recline = 1.2 + Math.sin(k * 10) * 0.06));
    // Oh well. Absolutely fine.
    pose(p, "");
    yield* getUp(p, 0.3);
    yield* hop(p, p.x, 0);
    if (!other.busy) face(p, other.x);
    pose(p, "shrug");
    yield* wait(0.5);
    pose(p, "");
    p.busy = false;
  }

  /** @param {number} x @param {number} facing @returns {Actor} */
  const newMedic = (x, facing) => ({
    x, facing, goal: x, pace: 0, lift: 0, pose: "", poseFor: 0, tilt: 0, barefoot: false,
    busy: true, home: 0, lie: 0, recline: 0, squat: 0, reach: [null, null], watch: null,
    grips: [null, null], plants: [null, null], rig: createRig(x, facing),
  });

  /** Two medics jog on, load up the casualty and carry them off. The casualty is back
   * a moment later, right as rain.
   * @param {P} p @param {P} other @returns {Script} */
  function* stretcherOff(p, other) {
    const dir = p.facing;
    const edge = p.x < world.width() / 2 ? -1 : 1;
    const HALFWAY = 35; // from the middle of the stretcher to each medic
    const middle = p.x - dir * 4; // of someone lying down
    const start = edge < 0 ? -70 : world.width() + 70;
    const lead = newMedic(start - edge * HALFWAY, -edge);
    const rear = newMedic(start + edge * HALFWAY, -edge);
    medics = [lead, rear];

    /** Each end of the stretcher is wherever the hands holding it are: at arm's length,
     * and never let go of. */
    const hold = () => {
      const floor = world.ground() - 1.5;
      const [l, r] = lead.x < rear.x ? [lead, rear] : [rear, lead];
      const end = (/** @type {Actor} */ m, /** @type {number} */ inward) => ({
        x: m.x + inward * 6,
        y: Math.min(floor, m.rig.joints.shoulders[0].y + 16.3),
      });
      const a = end(l, 1);
      const b = end(r, -1);
      stretcher = [a, b];
      l.grips = [{ ...a }, { x: a.x + 1.5, y: a.y }];
      r.grips = [{ ...b }, { x: b.x - 1.5, y: b.y }];
    };
    /** Both down on their haunches, or back up, together. @param {number} k */
    const squat = (k) => {
      lead.squat = rear.squat = k;
      hold();
    };
    /** @param {Script} script @param {() => void} also @returns {Script} */
    const during = function* (script, also) {
      while (!script.next().done) {
        also();
        yield;
      }
    };
    const roll = () => (p.recline = 1.25 + Math.sin(p.poseFor * 9) * 0.1);

    // On they come
    yield* during(
      together(walk(lead, middle - edge * HALFWAY, run * 0.62), walk(rear, middle + edge * HALFWAY, run * 0.62)),
      () => {
        hold();
        roll();
      },
    );
    // Down with it, either side
    face(lead, middle);
    face(rear, middle);
    yield* over(0.35, () => {
      hold();
      roll();
    });
    yield* over(0.75, (k) => {
      squat(ease(k));
      roll();
    });
    yield* over(0.2, () => squat(1));
    if (!other.busy) other.watch = { x: middle, y: world.ground() - 8 };
    // Casualty shuffles on and lies back, with some ceremony
    const from = p.recline;
    const startX = p.x;
    pose(p, "flat");
    yield* over(0.6, (k) => {
      squat(1);
      p.recline = from + (1.5 - from) * ease(k);
      p.lift = 2.5 * ease(k);
      p.x = p.goal = startX + Math.sin(k * 14) * 1.2 * (1 - k);
    });
    yield* over(0.35, () => squat(1));
    // One, two, three, up
    /** Lying on the stretcher, wherever it is. */
    const riding = () => {
      if (!stretcher) return;
      const [a, b] = stretcher;
      p.x = p.goal = (a.x + b.x) / 2 + dir * 4;
      p.lift = world.ground() - (a.y + b.y) / 2 + 1;
      p.tilt = Math.atan2(b.y - a.y, b.x - a.x);
      p.facing = dir;
    };
    yield* over(0.95, (k) => {
      squat(1 - ease(k));
      riding();
    });
    yield* over(0.25, () => {
      squat(0);
      riding();
    });
    if (!other.busy) other.watch = null;
    // Off, at a solemn pace. A brave wave to the crowd.
    const off = edge < 0 ? -90 : world.width() + 90;
    const leave = together(
      walk(lead, off - edge * HALFWAY, run * 0.36),
      walk(rear, off + edge * HALFWAY, run * 0.36),
    );
    let t = 0;
    while (!leave.next().done) {
      t += STEP;
      if (t > 0.35 && p.pose === "flat") pose(p, "wave");
      p.watch = headOf(other);
      p.recline = 1.5 - 0.35 * ease(Math.min(1, Math.max(0, (t - 0.3) * 2)));
      hold();
      riding();
      yield;
    }
    medics = [];
    stretcher = null;
    pose(p, "");
    p.watch = null;
    p.lie = p.lift = p.tilt = 0;
    p.x = p.goal = edge < 0 ? -30 : world.width() + 30;
    p.facing = -edge;
    p.rig.reset(p.x, -edge);
    yield* wait(0.9);
    // Back on, sprinting
    yield* walk(p, onPitch(edge < 0 ? 46 : world.width() - 46), run * 0.9);
    yield* hop(p, p.x, 0);
    pose(p, "cheer");
    yield* wait(0.5);
    pose(p, "");
    p.busy = false;
  }

  const moves = createMoves({
    wait, over, together, pose, walk, onPitch, getUp, face, letGo, ease, gravity,
    ground: world.ground, width: world.width,
    unpark: (/** @type {P} */ p) => {
      partying = null;
      world.unpark(p);
    },
  });
  const scenes = createScenes({
    wait, over, walk, together, pose, face, onPitch, letGo, ease, run, gravity,
    ground: world.ground, width: world.width, ink: () => world.colors().ink,
    unpark: world.unpark, playing: world.playing, inRally: world.inRally, shun: world.shun,
    overhead: world.overhead, kicked: world.kicked,
    done: () => {
      partying = null;
    },
  });
  /** Whoever is in the middle of a bicycle kick. @type {P | null} */
  let kicking = null;
  /** A scene the visitor can spoil by taking the ball. @type {{p: P, other: P, script: Script} | null} */
  let partying = null;

  /** After the visitor frees the ball: whoever isn't needed for it takes the ladder
   * away. @returns {Script} */
  function* clearAway() {
    while (ladder && !ladder.lying) yield;
    /** @type {P | undefined} */ let b;
    while (!b) {
      b = players.find(
        (p) => !p.busy && p.lift === 0 && p.lie === 0 && world.playing() !== p &&
          players.some((q) => q !== p && !q.busy),
      );
      if (!b) yield;
    }
    if (!ladder) return;
    b.busy = true;
    pose(b, "");
    const middle = ladder.length / 2;
    const way = Math.sign(ladder.angle) || 1;
    const centre = ladder.foot.x + way * middle;
    const side = centre < world.width() / 2 ? -1 : 1;
    if (centre + middle < -10 || centre - middle > world.width() + 10) {
      // It never got as far as the pitch
      ladder = null;
      b.busy = false;
      return;
    }
    /** @param {number} x @param {number} y of its middle */
    const put = (x, y) => {
      if (!ladder) return;
      ladder.angle = (way * Math.PI) / 2;
      ladder.foot = { x: x - way * middle, y };
    };
    const taking = b;
    const hands = () => {
      taking.grips = [rung(middle + way * side * 5, 1), rung(middle - way * side * 3, -1)];
    };
    yield* walk(b, centre - side * 6, run * 0.55);
    b.facing = side;
    yield* wait(0.1);
    // Right down, and lift with the legs
    const floor = world.ground() - LYING;
    yield* over(0.5, (k) => {
      taking.squat = ease(k);
      if (k > 0.75) hands();
    });
    yield* over(0.12, hands);
    yield* over(0.7, (k) => {
      taking.squat = 1 - ease(k);
      put(centre, Math.min(floor, taking.rig.joints.shoulders[0].y + 16));
      hands();
    });
    // Up onto the shoulder
    const low = ladder.foot.y;
    yield* over(0.55, (k) => {
      const s = taking.rig.joints.shoulders[0];
      const e = ease(k);
      put(centre + (s.x - centre) * e, low + (s.y + 1 - low) * e);
      hands();
    });
    const off = side < 0 ? -ladder.length : world.width() + ladder.length;
    const leave = walk(b, off, run * 0.5);
    while (!leave.next().done) {
      const s = b.rig.joints.shoulders[0];
      put(s.x, s.y + 1);
      hands();
      yield;
    }
    ladder = null;
    letGo(b);
    b.x = b.goal = side < 0 ? -20 : world.width() + 20;
    b.rig.reset(b.x, -side);
    yield* walk(b, onPitch(side < 0 ? 24 : world.width() - 24), run * 0.8);
    b.busy = false;
  }

  /** Everyone back to normal, wherever the scene had got to. */
  function standDown() {
    script = null;
    errand = null;
    acts = [];
    medics = [];
    stretcher = null;
    partying = null;
    kicking = null;
    handled = hurry = false;
    scenes.reset();
    boot = null;
    climbing = false;
    for (const p of players) {
      p.busy = false;
      p.barefoot = false;
      p.watch = null;
      p.squat = 0;
      p.reach = [null, null];
      p.tilt = 0;
      letGo(p);
      pose(p, "");
    }
  }

  /** Part way from where something was to where it is.
   * @param {Point | null | undefined} a @param {Point} b @returns {Point} */
  const between = (a, b) =>
    a && Math.hypot(b.x - a.x, b.y - a.y) < 25
      ? { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part }
      : { x: b.x, y: b.y };

  // ---------- What juggle.js uses ----------

  return {
    active: () => script !== null || errand !== null || acts.length > 0,

    /** @param {P} p @param {Point} at @param {() => number} due @param {number} facing */
    bicycle(p, at, due, facing) {
      p.busy = true;
      acts.push(
        (function* () {
          kicking = p;
          yield* moves.bicycle(p, at, due, facing);
          kicking = null;
        })(),
      );
    },

    /** Not with the head. @param {P} p @param {() => Point} target
     * @param {() => number} due @param {() => boolean} hit */
    fist(p, target, due, hit) {
      const other = players[0] === p ? players[1] : players[0];
      p.busy = other.busy = true;
      // They may have been jumping for it themselves, and have to come down
      acts.push(
        (function* () {
          for (let v = 0; other.lift > 0; v += gravity * STEP) {
            other.lift = Math.max(0, other.lift - v * STEP);
            yield;
          }
        })(),
      );
      const script = (function* () {
        yield* moves.fist(p, other, target, due, hit);
        partying = null;
      })();
      partying = { p, other, script };
      acts.push(script);
    },

    /** They lift the cup. @param {P} p has the ball at their feet */
    trophy(p) {
      const other = players[0] === p ? players[1] : players[0];
      p.busy = other.busy = true;
      const script = scenes.trophy(p, other);
      partying = { p, other, script };
      acts.push(script);
    },

    rate: () => scenes.rate(players),

    /** A bad touch. @param {P} p */
    marked(p) {
      const other = players[0] === p ? players[1] : players[0];
      p.busy = true;
      const script = scenes.rated(p, other);
      partying = { p, other, script };
      acts.push(script);
    },

    /** The visitor is back, sooner than expected.
     * @param {P} p has the ball at their feet */
    slack(p) {
      const other = players[0] === p ? players[1] : players[0];
      p.busy = other.busy = true;
      moves.lounge(p, other);
      const script = moves.caught(p, other);
      partying = { p, other, script };
      acts.push(script);
    },

    /** The visitor has taken the ball: back to work, though the cup goes back first. */
    endParty() {
      hurry = handled;
      scenes.unrate();
      if (!partying) return;
      const { p, other, script } = partying;
      partying = null;
      for (const q of [p, other]) {
        q.squat = 0;
        q.reach = [null, null];
        q.watch = null;
        letGo(q);
      }
      acts = acts.filter((s) => s !== script);
      // Someone in mid-air has a script of their own to finish
      if (kicking !== p) {
        p.busy = false;
        pose(p, "");
      }
      const tidy = scenes.cutShort(p, other);
      if (tidy) {
        other.busy = true;
        pose(other, "");
        acts.push(tidy);
      } else if (kicking !== other) {
        other.busy = false;
        pose(other, "");
      }
    },

    /** Whatever's been brought on. @param {CanvasRenderingContext2D} c */
    drawProps: (c) => scenes.drawProps(c),

    /** @param {CanvasRenderingContext2D} c */
    drawRatings: (c) => scenes.drawRatings(c),

    /** @param {P} p */
    injure(p) {
      p.busy = true;
      acts.push(injury(p, players[0] === p ? players[1] : players[0]));
    },

    onLadder: () => climbing,

    /** @param {{x: number, y: number, word: W}} ball */
    start(ball) {
      if (script || errand || acts.length) {
        standDown();
        ladder = null;
      }
      slips = 0;
      shaken = 0;
      for (const p of players) {
        p.busy = true;
        p.goal = p.x;
        p.pace = 0;
        pose(p, "");
      }
      script = (function* () {
        // Anyone who was still up the last ladder gets down first
        while (players.some((p) => p.lift > 0)) {
          for (const p of players) p.lift = Math.max(0, p.lift - SLIDE * STEP);
          yield;
        }
        yield* scene(ball);
      })();
    },

    /** The visitor got the ball down. Returns how long the players need. */
    rescue() {
      standDown();
      const longest = this.settling();
      for (const p of players) pose(p, "cheer");
      if (ladder) {
        ladder.dropped = true;
        ladder.up = false;
        ladder.spin = ladder.fall = 0;
        errand = clearAway();
      }
      return longest;
    },

    /** Seconds until everyone is back on the floor. */
    settling: () =>
      Math.max(
        0,
        ...players.map((p) =>
          p.busy ? 0 : (p.lift > 0 ? p.lift / SLIDE + 0.1 : 0) + (p.lie > 0 ? p.lie / 2.5 + 0.1 : 0),
        ),
      ),

    reset() {
      standDown();
      ladder = null;
      for (const p of players) p.lift = p.lie = 0;
    },

    step() {
      for (const p of players) {
        p.poseFor += STEP;
        // Nobody stays up in the air once the scene lets go of them
        if (!p.busy) {
          p.lift = Math.max(0, p.lift - SLIDE * STEP);
          if (p.lift === 0) p.tilt = 0;
          p.lie = Math.max(0, p.lie - 2.5 * STEP);
          if (p.pose === "cheer" && p.poseFor > 0.9 && p.lift === 0) pose(p, "");
        }
      }
      if (script?.next().done) script = null;
      if (errand?.next().done) errand = null;
      acts = acts.filter((s) => !s.next().done);
      scenes.step();
      for (const m of medics) {
        m.poseFor += STEP;
        const gap = m.goal - m.x;
        m.x += Math.max(-m.pace * STEP, Math.min(m.pace * STEP, gap));
        if (Math.abs(gap) > 4) m.facing = Math.sign(gap);
        m.rig.update(
          {
            x: m.x, ground: world.ground(), lift: 0, facing: m.facing,
            look: { x: m.x + m.facing * 40, y: world.ground() - 30 }, pose: m.pose,
            poseFor: m.poseFor, tilt: 0, actions: [], grips: m.grips, plants: m.plants,
            lie: 0, recline: 0, alert: 0, squat: m.squat, reach: m.reach,
          },
          STEP,
        );
      }
      shaken = Math.max(0, shaken - STEP * 0.9);
      if (!ladder) return;
      const l = ladder;
      l.swaySpeed += (-l.sway * 160 - l.swaySpeed * 5) * STEP;
      l.sway = l.up ? l.sway + l.swaySpeed * STEP : l.sway * 0.9;
      if (l.dropped) topple(l);
    },

    /** A click on the ladder shakes it. @param {Point} p */
    tap(p) {
      if (!ladder || !ladder.up || Math.abs(p.x - rung(ladder.length / 2).x) > 26) return;
      ladder.swaySpeed = 1.4 * (slips >= 2 ? 0.25 : 1);
      shaken += slips >= 2 ? 0 : 1.3;
    },

    remember() {
      for (const m of medics) m.rig.remember();
      before = {
        foot: ladder ? { ...ladder.foot } : null,
        lean: ladder ? ladder.angle + ladder.sway : 0,
        boot: boot ? { x: boot.x, y: boot.y } : null,
        stretcher: stretcher ? [{ ...stretcher[0] }, { ...stretcher[1] }] : null,
      };
    },

    /** @param {number} k */
    inBetween(k) {
      part = k;
      for (const m of medics) m.rig.inBetween(k);
    },

    /** The medics and their stretcher, behind whoever is on it.
     * @param {CanvasRenderingContext2D} c
     * @param {{ink: string, far: string, bg: string}} colors */
    drawMedics(c, colors) {
      for (const m of medics) {
        m.rig.draw(c, colors, false);
        // A cross on the back
        const { pelvis, neck } = m.rig.drawn();
        const x = pelvis.x + (neck.x - pelvis.x) * 0.62;
        const y = pelvis.y + (neck.y - pelvis.y) * 0.62;
        c.fillStyle = colors.bg;
        c.fillRect(x - 2.6, y - 0.8, 5.2, 1.6);
        c.fillRect(x - 0.8, y - 2.6, 1.6, 5.2);
      }
      if (!stretcher) return;
      const a = between(before.stretcher?.[0], stretcher[0]);
      const b = between(before.stretcher?.[1], stretcher[1]);
      c.lineCap = "round";
      c.strokeStyle = colors.ink;
      c.lineWidth = 2;
      c.beginPath();
      c.moveTo(a.x - 4, a.y);
      c.lineTo(b.x + 4, b.y);
      c.stroke();
    },

    /** @param {CanvasRenderingContext2D} c */
    draw(c) {
      const { ink } = world.colors();
      c.strokeStyle = ink;
      c.lineCap = "butt";
      if (ladder) {
        const l = ladder;
        c.save();
        const foot = between(before.foot, l.foot);
        const lean = l.angle + l.sway;
        c.translate(foot.x, foot.y);
        c.rotate(before.foot ? before.lean + (lean - before.lean) * part : lean);
        c.lineWidth = 2;
        c.beginPath();
        // Carried flat, it's seen at more of a slant
        const half = HALF * (1 - 0.35 * Math.abs(Math.sin(l.angle)));
        for (const s of [-half, half]) {
          c.moveTo(s, 0);
          c.lineTo(s, -l.length);
        }
        for (let s = RUNG; s < l.length - 2; s += RUNG) {
          c.moveTo(-half, -s);
          c.lineTo(half, -s);
        }
        c.stroke();
        c.restore();
      }
      if (boot) {
        c.save();
        const at = between(before.boot, boot);
        c.translate(at.x, at.y);
        c.rotate(boot.turn);
        c.lineCap = "round";
        c.lineWidth = 4.4;
        c.beginPath();
        c.moveTo(0, 0);
        c.lineTo(4.2, 0);
        c.stroke();
        c.restore();
      }
    },
  };
}
