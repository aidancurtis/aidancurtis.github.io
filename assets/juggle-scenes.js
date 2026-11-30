// @ts-check
/* What happens when a visitor points at one of the links in Misc: a trophy lift, and
   being rated. (The other, seeing the future, is in juggle.js, since it's made of real
   play.) Used by juggle-ladder.js, which lends its stage directions. */

/** @typedef {import("./juggle-rig.js").Point} Point */
/** @typedef {import("./juggle-ladder.js").Actor} Actor */
/** @typedef {import("./juggle-ladder.js").Script} Script */

const STEP = 1 / 120;

/**
 * @template {Actor} P
 * @param {{wait: (s: number) => Script, over: (s: number, run: (k: number) => void) => Script,
 *   walk: (p: P, x: number, pace?: number) => Script, together: (...s: Script[]) => Script,
 *   pose: (p: P, pose: Actor["pose"]) => void, face: (p: P, x: number) => void,
 *   onPitch: (x: number) => number, letGo: (p: P) => void, ease: (k: number) => number,
 *   run: number, gravity: number, ground: () => number, width: () => number,
 *   ink: () => string, unpark: (p: P) => void, playing: () => P | null,
 *   inRally: () => boolean, shun: (p: P | null) => void, overhead: (p: P) => void,
 *   kicked: () => boolean, done: () => void}} stage
 */
