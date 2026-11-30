// @ts-check
import { createCrew } from "./juggle-ladder.js";
import { BICYCLE, leap } from "./juggle-moves.js";
import { BALL, CONTACT, createRig, touchAt } from "./juggle-rig.js";

/* Two players juggling and volleying a soccer ball in the .pitch element.
   Drag the ball away and they have to go and get it.

   The ball is either in a "rally" (a planned arc to the next touch) or "loose"
   (simulated, after the visitor has thrown it). A loose ball is simulated ahead to find
   who can reach it first, and where. The words in the links row above are solid:
   the ball can bounce off them, or land on one and get stuck. */
(() => {
  const PACE = 0.7; // 1 is real time; lower is slower
  const STEP = 1 / 120; // seconds per simulation step
  const GRAVITY = 900; // px per second squared
  const RUN = 290; // top speed, px per second
  const EDGE = 16; // how close players get to the sides
  const MAX_HIT = 640; // fastest the visitor can hit the ball

  /** @typedef {import("./juggle-rig.js").Touch} Touch */
  /** @typedef {"" | "clap" | "oops"} Mood */
  /** @typedef {{x: number, y: number}} Point */
  const RUN_OFF = 110; // speed at which a ball rolls off the top of a word
  /** The exact extent of a word's ink. `rest` gives the height at which the ball
   * sits on it, for any x.
   * @typedef {{left: number, right: number, top: number, bottom: number,
   *   rest: (x: number) => number, link: HTMLElement | null, x: number, y: number,
   *   turn: number, vx: number, vy: number, spin: number}} Word */
  /** Where the ball has come to rest. @typedef {{x: number, y: number, word: Word}} Perch */
  /** `sticky` is whether landing on a word leaves it stuck there.
   * `away` is true while it's outside the pitch, on its way back after a drag.
   * @typedef {{x: number, y: number, vx: number, vy: number, sticky: boolean,
   *   away: boolean}} Ball */
  /** @typedef {{home: number, x: number, facing: number, leg: number, mood: Mood,
   *   moodFor: number, look: Point, goal: number, pace: number,
   *   lift: number, pose: import("./juggle-rig.js").Pose, poseFor: number,
   *   tilt: number, hop: number, barefoot: boolean, busy: boolean, lie: number, recline: number, squat: number,
   *   reach: ({x: number, y: number, pitch: number} | null)[], watch: Point | null, grips: (Point | null)[],
   *   plants: (Point | null)[], rig: ReturnType<typeof createRig>}} Player */
  /** The next touch: who, when, and where.
   * @typedef {{who: number, left: number, at: Point, touch: Touch, stand: number,
   *   facing: number, delay: number, saved: boolean}} Plan */
  /** @typedef {{from: Point, vx: number, vy: number, age: number}} Arc */

  const pitch = /** @type {HTMLElement | null} */ (document.querySelector(".pitch"));
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!pitch || !ctx) return;

  canvas.setAttribute("aria-hidden", "true");
  pitch.append(canvas);

  const sprite = document.createElement("canvas");
  const spriteCtx = sprite.getContext("2d");
  sprite.className = "loose-ball";
  sprite.width = sprite.height = 32; // 16px, at double resolution
  sprite.hidden = true;
  sprite.setAttribute("aria-hidden", "true");
  spriteCtx?.scale(2, 2);
  document.body.append(sprite);

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const darkMode = matchMedia("(prefers-color-scheme: dark)");

  // Anyone who has asked for less motion gets a still scene
  let playing = !reducedMotion.matches;

  let width = 0;
  let height = 0;
  let ground = 0;
  let colors = { ink: "", far: "", text: "", bg: "" };
  let clock = 0; // seconds of play
  let touchesLeft = 2;
  let ceiling = 0; // highest the ball can go; negative, above the pitch
  let headroom = 0; // how far the canvas extends above the pitch
  /** @type {Word[]} */ let words = [];
  let solid = true; // false when the words leave no gaps
  /** @type {Perch | null} */ let stuck = null;
  let nextMishit = 25 * PACE;
  /** Where the visitor is holding the ball, in window coordinates.
   * @type {Point | null} */
  let held = null;
  let grabbedClock = 0;
  let teased = 0; // jumps at the ball since the visitor took hold of it
  let lastDropFisted = false;
  let lastFist = -99; // when the ball was last handled, in seconds of play
  let nextInjury = 40 * PACE;
  let nextSkill = 12 * PACE;
  let lastEngaged = 0; // when the visitor last took an interest
  let lastSlack = -Infinity; // real time, ms
  let lastSkill = "";
  /** A kick that isn't an ordinary touch. @type {"" | "bicycle" | "over" | "kickoff" | "bad touch" | "fist"} */
  let special = "";
  /** The ball, waiting on the ground. @type {Point | null} */
  let parked = null;
  /** The scene the visitor is pointing at, until the next touch or they look away. */
  let asked = "";
  /** When each scene was last put on. @type {Record<string, number>} */
  const shown = {};
  let tempo = 1; // slows down when there's something to see
  let shunner = -1; // whoever has turned their back on the other
  /** Whoever's overhead kick has been set up, and how far it's got.
   * @type {{who: number, struck: boolean} | null} */
  let overhead = null;
  /** The next few touches, if they've been seen in advance, and what was seen.
   * @type {{arc: Arc | null, plan: Plan | null, wild: Point | null, by: number}[]} */
  let fate = [];
  /** @type {{rigs: {rig: ReturnType<typeof createRig>, alpha: number, done: boolean}[],
   *   paths: {points: Point[], alpha: number, done: boolean}[], ring: Point, grown: number,
   *   alpha: number, ink: number[]} | null} */
  let vision = null;
  let opening = playing; // waiting to kick off
  const startSpot = Math.random(); // where along the pitch the ball's waiting, 0 to 1
  let snatched = false; // just kicked out of the visitor's hand
  /** @type {Ball} */ let ball = {
    x: 0, y: 0, vx: 0, vy: 0, sticky: false, away: false,
  };
  /** Set during a rally, null while the ball is loose. @type {Arc | null} */
  let arc = null;
  /** @type {Plan} */ let plan;
  /** The most recent touch, for the follow-through. */
  let last = {
    who: -1, touch: /** @type {Touch} */ ("foot"), at: { x: 0, y: 0 }, time: -9,
    power: 0, soft: 0, out: /** @type {Point | null} */ (null),
  };
  /** @type {number[]} */ let hits = []; // times the visitor has recently thrown the ball

  /** @param {number} facing @returns {Player} */
  const newPlayer = (facing) => ({
    home: 0, x: 0, facing, leg: 1, mood: "", moodFor: 0, look: { x: 0, y: 0 },
    goal: 0, pace: 0, lift: 0, pose: "", poseFor: 0, tilt: 0, hop: 0,
    barefoot: false, busy: false, lie: 0, recline: 0, squat: 0, reach: [null, null], watch: null, grips: [null, null], plants: [null, null],
    rig: createRig(0, facing),
  });
  const players = [newPlayer(1), newPlayer(-1)];

  /** @param {number} min @param {number} max */
  const rand = (min, max) => min + Math.random() * (max - min);
  /** @param {number} v @param {number} min @param {number} max */
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  /** @param {number} who */
  const towardPartner = (who) =>
    (players[1 - who].x === players[who].x
      ? players[who].facing
      : Math.sign(players[1 - who].x - players[who].x)) * (who === shunner ? -1 : 1);
  /** @param {number} x */
  const inBounds = (x) => clamp(x, EDGE, width - EDGE);

  /** @returns {Touch} */
  const randomTouch = () => {
    const r = Math.random();
    return r < 0.62 ? "foot" : r < 0.88 ? "knee" : "head";
  };

  /** How a pass is brought under control. @returns {Touch} */
  const firstTouch = () => {
    const r = Math.random();
    return r < 0.45 ? "foot" : r < 0.65 ? "knee" : r < 0.9 ? "chest" : "head";
  };

  /** @param {Player} p @param {Mood} mood @param {number} seconds */
  function setMood(p, mood, seconds) {
    p.mood = mood;
    p.moodFor = seconds;
  }

  // ---------- Rally ----------

  /** Plays the ball in an arc to a player's next touch.
   * @param {number} who @param {number} stand where they will be standing
   * @param {Touch} touch @param {number} rise arc height above its higher end */
  function send(who, stand, touch, rise) {
    const facing = towardPartner(who);
    const from = { x: ball.x, y: ball.y };
    let x = inBounds(stand);
    if (touch === "head" || touch === "chest") {
      // Not if it would reach them from behind
      const ahead = (from.x - (x + CONTACT[touch].x * facing)) * facing;
      if (ahead < -24) touch = "foot";
    }
    if (last.who === who && last.touch === "head" && clock - last.time < STEP) {
      // Off the forehead it can't come back over them
      const forward = (x + CONTACT[touch].x * facing - from.x) * plan.facing;
      if (forward < 2) x = inBounds(x + plan.facing * (6 - forward));
    }
    const at = {
      // Never quite the same spot twice
      x: clamp(x + CONTACT[touch].x * facing + rand(-1.3, 1.3), BALL + 1, width - BALL - 1),
      y: ground + CONTACT[touch].y + rand(-1.2, 1.2),
    };
    const top = Math.max(BALL + 3, Math.min(from.y, at.y) - rise);
    const vy = -Math.sqrt(2 * GRAVITY * Math.max(1, from.y - top));
    const peak = from.y - (vy * vy) / (2 * GRAVITY);
    const time = -vy / GRAVITY + Math.sqrt((2 * Math.max(0, at.y - peak)) / GRAVITY);
    arc = { from, vx: (at.x - from.x) / time, vy, age: 0 };
    plan = { who, left: time, at, touch, stand: x, facing, delay: 0, saved: false };
  }

  /** The planned touch happens: juggle it again, or volley it across. */
  function strike() {
    const { who } = plan;
    if (who < 0) return; // nobody's touch
    last = {
      who, touch: plan.touch, at: { ...plan.at }, time: clock, power: windUp(who),
      soft: cushion(who), out: null,
    };
    play();
    maybeInjured(who);
    // Follow through the way the ball went
    if (arc) last.out = { x: arc.vx, y: arc.vy };
  }

  /** Sends the ball right over a player's own head. @param {number} who @param {Touch} touch */
  function lob(who, touch) {
    const top = Math.min(ball.y, ground + CONTACT[touch].y);
    send(who, players[who].x, touch, top - (ground - 74));
  }

  /** Something out of the ordinary, if there's the room. @param {number} who */
  function skill(who) {
    const p = players[who];
    const other = players[1 - who];
    const clear =
      plan.touch === "foot" && arc && !other.busy && !crew.active() && !stuck &&
      Math.abs(other.x - p.x) > width * 0.22 && Math.abs(other.x - other.home) < 60;
    if (!clear) return false;
    const which = lastSkill === "bicycle" ? "over" : "bicycle";
    lastSkill = which;
    nextSkill = clock + rand(40, 60) * PACE;
    if (which === "over") {
      // Rainbow: up over the head, back over with the heel
      special = "over";
      lob(who, "heel");
      return true;
    }
    bicycleKick(who);
    return true;
  }

  /** Off a fist, and away. @param {number} who */
  function punched(who) {
    lastFist = clock;
    arc = null;
    ball.vx = towardPartner(who) * rand(170, 230);
    ball.vy = -rand(110, 170);
    ball.sticky = false;
    planChase(0.1);
  }

  /** Nobody's in the middle of anything. */
  const atEase = () =>
    !stuck && !crew.active() && !vision &&
    !players.some((p) => p.busy || p.lie > 0.02);

  /** A ball dropped from high over someone's head is there to be headed. Or is it?
   * Returns whether they've gone for it. */
  function fistDrop() {
    if (lastDropFisted || Math.random() > 0.5 || !atEase()) {
      lastDropFisted = false;
      return false;
    }
    if (Math.hypot(ball.vx, ball.vy) > 90) return false; // thrown, not dropped
    const near = [0, 1]
      .filter((i) => Math.abs(players[i].x - ball.x) < 30 && players[i].lift === 0)
      .sort((a, b) => Math.abs(players[a].x - ball.x) - Math.abs(players[b].x - ball.x));
    if (!near.length) return false;
    const who = near[0];
    const b = { ...ball };
    let lowest = Infinity;
    /** @type {{t: number, x: number, y: number} | null} */ let best = null;
    for (let t = STEP; t < 2; t += STEP) {
      if (fly(b) !== "") break;
      const h = ground - b.y;
      if (h < 72) break;
      // As high as they can get to in time
      const jump = leap(h, GRAVITY);
      if (h > 92 || b.vy < 0 || t < jump.time + 0.1) continue;
      if (h < lowest) {
        lowest = h;
        best = { t, x: b.x, y: b.y };
      }
      break;
    }
    if (!best || best.x !== inBounds(best.x)) return false;
    lastDropFisted = true;
    const p = players[who];
    const at = { x: best.x, y: best.y };
    plan = {
      who, left: best.t, at, touch: "head", stand: p.x, facing: towardPartner(who),
      delay: 0, saved: false,
    };
    special = "fist";
    const mine = plan;
    crew.fist(p, () => at, () => (plan === mine ? plan.left : 0), () => true);
    return true;
  }

  /** They've jumped for a ball held overhead, again and again, and had enough.
   * Returns whether they've gone for it. @param {Player} p */
  function fistHeld(p) {
    const h = ground - ball.y;
    if (!held || teased < 4 || h > 98 || clock - lastFist < 12 || !atEase()) return false;
    if (Math.abs(ball.x - p.x) > 34 || ball.x !== inBounds(ball.x) || players.some((q) => q.lift > 0)) return false;
    teased = 0;
    const mine = held;
    const start = { x: ball.x, y: ball.y };
    const due = clock + leap(h, GRAVITY).time + 0.16;
    const who = players.indexOf(p);
    crew.fist(
      p,
      // It's only where the visitor still has it, up to a point
      () => ({ x: start.x + clamp(ball.x - start.x, -14, 14), y: start.y + clamp(ball.y - start.y, -6, 10) }),
      () => due - clock,
      () => {
        const hand = p.rig.joints.hands[0];
        if (!held || !mine || Math.hypot(hand.x - ball.x, hand.y - ball.y) > BALL + 13) return false;
        held = null;
        pressed = null;
        trail = [];
        document.documentElement.classList.remove("holding-ball");
        letGoAt = performance.now();
        lastHit = clock;
        plan = { ...plan, who, touch: "head", at: { x: ball.x, y: ball.y } };
        punched(who);
        return true;
      },
    );
    return true;
  }

  /** Up over their head, and back towards their partner. @param {number} who */
  function bicycleKick(who) {
    const p = players[who];
    const facing = towardPartner(who);
    // Facing away from the partner, so it goes over the head towards them
    const at = { x: p.x - facing * BICYCLE.x, y: ground + BICYCLE.y };
    const top = at.y - 18;
    const vy = -Math.sqrt(2 * GRAVITY * (ball.y - top));
    const time = -vy / GRAVITY + Math.sqrt((2 * (at.y - top)) / GRAVITY);
    arc = { from: { x: ball.x, y: ball.y }, vx: (at.x - ball.x) / time, vy, age: 0 };
    plan = {
      who, left: time, at, touch: "foot", stand: p.x, facing: -facing, delay: 0, saved: false,
    };
    special = "bicycle";
    const mine = plan;
    crew.bicycle(p, at, () => (plan === mine ? plan.left : 0), -facing);
  }

  /** Just passing it about, with nothing else going on. */
  const inRally = () =>
    arc !== null && special === "" && !vision && !stuck && !held && !parked &&
    !crew.active() && !players.some((p) => p.busy || p.lift > 0 || p.lie > 0);

  /** Puts on whatever the visitor is pointing at. @param {number} who */
  function perform(who) {
    const scene = asked;
    asked = "";
    if (!scene || clock - (shown[scene] ?? -99) < 25 * PACE) return false;
    if (players.some((q) => q.busy) || crew.active() || stuck) return false;
    const p = players[who];
    if (scene === "once") {
      if (!foresee(who)) return false;
    } else if (scene === "trophy") {
      arc = null;
      parked = { x: inBounds(p.x + p.facing * 13), y: ground - BALL };
      plan = {
        who: -1, left: Infinity, at: { ...parked }, touch: "foot", stand: 0, facing: 1,
        delay: 0, saved: false,
      };
      crew.trophy(p);
    } else if (scene === "rated") {
      // A perfectly good pass, about to be wasted
      crew.rate();
      send(1 - who, players[1 - who].home, "foot", rand(45, 70));
      special = "bad touch";
    } else {
      return false;
    }
    shown[scene] = clock;
    return true;
  }

  /** Off the shin and away. @param {number} who */
  function badTouch(who) {
    const way = towardPartner(who);
    arc = null;
    ball.vx = way * rand(95, 135);
    ball.vy = -rand(70, 110);
    ball.sticky = false;
    crew.marked(players[who]);
    planChase(0.25);
  }

  // ---------- Seeing what's coming ----------

  /** Works out the next few touches exactly, shows them all at once, and then lets them
   * happen. It doesn't end well, and they know it. @param {number} who */
  function foresee(who) {
    const p = players[who];
    const other = players[1 - who];
    const way = towardPartner(who);
    if (Math.abs(other.x - p.x) < width * 0.22) return false;

    /** A flight from one point to another, rising some way above the higher end.
     * @param {Point} from @param {Point} at @param {number} rise */
    const flight = (from, at, rise) => {
      const top = Math.max(BALL + 3, Math.min(from.y, at.y) - rise);
      const vy = -Math.sqrt(2 * GRAVITY * (from.y - top));
      const time = -vy / GRAVITY + Math.sqrt((2 * (at.y - top)) / GRAVITY);
      return { arc: { from: { ...from }, vx: (at.x - from.x) / time, vy, age: 0 }, time };
    };
    const stand = { [who]: inBounds(p.x), [1 - who]: inBounds(other.home) };
    const spot = (/** @type {number} */ n, /** @type {Touch} */ touch) => ({
      x: stand[n] + CONTACT[touch].x * (n === who ? way : -way),
      y: ground + CONTACT[touch].y,
    });
    /** @type {{by: number, touch: Touch, at: Point, rise: number}[]} */
    const touches = [
      { by: who, touch: "foot", at: spot(who, "foot"), rise: 58 },
      { by: 1 - who, touch: "head", at: spot(1 - who, "head"), rise: 24 },
      { by: who, touch: "foot", at: spot(who, "foot"), rise: 20 },
    ];
    const end = wildKick(touches[2].at, way);
    if (!end) return false;

    fate = [];
    /** @type {NonNullable<typeof vision>["rigs"]} */ const rigs = [];
    /** @type {NonNullable<typeof vision>["paths"]} */ const paths = [];
    let from = { x: ball.x, y: ball.y };
    const legs = { [who]: p.leg, [1 - who]: other.leg };
    touches.forEach((t, n) => {
      const f = flight(from, t.at, t.rise);
      const facing = t.by === who ? way : -way;
      fate.push({
        arc: f.arc,
        plan: {
          who: t.by, left: f.time, at: t.at, touch: t.touch, stand: stand[t.by], facing,
          delay: 0, saved: false,
        },
        wild: null,
        by: t.by,
      });
      if (n > 0) paths.push({ points: trace(f.arc, f.time), alpha: 0, done: false });
      // Whoever plays it, at the moment they do
      const rig = createRig(stand[t.by], facing);
      rig.reset(stand[t.by], facing);
      for (let k = -50; k <= 0; k++) {
        rig.update(
          {
            x: stand[t.by], ground, lift: 0, facing, look: t.at, pose: "", poseFor: 0, tilt: 0,
            actions: [{
              touch: t.touch, at: t.at, t: Math.min(-1e-4, k * STEP),
              leg: legs[t.by] > 0 ? 1 : 0, power: n === 0 ? 0 : 1, soft: 0, out: null,
            }],
            grips: [null, null], plants: [null, null], lie: 0, recline: 0, alert: 0, squat: 0,
            reach: [null, null],
          },
          STEP,
        );
      }
      legs[t.by] = -legs[t.by];
      rig.remember();
      rig.inBetween(1);
      rigs.push({ rig, alpha: 0, done: false });
      from = { ...t.at };
    });
    fate.push({ arc: null, plan: null, wild: { x: end.vx, y: end.vy }, by: who });
    paths.push({ points: end.path, alpha: 0, done: false });
    // And what the other one will make of it
    const oops = createRig(stand[1 - who], -way);
    oops.reset(stand[1 - who], -way);
    for (let k = 0; k < 90; k++) {
      oops.update(
        {
          x: stand[1 - who], ground, lift: 0, facing: -way, look: end.path[end.path.length - 1],
          pose: "oops", poseFor: k * STEP, tilt: 0, actions: [], grips: [null, null],
          plants: [null, null], lie: 0, recline: 0, alert: 0, squat: 0, reach: [null, null],
        },
        STEP,
      );
    }
    oops.remember();
    oops.inBetween(1);
    rigs.push({ rig: oops, alpha: 0, done: false });

    vision = {
      rigs, paths, grown: 0, alpha: 1,
      ring: { x: clamp((p.x + other.x) / 2, 40, width - 40), y: 27 },
      ink: Array.from({ length: 48 }, () => Math.random()),
    };
    tempo = 1;
    follow();
    return true;
  }

  /** Where a flight goes. @param {Arc} a @param {number} time @returns {Point[]} */
  function trace(a, time) {
    const points = [];
    for (let t = 0; t <= time; t += 0.02) {
      points.push({ x: a.from.x + a.vx * t, y: a.from.y + a.vy * t + (GRAVITY * t * t) / 2 });
    }
    return points;
  }

  /** The next thing that was seen comes true. */
  function follow() {
    const next = fate.shift();
    if (!next) return;
    if (next.wild) {
      arc = null;
      ball.vx = next.wild.x;
      ball.vy = next.wild.y;
      ball.sticky = true;
      nextMishit = clock + rand(120, 240) * PACE;
      setMood(players[1 - next.by], "oops", 1.6);
      planChase(0.3);
      // Even the chase was foreseen: nobody bothers
      return;
    }
    arc = next.arc;
    plan = next.plan ?? plan;
  }

  /** @param {number} dt */
  function dream(dt) {
    if (!vision) return;
    const v = vision;
    const left = fate.length;
    const waiting = left === 3 && plan.left > 0.2; // the ball still on its way up
    v.grown = Math.min(1, v.grown + dt / 0.5);
    // Time nearly stops while it's all there to be seen
    const want = waiting && v.grown < 1 ? 0.16 : waiting ? 0.22 : 1;
    tempo += (want - tempo) * (1 - Math.exp(-dt * 7));
    const passed = 3 - left; // touches that have happened since
    v.rigs.forEach((g, n) => {
      if (n < 3 ? passed > n : stuck !== null || (passed > 2 && !players.some((q) => q.mood === "oops"))) {
        g.done = true;
      }
      g.alpha = clamp(g.alpha + (g.done ? -dt / 0.3 : dt / 0.35), 0, 1);
    });
    v.paths.forEach((g, n) => {
      if (passed > n + 1 && (n < 2 || stuck !== null)) g.done = true;
      g.alpha = clamp(g.alpha + (g.done ? -dt / 0.4 : dt / 0.4), 0, 1);
    });
    const watching = waiting ? v.ring : null;
    for (const q of players) if (!q.busy) q.watch = watching;
    if (left === 0 && (stuck || arc || held)) v.alpha -= dt / 0.6;
    if (v.alpha <= 0) endVision();
  }

  function endVision() {
    vision = null;
    fate = [];
    tempo = 1;
    for (const q of players) if (!q.busy) q.watch = null;
  }

  /** The ghosts of what's to come, and a ring of ink they were seen in.
   * @param {CanvasRenderingContext2D} c */
  function drawVision(c) {
    if (!vision) return;
    const { rigs, paths, ring, grown, alpha, ink } = vision;
    c.save();
    c.lineCap = "round";
    for (const { points, alpha: a } of paths) {
      c.globalAlpha = a * alpha * 0.42;
      c.fillStyle = colors.ink;
      points.forEach((q, n) => {
        if (n % 2) return;
        c.beginPath();
        c.arc(q.x, q.y, 1.1, 0, Math.PI * 2);
        c.fill();
      });
      const end = points[points.length - 1];
      c.globalAlpha = a * alpha * 0.3;
      c.beginPath();
      c.arc(end.x, end.y, BALL, 0, Math.PI * 2);
      c.fill();
    }
    for (const g of rigs) {
      c.globalAlpha = g.alpha * alpha * 0.3;
      g.rig.draw(c, { ink: colors.ink, far: colors.ink, bg: colors.bg }, false);
    }
    // Brushed round once, thick and thin, with a few drips
    const seen = grown * grown * (3 - 2 * grown);
    c.strokeStyle = c.fillStyle = colors.ink;
    c.globalAlpha = alpha * 0.85;
    const steps = ink.length;
    for (let n = 0; n < steps * seen; n++) {
      const a0 = (n / steps) * Math.PI * 2 - 1.9;
      const a1 = ((n + 1.15) / steps) * Math.PI * 2 - 1.9;
      const r = 17 + Math.sin(n * 0.7) * 0.8 + ink[n] * 0.9;
      c.lineWidth = 1.2 + 3.1 * Math.abs(Math.sin(n * 0.21 + 0.5)) + ink[(n * 7) % steps];
      c.beginPath();
      c.arc(ring.x, ring.y, r, a0, a1);
      c.stroke();
      if (ink[n] > 0.86) {
        const out = r + 2 + ink[(n * 3) % steps] * 5;
        c.beginPath();
        c.arc(ring.x + Math.cos(a0) * out, ring.y + Math.sin(a0) * out, 0.8 + ink[(n * 5) % steps] * 1.3, 0, 7);
        c.fill();
      }
    }
    c.restore();
  }

  /** The visitor has come back from another tab and caught them having a rest. */
  function caughtSlacking() {
    if (!playing || opening || !onScreen || stuck || held || parked || special || vision) return;
    if (crew.active() || players.some((p) => p.busy || p.lift > 0 || p.lie > 0)) return;
    if (performance.now() - lastSlack < 180000) return; // it's only funny now and then
    lastSlack = performance.now();
    const who = Math.random() < 0.5 ? 0 : 1;
    const p = players[who];
    for (const [i, q] of players.entries()) {
      q.x = q.home;
      q.facing = i === 0 ? 1 : -1;
      q.rig.reset(q.x, q.facing);
      setMood(q, "", 0);
    }
    arc = null;
    snatched = false;
    parked = { x: inBounds(p.x + p.facing * 25), y: ground - BALL };
    ball = { ...parked, vx: 0, vy: 0, sticky: false, away: false };
    plan = {
      who: -1, left: Infinity, at: { ...parked }, touch: "foot", stand: 0, facing: 1,
      delay: 0, saved: false,
    };
    crew.slack(p);
    // Already settled when the page is seen again
    for (let i = 0; i < 60; i++) players.forEach((q, n) => movePlayer(q, n));
    remember();
    draw();
  }

  /** Steps up to the waiting ball and scoops it into play. @param {Player} p */
  function unpark(p) {
    if (!parked) return;
    parked = null;
    scoop(players.indexOf(p), 0.36);
  }

  /** Gets the ball up off the ground. @param {number} who @param {number} least seconds */
  function scoop(who, least) {
    const p = players[who];
    const facing = Math.sign(ball.x - p.x) || p.facing;
    const stand = ball.x - facing * 14;
    arc = null;
    plan = {
      who, left: Math.max(least, Math.abs(stand - p.x) / (RUN * 0.75) + 0.2),
      at: { x: ball.x, y: ball.y }, touch: "foot", stand, facing, delay: 0, saved: false,
    };
    special = "kickoff";
  }

  /** Puts the ball on the ground, somewhere different each visit, to start from. */
  function placeBall() {
    const edge = 45;
    ball = { x: edge + startSpot * (width - edge * 2), y: ground - BALL, vx: 0, vy: 0, sticky: false, away: false };
    arc = null;
    plan = {
      who: -1, left: Infinity, at: { x: ball.x, y: ball.y }, touch: "foot", stand: 0,
      facing: 1, delay: 0, saved: false,
    };
  }

  /** Whoever's nearer runs up and scoops it into play. */
  function kickOff() {
    opening = false;
    const [a, b] = players.map((p) => Math.abs(p.x - ball.x));
    scoop(a < b ? 0 : 1, 0.36);
  }

  /** Nobody's watching closely, so they just pass it about and let people read. */
  const calm = () => clock - lastEngaged > 20 * PACE;

  /** The visitor is taking an interest. */
  function engage() {
    if (calm()) {
      // Not everything that was put off, all at once
      nextSkill = Math.max(nextSkill, clock + rand(5, 12) * PACE);
      nextMishit = Math.max(nextMishit, clock + rand(15, 40) * PACE);
      nextInjury = Math.max(nextInjury, clock + rand(30, 70) * PACE);
    }
    lastEngaged = clock;
  }

  /** Every so often, someone goes down after a pass. @param {number} who */
  function maybeInjured(who) {
    if (clock < nextInjury || calm() || stuck || held || parked || special || vision || crew.active()) return;
    const p = players[who];
    if (p.busy || p.lift > 0 || plan.who === who) return;
    nextInjury = clock + rand(120, 260) * PACE;
    crew.injure(p);
  }

  /** The player at a point on the pitch, or -1. @param {Point} at */
  const playerAt = (at) =>
    players.findIndex(
      (p) => Math.abs(p.x - at.x) < 11 && at.y > ground - 58 - p.lift && at.y < ground + 4,
    );

  /** The visitor has clicked on a player: down they go. @param {number} i */
  function injure(i) {
    const p = players[i];
    if (p.busy || p.lift > 0 || p.lie > 0) return;
    if (players[1 - i].busy || crew.active() || stuck || held || parked || special || vision) return;
    nextInjury = Math.max(nextInjury, clock + 40 * PACE);
    crew.injure(p);
    if (plan.who !== i) return;
    // They were about to play it, so it's anyone's ball
    arc = null;
    snatched = false;
    ball.sticky = false;
    planChase(0.2);
  }

  /** Whether a player is about to take the pace off a pass. @param {number} who */
  const cushion = (who) =>
    plan.who === who && arc && Math.abs(arc.vx) > 110 && !windUp(who) ? 1 : 0;

  /** Whether a player is about to hit the ball a long way. @param {number} who */
  const windUp = (who) =>
    plan.who === who && (plan.touch === "foot" || plan.touch === "head") && arc &&
    touchesLeft <= 0 && special === ""
      ? 1
      : 0;

  function play() {
    const { who, touch, at, saved } = plan;
    const p = players[who];
    const other = players[1 - who];
    ball = { x: at.x, y: at.y, vx: 0, vy: 0, sticky: false, away: false };
    p.leg = -p.leg;
    if (fate.length > 0) {
      follow();
      return;
    }
    const kind = special;
    special = "";
    if (kind === "fist") {
      punched(who);
      return;
    }
    if (kind === "bad touch") {
      badTouch(who);
      return;
    }
    if (kind === "bicycle") {
      touchesLeft = Math.floor(rand(1, 4));
      if (overhead) overhead.struck = true;
      send(1 - who, other.home + rand(-10, 10), "chest", rand(26, 40));
      return;
    }
    if (kind === "kickoff") {
      // Scooped up off the ground, and away they go
      touchesLeft = 3;
      send(who, p.x, "foot", 30);
      return;
    }
    if (kind === "over") {
      // It was behind them, and the heel has sent it back over
      lob(who, "foot");
      touchesLeft = Math.max(1, touchesLeft);
      return;
    }
    if (!arc) {
      // Just won a loose ball back
      if (hits.length >= 2) celebrate(who);
      else if (saved) setMood(other, "clap", 1.2);
      hits = [];
      touchesLeft = Math.floor(rand(1, 4));
    }

    if (overhead && !overhead.struck && who !== overhead.who) {
      // Up and over, to whoever's asking for it
      shunner = -1;
      bicycleKick(overhead.who);
      return;
    }
    if (perform(who)) return;
    if (clock > nextSkill && !calm() && clock - lastHit > 3 && skill(who)) return;

    const partnerReady =
      !other.busy &&
      Math.abs(other.x - other.home) < 90 && Math.abs(other.x - p.x) > width * 0.22;
    if (touchesLeft <= 0 && partnerReady && other.mood === "") {
      // Now and then one is hit all wrong
      if (clock > nextMishit && !calm() && clock - lastHit > 4 && touch === "foot" && mishit(who)) return;
      // Sometimes the partner will volley it straight back
      touchesLeft = Math.random() < 0.3 ? 0 : Math.floor(rand(1, 5));
      const next = touchesLeft === 0 ? "foot" : firstTouch();
      // A header goes flat and forward; a kick can be floated
      const rise = touch === "head" ? rand(10, 26) : rand(45, 95);
      send(1 - who, other.home + rand(-16, 16), next, rise);
      return;
    }
    touchesLeft = Math.max(0, touchesLeft - 1);
    // Off the chest it drops to the feet
    const trapped = touch === "chest";
    /** @type {Touch} */
    let next =
      trapped ? "foot" : touchesLeft === 0 ? (Math.random() < 0.8 ? "foot" : "head") : randomTouch();
    let drift = clamp(p.home - p.x, -26, 26) + rand(-3, 3);
    if (touch === "head") {
      // Off the forehead it can only go up and forward
      if (next === "knee") next = "foot";
      drift = Math.abs(drift) * towardPartner(who) * 0.5;
    }
    if (trapped) send(who, p.x, "foot", 7);
    else {
      // Low and quick off the foot, higher when it's going to the head
      const rise =
        next === "head" ? rand(22, 34) : next === "knee" ? rand(16, 26) : rand(14, 27);
      send(who, p.x + drift, next, touch === "knee" || touch === "head" ? rise + 6 : rise);
    }
  }

  // ---------- Loose ball ----------

  /** Bounces a ball off the words. Returns true if it comes to rest on one.
   * @param {Ball} b */
  function hitWords(b) {
    for (const w of words) {
      const overLeft = b.x - (w.left - BALL);
      const overRight = w.right + BALL - b.x;
      const overTop = b.y - (w.top - BALL);
      const overBottom = w.bottom + BALL - b.y;
      const least = Math.min(overLeft, overRight, overTop, overBottom);
      if (least <= 0) continue;
      if (!solid) {
        // Words too close together to pass between: only ever land on top
        if (b.sticky && b.vy > 0 && overTop < 8 && Math.abs(b.vx) < 90) return true;
        continue;
      }
      if (b === ball && Math.abs(b.vy) + Math.abs(b.vx) > 60) nudge(w, b, b.vx * 0.35, b.vy * 0.55);
      if (least === overTop) {
        b.y = w.top - BALL;
        if (b.vy <= 0) continue;
        if (b.sticky) {
          if (b.vy > 46) {
            // A couple of bounces, each smaller, scrubbing off speed
            b.vy *= -0.36;
            b.vx *= 0.5;
          } else {
            b.vy = 0;
            b.vx *= 1 - 5 * STEP;
            if (Math.abs(b.vx) < 12) return true;
          }
          continue;
        }
        b.vy *= -0.4;
        // Roll off the nearer end
        const out = Math.sign(b.vx) || (b.x < (w.left + w.right) / 2 ? -1 : 1);
        b.vx = out * Math.max(RUN_OFF, Math.abs(b.vx) * 0.9);
      } else if (least === overBottom) {
        b.y = w.bottom + BALL;
        b.vy = Math.abs(b.vy) * 0.6;
      } else if (least === overLeft) {
        b.x = w.left - BALL;
        b.vx = -Math.abs(b.vx) * 0.7;
      } else {
        b.x = w.right + BALL;
        b.vx = Math.abs(b.vx) * 0.7;
      }
    }
    return false;
  }

  /** Knocks a word, which swings back into place. Pushed off centre, it tilts.
   * @param {Word} w @param {Point} at @param {number} vx @param {number} vy */
  function nudge(w, at, vx, vy) {
    const half = Math.max(12, (w.right - w.left) / 2);
    const arm = clamp((at.x - (w.left + w.right) / 2) / half, -1, 1);
    w.vx = clamp(w.vx + vx * 0.5, -150, 150);
    w.vy = clamp(w.vy + vy * 0.5, -150, 150);
    w.spin = clamp(w.spin + arm * vy * 0.016, -3.2, 3.2);
  }

  function swingWords() {
    for (const w of words) {
      if (!w.link) continue;
      w.vx += (-w.x * 260 - w.vx * 7) * STEP;
      w.vy += (-w.y * 260 - w.vy * 7) * STEP;
      w.spin += (-w.turn * 220 - w.spin * 6) * STEP;
      w.x += w.vx * STEP;
      w.y += w.vy * STEP;
      w.turn += w.spin * STEP;
    }
  }

  /** Moves the links on the page to match. */
  function showWords(part = 1) {
    words.forEach((w, i) => {
      if (!w.link) return;
      const b = wasWords[i] ?? w;
      const x = b.x + (w.x - b.x) * part;
      const y = b.y + (w.y - b.y) * part;
      const turn = b.turn + (w.turn - b.turn) * part;
      const still =
        Math.abs(w.x) + Math.abs(w.y) < 0.05 && Math.abs(w.turn) < 0.002 &&
        Math.abs(w.vx) + Math.abs(w.vy) < 1;
      const want = still
        ? ""
        : `translate(${x.toFixed(2)}px, ${y.toFixed(2)}px) rotate(${turn.toFixed(4)}rad)`;
      if (w.link.style.transform !== want) w.link.style.transform = want;
    });
  }

  /** Where a point resting on a word is, now that the word has moved.
   * @param {Word} w @param {Point} p @returns {Point} */
  function riding(w, p) {
    const cx = (w.left + w.right) / 2;
    const cy = (w.top + w.bottom) / 2;
    const c = Math.cos(w.turn);
    const s = Math.sin(w.turn);
    return {
      x: cx + w.x + (p.x - cx) * c - (p.y - cy) * s,
      y: cy + w.y + (p.x - cx) * s + (p.y - cy) * c,
    };
  }

  /** One step of free flight.
   * @param {Ball} b @returns {"" | "bounce" | "perch"} */
  function fly(b) {
    b.vy += GRAVITY * STEP;
    b.x += b.vx * STEP;
    b.y += b.vy * STEP;
    if (b.away) {
      const back =
        b.vy > 0 && b.x > BALL + 1 && b.x < width - BALL - 1 &&
        b.y > ceiling + BALL && b.y < ground - BALL;
      if (back) b.away = false;
      return "";
    }
    if (b.x < BALL + 1 || b.x > width - BALL - 1) {
      b.x = clamp(b.x, BALL + 1, width - BALL - 1);
      b.vx *= -0.7;
    }
    if (b.y < ceiling + BALL) {
      b.y = ceiling + BALL;
      b.vy = Math.abs(b.vy) * 0.5;
    }
    if (hitWords(b)) return "perch";
    if (b.y > ground - BALL) {
      b.y = ground - BALL;
      if (b.vy > 60) {
        b.vy *= -0.62;
        b.vx *= 0.82;
        return "bounce";
      }
      b.vy = 0;
      b.vx *= 1 - 1.6 * STEP; // rolling
    }
    return "";
  }

  /** Finds the first place either player can get to the loose ball.
   * @param {number} delay how long they take to react */
  function planChase(delay) {
    const b = { ...ball };
    let bounced = false;
    const settle = players.every((p) => p.busy) ? 0 : 6; // seconds to look ahead
    for (let t = STEP; t < settle; t += STEP) {
      const event = fly(b);
      if (event === "perch") {
        // It will end up on a word: all they can do is watch
        plan = {
          who: -1, left: Infinity, at: { x: b.x, y: b.y }, touch: "foot",
          stand: 0, facing: 1, delay, saved: false,
        };
        return;
      }
      bounced = event === "bounce" || bounced;
      const h = ground - b.y;
      if (b.away || t < delay + 0.16) continue;
      const touch = touchAt(h);
      if (!touch) continue;
      /** @type {Plan | null} */ let best = null;
      let bestRun = Infinity;
      for (const who of [0, 1]) {
        const p = players[who];
        if (p.busy) continue;
        const ahead = Math.sign(b.x - p.x) || p.facing;
        // Face the ball, unless that would mean standing outside the pitch
        let facing = ahead;
        let stand = b.x - CONTACT[touch].x * facing;
        if (stand !== inBounds(stand)) {
          facing = -ahead;
          stand = inBounds(b.x - CONTACT[touch].x * facing);
        }
        // Nobody heads or chests a ball from behind, or heads it back over themselves
        if (touch === "head" || touch === "chest") {
          if (b.vx * facing > 40) continue;
          if (touch === "head" && facing !== towardPartner(who)) continue;
        }
        const run = Math.abs(stand - p.x);
        if (run > hustle() * (t - delay - 0.08) || run >= bestRun) continue;
        bestRun = run;
        best = {
          who, left: t, at: { x: b.x, y: b.y }, touch, stand, facing, delay,
          saved: !bounced,
        };
      }
      if (best) {
        plan = best;
        return;
      }
    }
    // Nobody can get to it as things stand, so look again shortly
    plan = {
      who: -1, left: 0.3, at: { x: b.x, y: b.y }, touch: "foot", stand: 0, facing: 1,
      delay: 0, saved: false,
    };
  }

  /** The visitor has the ball now, whatever they were up to with it. */
  function dropSpecials() {
    special = "";
    parked = null;
    overhead = null;
    asked = "";
    endVision();
    crew.endParty();
  }

  /** The longer the visitor keeps the ball from them, the harder they run. */
  const hustle = () => RUN * (1 + Math.min(0.3, hits.length * 0.04));

  /** They finally got it. @param {number} who */
  function celebrate(who) {
    const other = players[1 - who];
    if (!other.busy) {
      other.pose = "pump";
      other.poseFor = 0;
    }
  }

  // ---------- Getting stuck ----------

  function freeBall() {
    stuck = null;
    nextMishit = clock + rand(120, 240) * PACE;
  }

  /** A kick that goes up at the sort of speed and angle that happens to leave the ball
   * on top of a word, usually by way of another. Nothing steers it once it's been hit.
   * @param {Point} from @param {number} way */
  function wildKick(from, way) {
    /** @type {{vx: number, vy: number, score: number, path: Point[]} | null} */ let best = null;
    if (!solid) return best;
    for (let n = 0; n < 320; n++) {
      const vx = way * rand(35, 330);
      const vy = -rand(490, 640);
      const b = { x: from.x, y: from.y, vx, vy, sticky: true, away: false };
      let glances = 0;
      /** @type {Point[]} */ const path = [];
      for (let t = 0, k = 0; t < 2.6; t += STEP, k++) {
        if (k % 3 === 0) path.push({ x: b.x, y: b.y });
        const was = { vx: b.vx, vy: b.vy };
        const event = fly(b);
        if (b.y <= ceiling + BALL + 0.5 || event === "bounce") break;
        const jolt = Math.abs(b.vx - was.vx) + Math.abs(b.vy - was.vy - GRAVITY * STEP);
        if (jolt > 40) glances++;
        if (event !== "perch") continue;
        // A clip or two on the way looks like luck; more looks like pinball
        const score = ([1, 4, 3][glances] ?? 0.5) + Math.random();
        if (!best || score > best.score) best = { vx, vy, score, path: [...path, { x: b.x, y: b.y }] };
        break;
      }
    }
    return best;
  }

  /** A pass that's skied. Returns false if there's no such kick from here.
   * @param {number} who */
  function mishit(who) {
    if (crew.active()) return false;
    const best = wildKick(ball, towardPartner(who));
    if (!best) {
      nextMishit = clock + 4; // try again from somewhere else
      return false;
    }
    nextMishit = clock + rand(120, 240) * PACE;
    arc = null;
    ball.vx = best.vx;
    ball.vy = best.vy;
    ball.sticky = true;
    setMood(players[who], "oops", 1.5);
    planChase(0.2);
    return true;
  }

  /** The ball has landed on a word. */
  function getStuck() {
    const word = words.reduce((a, b) => {
      const off = (/** @type {Word} */ w) =>
        Math.max(w.left - ball.x, ball.x - w.right, 0) + Math.abs(w.top - ball.y) / 10;
      return off(b) < off(a) ? b : a;
    });
    const x = clamp(ball.x, word.left + 1, word.right - 1);
    stuck = { x, y: word.rest(x), word };
    arc = null;
    ball.vx = 0;
    ball.vy = 0;
    plan = {
      who: -1, left: Infinity, at: { x: stuck.x, y: stuck.y }, touch: "foot",
      stand: 0, facing: 1, delay: 0, saved: false,
    };
    for (const p of players) setMood(p, "", 0);
    crew.start(stuck);
  }

  const crew = createCrew({
    players,
    step: STEP,
    gravity: GRAVITY,
    run: RUN,
    ground: () => ground,
    width: () => width,
    colors: () => colors,
    setMood,
    nudge,
    words: () => words,
    inRally: () => arc !== null && !held && !stuck,
    shun: (p) => {
      shunner = p ? players.indexOf(p) : -1;
      if (!p) overhead = null;
    },
    overhead: (p) => {
      overhead = { who: players.indexOf(p), struck: false };
    },
    kicked: () => {
      if (!overhead?.struck) return false;
      overhead = null;
      return true;
    },
    unpark,
    playing: () => (plan.who >= 0 ? players[plan.who] : null),
    /** The climber knocks the ball off the word. */
    free(delay) {
      if (!stuck) return;
      const { word } = stuck;
      const out = ball.x < (word.left + word.right) / 2 ? -1 : 1;
      ball.y = word.top - BALL - 1;
      ball.vx = out * RUN_OFF;
      ball.vy = -120;
      nudge(word, { x: ball.x, y: word.bottom }, 0, -190);
      ball.sticky = false;
      freeBall();
      planChase(delay);
    },
  });

  // ---------- Simulation ----------

  function step() {
    clock += STEP;
    if (arc) {
      arc.age += STEP;
      ball.x = arc.from.x + arc.vx * arc.age;
      ball.y = arc.from.y + arc.vy * arc.age + (GRAVITY * arc.age * arc.age) / 2;
      ball.vx = arc.vx;
      ball.vy = arc.vy + GRAVITY * arc.age;
    } else if (parked) {
      ball.x += (parked.x - ball.x) * 0.15;
      ball.y = Math.min(parked.y, ball.y + 1.6);
      ball.vx = ball.vy = 0;
    } else if (held) {
      const box = canvas.getBoundingClientRect();
      ball.x += (held.x - box.left - ball.x) * 0.4;
      ball.y += (held.y - box.top - headroom - ball.y) * 0.4;
      tackle();
    } else if (stuck) {
      // Settle onto the letter
      ball.x += clamp(stuck.x - ball.x, -0.5, 0.5);
      const rest = stuck.word.rest(ball.x);
      ball.y = Math.min(rest, ball.y + 0.4);
    } else if (snatched) {
      // Held in place for the instant it takes to kick it away
      ball.x = plan.at.x;
      ball.y = plan.at.y;
    } else if (fly(ball) === "perch") {
      getStuck();
    }
    plan.left -= STEP;
    plan.delay -= STEP;

    swingWords();
    crew.step();
    players.forEach((p, i) => movePlayer(p, i));
    if (plan.left > STEP / 2) return;
    snatched = false;
    if (plan.who < 0) planChase(0.1);
    else strike();
  }

  let exposed = 0; // seconds a held ball has been within reach

  /** A ball held too close to a player gets kicked out of the visitor's hand. */
  function tackle() {
    const h = ground - ball.y;
    const who = players.findIndex(
      (p) => !p.busy && p.lift === 0 && Math.abs(ball.x - p.x) < 24 && h > 2 && h < 48,
    );
    const touch = touchAt(h);
    exposed = who >= 0 && touch && clock - grabbedClock > 0.5 ? exposed + STEP : 0;
    if (exposed < 0.12 || !touch || stuck) return;
    exposed = 0;
    const p = players[who];
    held = null;
    document.documentElement.classList.remove("holding-ball");
    letGoAt = performance.now();
    lastHit = clock;
    ball.vx = ball.vy = 0;
    const facing = Math.sign(ball.x - p.x) || p.facing;
    plan = {
      who, left: 0.16, at: { x: ball.x, y: ball.y }, touch,
      stand: inBounds(ball.x - CONTACT[touch].x * facing), facing, delay: 0, saved: false,
    };
    snatched = true;
  }

  /** @param {Player} p @param {number} i */
  function movePlayer(p, i) {
    const active = plan.who === i && !p.busy;
    const loose = !arc && !stuck && !held && !parked;
    p.moodFor -= STEP;
    if (p.moodFor <= 0) p.mood = "";

    let goal = p.home;
    let pace = Math.abs(p.home - p.x) > 70 ? 190 : 95;
    /** @type {Player["pose"]} */ let pose = "";
    if (p.busy) {
      goal = p.goal;
      pace = p.pace;
      pose = p.pose;
    } else if (active) {
      goal = plan.stand;
      pace = Math.abs(goal - p.x) / Math.max(plan.left - 0.1, STEP);
      // Run flat out for a loose ball, then wait for it
      if (loose) pace = Math.max(pace, hustle());
      if (plan.delay > 0) pace = 0;
      if (loose && plan.left > 0.35) pose = "ready";
    } else if (held && p.lift === 0) {
      // Gather underneath, trying to get at it
      const spot = clamp(ball.x, 40, width - 40) + (i === 0 ? -15 : 15);
      goal = inBounds(spot);
      pace = hustle() * 0.8;
      const above = ball.y < ground - 58 && Math.abs(ball.x - p.x) < 40;
      pose = above ? "reach" : "ready";
    } else if (loose) {
      // Cover the space, ready for whatever comes next
      const cover = plan.who >= 0 ? plan.at.x : ball.x;
      const partner = players[1 - i];
      goal = inBounds(p.home * 0.6 + (cover + (p.x < partner.x ? -70 : 70)) * 0.4);
      pace = 110;
      pose = "ready";
    }
    if (!p.busy) {
      if (p.mood && !active) {
        pace = 0;
        pose = p.mood;
      }
      if (p.lift > 0 || p.lie > 0.05) pace = 0;
      const cheering = p.pose === "cheer" && p.poseFor < 0.9;
      const pumping = p.pose === "pump" && p.poseFor < 1 && !loose && !held;
      if ((cheering || pumping) && !active) {
        pose = p.pose;
        pace = 0;
      }
      if (p.pose === "cheer" && p.lift > 0) pose = "cheer";
      if (p.pose !== pose) {
        p.pose = pose;
        p.poseFor = 0;
      }
      if (pose === "reach" && held && p.lift === 0) jumpFor(p);
    }
    if (p.hop) {
      p.lift = Math.max(0, p.lift + p.hop * STEP + 150 * STEP);
      p.hop -= GRAVITY * STEP;
      if (p.lift === 0 || p.busy) p.hop = 0;
    }

    const gap = goal - p.x;
    const move = clamp(gap, -pace * STEP, pace * STEP);
    p.x += move;

    // Turn to face the touch, the run, or the ball
    const toBall = ball.x - p.x;
    if (p.busy) {
      if (Math.abs(gap) > 4) p.facing = Math.sign(gap);
    } else if (active && loose && Math.abs(gap) > 12 && plan.delay <= 0) p.facing = Math.sign(gap);
    else if (active) p.facing = plan.facing;
    else if (Math.abs(toBall) > 14) p.facing = Math.sign(toBall);

    const eye = p.watch ?? ball;
    const ease = 1 - Math.exp(-STEP * 14);
    p.look.x += (eye.x - p.look.x) * ease;
    p.look.y += (eye.y - p.look.y) * ease;

    /** @type {import("./juggle-rig.js").Action[]} */ const actions = [];
    if (active && plan.left < 0.4 && plan.delay <= 0) {
      actions.push({
        touch: plan.touch, at: plan.at, t: -plan.left, leg: p.leg > 0 ? 1 : 0,
        power: windUp(i), soft: cushion(i), out: null,
      });
    }
    const since = clock - last.time;
    if (last.who === i && since < (last.power ? 0.42 : 0.3) && !p.busy) {
      actions.push({
        touch: last.touch, at: last.at, t: since, leg: p.leg > 0 ? 0 : 1,
        power: last.power, soft: last.soft, out: last.out,
      });
    }
    p.rig.update(
      {
        x: p.x, ground, lift: p.lift, facing: p.facing, look: p.look, pose: p.pose,
        poseFor: p.poseFor, tilt: p.tilt, actions, grips: p.grips, plants: p.plants,
        lie: p.lie, recline: p.recline, squat: p.squat, reach: p.reach,
        alert: !p.busy && arc && plan.who === i ? clamp(1.2 - plan.left, 0, 1) : 0,
      },
      STEP,
    );
  }

  /** A jump at a ball held overhead. @param {Player} p */
  function jumpFor(p) {
    if (p.hop || Math.random() > STEP * 1.6) return;
    if (fistHeld(p)) return;
    teased++;
    p.hop = 190;
  }

  // ---------- Drawing ----------

  function readColors() {
    const style = getComputedStyle(document.documentElement);
    /** @param {string} name */
    const get = (name) => style.getPropertyValue(name).trim();
    colors = { ink: get("--muted"), far: get("--player-far"), text: get("--text"), bg: get("--bg") };
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} x @param {number} y
   * @param {number} [angle] @param {number} [along] how stretched it is that way */
  function drawBall(ctx, x, y, angle = 0, along = 1) {
    ctx.fillStyle = colors.text;
    ctx.beginPath();
    ctx.ellipse(x, y, BALL * along, BALL / along, angle, 0, Math.PI * 2);
    ctx.fill();
  }

  /** @param {number} [part] how far from the last step to this one */
  function draw(part = 1) {
    if (!ctx) return;
    for (const p of players) p.rig.inBetween(part);
    crew.inBetween(part);
    ctx.clearRect(0, -headroom, width, height + headroom);
    ctx.strokeStyle = colors.text;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(0, ground + 0.75);
    ctx.lineTo(width, ground + 0.75);
    ctx.stroke();
    // The ladder is in front of whoever is carrying it, and behind a climber
    const order = players[0].lift > players[1].lift ? [1, 0] : [0, 1];
    const climbing = crew.onLadder() || players.some((p) => p.plants.some(Boolean));
    if (climbing) crew.draw(ctx);
    crew.drawMedics(ctx, colors);
    drawVision(ctx);
    for (const i of order) players[i].rig.draw(ctx, colors, players[i].barefoot);
    if (!climbing) crew.draw(ctx);
    if (!climbing) {
      for (const { rig, grips } of players) {
        if (grips[0]) rig.drawGrip(ctx, colors.ink, colors.bg);
      }
    }
    crew.drawProps(ctx);
    crew.drawRatings(ctx);
    // Off the pitch, the ball is drawn on its own canvas that can go anywhere
    const roaming = held !== null || ball.away;
    sprite.hidden = !roaming;
    showWords(part);
    if (!roaming) {
      const jump = Math.hypot(ball.x - wasBall.x, ball.y - wasBall.y) > 25;
      const k = jump ? 1 : part;
      const now = {
        x: wasBall.x + (ball.x - wasBall.x) * k,
        y: wasBall.y + (ball.y - wasBall.y) * k,
      };
      const at = stuck ? riding(stuck.word, now) : now;
      const since = clock - last.time;
      if (!stuck && arc && since < 0.028 && since > -0.01) {
        // Squashed for an instant against whatever hit it
        const squash = 0.09 * (1 - since / 0.028);
        drawBall(ctx, at.x, at.y, Math.atan2(arc.vy, arc.vx), 1 - squash);
      } else {
        // And drawn out a touch at speed
        const speed = stuck || held ? 0 : Math.hypot(ball.vx, ball.vy);
        drawBall(ctx, at.x, at.y, Math.atan2(ball.vy, ball.vx), 1 + Math.min(0.05, speed / 9000));
      }
    } else if (spriteCtx) {
      const box = canvas.getBoundingClientRect();
      sprite.style.transform =
        `translate(${box.left + ball.x - 8}px, ${box.top + headroom + ball.y - 8}px)`;
      spriteCtx.clearRect(0, 0, 16, 16);
      drawBall(spriteCtx, 8, 8);
    }
  }

  // ---------- Animation ----------

  let frame = 0;
  let lastTime = 0;
  let owed = 0; // simulated time still to run
  let onScreen = true;

  const running = () => playing && !opening && (onScreen || held !== null || ball.away);

  // The simulation runs at its own rate, so frames are drawn part way between steps
  const wasBall = { x: 0, y: 0 };
  const wasWords = /** @type {{x: number, y: number, turn: number}[]} */ ([]);

  function remember() {
    wasBall.x = ball.x;
    wasBall.y = ball.y;
    wasWords.length = Math.min(wasWords.length, words.length);
    words.forEach((w, i) => {
      const was = (wasWords[i] ??= { x: 0, y: 0, turn: 0 });
      was.x = w.x;
      was.y = w.y;
      was.turn = w.turn;
    });
    for (const p of players) p.rig.remember();
    crew.remember();
  }

  /** @param {number} now */
  function tick(now) {
    frame = 0;
    if (!running()) return;
    const dt = clamp((now - lastTime) / 1000, 0, 0.05);
    dream(dt);
    owed += dt * PACE * tempo;
    lastTime = now;
    while (owed >= STEP) {
      if (owed < STEP * 2) remember();
      step();
      owed -= STEP;
    }
    draw(owed / STEP);
    frame = requestAnimationFrame(tick);
  }

  function wake() {
    if (frame || !running()) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  }

  // ---------- Layout ----------

  let layoutKey = "";

  /** Draws a word off screen and reads back the outline of its ink.
   * @param {string} text @param {string} font
   * @param {number} left @param {number} top of the first letter's box
   * @returns {Word | null} */
  function traceWord(text, font, left, top) {
    const SCALE = 4;
    const PAD = 6;
    const c = document.createElement("canvas").getContext("2d", {
      willReadFrequently: true,
    });
    if (!c) return null;
    c.font = font;
    const m = c.measureText(text);
    const w = Math.ceil(m.width + PAD * 2) * SCALE;
    const h = Math.ceil(m.fontBoundingBoxAscent + m.fontBoundingBoxDescent + PAD * 2) * SCALE;
    c.canvas.width = w;
    c.canvas.height = h;
    c.scale(SCALE, SCALE);
    c.font = font;
    c.fillText(text, PAD, PAD + m.fontBoundingBoxAscent);
    const data = c.getImageData(0, 0, w, h).data;
    /** Highest ink in each column. */
    const skyline = new Float32Array(w).fill(Infinity);
    let [x0, x1, y0, y1] = [w, -1, h, -1];
    for (let x = 0; x < w; x++) {
      for (let y = 0; y < h; y++) {
        if (data[(y * w + x) * 4 + 3] < 48) continue;
        if (skyline[x] === Infinity) skyline[x] = y;
        x0 = Math.min(x0, x);
        x1 = Math.max(x1, x);
        y0 = Math.min(y0, y);
        y1 = Math.max(y1, y);
      }
    }
    if (x1 < 0) return null;
    const originX = left - PAD;
    const originY = top - PAD;
    const reach = BALL + 0.5; // a hair of clearance
    return {
      left: originX + x0 / SCALE,
      right: originX + (x1 + 1) / SCALE,
      top: originY + y0 / SCALE,
      bottom: originY + (y1 + 1) / SCALE,
      link: null, x: 0, y: 0, turn: 0, vx: 0, vy: 0, spin: 0,
      rest(x) {
        // The lowest the ball can go before touching any column under it
        let y = originY + y1 / SCALE;
        const middle = (x - originX) * SCALE;
        const span = Math.ceil(reach * SCALE);
        for (let i = Math.floor(middle - span); i <= middle + span; i++) {
          const ink = skyline[i];
          if (ink === undefined || ink === Infinity) continue;
          const dx = Math.max(0, Math.abs(i + 0.5 - middle) / SCALE - 0.5 / SCALE);
          if (dx >= reach) continue;
          y = Math.min(y, originY + ink / SCALE - Math.sqrt(reach * reach - dx * dx));
        }
        return y;
      },
    };
  }

  /** Finds the words in the links row and the letters a ball could rest on, in
   * pitch coordinates. @param {DOMRect} box */
  function measureLinks(box) {
    const row = document.querySelector(".links");
    const about = document.querySelector(".about");
    /** @type {{words: Word[], floor: number}} */
    const found = { words: [], floor: -20 };
    if (!row || !ctx) return found;
    const font = getComputedStyle(row);
    const range = document.createRange();
    for (const link of row.querySelectorAll("a")) {
      link.style.transform = ""; // measure it at rest
      const node = link.firstChild;
      if (!(node instanceof Text)) continue;
      const start = node.data.search(/\S/);
      const text = node.data.trim();
      if (!text) continue;
      range.setStart(node, start);
      range.setEnd(node, start + 1);
      const first = range.getBoundingClientRect();
      const word = traceWord(
        text,
        `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`,
        first.left - box.left,
        first.top - box.top,
      );
      if (!word || word.top > 0) continue;
      word.link = link;
      found.words.push(word);
    }
    const rowTop = Math.min(...found.words.map((w) => w.top), 0);
    const bio = about ? about.getBoundingClientRect().bottom - box.top : -Infinity;
    found.floor = Math.max(bio + 1, rowTop - 90);
    return found;
  }

  function layout() {
    const box = /** @type {HTMLElement} */ (pitch).getBoundingClientRect();
    if (box.width < 1) return;
    width = box.width;
    const found = measureLinks(box);
    const key = JSON.stringify([box.width, box.height, found.floor, found.words]);
    if (key === layoutKey) return;
    layoutKey = key;
    height = box.height;
    ground = height - 8;
    words = found.words;
    ceiling = Math.round(found.floor);
    headroom = -ceiling + 4;
    const sorted = [...words].sort((a, b) => a.left - b.left);
    solid = sorted.every((w, i) => i === 0 || w.left - sorted[i - 1].right > BALL * 2 + 3);

    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round((height + headroom) * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height + headroom}px`;
    ctx?.setTransform(ratio, 0, 0, ratio, 0, headroom * ratio);

    crew.reset();
    stuck = null;
    held = null;
    snatched = false;
    special = "";
    parked = null;
    overhead = null;
    asked = "";
    endVision();
    players.forEach((p, i) => {
      const apart = Math.max(70, width * 0.2);
      p.home = width / 2 + (i === 0 ? -apart : apart);
      p.x = p.home;
      p.hop = 0;
      p.look = { x: width / 2, y: ground - 40 };
      p.facing = i === 0 ? 1 : -1;
      p.rig.reset(p.x, p.facing);
      setMood(p, "", 0);
    });
    touchesLeft = 2;
    ball = {
      x: players[0].x + CONTACT.foot.x, y: ground + CONTACT.foot.y, vx: 0, vy: 0,
      sticky: false, away: false,
    };
    send(0, players[0].home, "foot", 40);
    if (opening) placeBall();
    // Let them find their feet before they're drawn
    for (let i = 0; i < 40; i++) players.forEach((p, n) => movePlayer(p, n));
    remember();
    draw();
  }

  // ---------- The visitor ----------

  /** @type {{x: number, y: number, t: number}[]} */ let trail = [];
  let lastHit = -9; // when they last had hold of the ball, in seconds of play

  /** @param {MouseEvent} e @returns {Point} */
  function toPitch(e) {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top - headroom };
  }

  let letGoAt = -1e9;
  /** A press on the ball, which becomes a drag once it moves. Nothing else the
   * visitor does moves the ball. @type {Point | null} */
  let pressed = null;
  let onBall = false; // whether the latest press was on the ball

  addEventListener(
    "pointermove",
    (e) => {
      const at = { x: e.clientX, y: e.clientY };
      if (pressed && Math.hypot(at.x - pressed.x, at.y - pressed.y) > 4) {
        pressed = null;
        grab(at);
      }
      if (held) {
        held = at;
        trail.push({ ...toPitch(e), t: e.timeStamp });
        trail = trail.filter((s) => e.timeStamp - s.t < 70);
      } else if (e.pointerType === "mouse") {
        const over = e.target instanceof Node && pitch.contains(e.target);
        if (over) engage();
        pitch.style.cursor = over && canGrab(at, e.target, false) ? "grab" : "";
      }
    },
    { passive: true },
  );

  /** Whether a press is close enough to pick up the ball. Over a link it has to be
   * right on the ball, and a touch there always belongs to the link.
   * @param {Point} client @param {EventTarget | null} target @param {boolean} touch */
  function canGrab(client, target, touch) {
    if (!playing || held) return false;
    const box = canvas.getBoundingClientRect();
    const d = Math.hypot(
      client.x - box.left - ball.x,
      client.y - box.top - headroom - ball.y,
    );
    if (target instanceof Element && target.closest("a")) return !touch && d < BALL + 4;
    const inPitch = target instanceof Node && pitch?.contains(target);
    if (touch && !inPitch) return false; // elsewhere, a swipe is for scrolling
    // A press on a player is meant for them, unless it's right on the ball
    const onPlayer = playerAt({ x: client.x - box.left, y: client.y - box.top - headroom });
    if (onPlayer >= 0 && d > BALL + 8) return false;
    return d < (touch ? 44 : inPitch ? 34 : 14);
  }

  /** @param {Point} at */
  function grab(at) {
    if (!playing || held) return;
    opening = false;
    engage();
    held = at;
    grabbedClock = clock;
    teased = 0;
    dropSpecials();
    snatched = false;
    trail = [];
    arc = null;
    lastHit = clock;
    ball.away = false;
    ball.vx = ball.vy = 0;
    plan = {
      who: -1, left: Infinity, at: { x: ball.x, y: ball.y }, touch: "foot",
      stand: 0, facing: 1, delay: 0, saved: false,
    };
    for (const p of players) setMood(p, "", 0);
    document.documentElement.classList.add("holding-ball");
    wake();
  }

  /** @param {number} now event time */
  function release(now) {
    pressed = null;
    if (!held) return;
    held = null;
    document.documentElement.classList.remove("holding-ball");
    lastHit = clock;
    let wait = 0.15;
    if (stuck) {
      freeBall();
      wait = Math.max(0.6, crew.rescue());
    }
    // Let go with the speed of the hand
    const recent = trail.filter((s) => now - s.t < 70);
    let vx = 0;
    let vy = 0;
    if (recent.length > 1) {
      const a = recent[0];
      const b = recent[recent.length - 1];
      const dt = Math.max(0.012, (b.t - a.t) / 1000);
      vx = ((b.x - a.x) / dt) * 0.5;
      vy = ((b.y - a.y) / dt) * 0.5;
      const scale = Math.min(1, MAX_HIT / (Math.hypot(vx, vy) || 1));
      vx *= scale;
      vy *= scale;
    }
    letGoAt = performance.now();
    ball.vx = vx;
    ball.vy = vy;
    ball.sticky = !crew.active();
    hits = hits.filter((t) => clock - t < 12);
    hits.push(clock);
    const inside =
      ball.x > BALL && ball.x < width - BALL &&
      ball.y > ceiling + BALL && ball.y <= ground - BALL;
    if (!inside) comeHome();
    else if (fistDrop()) {
      wake();
      return;
    }
    planChase(Math.max(wait, crew.settling()));
    wake();
  }

  /** Let go somewhere else on the page: it arcs back to the players. */
  function comeHome() {
    const top = Math.min(ball.y - 24, ceiling - 10);
    const low = ground - 70;
    const up = Math.sqrt(2 * GRAVITY * (ball.y - top));
    const time = up / GRAVITY + Math.sqrt((2 * (low - top)) / GRAVITY);
    const landing = clamp(ball.x + ball.vx * 0.2, 40, width - 40);
    ball.vx = (landing - ball.x) / time;
    ball.vy = -up;
    ball.away = true;
  }

  addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const touch = e.pointerType === "touch";
    const at = { x: e.clientX, y: e.clientY };
    pressed = canGrab(at, e.target, touch) ? at : null;
    onBall = pressed !== null;
  });
  addEventListener("pointerup", (e) => release(e.timeStamp));
  addEventListener("pointercancel", (e) => release(e.timeStamp));
  addEventListener("blur", () => release(Infinity));
  // While holding the ball, don't select text, drag links or scroll
  for (const type of ["selectstart", "dragstart"]) {
    document.addEventListener(type, (e) => {
      if (held || pressed) e.preventDefault();
    });
  }
  pitch.addEventListener(
    "touchstart",
    (e) => {
      const t = e.touches[0];
      if (e.touches.length === 1 && (held || canGrab({ x: t.clientX, y: t.clientY }, e.target, true))) {
        e.preventDefault();
      }
    },
    { passive: false },
  );
  // Dropping the ball on a link shouldn't open it
  addEventListener(
    "click",
    (e) => {
      if (performance.now() - letGoAt > 80) return;
      if (e.target instanceof Element && e.target.closest("a")) e.preventDefault();
    },
    true,
  );

  pitch.addEventListener("click", (e) => {
    if (!playing) return;
    engage();
    const at = toPitch(e);
    crew.tap(at);
    if (onBall) return; // not meant for whoever is behind it
    const i = playerAt(at);
    if (i >= 0) injure(i);
  });

  reducedMotion.addEventListener("change", () => {
    playing = !reducedMotion.matches;
    if (!playing) release(Infinity);
    opening = false;
    wake();
  });

  let leftAt = Infinity;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      leftAt = performance.now();
      release(Infinity); // not left holding the ball
      return;
    }
    if (performance.now() - leftAt > 4000) caughtSlacking();
    leftAt = Infinity;
  });

  darkMode.addEventListener("change", () => {
    readColors();
    draw();
  });

  // ---------- Start ----------

  // Some links have something to go with them, if they're pointed at while the ball's
  // being passed about. Nothing is saved up for later.
  addEventListener("pointerover", (e) => {
    if (e.pointerType === "mouse") notice(e.target);
  });
  addEventListener("pointerout", () => {
    asked = "";
  });
  addEventListener("focusin", (e) => {
    if (e.target instanceof Element && e.target.matches(":focus-visible")) notice(e.target);
  });
  addEventListener("focusout", () => {
    asked = "";
  });

  /** @param {EventTarget | null} target */
  function notice(target) {
    const link = target instanceof Element ? target.closest("a[data-scene]") : null;
    if (!(link instanceof HTMLElement)) return;
    engage();
    if (inRally()) asked = link.dataset.scene ?? "";
  }

  readColors();

  /** Nothing is shown until the links' font is in, since the words are part of the scene. */
  function start() {
    const pitch = /** @type {HTMLElement} */ (canvas.parentElement);
    layout();
    const resizes = new ResizeObserver(layout);
    resizes.observe(pitch);
    const row = document.querySelector(".links");
    if (row) resizes.observe(row);
    new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        onScreen = entry.isIntersecting;
        if (opening && entry.intersectionRatio > 0.6) kickOff();
        wake();
      },
      { threshold: [0, 0.65] },
    ).observe(pitch);
    wake();
  }
  document.fonts.load('1em "EB Garamond"').then(start, start);
})();
