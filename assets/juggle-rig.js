// @ts-check
/* The players' skeletons. Everything is worked out in pitch coordinates: limbs are
   two bones solved from where the hand or foot has to be, standing feet stay put on
   the ground, and the body is moved by springs so nothing starts or stops dead.

   A touch on the ball is solved backwards from the ball: the instep, thigh, chest or
   forehead is placed exactly on its surface at the moment of contact. */

/** @typedef {{x: number, y: number}} Point */
/** @typedef {"foot" | "knee" | "chest" | "head" | "heel"} Touch */
/** @typedef {"" | "scratch" | "reach" | "windup" | "throw" | "shrug" | "crouch" |
 *   "hips" | "clap" | "cheer" | "ready" | "punch" | "pump" | "duck" | "facepalm" |
 *   "clutch" | "sit" | "dazed" | "flat" | "wave" | "hurt" | "call" | "bicycle" | "hoist" | "oops" | "lounge" | "nudge" | "hail" |
 *   "peer" | "handball" | "header"} Pose */
/** `t` is seconds from contact: negative before, positive after. `out` is the ball's
 * velocity off the touch, and `power` is 1 for a full kick. `soft` is 1 when taking the
 * pace off a pass.
 * @typedef {{touch: Touch, at: Point, t: number, leg: number, power: number,
 *   soft: number, out: Point | null}} Action */
/** @typedef {{x: number, ground: number, lift: number, facing: number, look: Point,
 *   pose: Pose, poseFor: number, tilt: number, actions: Action[],
 *   grips: (Point | null)[], plants: (Point | null)[], lie: number, recline: number,
 *   alert: number, squat: number, reach: ({x: number, y: number, pitch: number} | null)[]}} Input
 * `lie` is how far down on the ground they are, from 0 to 1, leaning back by `recline`.
 * `alert` is how close the ball is to coming, and `squat` how far down to lift something. */

export const BALL = 5;
const THIGH = 12;
const SHIN = 12;
const ANKLE = 2.2; // ankle above the sole
const HIP = 25; // standing hip height, knees just soft
const SPINE = 16.5;
const NECK = 1.6; // the gap under the head
export const HEAD = 4.8; // half its size
const UPPER = 9;
const FORE = 9;
const LEG_WIDTH = 4.5;
const ARM_WIDTH = 4;
const TORSO = 4.6; // half its depth
const FOOT = 6.6; // ankle to toe
const INSTEP = 6.6; // where along the foot the ball is struck
const FOOT_HALF = 1.9;

/** How far above their feet a player's fist can get. */
export const FIST = HIP + SPINE - 2.6 + UPPER + FORE;
export const HEAD_TOP = HIP + SPINE + NECK + HEAD * 2;
export const SHOULDER = HIP + SPINE - 2.6;

/** @param {number} a @param {number} b @param {number} k */
const mix = (a, b, k) => a + (b - a) * k;
/** @param {number} v @param {number} lo @param {number} hi */
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** @param {number} k */
const smooth = (k) => {
  const c = clamp(k, 0, 1);
  return c * c * (3 - 2 * c);
};

/** Curve from a to b over time `d`, leaving at va and arriving at vb.
 * @param {number} a @param {number} va @param {number} b @param {number} vb
 * @param {number} d @param {number} k */
function hermite(a, va, b, vb, d, k) {
  const k2 = k * k;
  const k3 = k2 * k;
  return (
    (2 * k3 - 3 * k2 + 1) * a +
    (k3 - 2 * k2 + k) * d * va +
    (-2 * k3 + 3 * k2) * b +
    (k3 - k2) * d * vb
  );
}

/** The middle joint of a two-bone limb. `bend` is which way, and how far toward the
 * viewer's side-on view, the joint sticks out.
 * @param {Point} a @param {Point} b @param {number} l1 @param {number} l2
 * @param {number} bend @returns {{mid: Point, end: Point}} */
export function solve(a, b, l1, l2, bend) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const far = Math.hypot(dx, dy) || 0.001;
  const d = clamp(far, Math.abs(l1 - l2) + 0.5, l1 + l2 - 0.02);
  const ux = dx / far;
  const uy = dy / far;
  const along = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along)) * bend;
  return {
    mid: { x: a.x + ux * along + uy * out, y: a.y + uy * along - ux * out },
    end: { x: a.x + ux * d, y: a.y + uy * d },
  };
}

/** At the moment of a header: how far forward the trunk and head are, and which way
 * from the head the ball is. */
const BODY = 0.14;
const NOD = 0.2;
const BROW = 0.62;

/** Where the ball meets the body for a right-facing player, relative to their feet. */
export const CONTACT = (() => {
  const t = 0.1;
  const knee = {
    x: Math.cos(t) * 10.8 - Math.sin(t) * (LEG_WIDTH / 2 + BALL),
    y: -HIP - Math.sin(t) * 10.8 - Math.cos(t) * (LEG_WIDTH / 2 + BALL),
  };
  const l = -0.1;
  const chest = {
    x: Math.sin(l) * 10.2 + Math.cos(l) * (TORSO + BALL),
    y: -HIP - Math.cos(l) * 10.2 + Math.sin(l) * (TORSO + BALL),
  };
  return {
    foot: { x: 21, y: -10.6 },
    knee,
    chest,
    // Met with the forehead, out in front
    head: {
      x: Math.sin(BODY) * SPINE + Math.sin(NOD) * (NECK + HEAD) + Math.sin(BROW) * (HEAD + BALL),
      y:
        -HIP - 1 - Math.cos(BODY) * SPINE - Math.cos(NOD) * (NECK + HEAD) -
        Math.cos(BROW) * (HEAD + BALL),
    },
    heel: { x: -13, y: -22 },
  };
})();

/** The body part for a ball at a height, or null if it can't be reached.
 * @param {number} h @returns {Touch | null} */
export function touchAt(h) {
  if (h <= 24) return "foot";
  if (h <= 35) return "knee";
  if (h <= 49) return "chest";
  if (h <= HEAD_TOP + BALL + 9) return "head";
  return null;
}

/** A smooth curve through some points in time.
 * @param {number} t @param {[number, number][]} points */
function keys(t, points) {
  if (t <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [t1, v1] = points[i];
    if (t > t1) continue;
    const [t0, v0] = points[i - 1];
    const slope = (/** @type {number} */ n) => {
      const a = points[n - 1];
      const b = points[n + 1];
      if (!a || !b) return 0;
      // Flat at a peak, so that it's a real change of direction
      if ((points[n][1] - a[1]) * (b[1] - points[n][1]) <= 0) return 0;
      return (b[1] - a[1]) / (b[0] - a[0]);
    };
    return hermite(v0, slope(i - 1), v1, slope(i), t1 - t0, (t - t0) / (t1 - t0));
  }
  return points[points.length - 1][1];
}

