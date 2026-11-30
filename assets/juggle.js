// @ts-check
import { createCrew } from "./juggle-ladder.js";
import { BALL, CONTACT, createRig, touchAt } from "./juggle-rig.js";

/* Two players juggling and volleying a soccer ball in the .pitch element.
   Block the ball with the cursor, swipe through it, or click it, and they have to
   go and get it.

   The ball is either in a "rally" (a planned arc to the next touch) or "loose"
   (simulated, after the visitor hits it). A loose ball is simulated ahead to find
   who can reach it first, and where. The words in the links row above are solid:
   the ball can bounce off them, or land on one and get stuck. The ball can also be
   picked up and dragged anywhere on the page. */
(() => {
  const PACE = 0.7; // 1 is real time; lower is slower
  const STEP = 1 / 120; // seconds per simulation step
  const GRAVITY = 900; // px per second squared
  const RUN = 290; // top speed, px per second
  const EDGE = 16; // how close players get to the sides
  const BLOCK = 20; // radius around the cursor that blocks the ball
  const HANDS_OFF = 2500; // ms the cursor can't touch the ball after letting go of it
  const FORGOTTEN = 8000; // ms before a cursor left lying there stops blocking
  const MAX_HIT = 640; // fastest the visitor can hit the ball
  const STORAGE_KEY = "juggle";

  /** @typedef {import("./juggle-rig.js").Touch} Touch */
  /** @typedef {"" | "clap"} Mood */
  /** @typedef {{x: number, y: number}} Point */
  const RUN_OFF = 110; // speed at which a ball rolls off the top of a word
  /** The exact extent of a word's ink. `rest` gives the height at which the ball
   * sits on it, for any x.
   * @typedef {{left: number, right: number, top: number, bottom: number,
   *   rest: (x: number) => number, link: HTMLElement | null, x: number, y: number,
   *   turn: number, vx: number, vy: number, spin: number}} Word */
  /** A letter the ball can rest on. @typedef {{x: number, y: number, word: Word}} Perch */
  /** `sticky` is whether landing on a word leaves it stuck there.
   * `away` is true while it's outside the pitch, on its way back after a drag.
   * @typedef {{x: number, y: number, vx: number, vy: number, sticky: boolean,
   *   away: boolean}} Ball */
  /** @typedef {{home: number, x: number, facing: number, leg: number, mood: Mood,
   *   moodFor: number, look: Point, goal: number, pace: number,
   *   lift: number, pose: import("./juggle-rig.js").Pose, poseFor: number,
   *   tilt: number, hop: number, barefoot: boolean, busy: boolean, lie: number, recline: number, squat: number,
   *   watch: Point | null, grips: (Point | null)[],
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
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "pitch-toggle";
  pitch.append(canvas, toggle);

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

  let playing = !reducedMotion.matches;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) playing = saved === "on";
  } catch {
    // Storage blocked: keep the default
  }

  let width = 0;
  let height = 0;
  let ground = 0;
  let colors = { ink: "", far: "", text: "", bg: "" };
  let clock = 0; // seconds of play
  let touchesLeft = 2;
  let ceiling = 0; // highest the ball can go; negative, above the pitch
  let headroom = 0; // how far the canvas extends above the pitch
  /** @type {Word[]} */ let words = [];
  /** @type {Perch[]} */ let perches = [];
  let solid = true; // false when the words leave no gaps
  /** @type {Perch | null} */ let stuck = null;
  /** Where a deliberately high kick is heading. @type {Perch | null} */
  let aimed = null;
  let nextHighKick = 25 * PACE;
  let lastScene = -99;
  /** Where the visitor is holding the ball, in window coordinates.
   * @type {Point | null} */
  let held = null;
  let grabbedClock = 0;
  let nextInjury = 40 * PACE;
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
  /** @type {number[]} */ let hits = []; // times of recent hits by the visitor
  /** @type {Point | null} */ let pointer = null;

  /** @param {number} facing @returns {Player} */
  const newPlayer = (facing) => ({
    home: 0, x: 0, facing, leg: 1, mood: "", moodFor: 0, look: { x: 0, y: 0 },
    goal: 0, pace: 0, lift: 0, pose: "", poseFor: 0, tilt: 0, hop: 0,
    barefoot: false, busy: false, lie: 0, recline: 0, squat: 0, watch: null, grips: [null, null], plants: [null, null],
    rig: createRig(0, facing),
  });
  const players = [newPlayer(1), newPlayer(-1)];

  /** @param {number} min @param {number} max */
  const rand = (min, max) => min + Math.random() * (max - min);
  /** @param {number} v @param {number} min @param {number} max */
  const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
  /** @param {number} who */
  const towardPartner = (who) =>
    players[1 - who].x === players[who].x
      ? players[who].facing
      : Math.sign(players[1 - who].x - players[who].x);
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
    const x = inBounds(stand);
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

  /** Every so often, someone goes down after a pass. @param {number} who */
  function maybeInjured(who) {
    if (clock < nextInjury || stuck || aimed || held || crew.active()) return;
    const p = players[who];
    if (p.busy || p.lift > 0 || plan.who === who) return;
    nextInjury = clock + rand(60, 130) * PACE;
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
    if (players[1 - i].busy || crew.active() || stuck || aimed || held) return;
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
    plan.who === who && plan.touch === "foot" && arc && touchesLeft <= 0 ? 1 : 0;

  function play() {
    const { who, touch, at, saved } = plan;
    const p = players[who];
    const other = players[1 - who];
    ball = { x: at.x, y: at.y, vx: 0, vy: 0, sticky: false, away: false };
    p.leg = -p.leg;
    if (!arc) {
      // Just won a loose ball back
      if (hits.length >= 2) celebrate(who);
      else if (saved) setMood(other, "clap", 1.2);
      hits = [];
      touchesLeft = Math.floor(rand(1, 4));
    }

    if (clock > nextHighKick && clock - lastHit > 4 && !other.busy && kickHigh()) return;

    const partnerReady =
      !other.busy &&
      Math.abs(other.x - other.home) < 90 && Math.abs(other.x - p.x) > width * 0.22;
    if (touchesLeft <= 0 && partnerReady && other.mood === "") {
      // Sometimes the partner will volley it straight back
      touchesLeft = Math.random() < 0.3 ? 0 : Math.floor(rand(1, 5));
      const next = touchesLeft === 0 ? "foot" : firstTouch();
      send(1 - who, other.home + rand(-16, 16), next, rand(45, 95));
      return;
    }
    touchesLeft = Math.max(0, touchesLeft - 1);
    // Off the chest it drops to the feet
    const trapped = touch === "chest";
    const next =
      trapped ? "foot" : touchesLeft === 0 ? (Math.random() < 0.8 ? "foot" : "head") : randomTouch();
    const drift = clamp(p.home - p.x, -26, 26) + rand(-3, 3);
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
        if (b.sticky && b.vy > 0 && overTop < 8) return true;
        continue;
      }
      if (b === ball) nudge(w, b, b.vx * 0.35, b.vy * 0.55);
      if (least === overTop) {
        b.y = w.top - BALL;
        if (b.vy <= 0) continue;
        if (b.sticky && b.vy < 230 && Math.abs(b.vx) < 270) return true;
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
    const settle = 6; // seconds to look ahead; the ball is always reachable by then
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
    // Not expected, but never leave the players without something to do
    let who = Math.abs(players[0].x - b.x) < Math.abs(players[1].x - b.x) ? 0 : 1;
    if (players[who].busy) who = 1 - who;
    plan = {
      who, left: settle, at: { x: b.x, y: b.y }, touch: "foot",
      stand: inBounds(b.x), facing: players[who].facing, delay, saved: false,
    };
  }

  /** The visitor hits the ball. @param {number} vx @param {number} vy */
  function hit(vx, vy) {
    const speed = Math.hypot(vx, vy);
    const scale = speed > MAX_HIT ? MAX_HIT / speed : 1;
    const rescued = stuck !== null;
    arc = null;
    aimed = null;
    snatched = false;
    ball.vx = vx * scale;
    ball.vy = vy * scale;
    ball.sticky = !rescued && !crew.active() && clock - lastScene > 15 * PACE;
    if (rescued) {
      freeBall();
      for (const p of players) setMood(p, "", 0);
      planChase(Math.max(0.6, crew.rescue()));
      return;
    }
    hits = hits.filter((t) => clock - t < 12);
    hits.push(clock);
    for (const p of players) setMood(p, "", 0);
    planChase(Math.max(0.12, crew.settling()));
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
    lastScene = clock;
    nextHighKick = clock + rand(60, 120) * PACE;
  }

  /** Kicks the ball up through a gap so that it lands on a word. Returns false if
   * there's no clean way up from here. */
  function kickHigh() {
    const options = [...perches].sort(() => Math.random() - 0.5);
    for (const perch of options) {
      const to = { x: perch.x, y: perch.word.top - BALL };
      for (const over of [12, 20, 28, 36, 8]) {
        const top = to.y - over;
        if (top < ceiling + BALL) continue;
        const vy = -Math.sqrt(2 * GRAVITY * (ball.y - top));
        const time = -vy / GRAVITY + Math.sqrt((2 * over) / GRAVITY);
        const vx = (to.x - ball.x) / time;
        if (solid && !clearPath(ball.x, ball.y, vx, vy, time)) continue;
        arc = { from: { x: ball.x, y: ball.y }, vx, vy, age: 0 };
        aimed = perch;
        plan = {
          who: -1, left: time, at: to, touch: "foot", stand: 0, facing: 1,
          delay: 0, saved: false,
        };
        return true;
      }
    }
    nextHighKick = clock + 3; // try again from somewhere else
    return false;
  }

  /** @param {number} x @param {number} y @param {number} vx @param {number} vy
   * @param {number} time */
  function clearPath(x, y, vx, vy, time) {
    for (let t = 0; t < time - 0.02; t += 1 / 100) {
      const bx = x + vx * t;
      const by = y + vy * t + (GRAVITY * t * t) / 2;
      for (const w of words) {
        if (
          bx > w.left - BALL && bx < w.right + BALL &&
          by > w.top - BALL && by < w.bottom + BALL
        ) return false;
      }
    }
    return true;
  }

  /** The ball has landed on a word. */
  function getStuck() {
    const wasAimed = aimed !== null; // otherwise the landing has already shaken it
    if (aimed) {
      stuck = aimed;
    } else {
      const word = words.reduce((a, b) => {
        const off = (/** @type {Word} */ w) =>
          Math.max(w.left - ball.x, ball.x - w.right, 0) + Math.abs(w.top - ball.y) / 10;
        return off(b) < off(a) ? b : a;
      });
      const x = clamp(ball.x, word.left + 1, word.right - 1);
      stuck = { x, y: word.rest(x), word };
    }
    aimed = null;
    arc = null;
    if (wasAimed) nudge(stuck.word, ball, 0, ball.vy);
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
    /** Whoever is about to play the ball. */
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
    } else if (held) {
      const box = canvas.getBoundingClientRect();
      ball.x = held.x - box.left;
      ball.y = held.y - box.top - headroom;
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
    block();
    plan.left -= STEP;
    plan.delay -= STEP;

    swingWords();
    crew.step();
    players.forEach((p, i) => movePlayer(p, i));
    if (plan.left > STEP / 2) return;
    snatched = false;
    if (aimed) getStuck();
    else strike();
  }

  let exposed = 0; // seconds a held ball has been within reach

  /** A ball held too close to a player gets kicked out of the visitor's hand. */
  function tackle() {
    const h = ground - ball.y;
    const who = players.findIndex(
      (p) => !p.busy && p.lift === 0 && Math.abs(ball.x - p.x) < 24 && h > 2 && h < 56,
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
    const loose = !arc && !stuck && !held;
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
      if (p.mood === "clap") {
        pace = 0;
        pose = "clap";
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
        lie: p.lie, recline: p.recline, squat: p.squat,
        alert: !p.busy && arc && plan.who === i ? clamp(1.2 - plan.left, 0, 1) : 0,
      },
      STEP,
    );
  }

  /** A jump at a ball held overhead. @param {Player} p */
  function jumpFor(p) {
    if (p.hop || Math.random() > STEP * 1.6) return;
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
    for (const i of order) players[i].rig.draw(ctx, colors, players[i].barefoot);
    if (!climbing) crew.draw(ctx);
    if (!climbing) {
      for (const { rig, grips } of players) {
        if (grips[0]) rig.drawGrip(ctx, colors.ink, colors.bg);
      }
    }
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

  const running = () => playing && (onScreen || held !== null || ball.away);

  // The simulation runs at its own rate, so frames are drawn part way between steps
  let wasBall = { x: 0, y: 0 };
  let wasWords = /** @type {{x: number, y: number, turn: number}[]} */ ([]);

  function remember() {
    wasBall = { x: ball.x, y: ball.y };
    wasWords = words.map((w) => ({ x: w.x, y: w.y, turn: w.turn }));
    for (const p of players) p.rig.remember();
    crew.remember();
  }

  /** @param {number} now */
  function tick(now) {
    frame = 0;
    if (!running()) return;
    owed += clamp((now - lastTime) / 1000, 0, 0.05) * PACE;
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
    /** @type {{words: Word[], perches: Perch[], floor: number}} */
    const found = { words: [], perches: [], floor: -20 };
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
      /** @param {number} i */
      const charBox = (i) => {
        range.setStart(node, start + i);
        range.setEnd(node, start + i + 1);
        return range.getBoundingClientRect();
      };
      const first = charBox(0);
      const word = traceWord(
        text,
        `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`,
        first.left - box.left,
        first.top - box.top,
      );
      if (!word || word.top > 0) continue;
      word.link = link;
      found.words.push(word);
      for (let i = 0; i < text.length; i++) {
        const c = charBox(i);
        const x = (c.left + c.right) / 2 - box.left;
        if (x === inBounds(x)) found.perches.push({ x, y: word.rest(x), word });
      }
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
    perches = found.perches;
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
    aimed = null;
    held = null;
    snatched = false;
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
    draw();
  }

  // ---------- The visitor ----------

  /** @type {{x: number, y: number, t: number}[]} */ let trail = [];
  let lastHit = -9;
  let lastMove = -1e9; // when the cursor last moved, and how fast
  let moveSpeed = 0;


  /** @param {MouseEvent} e @returns {Point} */
  function toPitch(e) {
    const box = canvas.getBoundingClientRect();
    return { x: e.clientX - box.left, y: e.clientY - box.top - headroom };
  }

  /** Distance from the ball to the pointer's path between two events.
   * @param {Point} a @param {Point} b */
  function ballToPath(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const t = clamp(
      ((ball.x - a.x) * dx + (ball.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1,
    );
    return Math.hypot(a.x + dx * t - ball.x, a.y + dy * t - ball.y);
  }

  let letGoAt = -1e9;
  const handsOff = () => performance.now() - letGoAt < HANDS_OFF;

  const blocking = () =>
    pointer !== null && performance.now() - lastMove < FORGOTTEN;

  /** The ball bounces off a cursor held in its way. */
  function block() {
    if (!pointer || held || handsOff() || ball.away || !blocking() || clock - lastHit < 0.15) return;
    // A moving cursor is a swipe, handled as it moves
    if (moveSpeed >= 60 && performance.now() - lastMove < 60) return;
    const dx = ball.x - pointer.x;
    const dy = ball.y - pointer.y;
    const away = Math.hypot(dx, dy) || 1;
    if (away > BLOCK + BALL) return;
    const nx = dx / away;
    const ny = dy / away;
    const into = ball.vx * nx + ball.vy * ny;
    if (into > -20) return; // not heading into the cursor
    lastHit = clock;
    hit(ball.vx - 1.75 * into * nx, ball.vy - 1.75 * into * ny);
  }

  addEventListener(
    "pointermove",
    (e) => {
      if (held) {
        held = { x: e.clientX, y: e.clientY };
        if (Math.hypot(e.clientX - grabbedAt.x, e.clientY - grabbedAt.y) > 5) dragged = true;
      } else if (e.pointerType === "touch") return; // leave swipes for scrolling
      const p = toPitch(e);
      const inside = p.x >= 0 && p.x <= width && p.y >= ceiling && p.y <= height;
      pointer = inside ? p : null;
      const before = trail[trail.length - 1];
      trail.push({ ...p, t: e.timeStamp });
      trail = trail.filter((s) => e.timeStamp - s.t < 70);
      const oldest = trail[0];
      const dt = Math.max(0.008, (e.timeStamp - oldest.t) / 1000);
      const vx = (p.x - oldest.x) / dt;
      const vy = (p.y - oldest.y) / dt;
      const speed = Math.hypot(vx, vy);
      moveSpeed = speed;
      lastMove = performance.now();
      if (inside) {
        const close = Math.hypot(p.x - ball.x, p.y - ball.y) < 38;
        pitch.style.cursor = playing && close ? "grab" : "";
      }
      if (held || handsOff()) return;
      if (!playing || !before || trail.length < 2 || clock - lastHit < 0.15) return;
      if (e.timeStamp - before.t > 70 || ballToPath(before, p) > BLOCK + BALL) return;
      if (speed < 60) return; // nearly still: that's a block instead
      lastHit = clock;
      // Gentle swipes still knock it; a touch of lift keeps it lively
      const force = clamp(speed * 0.5, 160, MAX_HIT) / speed;
      hit(vx * force, vy * force - 130);
    },
    { passive: true },
  );

  document.documentElement.addEventListener("pointerleave", () => {
    pointer = null;
    trail = [];
  });

  // Press on the ball to pick it up; a quick click without moving pops it up
  let grabbedAt = { x: 0, y: 0, time: 0 };
  let dragged = false;

  /** Whether a press is close enough to pick up the ball. Over a link it has to be
   * right on the ball, and a touch there always belongs to the link.
   * @param {Point} client @param {EventTarget | null} target @param {boolean} touch */
  function canGrab(client, target, touch) {
    if (!playing || held || target === toggle) return false;
    const box = canvas.getBoundingClientRect();
    const d = Math.hypot(
      client.x - box.left - ball.x,
      client.y - box.top - headroom - ball.y,
    );
    if (target instanceof Element && target.closest("a")) return !touch && d < BALL + 4;
    const inPitch = target instanceof Node && pitch?.contains(target);
    // A click on a player is meant for them, unless it's right on the ball
    const onPlayer = playerAt({ x: client.x - box.left, y: client.y - box.top - headroom });
    if (onPlayer >= 0 && d > BALL + 8) return false;
    return d < (touch ? 44 : inPitch ? 34 : 14);
  }

  /** @param {PointerEvent} e */
  function grab(e) {
    grabbedAt = { x: e.clientX, y: e.clientY, time: performance.now() };
    dragged = false;
    held = { x: e.clientX, y: e.clientY };
    grabbedClock = clock;
    snatched = false;
    trail = [];
    arc = null;
    aimed = null;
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
    if (!held) return;
    const quick = !dragged && performance.now() - grabbedAt.time < 250;
    held = null;
    document.documentElement.classList.remove("holding-ball");
    lastHit = clock;
    if (stuck && !dragged) {
      // Just pressed on it: it stays where it was
      return;
    }
    let wait = 0.15;
    if (stuck) {
      freeBall();
      wait = Math.max(0.6, crew.rescue());
    }
    if (quick) {
      hit(clamp(rand(-160, 160), -160, 160), -rand(330, 400));
      return;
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
    const inside =
      ball.x > BALL && ball.x < width - BALL &&
      ball.y > ceiling + BALL && ball.y <= ground - BALL;
    if (!inside) comeHome();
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
    if (canGrab({ x: e.clientX, y: e.clientY }, e.target, touch)) grab(e);
  });
  addEventListener("pointerup", (e) => release(e.timeStamp));
  addEventListener("pointercancel", (e) => release(e.timeStamp));
  addEventListener("blur", () => release(Infinity));
  // While holding the ball, don't select text, drag links or scroll
  for (const type of ["selectstart", "dragstart"]) {
    document.addEventListener(type, (e) => {
      if (held) e.preventDefault();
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
      if (!dragged || performance.now() - grabbedAt.time > 60000) return;
      dragged = false;
      if (e.target instanceof Element && e.target.closest("a")) e.preventDefault();
    },
    true,
  );

  pitch.addEventListener("click", (e) => {
    if (!playing || e.target === toggle) return;
    const at = toPitch(e);
    crew.tap(at);
    if (performance.now() - letGoAt < 60 || clock - lastHit < 0.1) return; // that was the ball
    const i = playerAt(at);
    if (i >= 0) injure(i);
  });

  function showState() {
    toggle.textContent = playing ? "pause" : "play";
    toggle.setAttribute("aria-label", `${playing ? "Pause" : "Play"} soccer animation`);
  }

  toggle.addEventListener("click", () => {
    playing = !playing;
    try {
      localStorage.setItem(STORAGE_KEY, playing ? "on" : "off");
    } catch {
      // Storage blocked: the choice just won't be remembered
    }
    showState();
    wake();
  });

  darkMode.addEventListener("change", () => {
    readColors();
    draw();
  });

  // ---------- Start ----------

  readColors();
  showState();
  layout();
  const resizes = new ResizeObserver(layout);
  resizes.observe(pitch);
  const row = document.querySelector(".links");
  if (row) resizes.observe(row);
  document.fonts.ready.then(layout);
  new IntersectionObserver((entries) => {
    onScreen = entries[entries.length - 1].isIntersecting;
    wake();
  }).observe(pitch);
  wake();
})();
