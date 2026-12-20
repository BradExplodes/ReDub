// The script printed on the tape. Dubbing studios call this a rythmo band: the words
// move past a fixed line, stretched to match the actor's pace, and you say them as they cross it.

const HEAD = 0.26; // where the red line sits, as a share of the width
const SPEED = 0.2; // share of the width that passes each second

export class Band {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.time = 0;
    this.live = [];
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  /** cue: { start, duration, text, color, wave } */
  setCue(cue) {
    this.cue = cue;
    this.draw(cue.start, []);
  }

  /** live: [[time, peak], ...] of the voice being recorded right now. */
  draw(time = this.time, live = this.live) {
    this.time = time;
    this.live = live;
    const { canvas, ctx, cue } = this;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width) return;
    const scale = devicePixelRatio;
    if (canvas.width !== Math.round(width * scale) || canvas.height !== Math.round(height * scale)) {
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.fillStyle = '#fff0c9';
    ctx.fillRect(0, 0, width, height);

    const speed = Math.min(width * SPEED, height * 2.2); // very wide windows would race
    const head = Math.round(width * HEAD);
    const x = (t) => head + (t - time) * speed;

    // Sprocket holes, so the tape visibly moves even when no words are passing.
    ctx.fillStyle = '#2a1230';
    const hole = height * 0.07;
    for (let i = Math.ceil((time - head / speed) * 4); x(i / 4) < width; i++) {
      for (const y of [hole * 0.8, height - hole * 1.8]) {
        ctx.beginPath();
        ctx.roundRect(x(i / 4), y, hole * 1.7, hole, hole * 0.3);
        ctx.fill();
      }
    }
    if (!cue) return;

    const left = x(cue.start);
    const w = cue.duration * speed;
    const top = height * 0.2;
    const box = height * 0.6;
    const middle = height / 2;

    ctx.fillStyle = cue.color;
    ctx.beginPath();
    ctx.roundRect(left, top, w, box, box * 0.16);
    ctx.globalAlpha = 0.28;
    ctx.fill();
    ctx.globalAlpha = 0.5;
    const step = w / cue.wave.length;
    cue.wave.forEach((p, i) => {
      const h = Math.max(1, p * box * 0.9);
      ctx.fillRect(left + i * step, middle - h / 2, Math.max(1, step * 0.8), h);
    });
    ctx.globalAlpha = 1;

    ctx.font = `800 ${box * 0.6}px Grandstander`;
    ctx.textBaseline = 'middle';
    const pad = box * 0.12;
    const natural = ctx.measureText(cue.text).width || 1;
    ctx.save();
    ctx.translate(left + pad, middle + box * 0.06);
    ctx.scale(Math.min(1.6, (w - pad * 2) / natural), 1);
    ctx.lineJoin = 'round';
    ctx.lineWidth = box * 0.12;
    ctx.strokeStyle = '#fff0c9';
    ctx.strokeText(cue.text, 0, 0);
    ctx.fillStyle = '#2a1230';
    ctx.fillText(cue.text, 0, 0);
    ctx.restore();

    ctx.fillStyle = '#e63c2f';
    for (const [t, peak] of live) {
      const h = Math.min(box, Math.max(2, Math.sqrt(peak) * box * 0.55));
      ctx.fillRect(x(t), top + box - h, 2.5, h);
    }

    ctx.fillRect(head - 2, 0, 4, height);
    ctx.beginPath();
    ctx.moveTo(head - hole * 1.8, 0);
    ctx.lineTo(head + hole * 1.8, 0);
    ctx.lineTo(head, hole * 2.4);
    ctx.fill();
  }
}