/** A spring. @param {number} x */
function spring(x) {
  return {
    x,
    v: 0,
    /** `damping` under 1 lets it swing past and settle.
     * @param {number} target @param {number} rate @param {number} dt
     * @param {number} [damping] */
    to(target, rate, dt, damping = 1) {
      this.v += ((target - this.x) * rate * rate - this.v * 2 * rate * damping) * dt;
      this.x += this.v * dt;
      return this.x;
    },
  };
}

/** Where every joint is. @typedef {ReturnType<typeof newPose>} Skeleton */
/** @param {number} facing */
const newPose = (facing) => ({
  pelvis: { x: 0, y: 0 }, neck: { x: 0, y: 0 }, head: { x: 0, y: 0 },
  hips: [{ x: 0, y: 0 }, { x: 0, y: 0 }], knees: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
  ankles: [{ x: 0, y: 0 }, { x: 0, y: 0 }], pitch: [0, 0],
  shoulders: [{ x: 0, y: 0 }, { x: 0, y: 0 }], elbows: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
  hands: [{ x: 0, y: 0 }, { x: 0, y: 0 }], turn: facing,
});

/** @param {number} startX @param {number} startFacing */
export function createRig(startX, startFacing) {
  const turn = spring(startFacing);
  const drop = spring(0);
  const lean = spring(0);
  const shift = spring(0);
  const nod = spring(0);
  const speed = spring(0);
  const ready = spring(0); // how much they're up for it
  const twist = spring(0); // shoulders against hips
  const gaze = { x: spring(0), y: spring(0) }; // the head, steadied
  let carriage = { x: 0, y: 0, vx: 0, vy: 0 }; // how the shoulders are moving
  /** Hands relative to their shoulders: [forward, sideways, down]. */
  const hands = [0, 1].map(() => ({ f: spring(1), s: spring(1), d: spring(15) }));
  /** Feet on the pitch. `h` is height off the ground, `pitch` is toe-up. */
  const feet = [0, 1].map((i) => ({
    x: startX + (i ? -4 : 4) * startFacing,
    h: 0,
    pitch: 0,
    stepping: -1, // progress through a step, or -1
    from: 0,
    to: 0,
    kickFrom: /** @type {Point | null} */ (null),
    bias: 0, // nobody puts a foot down in quite the same place twice
  }));
  let lastX = startX;
  let phase = 0;
  let gait = 0; // how much the walk cycle has hold of the feet
  let landing = 0; // knees still absorbing a landing
  let wasUp = 0;
  let time = Math.random() * 10;

  const joints = newPose(startFacing);

  /** Back to standing at a spot. @param {number} x @param {number} facing */
  function reset(x, facing) {
    lastX = x;
    gait = 0;
    landing = 0;
    for (const s of [drop, lean, shift, nod, speed, ready, twist, gaze.x, gaze.y]) s.x = s.v = 0;
    carriage = { x: 0, y: 0, vx: 0, vy: 0 };
    blend.was = null;
    turn.x = facing;
    turn.v = 0;
    feet.forEach((f, i) => {
      f.x = x + (i ? -4 : 4) * facing;
      f.h = f.pitch = 0;
      f.stepping = -1;
      f.kickFrom = null;
    });
  }

  /** Where the ankle goes to put the instep on a ball.
   * @param {Point} ball @param {number} dir @param {number} ground
   * @param {boolean} [heel] off the back of the heel instead */
  function instep(ball, dir, ground, heel = false) {
    if (heel) return { x: ball.x + dir * 1.9, y: ball.y + 6.63, pitch: -1.35 };
    const height = ground - ball.y;
    if (height < 9.5) {
      // On the ground: the toe goes into the back of the ball
      return {
        x: ball.x - dir * (BALL + FOOT + FOOT_HALF),
        y: ground - ANKLE,
        pitch: -0.1,
      };
    }
    const pitch = 0.16; // ankle locked, laces up
    const along = { x: Math.cos(pitch) * dir, y: -Math.sin(pitch) };
    const up = { x: -Math.sin(pitch) * dir, y: -Math.cos(pitch) };
    return {
      x: ball.x - along.x * INSTEP - up.x * (FOOT_HALF + BALL),
      y: ball.y - along.y * INSTEP - up.y * (FOOT_HALF + BALL),
      pitch,
    };
  }

  /** Where the ankle goes to put the thigh on a ball, from this hip.
   * @param {Point} hip @param {Point} ball @param {number} dir */
  function thigh(hip, ball, dir) {
    const r = LEG_WIDTH / 2 + BALL;
    const dx = (ball.x - hip.x) * dir;
    const dy = ball.y - hip.y;
    const d = Math.max(r + 0.2, Math.hypot(dx, dy));
    const angle = Math.atan2(dy, dx) + Math.asin(r / d);
    const knee = {
      x: hip.x + Math.cos(angle) * THIGH * dir,
      y: hip.y + Math.sin(angle) * THIGH,
    };
    return { x: knee.x - dir * 2.2, y: knee.y + Math.sqrt(SHIN * SHIN - 4.84), pitch: -0.35 };
  }

  /** When each touch was first known about, and a number for telling them apart.
   * @type {WeakMap<Point, {from: number, id: number}>} */
  const known = new WeakMap();
  let ids = 0;
  /** @param {Action} a */
  const about = (a) => {
    let k = known.get(a.at);
    if (!k) known.set(a.at, (k = { from: Math.max(0.05, -a.t), id: ++ids }));
    return k;
  };
  /** Time there is to prepare. @param {Action} a @param {number} want */
  const lead = (a, want) => Math.min(want, about(a).from);

  /** How strongly a touch has hold of the body, peaking exactly at contact.
   * @param {Action} a */
  const grip = (a) =>
    a.t < 0 ? smooth(1 + a.t / lead(a, a.power ? 0.36 : 0.3)) : smooth(1 - a.t / 0.34);

  // When something new takes over, whatever jump it would cause is carried as an
  // offset and bled away, so every change of mind is a smooth one.
  const blend = {
    flags: -1,
    first: 0,
    second: 0,
    pelvis: { x: 0, y: 0 },
    spine: 0,
    ankles: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    pitch: [0, 0],
    hands: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    /** @type {null | {pelvis: Point, spine: number, ankles: Point[], pitch: number[],
     *   hands: Point[]}} */
    was: null,
  };
  /** What `blend.was` points to, once there's been a step. */
  const was = {
    pelvis: { x: 0, y: 0 }, spine: 0, ankles: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    pitch: [0, 0], hands: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
  };

  /** @param {Input} p @param {number} dt */
  function update(p, dt) {
    time += dt;
    const dx = p.x - lastX;
    lastX = p.x;
    const v = Math.abs(dx) > 20 ? 0 : dx / dt; // ignore being put somewhere else
    const before = speed.x;
    speed.to(v, 22, dt);
    const accel = clamp((speed.x - before) / dt / 900, -1, 1);
    const going = Math.sign(speed.x) || p.facing;
    const run = smooth((Math.abs(speed.x) - 70) / 120);
    const front = ["scratch", "shrug", "hips", "cheer", "oops"].includes(p.pose) || p.plants.some(Boolean);
    const climbing = p.plants.some(Boolean);
    turn.to(front ? (climbing ? 0 : p.facing * 0.25) : p.facing, 24, dt);
    const f = clamp(turn.x, -1, 1);
    const open = Math.sqrt(1 - f * f); // how face-on they are
    const act = [...p.actions].sort((a, b) => Math.abs(a.t) - Math.abs(b.t));
    const acting = act.length > 0;
    const dir = p.facing;

    // ----- Feet: the walk cycle -----
    const down = smooth(p.lie);
    const striding = Math.abs(speed.x) > 24 && p.lift < 1 && !climbing && p.lie < 0.05;
    gait = clamp(gait + (striding ? dt / 0.09 : -dt / 0.09), 0, 1);
    const stride = mix(15, 27, run); // distance covered with a foot on the ground
    const duty = mix(0.62, 0.36, run); // share of the cycle it's there
    phase = (phase + Math.abs(dx > 20 ? 0 : dx) * (duty / stride)) % 1;

    feet.forEach((foot, i) => {
      const ph = (phase + i * 0.5) % 1;
      let ox;
      let h = 0;
      let pitch = 0;
      if (ph < duty) {
        const u = ph / duty;
        ox = going * stride * (0.5 - u);
        pitch = u < 0.15 ? 0.3 * (1 - u / 0.15) : u > 0.7 ? -0.6 * ((u - 0.7) / 0.3) : 0;
        h = u > 0.7 ? ((u - 0.7) / 0.3) * 1.6 : 0;
      } else {
        const w = (ph - duty) / (1 - duty);
        ox = going * stride * (-0.5 + smooth(w));
        h = mix(4, 13, run) * Math.sin(Math.PI * Math.pow(w, 0.8)) + 1.6 * (1 - w);
        pitch = mix(-0.8, 0.35, smooth(w * 1.15));
      }
      const gx = p.x + ox;
      if (gait > 0 && striding) {
        foot.x = mix(foot.x, gx, gait);
        foot.h = mix(foot.h, h, gait);
        foot.pitch = mix(foot.pitch, pitch * going * dir, gait);
        foot.stepping = -1;
        return;
      }
      // Standing: stay planted, and take a proper step if out of place
      const spread = p.pose === "ready" || p.pose === "crouch" ? 6.5 : 4 + ready.x * 0.8;
      const rest = p.x + f * (i ? -spread : spread) + open * (i ? -4.2 : 4.2) + foot.bias;
      if (foot.stepping >= 0) {
        foot.stepping += dt / (acting ? 0.1 : 0.14);
        const k = smooth(foot.stepping);
        foot.to = rest;
        foot.x = mix(foot.from, foot.to, k);
        foot.h = Math.sin(Math.PI * clamp(foot.stepping, 0, 1)) * (acting ? 1.5 : 3);
        foot.pitch = Math.sin(Math.PI * 2 * clamp(foot.stepping, 0, 1)) * -0.3;
        if (foot.stepping >= 1) foot.stepping = -1;
        return;
      }
      foot.h = Math.max(0, foot.h - dt * 60);
      foot.pitch *= 1 - Math.min(1, dt * 18);
      const other = feet[1 - i];
      const off = Math.abs(foot.x - rest);
      if (off > (acting ? 1.8 : 3.4) && p.lie < 0.05 && other.stepping < 0 && foot.kickFrom === null && p.lift < 1) {
        foot.stepping = 0;
        foot.from = foot.x;
        foot.bias = (Math.random() - 0.5) * 2.4;
      }
    });

    // ----- Body -----
    const load = act.reduce((m, a) => Math.max(m, grip(a)), 0);
    const main = act[0];
    const g = main ? grip(main) : 0;
    const bob = Math.cos(phase * Math.PI * 4);
    if (wasUp > 3 && p.lift < 0.5) landing = Math.min(1, wasUp / 18);
    wasUp = p.lift;
    landing = Math.max(0, landing - dt * 4.5);

    let wantDrop = gait * mix(0.4 - bob * 0.5, 1.5 + bob * 1.3, run) + landing * 7;
    let wantLean = gait * going * dir * mix(0.06, 0.34, run) + accel * dir * 0.24;
    let wantShift = 0;
    wantDrop += p.squat * 13.8;
    wantLean += Math.pow(p.squat, 0.8) * 0.95;
    if (p.pose === "ready") {
      wantDrop += 3 * (1 - gait);
      wantLean += 0.24 * (1 - gait);
    } else if (p.pose === "crouch") {
      wantDrop += 8;
      wantLean += 0.5;
    } else if (p.pose === "hurt") {
      wantDrop += 1.2;
      wantLean += 0.5;
    } else if (p.pose === "dazed") {
      // Knees give, then half recover
      wantDrop += 13 * Math.exp(-p.poseFor * 5) + 3;
      wantLean += 0.1;
    } else if (p.pose === "duck") {
      wantDrop += 13.5;
      wantLean += 0.95;
    } else if (p.pose === "windup") {
      wantDrop += 1.5;
      wantLean -= 0.28;
    } else if (p.pose === "throw") {
      wantLean += 0.32;
    } else if (p.pose === "shrug") {
      wantDrop += 0.4;
    } else if (p.pose === "oops") {
      wantDrop += 0.8;
      wantLean -= 0.12;
    } else if (p.pose === "cheer") {
      wantDrop += 1.4 + Math.sin(p.poseFor * 13) * 1.4;
    } else if (!acting && gait === 0) {
      wantDrop += 0.35 + Math.sin(time * 2.4) * 0.3; // breathing
      wantShift += Math.sin(time * 0.9) * 0.6; // weight from foot to foot
      // On their toes as the ball comes
      wantDrop += p.alert * (0.8 + Math.sin(time * 15) * 0.8); // bouncing on the toes
      wantLean += p.alert * 0.08;
    }
    // An athlete's stance: knees soft, chest over the toes, never flat-footed
    const inPlay = p.pose === "" && p.lie === 0 && p.lift < 1 && !climbing && (acting || p.alert > 0);
    const keen = inPlay ? 1 : 0;
    ready.to(keen, 10, dt);
    wantDrop += ready.x * 0.25;
    wantLean += ready.x * 0.11 * (1 - gait);
    if (main) {
      const k = main.t < 0 ? clamp(1 + main.t / lead(main, 0.34), 0, 1) : 1;
      // Sink onto the standing leg, then press up through it into the ball
      const sink = main.t < 0 ? Math.sin(Math.PI * Math.pow(k, 0.8)) : 0;
      const settle = main.t > 0 ? Math.sin(Math.PI * clamp(main.t / 0.26, 0, 1)) : 0;
      if (main.touch === "foot") {
        wantDrop += sink * 0.9 - g * 0.5 + settle * (main.soft ? 1.8 : 0.6) + main.power * sink * 1.2;
        // Over the ball, eyes down; only a real kick throws the body back
        wantLean += 0.1 * g + sink * 0.06 - main.power * (0.2 * g - sink * 0.16);
        wantShift += dir * (0.8 + main.power) * g;
      } else if (main.touch === "knee") {
        wantDrop += sink * 1 - g * 0.4 + settle * (main.soft ? 1.6 : 0.6);
        wantLean += 0.02 * g + sink * 0.06;
        wantShift += -dir * 0.6 * g;
      } else if (main.touch === "heel") {
        wantDrop += sink * 1.2 - g * 0.4;
        wantLean += 0.42 * g; // folding forward to let it over
      } else if (main.touch === "head") {
        wantDrop += sink * 3 + settle * 1.8; // the legs load with the arch
      } else {
        wantDrop += sink * 0.8 + (main.t > 0 ? 3 * g : 0); // giving with it
      }
    }
    // Shoulders turn against the kicking leg
    const kicking = main && main.touch !== "head" && main.touch !== "chest";
    const side = main && main.leg === 0 ? -1 : 1;
    twist.to(kicking ? side * g * (1 + main.power) : 0, 16, dt, 0.75);
    drop.to(wantDrop, 30, dt, 0.75);
    lean.to(clamp(wantLean, -0.6, 1), 16, dt, 0.75);
    shift.to(wantShift, 19, dt, 0.9);

    let pelvis = {
      x: p.x + shift.x,
      y: p.ground - p.lift - HIP + drop.x,
    };
    let spine = lean.x * f + p.tilt;
    if (down > 0) {
      // Weight forward over the feet through the squat in between
      const squat = Math.sin(Math.PI * clamp(p.lie, 0, 1));
      pelvis.x -= dir * 4 * down;
      pelvis.y = mix(pelvis.y, p.ground - p.lift - TORSO - 0.4, down);
      spine = mix(spine, -p.recline * dir, smooth((p.lie - 0.3) / 0.7)) + squat * 0.45 * dir * (p.lie < 0.6 ? 1 : (1 - p.lie) / 0.4);
    }

    // A header or chest trap sets where the body has to be
    let headUp = { x: Math.sin(spine), y: -Math.cos(spine) };
    let headHold = 0;
    for (const a of act) {
      const k = grip(a);
      if (a.touch === "chest") {
        const l = mix(spine, -0.1 * dir, k);
        const up = { x: Math.sin(l), y: -Math.cos(l) };
        const n = { x: Math.cos(l) * dir, y: Math.sin(l) * dir };
        const want = {
          x: a.at.x - n.x * (TORSO + BALL) - up.x * 10.2,
          y: a.at.y - n.y * (TORSO + BALL) - up.y * 10.2,
        };
        spine = l;
        pelvis = { x: mix(pelvis.x, want.x, k), y: mix(pelvis.y, want.y, k) };
      } else if (a.touch === "head") {
        // Arch back, then whip through from the stomach. The trunk leads, the neck
        // locks, and the forehead meets the ball on the way through.
        const force = a.power ? 1 : 0.62;
        const whip = keys(a.t, [
          [-0.42, 0], [-0.15, -0.74 * force], [0, BODY], [0.11, 0.82 * force], [0.42, 0],
        ]);
        const neckWhip = keys(a.t, [
          [-0.42, 0], [-0.13, -0.5 * force], [0, NOD], [0.07, 0.75 * force], [0.4, 0],
        ]);
        const hold = smooth(a.t < 0 ? 1 + a.t / lead(a, 0.42) : 1 - a.t / 0.4);
        const near = smooth(1 - Math.abs(a.t) / 0.11);
        const l = mix(spine, whip * dir, hold);
        const headAt = {
          x: a.at.x - Math.sin(BROW) * dir * (HEAD + BALL),
          y: a.at.y + Math.cos(BROW) * (HEAD + BALL),
        };
        const neck = {
          x: headAt.x - Math.sin(NOD) * dir * (NECK + HEAD),
          y: headAt.y + Math.cos(NOD) * (NECK + HEAD),
        };
        const want = {
          x: neck.x - Math.sin(BODY) * dir * SPINE,
          y: neck.y + Math.cos(BODY) * SPINE,
        };
        // Hips go forward in the arch and back in the whip
        const thrust = keys(a.t, [
          [-0.42, 0], [-0.15, 4.2 * force], [0, 0], [0.1, -3 * force], [0.4, 0],
        ]);
        pelvis = {
          x: mix(pelvis.x + thrust * dir * hold, want.x, near),
          y: mix(pelvis.y, want.y, smooth(a.t < 0 ? 1 + a.t / lead(a, 0.2) : 1 - a.t / 0.26)),
        };
        spine = l;
        const tilt = mix(spine * 0.4, neckWhip * dir, hold);
        headUp = { x: Math.sin(tilt), y: -Math.cos(tilt) };
        headHold = Math.max(headHold, hold);
      }
    }

    // ----- Take over smoothly -----
    let flags = (climbing ? 1 : 0) | (p.lift > 0.5 ? 2 : 0) | (p.lie > 0 ? 4 : 0);
    for (let i = 0; i < 2; i++) {
      if (p.reach[i]) flags |= 8 << i;
      if (p.grips[i]) flags |= 32 << i;
      if (p.plants[i]) flags |= 128 << i;
    }
    const first = p.actions.length > 0 ? about(p.actions[0]).id : 0;
    const second = p.actions.length > 1 ? about(p.actions[1]).id : 0;
    const changed =
      blend.was !== null &&
      (flags !== blend.flags || first !== blend.first || second !== blend.second);
    blend.flags = flags;
    blend.first = first;
    blend.second = second;
    const ease = Math.exp(-dt * 16);
    const due = act.reduce((m, a) => (a.t < 0 ? Math.max(m, grip(a)) : m), 0);
    const hold = 1 - Math.pow(due, 4);
    /** @param {Point} off @param {Point} now @param {Point | undefined} then
     * @param {number} keep */
    const carryOver = (off, now, then, keep) => {
      if (changed && then) {
        off.x = clamp(then.x + dx - now.x, -30, 30);
        off.y = clamp(then.y - now.y, -30, 30);
      } else {
        off.x *= ease;
        off.y *= ease;
      }
      now.x += off.x * keep;
      now.y += off.y * keep;
    };
    carryOver(blend.pelvis, pelvis, blend.was?.pelvis, hold);
    if (changed && blend.was) blend.spine = clamp(blend.was.spine - spine, -0.8, 0.8);
    else blend.spine *= ease;
    spine += blend.spine * hold;

    // ----- Legs -----
    const sep = 1 + open * 2.2;
    /** @param {number} i */
    const hipAt = (i) => ({
      x: pelvis.x + (i ? -1 : 1) * (open * sep + f * (0.4 - twist.x * 0.9)),
      y: pelvis.y,
    });
    const ankleGoal = [0, 1].map((i) => ({
      x: feet[i].x,
      y: p.ground - ANKLE - feet[i].h,
      pitch: feet[i].pitch,
    }));
    for (const i of [0, 1]) {
      const plant = p.plants[i];
      const foot = feet[i];
      const goal = ankleGoal[i];
      if (plant) {
        goal.x = plant.x;
        goal.y = plant.y - ANKLE;
        goal.pitch = 0;
        foot.x = plant.x;
        foot.h = p.ground - plant.y;
        continue;
      }
      if (p.lift > 0.5) {
        // In the air: legs hang, trailing a little
        goal.x = p.x + (i ? -3.5 : 3) * f + open * (i ? -3.5 : 3.5);
        goal.y = p.ground - p.lift - ANKLE + (i ? 0 : -1.5);
        goal.pitch = -0.5;
        foot.x = goal.x;
        foot.h = 0;
      }

      const reach = p.reach[i];
      if (reach) {
        goal.x = reach.x;
        goal.y = reach.y;
        goal.pitch = reach.pitch;
        foot.x = goal.x;
        foot.h = Math.max(0, p.ground - ANKLE - goal.y);
        foot.stepping = -1;
        continue;
      }
      if (down > 0) {
        // Legs out in front, knees up; a clutched shin comes off the ground
        const hurt = p.pose === "clutch" && i === 0 ? 8 + Math.sin(time * 5) * 1.5 : 0;
        // Getting up or down, the feet are under the body
        const under = p.x + f * (i ? -4 : 4);
        const out = smooth((p.lie - 0.25) / 0.75);
        const flat = p.pose === "flat" || p.pose === "wave";
        const reach = flat ? (i ? 20.5 : 22) : i ? 12 : 16 - hurt * 0.4;
        goal.x = mix(under, pelvis.x + dir * reach, out);
        goal.y = mix(goal.y, p.ground - p.lift - ANKLE - hurt, down);
        goal.pitch = mix(goal.pitch, hurt ? 0.5 : 0.1, down);
        foot.x = goal.x;
        foot.h = p.ground - ANKLE - goal.y;
        foot.stepping = -1;
        continue;
      }
      const mine = p.actions.filter(
        (a) => a.leg === i && (a.touch === "foot" || a.touch === "knee" || a.touch === "heel"),
      );
      const a = mine.find((m) => m.t < 0) ?? mine[0];
      if (!a) {
        foot.kickFrom = null;
        continue;
      }
      const target =
        a.touch === "knee"
          ? thigh(hipAt(i), a.at, dir)
          : instep(a.at, dir, p.ground, a.touch === "heel");
      if (a.touch === "foot") {
        // Lean the hips in if the ball is at full stretch
        const hip = hipAt(i);
        const far = Math.hypot(target.x - hip.x, target.y - hip.y);
        // A striking leg is long: rise onto the standing toes rather than bend it
        const short = THIGH + SHIN - 0.5 - far;
        if (short > 0 && p.ground - a.at.y < 16) {
          pelvis.y -= Math.min(3, short * 1.5) * grip(a);
        }
        const over = far - (THIGH + SHIN - 0.3);
        if (over > 0) {
          const k = grip(a);
          pelvis.x += ((target.x - hip.x) / far) * over * k;
          pelvis.y += ((target.y - hip.y) / far) * over * k;
        }
      }
      const strike = a.touch === "heel"
        ? { x: -dir * 20, y: -120 }
        : a.power
        ? { x: dir * 230, y: -150 }
        : a.soft
          ? { x: -dir * 12, y: 46 } // drawing away as the ball arrives
          : { x: dir * (a.touch === "foot" ? 10 : 4), y: a.touch === "foot" ? -62 : -55 };
      if (a.t < 0) {
        const span = lead(a, a.power ? 0.36 : 0.27);
        const k = clamp(1 + a.t / span, 0, 1);
        if (!foot.kickFrom) foot.kickFrom = { x: goal.x, y: goal.y };
        const from = foot.kickFrom;
        if (a.power) {
          // Draw the leg back, then swing it through
          const back = { x: p.x - dir * 10, y: p.ground - ANKLE - 9 };
          const cut = 0.52;
          if (k < cut) {
            const q = smooth(k / cut);
            goal.x = mix(from.x, back.x, q);
            goal.y = mix(from.y, back.y, q);
            goal.pitch = mix(0, -0.9, q);
          } else {
            const q = (k - cut) / (1 - cut);
            const d = span * (1 - cut);
            goal.x = hermite(back.x, 0, target.x, strike.x, d, q);
            goal.y = hermite(back.y, 40, target.y, strike.y, d, q);
            goal.y = Math.min(goal.y, p.ground - ANKLE);
            goal.pitch = mix(-0.9, target.pitch, smooth(q));
          }
        } else {
          // Heel first: the knee leads, then the foot swings through under the ball
          goal.x = hermite(from.x, -dir * 14, target.x, strike.x, span, k);
          goal.y = Math.min(
            hermite(from.y, 0, target.y, strike.y, span, Math.pow(k, 1.12)),
            p.ground - ANKLE,
          );
          const peel = Math.sin(Math.PI * clamp(k * 1.5, 0, 1)) * -0.5;
          goal.pitch = mix(0, target.pitch, smooth((k - 0.35) / 0.65)) + peel;
        }
      } else {
        // Follow through, then put the foot back down
        const span = a.power ? 0.42 : 0.25;
        const k = clamp(a.t / span, 0, 1);
        const down = p.x + f * (i ? -4 : 4) + foot.bias;
        const through = a.out
          ? {
              x: clamp(a.out.x * 0.4, -200, 200),
              y: clamp(a.out.y * 0.4, -190, -50),
            }
          : strike;
        const end = p.ground - ANKLE;
        goal.x = hermite(target.x, a.power ? through.x : strike.x, down, 0, span, k);
        goal.y = Math.min(
          hermite(target.y, a.power ? through.y : strike.y, end, 0, span, k),
          end,
        );
        goal.pitch = mix(target.pitch, 0, smooth(k)) + Math.sin(Math.PI * k) * 0.12;
        foot.kickFrom = null;
        foot.x = goal.x;
        foot.h = end - goal.y;
        foot.stepping = -1;
      }
    }

    if (ready.x > 0.05 && gait < 0.5 && !p.plants.some(Boolean) && p.lift < 1) {
      for (const i of [0, 1]) {
        if (feet[i].stepping >= 0 || ankleGoal[i].y < p.ground - ANKLE - 1) continue;
        ankleGoal[i].y -= 1.1 * ready.x;
        ankleGoal[i].pitch -= 0.2 * ready.x;
      }
    }
    if (main && kicking && !p.plants.some(Boolean) && p.lift < 1) {
      ankleGoal[1 - main.leg].pitch -= 0.16 * g;
      ankleGoal[1 - main.leg].y -= 0.5 * g;
    }
    for (const i of [0, 1]) {
      const kicking = p.actions.some((a) => a.leg === i && a.t < 0);
      const goal = ankleGoal[i];
      carryOver(blend.ankles[i], goal, blend.was?.ankles[i], kicking ? hold : 1);
      if (changed && blend.was) blend.pitch[i] = blend.was.pitch[i] - goal.pitch;
      else blend.pitch[i] *= ease;
      goal.pitch += blend.pitch[i];
      if (!p.plants[i]) goal.y = Math.min(goal.y, p.ground - ANKLE);
    }

    // Never pull a leg past its length: come up on the toes, then off the ground
    for (const i of [0, 1]) {
      const hip = hipAt(i);
      const goal = ankleGoal[i];
      const far = Math.hypot(goal.x - hip.x, goal.y - hip.y);
      const most = THIGH + SHIN - 0.05;
      if (far > most) {
        goal.x = hip.x + ((goal.x - hip.x) / far) * most;
        const y = hip.y + ((goal.y - hip.y) / far) * most;
        goal.pitch -= clamp((goal.y - y) * 0.12, 0, 0.9) * (p.plants[i] ? 0 : 1);
        goal.y = y;
      }
      joints.hips[i] = hip;
      const knee = solve(
        hip, goal, THIGH, SHIN,
        climbing ? (i ? -0.75 : 0.75) : clamp(f + open * (i ? -0.25 : 0.25), -1, 1),
      );
      joints.knees[i] = knee.mid;
      joints.ankles[i] = knee.end;
      joints.pitch[i] = goal.pitch;
    }

    // ----- Head -----
    const neck = {
      x: pelvis.x + Math.sin(spine) * SPINE,
      y: pelvis.y - Math.cos(spine) * SPINE,
    };
    const lx = p.look.x - neck.x;
    const ly = p.look.y - (neck.y - 6);
    const look = Math.atan2(ly, Math.max(6, Math.abs(lx)));
    const hang = p.pose === "facepalm" ? 0.7 : clamp(look, -0.75, 0.6);
    nod.to(hang, 14, dt);
    const headTilt = mix(spine * 0.35 + nod.x * 0.55 * f, Math.atan2(headUp.x, -headUp.y), headHold);
    joints.pelvis = pelvis;
    joints.neck = neck;
    const head = {
      x: neck.x + Math.sin(headTilt) * (NECK + HEAD),
      y: neck.y - Math.cos(headTilt) * (NECK + HEAD),
    };
    // The neck takes up some of the body's bobbing, and the head trails a little
    if (Math.abs(head.x - p.x - gaze.x.x) > 12 || Math.abs(head.y - gaze.y.x) > 12) {
      gaze.x.x = head.x - p.x;
      gaze.y.x = head.y;
      gaze.x.v = gaze.y.v = 0;
    }
    gaze.x.to(head.x - p.x, 24, dt);
    gaze.y.to(head.y, 24, dt);
    const soft = (1 - headHold) * 0.55;
    head.x += clamp((gaze.x.x + p.x - head.x) * soft, -1.2, 1.2);
    head.y += clamp((gaze.y.x - head.y) * soft, -0.9, 0.9);
    joints.head = head;

    // ----- Arms -----
    const sv = { x: (neck.x - carriage.x) / dt, y: (neck.y - carriage.y) / dt };
    const pull = { x: 0, y: 0 };
    if (Math.hypot(neck.x - carriage.x, neck.y - carriage.y) < 6) {
      pull.x = clamp((sv.x - carriage.vx) / dt, -2600, 2600);
      pull.y = clamp((sv.y - carriage.vy) / dt, -2600, 2600);
      carriage = { x: neck.x, y: neck.y, vx: sv.x, vy: sv.y };
    } else {
      carriage = { x: neck.x, y: neck.y, vx: 0, vy: 0 };
    }
    const swing = Math.sin(phase * Math.PI * 2 + 0.4) * going * dir * gait;
    for (const i of [0, 1]) {
      const side = i ? -1 : 1;
      const shoulder = {
        x: neck.x - Math.sin(spine) * 2.6 + side * (open * 4.4 + f * (0.4 + twist.x * 1.3)),
        y: neck.y + Math.cos(spine) * 2.6,
      };
      joints.shoulders[i] = shoulder;
      // Arms go opposite to legs
      const s = -side * swing;
      let want = {
        f: 0.8 + s * mix(6, 9.5, run) + run * gait * 2.5,
        s: 1.2,
        d: 17.6 - run * gait * 8 - Math.abs(s) * mix(1.2, 2 + s * 2, run),
      };
      let rate = gait > 0 ? 26 : 13;
      const t = p.poseFor;
      if (acting) {
        // Balance: the arm opposite the kicking leg comes forward
        // Loose and out to the sides, the arm opposite the kicking leg coming forward
        const k = 0.45 + load * 0.55;
        const opposite = main && main.leg !== i;
        let angle = opposite ? 0.1 + 0.26 * load : -0.2 - 0.42 * load;
        let long = 15.4 - (opposite ? 2.4 : 0.8) * load;
        if (main && main.power) {
          angle = opposite ? 1.25 * k : -0.95 * k;
          long = 16.8;
        }
        if (main && main.touch === "head") {
          // Arms out ahead in the arch, then hauled back to drive the trunk through
          const force = main.power ? 1 : 0.7;
          angle = keys(main.t, [[-0.42, 0.1], [-0.15, 1.25 * force], [0.05, -0.9 * force], [0.4, 0]]) + i * 0.15;
          long = keys(main.t, [[-0.42, 15], [-0.15, 14], [0.02, 11.5], [0.4, 15]]);
        }
        if (main && main.touch === "chest") angle = (i ? -0.95 : -0.55) * k;
        angle += Math.sin(time * 2.1 + i * 1.9) * 0.07;
        want = { f: Math.sin(angle) * long, s: 3 + 3 * k, d: Math.cos(angle) * long };
        rate = main && main.touch === "head" ? 26 : 13;
      }
      switch (p.pose) {
        case "ready":
          if (gait < 0.5) want = { f: 10 - i * 3, s: 4, d: 11.5 };
          break;
        case "crouch":
          want = { f: 7, s: 2, d: 13 };
          break;
        case "reach":
          want = { f: i ? 2 : 4, s: 2, d: -17 };
          rate = 20;
          break;
        case "windup":
          want = i ? { f: 9, s: 2, d: -1 } : { f: -9, s: 2, d: -8 };
          rate = 18;
          break;
        case "throw":
          want = i ? { f: -5, s: 2, d: 10 } : { f: 14, s: 1, d: t < 0.1 ? -9 : 6 };
          rate = 34;
          break;
        case "scratch":
          want = i
            ? { f: 1, s: 2, d: 16 }
            : { f: 4, s: -1 + Math.sin(t * 20) * 1.2, d: -10 };
          rate = 18;
          break;
        case "shrug": {
          const k = smooth(Math.min(1, t * 5));
          want = { f: 3, s: 5 + 6 * k, d: 13 - 8 * k };
          rate = 16;
          break;
        }
        case "duck":
          want = { f: 5 - i, s: 1, d: -9 };
          rate = 26;
          break;
        case "dazed":
          want = { f: 3 - i * 3, s: 4, d: p.poseFor < 0.12 ? 13 : -9 };
          rate = 22;
          break;
        case "facepalm":
          want = i ? { f: 1, s: 1, d: 16.5 } : { f: 5.5, s: 0, d: -6.5 };
          rate = 12;
          break;
        case "bicycle":
          want = i ? { f: -8, s: 6, d: 13 } : { f: 9, s: 6, d: 10 };
          rate = 20;
          break;
        case "lounge":
          want = { f: -4, s: 1, d: -5 - i }; // hands behind the head
          rate = 16;
          break;
        case "nudge":
          want = i
            ? { f: -11, s: 2, d: 11 }
            : { f: 14 + Math.sin(t * 24) * 3, s: 1, d: 3 };
          rate = 28;
          break;
        case "hail": // over here
          want = i ? { f: 1, s: 2, d: 16 } : { f: 4 + Math.sin(t * 11) * 6, s: 2, d: -15.5 };
          rate = 20;
          break;
        case "peer": // a hand to the brow
          want = { f: 5.5, s: 2, d: -8.5 };
          rate = 22;
          break;
        case "handball": // one arm held out, and slapped by the other
          want = i
            ? { f: 9, s: 0, d: -1.5 - Math.max(0, Math.sin(t * 15)) * 7 }
            : { f: 15.5, s: 1, d: 1.5 };
          rate = 34;
          break;
        case "header": // off the top of the head, honest
          want = i
            ? { f: 4, s: 7, d: 10 }
            : { f: 1, s: 0, d: -11 - Math.max(0, Math.sin(t * 13)) * 5 };
          rate = 30;
          break;
        case "oops":
          want = { f: 0, s: 2.5, d: -8.5 }; // hands on the head
          rate = 17;
          break;
        case "hoist":
          want = { f: i ? 1 : 3.5, s: 3, d: -15.5 + Math.sin(time * 7) * 1.2 };
          rate = 22;
          break;
        case "call":
          want = i ? { f: 9, s: 2, d: 8 } : { f: 3 + Math.sin(t * 9) * 6, s: 1, d: -16.5 };
          rate = 16;
          break;
        case "hurt":
          want = i ? { f: 9, s: 3, d: 9 } : { f: -5, s: 1, d: 16 };
          rate = 15;
          break;
        case "flat":
          want = { f: 15, s: 1, d: -1 };
          rate = 14;
          break;
        case "wave":
          want = i ? { f: 15, s: 1, d: 1 } : { f: 6 + Math.sin(t * 12) * 5, s: 1, d: -15 };
          rate = 24;
          break;
        case "sit":
          want = { f: -11, s: 2, d: 11 };
          rate = 20;
          break;
        case "hips":
          want = { f: 0, s: 0.5, d: 14 };
          break;
        case "clap":
          want = { f: 10 + (i ? 0.6 : -0.6), s: 0, d: 4 + side * Math.abs(Math.sin(t * 15)) * 4 };
          rate = 40;
          break;
        case "cheer":
          want = { f: 2, s: 7, d: -14 + Math.sin(t * 13) * 2 };
          break;
        case "pump":
          want = i ? { f: 3, s: 2, d: 13 } : { f: 8, s: 1, d: 1 - Math.sin(Math.min(t * 9, 8)) * 6 };
          rate = 26;
          break;
        case "punch":
          if (!i) want = { f: 0, s: 1, d: t < 0.22 ? -6 : -18 };
          rate = t < 0.22 ? 20 : 45;
          break;
      }
      const h = hands[i];
      // Hands are dragged by the shoulders, and swing past before they settle
      const loose = p.grips[i] || climbing || p.pose !== "" ? 0.95 : gait > 0.5 ? 0.9 : 0.55;
      if (loose < 0.6) {
        h.f.v -= pull.x * (f < 0 ? -1 : 1) * 0.55 * dt;
        h.d.v -= pull.y * 0.4 * dt;
      }
      h.f.to(want.f, rate, dt, loose);
      h.s.to(want.s, rate, dt, loose);
      h.d.to(want.d, rate, dt, loose);
      let held = p.grips[i];
      if (p.pose === "clutch" && down > 0.6) {
        const { knees, ankles } = joints;
        held = {
          x: mix(knees[0].x, ankles[0].x, i ? 0.3 : 0.55),
          y: mix(knees[0].y, ankles[0].y, i ? 0.3 : 0.55),
        };
      }
      const at = {
        x: shoulder.x + h.f.x * f + side * h.s.x * open,
        y: Math.min(shoulder.y + h.d.x, p.ground - ARM_WIDTH / 2),
      };
      const bend = p.pose === "hips" || (climbing && !held)
        ? -side
        : climbing
          ? -side * 0.7
          : clamp(-f - side * open * 0.8, -1, 1);
      const hand = held ? { ...held } : at;
      carryOver(blend.hands[i], hand, blend.was?.hands[i], 1);
      const arm = solve(shoulder, hand, UPPER, FORE, bend);
      joints.elbows[i] = arm.mid;
      joints.hands[i] = arm.end;
      if (held) {
        // So letting go starts from here
        h.f.x = clamp((arm.end.x - shoulder.x) * (f < 0 ? -1 : 1), -17, 17);
        h.d.x = arm.end.y - shoulder.y;
        h.f.v = h.d.v = 0;
      }
    }
    joints.turn = f;
    was.spine = spine;
    was.pelvis.x = pelvis.x;
    was.pelvis.y = pelvis.y;
    for (let i = 0; i < 2; i++) {
      was.ankles[i].x = joints.ankles[i].x;
      was.ankles[i].y = joints.ankles[i].y;
      was.hands[i].x = joints.hands[i].x;
      was.hands[i].y = joints.hands[i].y;
      was.pitch[i] = joints.pitch[i];
    }
    blend.was = was;
  }

  // ---------- In-between frames ----------

  // Written over each time, rather than made afresh, since this runs every frame
  /** @param {Point} to @param {Point} a @param {Point} b @param {number} k */
  function mixPoint(to, a, b, k) {
    to.x = mix(a.x, b.x, k);
    to.y = mix(a.y, b.y, k);
  }

  /** Sets `to` to part way between two poses.
   * @param {Skeleton} to @param {Skeleton} a @param {Skeleton} b @param {number} k */
  function mixPose(to, a, b, k) {
    mixPoint(to.pelvis, a.pelvis, b.pelvis, k);
    mixPoint(to.neck, a.neck, b.neck, k);
    mixPoint(to.head, a.head, b.head, k);
    for (let i = 0; i < 2; i++) {
      mixPoint(to.hips[i], a.hips[i], b.hips[i], k);
      mixPoint(to.knees[i], a.knees[i], b.knees[i], k);
      mixPoint(to.ankles[i], a.ankles[i], b.ankles[i], k);
      mixPoint(to.shoulders[i], a.shoulders[i], b.shoulders[i], k);
      mixPoint(to.elbows[i], a.elbows[i], b.elbows[i], k);
      mixPoint(to.hands[i], a.hands[i], b.hands[i], k);
      to.pitch[i] = mix(a.pitch[i], b.pitch[i], k);
    }
    to.turn = mix(a.turn, b.turn, k);
  }

  const before = newPose(startFacing);
  const view = newPose(startFacing);

  /** Sets what's drawn to part way from the last step to this one. @param {number} k */
  function inBetween(k) {
    const { pelvis } = joints;
    const jumped = Math.hypot(pelvis.x - before.pelvis.x, pelvis.y - before.pelvis.y) > 25;
    mixPose(view, jumped ? joints : before, joints, k);
  }

  // ---------- Drawing ----------

  /** @param {CanvasRenderingContext2D} c @param {number} w
   * @param {Point} a @param {Point} b @param {Point} [end] */
  function limb(c, w, a, b, end) {
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(a.x, a.y);
    c.lineTo(b.x, b.y);
    if (end) c.lineTo(end.x, end.y);
    c.stroke();
  }

  /** @param {CanvasRenderingContext2D} c @param {number} i @param {boolean} bare */
  function drawLeg(c, i, bare) {
    const { hips, knees, ankles, pitch, turn: f } = view;
    limb(c, LEG_WIDTH, hips[i], knees[i], ankles[i]);
    if (bare) return;
    const dir = Math.abs(f) < 0.3 ? (i ? -1 : 1) * 0.4 : f;
    const toe = {
      x: ankles[i].x + Math.cos(pitch[i]) * FOOT * dir,
      y: ankles[i].y - Math.sin(pitch[i]) * FOOT,
    };
    limb(c, FOOT_HALF * 2, ankles[i], toe);
  }

  return {
    joints,
    update,
    reset,
    inBetween,
    /** Remembers this step, to draw in between it and the next. */
    remember() {
      mixPose(before, joints, joints, 0);
    },
    /** The pose as drawn. */
    drawn: () => view,

    /** A pictogram with depth: round head, thick rounded limbs, the far arm and leg
     * in shade, and a gap where the near arm crosses the body.
     * @param {CanvasRenderingContext2D} c
     * @param {{ink: string, far: string, bg: string}} colors
     * @param {boolean} bare whether one boot is off */
    draw(c, colors, bare) {
      const { pelvis, neck, head, shoulders, elbows, hands: h, turn: f } = view;
      c.lineCap = "round";
      c.lineJoin = "round";
      c.strokeStyle = colors.far;
      limb(c, ARM_WIDTH, shoulders[1], elbows[1], h[1]);
      drawLeg(c, 1, false);
      c.strokeStyle = c.fillStyle = colors.ink;
      drawLeg(c, 0, bare);
      // The torso's rounded top stops at the neck
      const w = TORSO * 2 * (1 + 0.2 * Math.sqrt(1 - f * f));
      const len = Math.hypot(neck.x - pelvis.x, neck.y - pelvis.y) || 1;
      const k = w / 2 / len;
      limb(
        c,
        w,
        { x: pelvis.x + (neck.x - pelvis.x) * 0.12, y: pelvis.y + (neck.y - pelvis.y) * 0.12 },
        { x: neck.x - (neck.x - pelvis.x) * k, y: neck.y - (neck.y - pelvis.y) * k },
      );
      c.beginPath();
      c.arc(head.x, head.y, HEAD, 0, Math.PI * 2);
      c.fill();
      this.drawGrip(c, colors.ink, colors.bg);
    },

    /** The near arm, with a gap around it to set it off from what's behind.
     * @param {CanvasRenderingContext2D} c @param {string} color @param {string} gap */
    drawGrip(c, color, gap) {
      const { shoulders, elbows, hands: h } = view;
      c.lineCap = "round";
      c.lineJoin = "round";
      c.strokeStyle = gap;
      limb(c, ARM_WIDTH + 1.6, shoulders[0], elbows[0], h[0]);
      c.strokeStyle = color;
      limb(c, ARM_WIDTH, shoulders[0], elbows[0], h[0]);
    },
  };
}
