// @ts-check
/* A skier who runs down the page as you scroll, steering around the text.
   Clicking empty space plants a tree to ski around; clicking a tree removes it.

   How it works: every line of text becomes a rectangle, the page is cut into a
   grid, and a route from top to bottom is found that avoids the filled cells.
   Nothing runs while the skier is standing still. */
(() => {
  const CELL = 4; // route grid size, px
  const TOP = 40; // where a run starts, px from the top of the page
  const MAX_SPEED = 620; // px per second along the route
  const MAX_TREES = 40;
  // Clearance around the skier's feet
  const SIDE = 9;
  const SIDE_SMALL = 7; // phones, where the margins are thin
  const ABOVE = 18; // body height
  const BELOW = 4;
  const STORAGE_KEY = "skier";

  /** @typedef {{x: number, y: number}} Point */
  /** @typedef {{left: number, right: number, top: number, bottom: number}} Box */

  const content = /** @type {HTMLElement | null} */ (
    document.querySelector(".content")
  );
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!content || !ctx) return;

  canvas.className = "ski-canvas";
  canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);

  const panel = document.createElement("div");
  panel.className = "ski-panel";
  const hint = document.createElement("span");
  hint.className = "ski-hint";
  hint.textContent = "scroll to ski · click to plant a tree";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "ski-toggle";
  toggle.setAttribute("aria-label", "Skier animation");
  panel.append(hint, toggle);
  document.body.append(panel);

  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  const darkMode = matchMedia("(prefers-color-scheme: dark)");
  const phase = Math.random() * 400; // a slightly different run on every visit

  let width = 0;
  let height = 0;
  /** @type {Box[]} */ let textBoxes = [];
  /** Trees store x relative to the page centre so they survive resizing.
   * @type {Point[]} */
  const trees = [];
  /** @type {Point[]} */ let route = [];
  /** Distance along the route to each point. @type {number[]} */
  let lengths = [];
  let travelled = 0; // skier's distance along the route
  let goalY = 110; // page height the skier is heading for; a short drop-in on load
  let facing = 0; // -1 (left) to 1 (right), smoothed
  let side = 1; // which way the figure is drawn
  let frame = 0;
  let lastTime = 0;
  let enabled = !reducedMotion.matches;
  let colors = { ink: "", track: "" };

  // ---------- Preference ----------

  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) enabled = saved === "on";
  } catch {
    // Storage blocked: keep the default
  }

  // ---------- Obstacles ----------

  const isSmall = () => width <= 600;

  function readColors() {
    const style = getComputedStyle(document.documentElement);
    colors = {
      ink: style.getPropertyValue("--muted").trim(),
      track: style.getPropertyValue("--ski-track").trim(),
    };
  }

  function measure() {
    // Collapse the canvas first so it can't hold the page open after a resize
    canvas.style.height = "0";
    const root = document.documentElement;
    width = root.clientWidth;
    height = Math.max(root.clientHeight, root.scrollHeight);
    const ratio = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx?.setTransform(ratio, 0, 0, ratio, 0, 0);

    textBoxes = [];
    /** @param {DOMRect} r */
    const add = (r) => {
      if (r.width < 1 || r.height < 1) return;
      textBoxes.push({
        left: r.left + scrollX,
        right: r.right + scrollX,
        top: r.top + scrollY,
        bottom: r.bottom + scrollY,
      });
    };
    const walker = document.createTreeWalker(
      /** @type {HTMLElement} */ (content),
      NodeFilter.SHOW_TEXT,
    );
    const range = document.createRange();
    while (walker.nextNode()) {
      if (!walker.currentNode.nodeValue?.trim()) continue;
      range.selectNodeContents(walker.currentNode);
      for (const r of range.getClientRects()) add(r);
    }
    // List bullets sit outside the text, just left of each item
    for (const li of /** @type {HTMLElement} */ (content).querySelectorAll("li")) {
      if (getComputedStyle(li).listStyleType === "none") continue;
      const r = li.getBoundingClientRect();
      add(new DOMRect(r.left - 20, r.top, 20, r.height));
    }
    for (const img of /** @type {HTMLElement} */ (content).querySelectorAll("img")) {
      add(img.getBoundingClientRect());
    }
  }

  /** @param {Point} t @returns {Box} */
  const treeBox = (t) => ({
    left: t.x + width / 2 - 7,
    right: t.x + width / 2 + 7,
    top: t.y - 20,
    bottom: t.y + 1,
  });

  // ---------- Route ----------

  /** Where the skier would like to be at a given height: down one margin for a
   * while, then drifting across to the other.
   * @param {number} y */
  function preferredX(y) {
    const half = Math.min(350, width / 2);
    const room = Math.max(0, width / 2 - half);
    const swing = Math.sin(((y + phase) * Math.PI) / 260);
    const side = Math.max(-1, Math.min(1, swing * 2.2));
    return width / 2 + side * (half + Math.min(60, room / 2) - 10);
  }

  /** Cheapest way down the grid from a starting point.
   * @param {Point} start @returns {Point[]} */
  function findRoute(start) {
    const laneHalf = Math.min(width / 2 - 8, 480); // keep clear of the screen edge
    const clearance = isSmall() ? SIDE_SMALL : SIDE;
    const x0 = width / 2 - laneHalf;
    const cols = Math.max(2, Math.floor((laneHalf * 2) / CELL));
    const rows = Math.max(2, Math.floor((height - 14 - start.y) / CELL) + 1);
    const blocked = new Uint8Array(rows * cols);
    /** @param {Box} b @param {number} pad @param {number} value */
    const fill = (b, pad, value) => {
      const r0 = Math.max(0, Math.ceil((b.top - BELOW - pad - start.y) / CELL));
      const r1 = Math.min(
        rows - 1,
        Math.floor((b.bottom + ABOVE + pad - start.y) / CELL),
      );
      const c0 = Math.max(0, Math.ceil((b.left - clearance - pad - x0) / CELL));
      const c1 = Math.min(cols - 1, Math.floor((b.right + clearance + pad - x0) / CELL));
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) blocked[r * cols + c] = value;
      }
    };
    // 2 = touching something; 1 = close enough to prefer a wider line
    const boxes = [...textBoxes, ...trees.map(treeBox)];
    for (const b of boxes) fill(b, 14, 1);
    for (const b of boxes) fill(b, 0, 2);

    // Blocked cells are very expensive rather than forbidden, so there is always
    // a route, even on a narrow phone or behind a solid wall of trees.
    const PENALTY = [0, 0.6, 1000];
    const SIDEWAYS = 0.35;
    const entry = new Int16Array(rows * cols); // column where each row was entered
    let cost = new Float64Array(cols).fill(Infinity);
    const startCol = Math.max(
      0,
      Math.min(cols - 1, Math.round((start.x - x0) / CELL)),
    );
    cost[startCol] = 0;
    for (let r = 0; r < rows; r++) {
      const want = (preferredX(start.y + r * CELL) - x0) / CELL;
      const next = new Float64Array(cols);
      for (let c = 0; c < cols; c++) {
        next[c] =
          cost[c] +
          Math.abs(c - want) * 0.04 +
          PENALTY[blocked[r * cols + c]];
        entry[r * cols + c] = c;
      }
      const base = r * cols;
      for (let c = 1; c < cols; c++) {
        const via = next[c - 1] + SIDEWAYS + PENALTY[blocked[base + c]];
        if (via < next[c]) {
          next[c] = via;
          entry[base + c] = entry[base + c - 1];
        }
      }
      for (let c = cols - 2; c >= 0; c--) {
        const via = next[c + 1] + SIDEWAYS + PENALTY[blocked[base + c]];
        if (via < next[c]) {
          next[c] = via;
          entry[base + c] = entry[base + c + 1];
        }
      }
      cost = next;
    }

    let col = 0;
    for (let c = 1; c < cols; c++) if (cost[c] < cost[col]) col = c;
    /** @type {Point[]} */ const points = [];
    for (let r = rows - 1; r >= 0; r--) {
      const from = entry[r * cols + col];
      const step = from > col ? 1 : -1;
      const y = start.y + r * CELL;
      for (let c = col; c !== from; c += step) points.push({ x: x0 + c * CELL, y });
      points.push({ x: x0 + from * CELL, y });
      col = from;
    }
    points.reverse();
    if (points.length) points[0] = { ...start };

    // Round off the staircase into turns, refusing any move into an obstacle
    /** @param {number} x @param {number} y */
    const isBlocked = (x, y) => {
      const c = Math.round((x - x0) / CELL);
      const r = Math.round((y - start.y) / CELL);
      if (c < 0 || r < 0 || c >= cols || r >= rows) return true;
      return blocked[r * cols + c] === 2;
    };
    /** @param {Point[]} line @param {number} passes */
    const smooth = (line, passes) => {
      for (let pass = 0; pass < passes; pass++) {
        for (let i = 1; i < line.length - 1; i++) {
          const x = (line[i - 1].x + line[i].x * 2 + line[i + 1].x) / 4;
          const y = (line[i - 1].y + line[i].y * 2 + line[i + 1].y) / 4;
          if (!isBlocked(x, y)) line[i] = { x, y };
        }
      }
    };
    smooth(points, 150);
    const line = resample(points, 4);
    smooth(line, 60);
    return carve(line, isBlocked);
  }

  /** Evenly spaced points along a line.
   * @param {Point[]} points @param {number} gap @returns {Point[]} */
  function resample(points, gap) {
    const out = [points[0]];
    let carry = 0;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1];
      const b = points[i];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      for (let d = gap - carry; d <= len; d += gap) {
        out.push({ x: a.x + ((b.x - a.x) * d) / len, y: a.y + ((b.y - a.y) * d) / len });
      }
      carry = (carry + len) % gap;
    }
    return out;
  }

  /** Adds S-turns either side of a line, as wide as the open space allows.
   * @param {Point[]} line
   * @param {(x: number, y: number) => boolean} isBlocked
   * @returns {Point[]} */
  function carve(line, isBlocked) {
    const normals = line.map((_, i) => {
      const a = line[Math.max(0, i - 6)];
      const b = line[Math.min(line.length - 1, i + 6)];
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      return { x: -(b.y - a.y) / len, y: (b.x - a.x) / len };
    });
    const space = line.map((p, i) => {
      let free = 0;
      for (let w = 2; w <= 16; w += 2) {
        const n = normals[i];
        if (
          isBlocked(p.x + n.x * w, p.y + n.y * w) ||
          isBlocked(p.x - n.x * w, p.y - n.y * w)
        ) {
          break;
        }
        free = w;
      }
      return free;
    });
    const REACH = 8;
    const around = (/** @type {number[]} */ list, /** @type {number} */ i) =>
      list.slice(Math.max(0, i - REACH), i + REACH + 1);
    const narrow = space.map((_, i) => Math.min(...around(space, i)));
    return line.map((p, i) => {
      const near = around(narrow, i);
      const start = Math.min(1, i / 20); // ease in so re-planning never jumps
      const w = (near.reduce((sum, v) => sum + v, 0) / near.length) * start;
      const offset = Math.sin((i * 4 * Math.PI * 2) / 105) * w;
      const moved = { x: p.x + normals[i].x * offset, y: p.y + normals[i].y * offset };
      return isBlocked(moved.x, moved.y) ? p : moved;
    });
  }

  /** @param {Point[]} points */
  function setRoute(points) {
    route = points;
    lengths = [0];
    for (let i = 1; i < points.length; i++) {
      lengths.push(
        lengths[i - 1] +
          Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y),
      );
    }
  }

  /** First route index at or beyond a distance. @param {number} d */
  function indexAt(d) {
    let lo = 0;
    let hi = lengths.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (lengths[mid] < d) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(1, lo);
  }

  /** @param {number} d @returns {Point} */
  function pointAt(d) {
    const i = indexAt(d);
    const span = lengths[i] - lengths[i - 1] || 1;
    const t = Math.max(0, Math.min(1, (d - lengths[i - 1]) / span));
    const a = route[i - 1];
    const b = route[i];
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  /** Distance along the route at which it reaches a height. @param {number} y */
  function distanceAtY(y) {
    // Turns can briefly climb, so this is a scan rather than a binary search
    const i = route.findIndex((p) => p.y >= y);
    return lengths[i < 0 ? lengths.length - 1 : i];
  }

  /** New route from the top, e.g. after the layout changes. */
  function rebuild() {
    if (!enabled) return;
    const oldHeight = height;
    const oldY = route.length ? pointAt(travelled).y : TOP;
    measure();
    if (oldHeight && oldHeight !== height) goalY *= height / oldHeight;
    setRoute(findRoute({ x: preferredX(TOP), y: TOP }));
    travelled = distanceAtY(oldHeight ? (oldY * height) / oldHeight : oldY);
    draw();
    wake();
  }

  /** Keep the tracks already made; only re-plan what lies ahead. */
  function replanAhead() {
    const here = pointAt(travelled);
    const behind = route.slice(0, indexAt(travelled));
    setRoute([...behind, ...findRoute(here)]);
    draw();
    wake();
  }

  // ---------- Scrolling ----------

  const scrollRange = () =>
    document.documentElement.scrollHeight - document.documentElement.clientHeight;

  /** On long pages the skier follows the scroll position. On pages that barely
   * scroll, the wheel, a swipe, or the arrow keys push the skier along instead. */
  const followsScroll = () => scrollRange() > 400;

  /** @param {number} y */
  function headFor(y) {
    goalY = Math.max(TOP, Math.min(height - 18, y));
    hint.classList.add("ski-hidden");
    wake();
  }

  /** @param {number} amount */
  function push(amount) {
    if (enabled && !followsScroll()) headFor(goalY + amount);
  }

  addEventListener(
    "scroll",
    () => {
      if (!enabled || !followsScroll()) return;
      headFor(TOP + (scrollY / scrollRange()) * (height - 18 - TOP));
    },
    { passive: true },
  );

  addEventListener(
    "wheel",
    (e) => {
      if (e.ctrlKey) return; // pinch zoom
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? innerHeight : 1;
      push(e.deltaY * unit * 0.4);
    },
    { passive: true },
  );

  let touchY = 0;
  addEventListener("touchstart", (e) => (touchY = e.touches[0].clientY), {
    passive: true,
  });
  addEventListener(
    "touchmove",
    (e) => {
      if (e.touches.length !== 1) return;
      push(touchY - e.touches[0].clientY);
      touchY = e.touches[0].clientY;
    },
    { passive: true },
  );

  addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "ArrowDown") push(50);
    else if (e.key === "ArrowUp") push(-50);
    else if (e.key === "PageDown") push(250);
    else if (e.key === "PageUp") push(-250);
  });

  // ---------- Trees ----------

  /** @param {Box} b @param {number} x @param {number} y @param {number} pad */
  const inside = (b, x, y, pad) =>
    x > b.left - pad && x < b.right + pad && y > b.top - pad && y < b.bottom + pad;

  let downX = 0;
  let downY = 0;
  addEventListener("pointerdown", (e) => {
    downX = e.clientX;
    downY = e.clientY;
  });

  document.addEventListener("click", (e) => {
    if (!enabled || e.button !== 0 || e.detail === 0) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return; // a drag
    if (e.target instanceof Element && e.target.closest("a, button, img")) return;
    if (getSelection()?.toString()) return;
    const x = e.clientX + scrollX;
    const y = e.clientY + scrollY;
    if (x > width) return;

    const existing = trees.findIndex((t) => inside(treeBox(t), x, y, 3));
    if (existing >= 0) {
      trees.splice(existing, 1);
    } else {
      const tree = { x: x - width / 2, y: y + 10 }; // centred on the click
      const box = treeBox(tree);
      const overlapsText = textBoxes.some(
        (b) =>
          box.left < b.right &&
          box.right > b.left &&
          box.top < b.bottom &&
          box.bottom > b.top,
      );
      const skier = pointAt(travelled);
      if (overlapsText || inside(box, skier.x, skier.y - 6, 14)) return;
      trees.push(tree);
      if (trees.length > MAX_TREES) trees.shift();
    }
    hint.classList.add("ski-hidden");
    replanAhead();
  });

  // ---------- Drawing ----------

  /** @param {Point} t */
  function drawTree(t) {
    if (!ctx) return;
    const x = t.x + width / 2;
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(x, t.y);
    ctx.lineTo(x, t.y - 4);
    for (const [base, half, tip] of [
      [4, 7, 12],
      [9, 5.5, 16],
      [13, 4, 20],
    ]) {
      ctx.moveTo(x - half, t.y - base);
      ctx.lineTo(x, t.y - tip);
      ctx.lineTo(x + half, t.y - base);
      ctx.closePath();
    }
    ctx.stroke();
  }

  function drawTrack() {
    if (!ctx || travelled <= 0) return;
    const end = indexAt(travelled);
    const tip = pointAt(travelled);
    ctx.strokeStyle = colors.track;
    ctx.lineWidth = 1;
    // Two ski lines, offset to either side of the direction of travel
    for (const offset of [-1.6, 1.6]) {
      ctx.beginPath();
      for (let i = 0; i <= end; i++) {
        const p = i === end ? tip : route[i];
        const a = route[Math.max(0, i - 2)];
        const b = route[Math.min(route.length - 1, i + 2)];
        const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
        const x = p.x - ((b.y - a.y) / len) * offset;
        const y = p.y + ((b.x - a.x) / len) * offset;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  }

  function drawSkier() {
    if (!ctx) return;
    const p = pointAt(travelled);
    // Seen side-on, facing the turn; never so straight-on that the skis vanish
    if (Math.abs(facing) > 0.15) side = facing > 0 ? 1 : -1;
    const tilt = 1.05 - Math.min(1, Math.abs(facing)) * 0.85; // ski angle downhill
    ctx.save();
    ctx.translate(p.x, p.y);
    const size = isSmall() ? 0.72 : 1.15;
    ctx.scale(side * size, size);
    ctx.strokeStyle = colors.ink;
    ctx.fillStyle = colors.ink;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Skis, with upturned tips
    const dx = Math.cos(tilt);
    const dy = Math.sin(tilt) * 0.75;
    ctx.lineWidth = 1.2;
    for (const ox of [-1.8, 1.8]) {
      ctx.beginPath();
      ctx.moveTo(ox - dx * 8, -dy * 8 - ox * 0.5);
      ctx.lineTo(ox + dx * 8, dy * 8 - ox * 0.5);
      ctx.lineTo(ox + dx * 10, dy * 9 - ox * 0.5 - 1.4);
      ctx.stroke();
    }

    // Legs bent, hips back, chest forward
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -0.8);
    ctx.lineTo(2, -4.2);
    ctx.lineTo(-2.2, -6.6);
    ctx.stroke();
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-2.2, -6.8);
    ctx.lineTo(2.2, -11.2);
    ctx.stroke();

    // Arm forward, pole trailing
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(1.8, -10.4);
    ctx.lineTo(6, -8);
    ctx.stroke();
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(6.4, -8.8);
    ctx.lineTo(-5.5, -3.6);
    ctx.stroke();

    // Head
    ctx.beginPath();
    ctx.arc(4, -13.4, 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    if (!enabled || route.length < 2) return;
    drawTrack();
    const p = pointAt(travelled);
    trees.filter((t) => t.y <= p.y).forEach(drawTree);
    drawSkier();
    trees.filter((t) => t.y > p.y).forEach(drawTree);
  }

  // ---------- Animation ----------

  function wake() {
    if (frame || !enabled) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  }

  /** @param {number} now */
  function tick(now) {
    frame = 0;
    if (!enabled || route.length < 2) return;
    const dt = Math.max(0, Math.min(0.05, (now - lastTime) / 1000));
    lastTime = now;

    const gap = distanceAtY(goalY) - travelled;
    const eased = gap * (1 - Math.exp(-dt * 4));
    const limit = MAX_SPEED * dt;
    travelled += Math.max(-limit, Math.min(limit, eased));

    const a = pointAt(Math.max(0, travelled - 6));
    const b = pointAt(Math.min(lengths[lengths.length - 1], travelled + 6));
    const heading = (b.x - a.x) / (Math.hypot(b.x - a.x, b.y - a.y) || 1);
    facing += (heading - facing) * (1 - Math.exp(-dt * 10));

    draw();
    if (Math.abs(gap) > 0.4) frame = requestAnimationFrame(tick);
  }

  // ---------- Toggle ----------

  function showState() {
    toggle.textContent = enabled ? "skier: on" : "skier: off";
    toggle.setAttribute("aria-pressed", String(enabled));
    canvas.hidden = !enabled;
    hint.hidden = !enabled;
  }

  toggle.addEventListener("click", () => {
    enabled = !enabled;
    try {
      localStorage.setItem(STORAGE_KEY, enabled ? "on" : "off");
    } catch {
      // Storage blocked: the choice just won't be remembered
    }
    showState();
    if (enabled) rebuild();
  });

  darkMode.addEventListener("change", () => {
    readColors();
    draw();
  });

  // ---------- Start ----------

  readColors();
  showState();
  document.fonts.ready.then(() => {
    rebuild();
    let resizeTimer = 0;
    let firstCall = true;
    const onResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(rebuild, 150);
    };
    addEventListener("resize", onResize);
    // Catches the photo loading and anything else that moves the text
    new ResizeObserver(() => {
      if (firstCall) firstCall = false;
      else onResize();
    }).observe(content);
  });
})();