export function createScenes(stage) {
  const { wait, over, walk, together, pose, face, onPitch, letGo, ease } = stage;

  /** The cup, and whoever has hold of it. @type {{by: P[]} | null} */
  let cup = null;
  /** Each player's rating, what's showing of it, and how strongly.
   * @type {{who: P, score: number, shown: number, pop: number}[]} */
  let ratings = [];
  let rating = false; // whether they're still being rated
  let strength = 0;

  const outside = (/** @type {number} */ edge, by = 30) =>
    edge < 0 ? -by : stage.width() + by;

  /** Back on, after taking something off. @param {P} p @param {number} edge @returns {Script} */
  function* comeBack(p, edge) {
    p.x = p.goal = outside(edge, 20);
    p.rig.reset(p.x, -edge);
    yield* walk(p, onPitch(edge < 0 ? 24 : stage.width() - 24), stage.run * 0.8);
    p.busy = false;
  }

  /** Takes the cup away. @param {P} p @param {P} other @returns {Script} */
  function* takeBack(p, other) {
    // They might have been in mid-air
    while (p.lift > 0) {
      p.lift = Math.max(0, p.lift - 150 * STEP);
      yield;
    }
    if (cup) cup.by = [p];
    const edge = p.x < other.x ? -1 : 1;
    pose(p, "hoist");
    yield* walk(p, outside(edge), stage.run * 0.6);
    cup = null;
    pose(p, "");
    letGo(p);
    yield* comeBack(p, edge);
  }

  // ---------- The trophy ----------

  /** One fetches the cup, and they lift it together.
   * @param {P} p has the ball @param {P} other @returns {Script} */
  function* trophy(p, other) {
    const APART = 14; // from the cup to each of them
    const edge = other.x < stage.width() / 2 ? -1 : 1;
    p.goal = p.x;
    p.pace = 0;
    pose(p, "");
    yield* walk(other, outside(edge), stage.run * 0.95);
    cup = { by: [other] };
    pose(other, "hoist");
    other.rig.reset(other.x, -edge);
    // The ball's at p's feet, so they meet on the other side of them if need be
    const side = other.x < p.x ? -1 : 1;
    const middle = Math.max(46, Math.min(stage.width() - 46, p.x + side * 30));
    yield* together(
      walk(other, middle + side * APART, stage.run * 0.75),
      (function* () {
        yield* wait(0.5);
        pose(p, "cheer");
        yield* wait(0.6);
        pose(p, "");
        yield* walk(p, middle - side * APART, stage.run * 0.4);
      })(),
    );
    face(other, p.x);
    face(p, other.x);

    let height = 54; // of the foot of the cup
    const pair = [p, other];
    const hold = () => {
      if (!cup) return;
      cup.by = pair;
      const y = stage.ground() - height - other.lift;
      p.grips = [{ x: middle - side * 5, y }, { x: middle - side * 3, y }];
      other.grips = [{ x: middle + side * 5, y }, { x: middle + side * 3, y }];
    };
    // Brought down between them, and both take hold
    const startY = other.rig.joints.hands[0].y;
    pose(other, "");
    yield* over(0.45, (k) => {
      const y = startY + (stage.ground() - 33 - startY) * ease(k);
      other.grips = [{ x: middle + side * 5, y }, { x: middle + side * 3, y }];
      if (k > 0.5) p.grips = [{ x: middle - side * 5, y }, { x: middle - side * 3, y }];
    });
    height = 33;
    yield* over(0.2, hold);
    // A dip, a look at each other, and up
    p.watch = { ...other.rig.joints.head };
    other.watch = { ...p.rig.joints.head };
    yield* over(0.4, (k) => {
      p.squat = other.squat = 0.34 * ease(k);
      height = 33 - 7 * ease(k);
      hold();
    });
    yield* over(0.15, hold);
    p.watch = other.watch = { x: middle, y: -60 };
    yield* over(0.28, (k) => {
      p.squat = other.squat = 0.34 * (1 - ease(k));
      height = 26 + 29 * ease(k);
      hold();
    });
    // Jumping, with it held between them
    for (let n = 0; n < 3; n++) {
      yield* over(0.13, (k) => {
        p.squat = other.squat = 0.24 * ease(k);
        height = 55 - 5 * ease(k);
        hold();
      });
      const speed = 165;
      const time = (2 * speed) / stage.gravity;
      yield* over(time, (k) => {
        const t = k * time;
        p.squat = other.squat = 0.24 * Math.max(0, 1 - k * 5);
        height = 50 + 5 * Math.min(1, k * 5);
        p.lift = other.lift = Math.max(0, speed * t - (stage.gravity * t * t) / 2);
        hold();
      });
      p.lift = other.lift = 0;
    }
    yield* over(0.25, hold);
    // Down again, and off with it side by side
    yield* over(0.4, (k) => {
      height = 55 - 23 * ease(k);
      hold();
    });
    p.watch = other.watch = null;
    const off = outside(side, 26);
    other.goal = off + side * APART;
    p.goal = off - side * APART;
    other.pace = p.pace = stage.run * 0.72;
    while (Math.abs(p.x - p.goal) > 0.6) {
      const y = stage.ground() - 32;
      const x = (p.x + other.x) / 2;
      p.grips = [{ x: x - side * 5, y }, { x: x - side * 3, y }];
      other.grips = [{ x: x + side * 5, y }, { x: x + side * 3, y }];
      yield;
    }
    cup = null;
    letGo(p);
    letGo(other);
    for (const q of pair) {
      q.x = q.goal = outside(side, q === p ? 18 : 44);
      q.rig.reset(q.x, -side);
    }
    yield* together(
      walk(p, onPitch(side < 0 ? 60 : stage.width() - 60), stage.run * 0.85),
      walk(other, onPitch(side < 0 ? 24 : stage.width() - 24), stage.run * 0.85),
    );
    p.busy = other.busy = false;
    stage.unpark(p);
    stage.done();
  }

  // ---------- Rated ----------

  /** One takes a bad touch, and everyone can see what that's worth.
   * @param {P} p takes it @param {P} other the judge @returns {Script} */
  function* rated(p, other) {
    const mine = ratings.find((r) => r.who === p);
    const theirs = ratings.find((r) => r.who === other);
    if (!mine || !theirs) return;
    p.goal = p.x;
    p.pace = 0;
    pose(p, "oops");
    // Down they go, one by one
    yield* wait(0.35);
    while (mine.score > 1) {
      mine.score--;
      mine.pop = 1;
      yield* wait(0.26);
    }
    p.watch = { x: p.x, y: stage.ground() - 90 };
    yield* wait(0.45);
    p.watch = null;
    pose(p, "");
    // The other gets the ball, and wants nothing to do with them
    for (let t = 0; t < 6 && !(stage.inRally() && stage.playing() === other); t += STEP) yield;
    stage.shun(other);
    const side = p.x < other.x ? -1 : 1;
    const near = () => onPitch(other.x + side * 46);
    yield* wait(0.5);
    yield* walk(p, near(), 120);
    face(p, other.x);
    pose(p, "hail");
    yield* wait(1.1);
    pose(p, "shrug");
    yield* wait(0.6);
    pose(p, "facepalm");
    yield* wait(0.8);
    pose(p, "");
    // Room for something desperate
    yield* walk(p, onPitch(other.x + side * 96), 150);
    face(p, other.x);
    yield* wait(0.15);
    stage.overhead(p);
    let kicked = false;
    for (let t = 0; t < 6 && !kicked; t += STEP) {
      kicked = stage.kicked();
      yield;
    }
    stage.shun(null);
    if (!kicked) return;
    // Forgiven
    while (mine.score < 5) {
      mine.score++;
      mine.pop = 1;
      yield* wait(0.17);
    }
    theirs.pop = 1;
    yield* wait(1.3);
  }

  return {
    trophy,

    /** @param {P} p @param {P} other @returns {Script} */
    *rated(p, other) {
      yield* rated(p, other);
      rating = false;
      stage.shun(null);
      stage.done();
    },

    /** Puts the scores up. @param {P[]} players */
    rate(players) {
      ratings = players.map((who) => ({ who, score: 5, shown: 5, pop: 1 }));
      rating = true;
    },

    unrate() {
      rating = false;
    },

    reset() {
      cup = null;
      ratings = [];
      rating = false;
      strength = 0;
      stage.shun(null);
    },

    /** The visitor has taken the ball. If the cup's out, it still has to go back.
     * @param {P} p @param {P} other @returns {Script | null} */
    cutShort(p, other) {
      rating = false;
      stage.shun(null);
      for (const q of [p, other]) letGo(q);
      if (!cup) return null;
      cup.by = [other];
      return takeBack(other, p);
    },

    step() {
      strength = Math.max(0, Math.min(1, strength + (rating ? STEP * 3 : -STEP * 2)));
      if (strength === 0 && !rating) ratings = [];
      for (const r of ratings) {
        r.shown += (r.score - r.shown) * (1 - Math.exp(-STEP * 22));
        r.pop = Math.max(0, r.pop - STEP * 3.2);
      }
    },

    /** Whatever's being held. @param {CanvasRenderingContext2D} c */
    drawProps(c) {
      if (!cup) return;
      const hands = cup.by.flatMap((q) => q.rig.drawn().hands);
      const x = hands.reduce((n, h) => n + h.x, 0) / hands.length;
      const y = hands.reduce((n, h) => n + h.y, 0) / hands.length;
      c.save();
      c.fillStyle = c.strokeStyle = stage.ink();
      c.translate(x, y + 1);
      c.fillRect(-4, -2, 8, 2.4); // base
      c.fillRect(-1, -5, 2, 4); // stem
      c.beginPath(); // bowl
      c.moveTo(-5.2, -14);
      c.lineTo(5.2, -14);
      c.quadraticCurveTo(5, -5.2, 0, -4.6);
      c.quadraticCurveTo(-5, -5.2, -5.2, -14);
      c.fill();
      c.lineWidth = 1.4; // handles
      for (const s of [-1, 1]) {
        c.beginPath();
        c.arc(s * 5.4, -10.6, 2.6, 0, Math.PI * 2);
        c.stroke();
      }
      c.restore();
    },

    /** Five stars over each head, some of them earned.
     * @param {CanvasRenderingContext2D} c */
    drawRatings(c) {
      if (strength === 0) return;
      c.save();
      c.fillStyle = c.strokeStyle = stage.ink();
      c.lineWidth = 0.8;
      c.lineJoin = "round";
      for (const { who, shown, pop } of ratings) {
        const { head } = who.rig.drawn();
        const size = 1 + 0.35 * pop * pop;
        for (let n = 0; n < 5; n++) {
          const x = head.x + (n - 2) * 7.2 * size;
          const y = head.y - 14 - 5 * pop * (1 - pop) - (1 - strength) * 4;
          const full = Math.max(0, Math.min(1, shown - n));
          c.beginPath();
          for (let k = 0; k < 10; k++) {
            const a = -Math.PI / 2 + (k * Math.PI) / 5;
            const r = (k % 2 ? 1.35 : 3.1) * size;
            c.lineTo(x + Math.cos(a) * r, y + Math.sin(a) * r);
          }
          c.closePath();
          c.globalAlpha = strength * 0.55;
          c.stroke();
          c.globalAlpha = strength * full;
          c.fill();
        }
      }
      c.restore();
    },
  };
}
