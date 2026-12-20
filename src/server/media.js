import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import ffmpegStatic from 'ffmpeg-static';

const FFMPEG = ffmpegStatic.replace('app.asar', 'app.asar.unpacked');

function ffmpeg(args, onProgress) {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-nostdin', '-y', '-progress', 'pipe:1', ...args], { windowsHide: true });
    let log = '';
    let total = 0;
    child.stderr.on('data', (chunk) => {
      log = (log + chunk).slice(-8000);
      const m = !total && /Duration: (\d+):(\d+):([\d.]+)/.exec(log);
      if (m) total = m[1] * 3600 + m[2] * 60 + Number(m[3]);
    });
    child.stdout.on('data', (chunk) => {
      const m = /out_time_us=(\d+)/.exec(chunk);
      if (m && total) onProgress?.(Math.min(1, m[1] / 1e6 / total));
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${code}): ${log.trim().split('\n').slice(-3).join(' ')}`));
    });
  });
}

// Packs come from strangers. Without these, a "video" could be a playlist that
// makes ffmpeg open other files or URLs.
const UNTRUSTED = ['-protocol_whitelist', 'file', '-format_whitelist', 'ogg,matroska,webm,mov,mp4,m4a,3gp,3g2,mj2'];

/** Converts pack videos to H.264 once, and caches the result. */
export class VideoCache {
  constructor(dir) {
    this.dir = dir;
    this.jobs = new Map();
  }

  /**
   * Starts converting if needed. Returns { file } when done, or { progress } / { error }.
   * 'light' is a smaller, silent copy for sending to friends. It's made from the full one.
   */
  async prepare(pack, version = 'full') {
    if (version === 'light') {
      const full = await this.prepare(pack);
      if (!full.file) return full;
      return this.#job(full.file.replace(/\.mp4$/, '-light.mp4'), [
        '-i', full.file, '-map', '0:v:0', '-vf', "scale=-2:'min(720,ih)'",
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-g', '24',
      ]);
    }
    const source = path.join(pack.dir, pack.video);
    const { size, mtimeMs } = await fs.stat(source);
    const key = createHash('sha1').update(`v1|${path.resolve(source)}|${size}|${mtimeMs}`).digest('hex');
    const output = path.join(this.dir, `${key}.mp4`);

    return this.#job(output, [
      ...UNTRUSTED, '-i', source,
      '-map', '0:v:0', '-map', '0:a:0?',
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p',
      // Short keyframe gap: the booth seeks to a new spot for every line.
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '19', '-g', '24',
      '-c:a', 'aac', '-b:a', '192k',
    ]);
  }

  async #job(output, args) {
    const done = await fs.access(output).then(() => true, () => false);
    if (done) return { progress: 1, file: output };

    let job = this.jobs.get(output);
    if (!job) {
      job = { progress: 0 };
      this.jobs.set(output, job);
      this.#convert(args, output, job);
    } else if (job.error) {
      this.jobs.delete(output); // report it once, then let the next request retry
    }
    return job;
  }

  async #convert(args, output, job) {
    const partial = `${output}.partial`;
    try {
      await fs.mkdir(this.dir, { recursive: true });
      await ffmpeg([...args, '-movflags', '+faststart', '-f', 'mp4', partial], (p) => (job.progress = p));
      await fs.rename(partial, output);
      this.jobs.delete(output);
    } catch (error) {
      console.error(error);
      await fs.rm(partial, { force: true });
      job.error = 'This pack’s video could not be converted. The file may be damaged.';
    }
  }
}

/** Shrinks a finished mix for sending to friends, who already have the video. */
export function encodeSound(wavFile, output) {
  return ffmpeg(['-f', 'wav', '-i', wavFile, '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output]);
}

/** Puts a finished audio mix onto the already converted video. */
export function muxExport(videoFile, wavFile, output) {
  return ffmpeg([
    '-i', videoFile, '-f', 'wav', '-i', wavFile,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '224k',
    '-movflags', '+faststart', output,
  ]);
}
