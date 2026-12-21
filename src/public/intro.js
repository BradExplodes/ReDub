// A short audio ident. Coordinates for the mark are in the title's 1280 × 720 layout.
import { audioContext } from './audio.js';
import { $, clamp, el } from './util.js';

const mix = (a, b, t) => a + (b - a) * t;
function ease(t, start, end) {
  const x = clamp((t - start) / (end - start), 0, 1);
  return x * x * (3 - 2 * x);
}

const beats = [0.82, 1.08, 1.34, 1.73, 2.12];
const heights = [
  [69, 112, 160, 90, 42],
  [43, 65, 82, 123, 76],
  [88, 141, 107, 61, 36],
  [46, 74, 168, 117, 69],
  [45, 82, 135, 82, 45],
];

// Rounded glass plucks with a soft octave and a short pitch scoop on the attack.
function chime(ctx, volume) {
  const bus = new GainNode(ctx, { gain: volume });
  bus.connect(ctx.destination);
  const start = ctx.currentTime;
  function note(time, hz, length, level) {
    const at = start + time;
    const voice = new OscillatorNode(ctx);
    voice.frequency.setValueAtTime(hz * 0.82, at);
    voice.frequency.exponentialRampToValueAtTime(hz, at + 0.034);
    const amp = new GainNode(ctx);
    amp.gain.setValueAtTime(0, at);
    amp.gain.linearRampToValueAtTime(level, at + 0.018);
    amp.gain.exponentialRampToValueAtTime(0.0001, at + length);
    voice.connect(amp).connect(bus);
    voice.start(at);
    voice.stop(at + length);
  }
  note(0.07, 196, 1, 0.21);
  note(0.43, 392, 0.72, 0.11);
  beats.forEach((at, i) => {
    const hz = [493.88, 587.33, 440, 587.33, 783.99][i];
    note(at, hz, 1.1, 0.23);
    note(at, hz * 2, 0.43, 0.053);
    note(at + 0.13, hz, 0.65, 0.04);
  });
  for (const hz of [196, 293.66, 493.88]) note(2.12, hz, 1.45, 0.13);
  return () => bus.gain.setTargetAtTime(0, ctx.currentTime, 0.008);
}

function stops(gradient, colors) {
  colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
  return gradient;
}

function glow(c, x, y, w, h, color) {
  c.save();
  c.translate(x, y);
  c.scale(w, h);
  c.fillStyle = stops(c.createRadialGradient(0, 0, 0, 0, 0, 1), [color, color.slice(0, 7) + '00']);
  c.fillRect(-1, -1, 2, 2);
  c.restore();
}

