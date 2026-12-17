import { Euler, Vector3 } from "three";

// These three front faces use the 104 × 104 coordinates of PrismMark.svelte.
// Each is extruded separately so that the gaps remain visible under parallax.
type XY = [number, number];
const faces: XY[][] = [
  [[4, 88], [48, 10], [63, 10], [19, 88]],
  [[65, 16], [101, 83], [84, 87], [56, 33]],
  [[25, 88], [45, 53], [55, 71], [69, 71], [79, 88]],
];
const tau = 2 * Math.PI;
const clamp = (n: number) => Math.max(0, Math.min(n, 1));
function ease(a: number, b: number, n: number) {
  const u = clamp((n - a) / (b - a));
  return u * u * (3 - 2 * u);
}
function mix(a: string, b: string, amount: number) {
  const channel = (c: string, i: number) => parseInt(c.slice(i, i + 2), 16);
  return "#" + [1, 3, 5].map(i => Math.round(channel(a, i) * (1 - amount)
    + channel(b, i) * amount).toString(16).padStart(2, "0")).join("");
}

// Decorative optics only. The DOM retains the quotes and keyboard controls.
// Project the shallow geometry in CSS pixels for identical sizing with and
// without WebGL. The camera never orbits behind the upright logomark.
export function renderOrbit(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d", { alpha: true });
  if (!ctx || !canvas.parentElement) return;
  const g = ctx, container = canvas.parentElement;
  const doc = document.documentElement, motion = matchMedia("(prefers-reduced-motion: reduce)");
  let w = 0, h = 0, frame = 0, last = 0, t = 0, visible = true, reduce = false, power = 1;
  let ray = "", split = "", scatter = "", core = "", base = "", white = "", spectrum: string[] = [];
  let tx = 0, ty = 0, x = 0, y = 0;

  function wash(cx: number, cy: number, radius: number, color: string, alpha: number) {
    if (!power || alpha <= 0) return;
    const brush = g.createRadialGradient(cx, cy, 0, cx, cy, radius);
    brush.addColorStop(0, color);
    brush.addColorStop(.32, color + "82");
    brush.addColorStop(1, color + "00");
    g.globalAlpha = clamp(alpha * power);
    g.fillStyle = brush;
    g.fillRect(cx - radius, cy - radius, 2 * radius, 2 * radius);
  }
  function stroke(color: string | CanvasGradient, alpha: number, width: number) {
    g.globalAlpha = clamp(alpha);
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
  }
  function polygon(points: XY[], color: string | CanvasGradient, alpha: number) {
    g.beginPath();
    for (const p of points) g.lineTo(...p);
    g.closePath();
    g.fillStyle = color;
    g.globalAlpha = clamp(alpha);
    g.fill();
  }
  function flare([cx, cy]: XY, radius: number, tint: string, intensity: number) {
    if (!power) return;
    wash(cx, cy, radius, tint, .45 * intensity);
    wash(cx, cy, radius * .35, white, .89 * intensity);
    g.save();
    g.translate(cx, cy);
    for (const length of [1.68, .68, .39, .39]) {
      g.save();
      g.scale(length * radius, Math.max(.88, radius * .033));
      wash(0, 0, 1, white, intensity);
      g.restore();
      g.rotate(length === .68 ? Math.PI / 4 : Math.PI / 2);
    }
    g.restore();
  }

  function orbits(r: number, time: number) {
    const colors = [ray, split, scatter, core];
    // Deterministic dust, no random flicker after a reflow or tab restore.
    if (power) for (let i = 1; i < 180; i++) {
      const px = ((i * .61803398875) % 1 - .5) * w, py = ((i * .73205080757) % 1 - .5) * h;
      g.globalAlpha = (.1 + .16 * Math.sin(i + time * .3) ** 2) * power;
      g.fillStyle = colors[i % 4];
      g.fillRect(px, py, i % 9 ? 1 : 1.8, 1);
    }
    function ring(rx: number, ry: number, color: string, alpha: number, dashes: number[] = []) {
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, tau);
      g.setLineDash(dashes);
      stroke(color, alpha, .85);
      g.setLineDash([]);
    }
    ring(w * .397, h * .383, ray, .47, [1, 5]);
    ring(w * .435, h * .441, split, .25);
    ring(w * .36, h * .33, ray, .19);
    const selected = Number(canvas.dataset.rail);
    if (Number.isFinite(selected)) {
      g.beginPath();
      g.ellipse(0, 0, w * .435, h * .441, 0, selected - .135, selected + .135);
      stroke(ray, .82, 1.6);
    }
    for (let i = 0; i < 2; i++) {
      const rx = r * (1.94 + i * .5), ry = r * (.48 + i * .08);
      const angle = time * (.26 + i * .07) + i * 2.72;
      const px = Math.cos(angle) * rx, py = Math.sin(angle) * ry;
      g.save();
      g.rotate((i ? .22 : -.28) + .04 * Math.sin(time * .2));
      ring(rx, ry, colors[i], .3);
      wash(px, py, 9, colors[i], .65);
      g.beginPath();
      g.arc(px, py, 1.65, 0, tau);
      g.fillStyle = colors[i]; g.globalAlpha = .88; g.fill();
      g.restore();
    }
    ring(r * 1.24, r * 1.24, core, .17);
    for (let i = 0; i < 80; i++) {
      const theta = i * tau / 80 + time * .035;
      const u = Math.cos(theta), v = Math.sin(theta);
      const end = r * 1.29 + (i % 10 ? 3 : 7);
      g.beginPath(); g.moveTo(u * r * 1.29, v * r * 1.29); g.lineTo(u * end, v * end);
      stroke(i % 10 ? ray : core, i % 10 ? .34 : .74, .85);
    }
  }

  // Travelling leading edges on a bundle of nearly parallel incident rays.
  // Each start point is on the left boundary, each endpoint on the left face.
  function incoming([cx, cy]: XY, phase: number, energy: number, time: number) {
    const from = -w * .51, length = cx - from;
    for (let i = -5; i <= 5; i++) {
      const u = i / 5, tint = i ? spectrum[Math.round((u + 1) * 3.5)] : core;
      const height = Math.min(length * .28, h * .19);
      const start = height * u + cy;
      const drift = height * .08 * Math.sin(time * .72 + u);
      const grad = g.createLinearGradient(from, 0, cx, 0);
      grad.addColorStop(0, tint + "18");
      grad.addColorStop(.38, tint);
      grad.addColorStop(.84, mix(tint, ray, .5));
      grad.addColorStop(1, core);
      g.beginPath();
      g.moveTo(from, start);
      g.bezierCurveTo(from + length * .4, start - height * u * 1.45 + drift,
        cx - length * .35, cy + height * u * .42, cx, cy);
      // Leave a faint optical path through the idle interval.
      stroke(grad, i ? .18 : .36, i ? .72 : 1);
      if (!power) continue;
      const head = ease(.04 * Math.abs(u), .29 + .035 * Math.abs(u), phase);
      if (!head) continue;
      const alpha = energy * power;
      g.setLineDash([length * head * 1.07, length * 2]);
      stroke(grad, alpha * (i ? .12 : .2), i ? 4 : 7);
      stroke(grad, alpha * (i ? .76 : .94), i ? 1.05 : 1.7);
      if (!reduce && head < 1) {
        g.setLineDash([length * .065, length * 2]);
        g.lineDashOffset = -length * Math.max(0, head - .065);
        stroke(white, alpha, 1.5);
      }
      g.setLineDash([]);
      g.lineDashOffset = 0;
    }
  }

  // The fan originates on the projected right-hand facet. The displacement
  // scales with distance, preserving the spread on wide and tall panels.
  function disperse([cx, cy]: XY, phase: number, energy: number) {
    const length = w * .51 - cx, height = Math.min(h * .28, length * .44);
    for (const [i, tint] of spectrum.entries()) {
      const lane = (i - 3.5) / 4;
      const advance = ease(.39 + i * .006, .706 + i * .007, phase);
      const span = advance * length;
      const end = cy + height * lane;
      const grad = g.createLinearGradient(cx, 0, cx + length, 0);
      grad.addColorStop(0, white);
      grad.addColorStop(.075, mix(tint, white, .22));
      grad.addColorStop(.24, tint);
      grad.addColorStop(.72, tint + "b7");
      grad.addColorStop(1, tint + "00");
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + length, end);
      stroke(grad, power ? .16 : .33, .9);
      if (!power || !advance) continue;
      const half = height * advance * .108;
      const ex = cx + span, ey = cy + height * lane * advance;
      const alpha = energy * power;
      polygon([[cx, cy], [ex, ey - half], [ex, ey + half]], grad, .47 * alpha);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(ex, ey);
      stroke(grad, alpha * .18, 6);
      stroke(grad, alpha * .96, 1.4);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(ex, ey - half);
      stroke(grad, .75 * alpha, .65);
      if (advance < 1) {
        wash(ex, ey, 6, tint, .76 * energy);
        g.beginPath(); g.moveTo(cx + span * .9, cy + (ey - cy) * .9); g.lineTo(ex, ey);
        stroke(white, alpha * (1 - ease(.6, 1, advance)), 1.2);
      }
    }
  }

  function draw() {
    if (!w || !h) return;
    // One sequence: convergence, short transit between faces, refraction,
    // then afterglow. Reduced motion always shows the complete optical path.
    const time = reduce ? 0 : t;
    const phase = reduce ? .76 : (.76 + time / 7.6) % 1;
    const inbound = reduce ? .85 : (.72 + .28 * ease(0, .26, phase)) * (1 - ease(.46, .91, phase));
    const contact = ease(.255, .335, phase) * (1 - ease(.34, .66, phase));
    const outbound = ease(.36, .44, phase) * (1 - ease(.77, 1, phase));
    const release = ease(.36, .43, phase) * (1 - ease(.46, .77, phase));
    const r = Math.min(w * .143, h * .221), scale = r / 52;
    const rot = new Euler(.185 + y * .14 + Math.cos(.33 * time) * .032,
      -.185 + x * .2 + Math.sin(.29 * time) * .065, 0);
    function project([px, py]: XY, z = 0): XY {
      const v = new Vector3(px - 52.5, py - 54, z).applyEuler(rot);
      const k = scale * 500 / (500 - v.z);
      return [v.x * k, v.y * k];
    }
    const entry = project([30, 44]), exit = project([68, 45]);
    g.clearRect(-w / 2, -h / 2, w, h);
    wash(-r * .72, 0, r * 2.65, ray, .12 + .055 * inbound);
    wash(r * .76, 0, r * 2.82, split, .16 + .095 * outbound);
    orbits(r, time);
    incoming(entry, phase, inbound, time);

    const ice = mix(ray, split, .53), violet = mix(split, scatter, .37);
    const facesInk = [[ice, ray, white], [white, violet, split], [ray, ice, split]];
    for (const [i, face] of faces.entries()) {
      const front = face.map(p => project(p)), rear = face.map(p => project(p, -9));
      const colors = facesInk[i];
      polygon(rear, base, .99);
      // Clockwise silhouettes, with back-facing edges culled in screen space.
      for (let j = 0; j < face.length; j++) {
        const k = (j + 1) % face.length;
        const a = front[j], b = front[k], c = rear[j];
        const edgeX = b[0] - a[0], edgeY = b[1] - a[1];
        if (edgeX * (c[1] - a[1]) >= edgeY * (c[0] - a[0])) continue;
        const side = g.createLinearGradient(...a, ...b);
        side.addColorStop(0, mix(base, colors[1], .66));
        side.addColorStop(.46, mix(base, colors[2], .25));
        side.addColorStop(1, mix(base, colors[0], .64));
        polygon([a, b, rear[k], c], side, 1);
        stroke(colors[1], .72, .72);
      }
      const grad = g.createLinearGradient(...front[0], ...front[i === 2 ? 4 : i === 1 ? 1 : 2]);
      grad.addColorStop(0, colors[0]);
      grad.addColorStop(i === 0 ? .65 : .52, colors[1]);
      grad.addColorStop(1, colors[2]);
      polygon(front, grad, .99);
      stroke(white, .77, .95);

      // Polished bevels follow the secondary triangular cuts in PrismMark.
      g.save();
      g.clip();
      const peak = i === 0 ? project([53, 10]) : i === 1 ? project([93, 78]) : front[2];
      polygon([front[0], front[1], peak], white, [.55, .33, .42][i]);
      const notch = i === 0 ? project([47, 38]) : i === 1 ? project([76, 70]) : front[2];
      polygon([front.at(-1)!, notch, front.at(-2)!], split, .23);
      stroke(core, .63, .62);
      const gleam = g.createLinearGradient(-r / 2, -r, r / 2, r);
      const at = .12 + .76 * (.5 - .5 * Math.cos(phase * tau));
      gleam.addColorStop(at - .105, white + "00");
      gleam.addColorStop(at, white);
      gleam.addColorStop(at + .105, white + "00");
      g.globalAlpha = .38 * power;
      g.fillStyle = gleam;
      g.fillRect(-r * 1.2, -r, r * 2.4, r * 2);
      g.restore();
    }

    disperse(exit, phase, outbound);
    const far = ease(.3, .4, phase);
    g.beginPath();
    g.moveTo(...entry);
    g.lineTo(entry[0] + far * (exit[0] - entry[0]), entry[1] + far * (exit[1] - entry[1]));
    stroke(ray, (.09 + .24 * contact) * power, Math.max(3, r * .075));
    stroke(core, (.37 + .4 * contact) * power, 1.2);
    flare(entry, r * (.22 + .15 * contact), ray, .2 + .8 * contact);
    flare(exit, r * (.26 + .18 * release), scatter, .28 + .38 * outbound + .34 * release);
    g.globalAlpha = 1;
  }

  function run(ms: number) {
    if (ms - last >= 33) {
      t += Math.min(65, ms - last) / 1000;
      last = ms;
      x += (tx - x) * .14; y += (ty - y) * .14;
      draw();
    }
    frame = requestAnimationFrame(run);
  }
  function refresh() {
    cancelAnimationFrame(frame);
    const s = getComputedStyle(canvas);
    const token = (name: string, fallback: string) => {
      const c = s.getPropertyValue(name).trim();
      return /^#[a-f0-9]{6}$/i.test(c) ? c : fallback;
    };
    ray = token("--light-ray", "#68ebff"); split = token("--light-split", "#8b71ff");
    scatter = token("--light-scatter", "#ff7ada"); core = token("--light-core", "#e3fcff");
    base = token("--color-surface-0", "#0b1523");
    const light = s.getPropertyValue("--theme-scheme").trim() === "light";
    white = light ? "#ffffff" : mix(core, "#ffffff", .6);
    const tones = ["#bf6dff", "#796eff", "#279cff", "#39eeff", "#4effc2", "#ffe272", "#ff964f", "#ff558b"];
    const accents = [scatter, split, split, ray, ray, core, scatter, scatter];
    spectrum = tones.map((c, i) => mix(mix(c, accents[i], .22), core, light ? .32 : .025));
    power = Math.min(1.45, Math.max(0, Number(s.getPropertyValue("--light-power").trim() || 1)));
    reduce = motion.matches || doc.dataset.motion === "reduce" || !power;
    if (reduce) x = y = tx = ty = 0;
    const dpr = Math.min(devicePixelRatio || 1, 1.8);
    w = canvas.clientWidth; h = canvas.clientHeight;
    canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    g.setTransform(dpr, 0, 0, dpr, canvas.width / 2, canvas.height / 2);
    g.lineJoin = "round";
    draw();
    if (!reduce && visible && !document.hidden) frame = requestAnimationFrame(run);
  }
  function move(e: PointerEvent) {
    if (reduce || e.pointerType === "touch" || !w || !h) return;
    const box = canvas.getBoundingClientRect();
    tx = clamp((e.clientX - box.left) / w) - .5;
    ty = clamp((e.clientY - box.top) / h) - .5;
  }
  function center() { tx = ty = 0; }
  const resize = new ResizeObserver(refresh);
  const visibility = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; refresh(); });
  const theme = new MutationObserver(refresh);
  const selection = new MutationObserver(draw);
  refresh();
  resize.observe(canvas);
  visibility.observe(canvas);
  selection.observe(canvas, { attributes: true, attributeFilter: ["data-rail"] });
  theme.observe(doc, { attributes: true, attributeFilter: ["data-theme", "data-glow", "data-motion", "style"] });
  container.addEventListener("pointermove", move);
  container.addEventListener("pointerleave", center);
  document.addEventListener("visibilitychange", refresh);
  motion.addEventListener("change", refresh);
  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect(); visibility.disconnect(); theme.disconnect(); selection.disconnect();
    document.removeEventListener("visibilitychange", refresh);
    motion.removeEventListener("change", refresh);
    container.removeEventListener("pointermove", move);
    container.removeEventListener("pointerleave", center);
  };
}
