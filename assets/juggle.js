// @ts-check
import { createCrew } from "./juggle-ladder.js";
import { BICYCLE } from "./juggle-moves.js";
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
  let nextInjury = 40 * PACE;
  let nextSkill = 12 * PACE;
  let lastEngaged = 0; // when the visitor last took an interest
  let lastSlack = -Infinity; // real time, ms
  let lastSkill = "";
  /** A kick that isn't an ordinary touch. @type {"" | "bicycle" | "over" | "kickoff"} */
  let special = "";
  /** The ball, waiting on the ground. @type {Point | null} */
  let parked = null;
  /** A link the visitor is interested in, and when. @type {{word: Word, at: number} | null} */
  let wanted = null;
  let lastTap = -99;
  let cheerAt = -99; // when the championship was last asked about
  let lastParty = -99;
  let opening = playing; // waiting to kick off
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
    const facing = towardPartner(who);
    if (which === "over") {
      // Rainbow: up over the head, back over with the heel
      special = "over";
      lob(who, "heel");
      return true;
    }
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
    return true;
  }

  /** Plays the ball up against the underside of a word. Returns false if there's
   * no clear way to it. @param {Word} word */
  function tapWord(word) {
    if (crew.active() || clock - lastTap < 3 * PACE) return false;
    const y = word.bottom + BALL + 0.5;
    const middle = (word.left + word.right) / 2;
    for (const x of [middle, middle - 8, middle + 8]) {
      const speed = 230; // still rising hard when it gets there
      const vy = Math.sqrt(speed * speed + 2 * GRAVITY * (ball.y - y));
      const time = (vy - speed) / GRAVITY;
      const vx = (x - ball.x) / time;
      if (Math.abs(vx) > 620 || !clearPath(ball.x, ball.y, vx, -vy, time)) continue;
      wanted = null;
      lastTap = clock;
      arc = null;
      ball.vx = vx;
      ball.vy = -vy;
      ball.sticky = false;
      last.out = { x: vx, y: -vy };
      planChase(0.25);
      return true;
    }
    return false;
  }

  /** Traps the ball, so they can get the cup out. @param {number} who */
  function party(who) {
    if (crew.active() || stuck || players[1 - who].busy) return false;
    const p = players[who];
    lastParty = clock;
    arc = null;
    parked = { x: inBounds(p.x + p.facing * 13), y: ground - BALL };
    plan = {
      who: -1, left: Infinity, at: { ...parked }, touch: "foot", stand: 0, facing: 1,
      delay: 0, saved: false,
    };
    crew.party(p);
    return true;
  }

  /** The visitor has come back from another tab and caught them having a rest. */
  function caughtSlacking() {
    if (!playing || opening || !onScreen || stuck || held || parked || special) return;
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

  /** Puts the ball on the ground in the middle, to start from. */
  function placeBall() {
    ball = { x: width / 2, y: ground - BALL, vx: 0, vy: 0, sticky: false, away: false };
    arc = null;
    plan = {
      who: -1, left: Infinity, at: { x: ball.x, y: ball.y }, touch: "foot", stand: 0,
      facing: 1, delay: 0, saved: false,
    };
  }

  /** One of them runs up and scoops it into play. */
  function kickOff() {
    opening = false;
    scoop(Math.random() < 0.5 ? 0 : 1, 0);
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
    if (clock < nextInjury || calm() || stuck || held || parked || special || crew.active()) return;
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
    if (players[1 - i].busy || crew.active() || stuck || held || parked || special) return;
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
    const kind = special;
    special = "";
    if (kind === "bicycle") {
      touchesLeft = Math.floor(rand(1, 4));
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

    if (clock - cheerAt < 6 * PACE && clock - lastParty > 20 * PACE && party(who)) return;
    if (wanted && touch === "foot" && clock - wanted.at < 4 * PACE && tapWord(wanted.word)) return;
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

  /** A pass that's skied: it goes up off the foot at the sort of speed and angle that
   * happens to leave it on top of a word, usually by way of another. Nothing steers it
   * once it's been hit. Returns false if there's no such kick from here.
   * @param {number} who */
  function mishit(who) {
    if (crew.active() || !solid) return false;
    const way = towardPartner(who);
    /** @type {{vx: number, vy: number, score: number} | null} */ let best = null;
    for (let n = 0; n < 320; n++) {
      const vx = way * rand(35, 330);
      const vy = -rand(490, 640);
      const b = { x: ball.x, y: ball.y, vx, vy, sticky: true, away: false };
      let glances = 0;
      for (let t = 0; t < 2.6; t += STEP) {
        const was = { vx: b.vx, vy: b.vy };
        const event = fly(b);
        if (b.y <= ceiling + BALL + 0.5 || event === "bounce") break;
        const jolt = Math.abs(b.vx - was.vx) + Math.abs(b.vy - was.vy - GRAVITY * STEP);
        if (jolt > 40) glances++;
        if (event !== "perch") continue;
        // A clip or two on the way looks like luck; more looks like pinball
        const score = [1, 4, 3][glances] ?? 0.5;
        if (!best || score + Math.random() > best.score) best = { vx, vy, score };
        break;
      }
    }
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
    /** Whoever is about to play the ball. */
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
    crew.drawTrophy(ctx);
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
    wanted = null;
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
    if (canGrab(at, e.target, touch)) pressed = at;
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
    if (performance.now() - letGoAt < 80) return; // that was the end of a drag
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

  // A link the visitor is looking at gets a tap from below
  addEventListener("pointerover", (e) => {
    if (e.pointerType === "mouse") notice(e.target);
  });
  addEventListener("focusin", (e) => {
    if (e.target instanceof Element && e.target.matches(":focus-visible")) notice(e.target);
  });

  /** @param {EventTarget | null} target */
  function notice(target) {
    const link = target instanceof Element ? target.closest("a") : null;
    if (!link || held) return;
    const word = words.find((w) => w.link === link);
    if (word) wanted = { word, at: clock };
    if (link.hasAttribute("data-trophy")) cheerAt = clock;
    if (word || link.hasAttribute("data-trophy")) engage();
  }

  readColors();

  /** Nothing is shown until the fonts are in, since the words are part of the scene. */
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
  document.fonts.ready.then(start);
})();