// Two crossing bundles of filaments, pulled in by the droplets and released on the downbeat.
function atmosphere(c, t, w, h) {
  const day = ease(t, 0.83, 1.95);
  c.fillStyle = stops(c.createLinearGradient(0, -h, 0, h), ['#050f39', '#073590', '#0068b6', '#041a55']);
  c.fillRect(-w, -h, 2 * w, 2 * h);
  glow(c, 0, 0, w, h * 0.8, '#00e5ff99');
  c.globalAlpha = day;
  c.fillStyle = stops(c.createLinearGradient(-w, -h, w, h), ['#e4efff', '#ffffff', '#ebf9ff']);
  c.fillRect(-w, -h, 2 * w, 2 * h);

  const opening = ease(t, 0.72, 1.6);
  c.lineWidth = 1.2;
  for (const side of [-1, 1]) {
    c.save();
    c.scale(side, side);
    const ink = c.createLinearGradient(-w, 0, w, 0);
    ink.addColorStop(0, '#5ea2ff');
    ink.addColorStop(0.35, `rgb(${143 - 140 * day}, ${255 - 48 * day}, 255)`);
    ink.addColorStop(0.78, '#00cfff');
    ink.addColorStop(1, '#916fff');
    c.strokeStyle = ink;
    for (let i = 0; i < 30; i++) {
      const u = i / 29;
      const phase = u * 1.8 + t * 3.6 + side;
      const y = h * (0.28 * Math.cos(phase) + 0.65 * opening);
      c.globalAlpha = (0.13 + 0.09 * Math.sin(u * Math.PI)) * (1 - 0.63 * day);
      c.beginPath();
      c.moveTo(-w, h * (0.72 * u - 0.32 + 0.38 * Math.sin(phase)));
      c.bezierCurveTo(-w * 0.56, -h * 1.15 * Math.cos(phase), -w * 0.42, y, 0, opening * h * (0.5 + u * 0.29));
      c.bezierCurveTo(w * 0.46, opening * h + 0.4 * h * Math.sin(phase), w * 0.58, -y * 1.7, w, h * (0.34 - u * 0.8));
      c.stroke();
    }
    c.restore();
  }

  // Backlit motes drift out from the point of impact.
  for (let i = 1; i <= 68; i++) {
    const angle = i * 2.4 + t * 0.06;
    const depth = (i * 0.618) % 1;
    const r = depth + opening * 0.48;
    c.globalAlpha = (0.25 + 0.25 * Math.sin(i * 37 + t * 4)) * (1 - day * 0.68);
    c.fillStyle = day > 0.5 ? '#008ede' : '#e5ffff';
    c.beginPath();
    c.arc(w * r * Math.cos(angle), h * r * Math.sin(angle), 0.75 + 2.6 * depth ** 4, 0, Math.PI * 2);
    c.fill();
  }
  c.globalAlpha = 1;
  for (const start of [0.04, ...beats]) {
    const age = t - start;
    if (age < 0 || age > 0.92) continue;
    const r = 18 + (1 - (1 - age / 0.92) ** 2) * 0.95 * w;
    c.strokeStyle = `rgb(${175 - 118 * day}, ${255 - 54 * day}, 255)`;
    c.globalAlpha = 0.54 * (1 - age / 0.92) ** 2;
    c.lineWidth = 4 - 3 * age;
    c.beginPath();
    c.arc(0, 0, r, 0, 2 * Math.PI);
    c.stroke();
  }
  c.globalAlpha = 1;
}

// Draw the bevel inside each contour, including the counters in R, e, D and b.
function polish(c, shape, top, bottom, silver = false) {
  c.save();
  c.clip(shape, 'evenodd');
  const surface = c.createLinearGradient(0, top, 0, bottom);
  const colors = silver
    ? ['#fafcff', '#c1cbd8', '#97a4b6', '#778599', '#c6d1df', '#fff']
    : ['#64faff', '#08baff', '#008afa', '#0068da', '#00b0ff', '#41ffff'];
  [0, 0.16, 0.49, 0.51, 0.84, 1].forEach((stop, i) => surface.addColorStop(stop, colors[i]));
  c.fillStyle = surface;
  c.fill(shape, 'evenodd');
  c.lineJoin = 'round';
  c.lineWidth = 12;
  c.strokeStyle = silver ? '#34405740' : '#0047b566';
  c.stroke(shape);
  c.translate(1.7, 2.5);
  c.lineWidth = 6;
  c.strokeStyle = stops(c.createLinearGradient(0, top, 0, bottom), ['#ffffffed', '#ffffff14', '#00dcff66']);
  c.stroke(shape);
  c.translate(-1.7, -2.5);
  c.lineWidth = 2.5;
  c.strokeStyle = silver ? '#647287' : '#008ee6';
  c.stroke(shape);
  c.restore();
}

function droplet(c, height, tilt) {
  c.save();
  c.transform(1, 0, -0.13 * tilt, 1, 0, 0);
  const y = -height / 2;
  const shape = new Path2D();
  shape.roundRect(-14, y, 28, height, 14);
  polish(c, shape, y, -y);
  glow(c, 3, -y - 6, 11, 6, '#68ffff');
  c.fillStyle = '#fff';
  c.beginPath();
  c.ellipse(-5, y + 5, 5, 1.65, -0.45, 0, Math.PI * 2);
  c.fill();
  c.restore();
}

function orbit(c, j, t) {
  const remaining = 1 - ease(t, 0.03, 0.78);
  const angle = (j % 2 ? -1 : 1) * remaining * 2.7;
  const radius = j * (34 + remaining * 111);
  return [Math.cos(angle) * radius, Math.sin(angle) * radius * 0.54];
}

function waveform(c, t) {
  const tilt = ease(t, 0.78, 1.32);
  if (t < 1) {
    c.save();
    c.lineCap = 'round';
    c.strokeStyle = '#b6ffff';
    for (const j of [-2, -1, 1, 2]) {
      for (let k = 0; k < 16; k++) {
        const at = t - k * 0.012;
        const weight = (1 - k / 16) * ease(at, 0, 0.28) * (1 - ease(t, 0.6, 0.85));
        if (!weight) continue;
        c.lineWidth = 4 * weight;
        c.globalAlpha = weight * 0.65;
        c.beginPath();
        c.moveTo(...orbit(c, j, at));
        c.lineTo(...orbit(c, j, at - 0.012));
        c.stroke();
      }
    }
    c.restore();
  }
  for (let i = 0; i < 5; i++) {
    const j = i - 2;
    const converge = ease(t, 0.03, 0.78);
    const [x, y] = orbit(c, j, t);
    const size = j === 0 ? 0.15 + 1.7 * ease(t, 0, 0.31) - 0.85 * converge : ease(t, 0, 0.4);
    let height = 28;
    beats.forEach((beat, n) => {
      const at = beat + Math.abs(j) * 0.024;
      const peak = ease(t, at - 0.094, at + 0.023);
      const release = ease(t, at + 0.023, at + 0.235);
      const base = n === beats.length - 1 ? heights[n][i] : 28;
      height += (heights[n][i] - 28) * peak - (heights[n][i] - base) * release;
    });
    c.save();
    c.translate(x, y);
    c.scale(size, size);
    c.globalAlpha = 1 - ease(t, 1.05, 1.65);
    glow(c, 0, 0, 44, height / 2 + 30, '#65ffff99');
    c.globalAlpha = 1;
    droplet(c, height, tilt);
    c.restore();
  }
}

// Independent outlines let the letters turn, land and catch the light in sequence.
const letters = [
  [727, 'M661 361 L694 258 Q696 251 705 251 H755 Q805 251 790 292 Q780 321 751 326 L772 361 Q776 370 766 370 H746 Q740 370 737 364 L719 327 H704 L692 364 Q690 370 682 370 H667 Q659 370 661 361 Z M712 304 H741 Q756 304 760 290 Q764 277 750 277 H721 Z'],
  [829, 'M859 343 Q865 342 863 350 L859 362 Q857 369 849 369 H811 Q766 369 784 320 Q797 280 844 280 Q889 280 875 322 Q872 332 864 332 H810 Q807 345 823 345 Z M814 315 H850 Q855 301 840 301 Q821 301 814 315 Z'],
  [935, 'M869 361 L902 258 Q904 251 913 251 H956 Q1017 251 995 314 Q977 370 921 370 H875 Q866 370 869 361 Z M908 340 H930 Q954 340 962 311 Q972 279 948 279 H927 Z'],
  [1045, 'M1009 288 Q1011 281 1019 281 H1034 Q1041 281 1039 288 L1025 332 Q1022 343 1036 343 Q1051 343 1055 331 L1069 288 Q1071 281 1079 281 H1094 Q1102 281 1099 289 L1083 338 Q1073 370 1029 370 Q982 370 994 331 Z'],
  [1138, 'M1085 362 L1119 256 Q1121 249 1129 249 H1140 Q1148 249 1145 257 L1135 288 Q1146 280 1163 280 Q1206 280 1190 327 Q1176 370 1133 370 H1092 Q1082 370 1085 362 Z M1120 341 H1138 Q1152 341 1158 323 Q1164 304 1148 304 Q1131 304 1128 315 Z'],
];

function wordmark(c, t, outlines) {
  for (let i = 0; i < outlines.length; i++) {
    const age = t - (1.38 + i * 0.111);
    if (age <= 0) continue;
    const center = letters[i][0];
    const land = ease(age, 0, 0.32);
    const bounce = Math.sin(Math.PI * ease(age, 0.32, 0.56));
    c.save();
    c.globalAlpha = ease(age, 0, 0.2);
    c.translate(center + 95 * (1 - land), 370 - 12 * bounce);
    c.rotate((1 - land) * 0.38);
    c.scale(0.08 + land * 0.92, 1 - 0.12 * Math.sin(land * Math.PI) + 0.035 * bounce);
    c.translate(-center, -370);
    const outline = outlines[i];
    polish(c, outline, i === 1 || i === 3 ? 280 : 250, 370, i < 2);
    c.clip(outline, 'evenodd');
    const x = 530 + (t - 2.1) * 1340;
    c.fillStyle = stops(c.createLinearGradient(x, 360, x + 130, 405), ['#fff0', '#ffffffba', '#fff0']);
    c.fillRect(640, 235, 600, 140);
    c.restore();
  }
  for (const [x, y, at] of [[705, 254, 2.23], [980, 259, 2.44], [1135, 252, 2.55]]) {
    const shine = 1 - ease(Math.abs(t - at), 0, 0.18);
    if (!shine) continue;
    c.save();
    c.translate(x, y);
    c.scale(shine, shine);
    c.rotate(t - at);
    glow(c, 0, 0, 46, 46, '#66dfffbb');
    glow(c, 0, 0, 54, 4, '#ffffff');
    glow(c, 0, 0, 3, 33, '#ffffff');
    glow(c, 0, 0, 10, 10, '#ffffff');
    c.restore();
  }
}

// Hold the assembled mark for a second after the glints, with the ribbons still moving.
const transitionStart = 3.68;

function draw(c, t, outlines, width, height) {
  const portrait = width <= height;
  const unit = width / 1280 * (portrait ? 1.06 / 0.75 : 1);
  const dock = ease(t - transitionStart, 0, 0.67);
  const assemble = ease(t, 1.25, 2.14);
  const x = width * mix(0.5, portrait ? 0.5 : 0.655, dock);
  const y = height * mix(0.5, portrait ? 0.19 : 0.43, dock);
  const zoom = mix(2.35, portrait ? 0.83 : 1.24, assemble) * (1 - dock) + dock;
  c.save();
  c.translate(width / 2, height / 2);
  atmosphere(c, t, width / 2, height / 2);
  c.restore();
  c.save();
  c.translate(x, y);
  c.scale(unit * zoom, unit * zoom);
  c.translate(-mix(576, 839, assemble), -309);
  c.globalAlpha = ease(t, 1.14, 1.8);
  glow(c, 576 + 260 * assemble, 375, 91 + 301 * assemble, 14, '#0b51a99c');
  glow(c, 575, 375, 65, 9, '#0071d9bf');
  c.globalAlpha = 1;
  c.save();
  c.translate(576, 309);
  waveform(c, t);
  c.restore();
  wordmark(c, t, outlines);
  c.restore();
}

export function playIntro(calm, volume, enterTitle) {
  const canvas = el('canvas', { id: 'intro', ariaHidden: 'true' });
  const c = canvas.getContext('2d', { alpha: false });
  if (!c) return enterTitle();
  const outlines = letters.map(([, path]) => new Path2D(path));
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let frame, silence, start;
  let entered = false;
  function finish() {
    cancelAnimationFrame(frame);
    listeners.abort();
    silence?.();
    canvas.remove();
    if (!entered) enterTitle();
  }
  function tick(now) {
    if (start === undefined) {
      start = now;
      if (volume > 0) {
        const ctx = audioContext();
        if (ctx.state === 'running') silence = chime(ctx, volume);
      }
    }
    const t = (now - start) / 1000;
    const transition = t - transitionStart;
    if (transition >= 1.01) return finish();
    const ratio = Math.min(devicePixelRatio, 1920 / innerWidth);
    const w = Math.round(innerWidth * ratio);
    const h = Math.round(innerHeight * ratio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    draw(c, t, outlines, w, h);
    if (!entered && transition >= 0.26) {
      entered = true;
      enterTitle();
    }
    canvas.style.opacity = 1 - ease(transition, 0.58, 1.01);
    frame = requestAnimationFrame(tick);
  }
  document.body.append(canvas);
  canvas.addEventListener('pointerdown', finish, options);
  window.addEventListener('keydown', (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey || $('dialog[open]')) return;
    event.preventDefault();
    event.stopPropagation();
    finish();
  }, { ...options, capture: true });
  calm.addEventListener('change', finish, options);
  frame = requestAnimationFrame(tick);
}
