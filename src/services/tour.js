// The launcher's guided tour: its steps, and a video for each that an administrator uploads.
// Videos live in <data>/tour/<step>.<ext>; what's there is kept in the settings table under "tour".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';

/** The steps, in order. The launcher has the words for each (public/assets/js/views/tour.js). */
export const TOUR_STEPS = [
  { id: 'welcome', title: 'Welcome' },
  { id: 'open-app', title: 'Open an app' },
  { id: 'menu', title: 'Your menu and preferences' },
  { id: 'passkey', title: 'Sign in with a passkey' },
  { id: 'news', title: 'News' },
  { id: 'messages', title: 'Messages' },
  { id: 'sign-out', title: 'Signing out' },
];
export const TOUR_VIDEO_MAX = 1024 ** 3;   // 1 GB per video
const TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

/** Does the start of the file look like the video type it claims to be? */
function looksLike(type, head) {
  if (type === 'video/webm') return head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3;      // EBML
  return head.length >= 8 && head.toString('latin1', 4, 8) === 'ftyp';                              // MP4 / QuickTime
}

export function createTour(settings, dataDir) {
  const dir = path.join(dataDir, 'tour');
  const meta = () => settings.get('tour', { videos: {} });
  const step = (id) => TOUR_STEPS.find((s) => s.id === id) || null;

  const svc = {
    steps: TOUR_STEPS,
    step,
    types: Object.keys(TYPES),
    video(id) {
      const v = meta().videos[id];
      if (!v || !step(id)) return null;
      const file = path.join(dir, v.file);
      return fs.existsSync(file) ? { ...v, path: file } : null;
    },
    /** Every step, with what's uploaded for it. */
    list() {
      return TOUR_STEPS.map((s) => {
        const v = svc.video(s.id);
        return { ...s, video: v ? { type: v.type, size: v.size, name: v.name, uploadedAt: v.uploadedAt, by: v.by, url: `/api/tour/videos/${s.id}?v=${v.uploadedAt}` } : null };
      });
    },
    /**
     * Saves an uploaded video from a request stream. The file is written next to the others under a temporary
     * name and only replaces the old one once all of it has arrived and checked out.
     */
    async save(id, { type, name, length, by }, stream) {
      if (!step(id)) return { error: 'not_found', message: 'There’s no tour step with that name.', status: 404 };
      const ext = TYPES[type];
      if (!ext) return { error: 'bad_type', message: 'Upload an MP4, WebM or QuickTime (.mov) video. MP4 plays everywhere.', status: 415 };
      if (length > TOUR_VIDEO_MAX) return { error: 'too_large', message: 'That video is over 1 GB. Export it smaller (1080p or 720p is plenty).', status: 413 };
      fs.mkdirSync(dir, { recursive: true });
      if (length && fs.statfsSync) {
        const st = fs.statfsSync(dir);
        if (st.bavail * st.bsize < length + 200 * 1024 ** 2) return { error: 'no_space', message: 'There isn’t enough free disk space on the server for that video.', status: 507 };
      }
      const tmp = path.join(dir, `.upload-${crypto.randomBytes(6).toString('hex')}`);
      let size = 0, head = Buffer.alloc(0), tooBig = false;
      const count = new Transform({
        transform(chunk, _enc, done) {
          size += chunk.length;
          if (head.length < 16) head = Buffer.concat([head, chunk.subarray(0, 16 - head.length)]);
          if (size > TOUR_VIDEO_MAX) { tooBig = true; return done(new Error('too_large')); }
          done(null, chunk);
        },
      });
      try {
        await pipeline(stream, count, fs.createWriteStream(tmp, { mode: 0o640 }));
      } catch (err) {
        fs.rmSync(tmp, { force: true });
        if (tooBig) return { error: 'too_large', message: 'That video is over 1 GB. Export it smaller (1080p or 720p is plenty).', status: 413 };
        return { error: 'upload_failed', message: 'The upload didn’t finish. Try again.', status: 400, cause: err };
      }
      if (!size || (length && size !== length)) { fs.rmSync(tmp, { force: true }); return { error: 'upload_failed', message: 'The upload didn’t finish. Try again.', status: 400 }; }
      if (!looksLike(type, head)) { fs.rmSync(tmp, { force: true }); return { error: 'bad_type', message: 'That file isn’t a video of the kind its name says. Upload an MP4, WebM or .mov file.', status: 415 }; }
      const file = `${id}.${ext}`;
      const old = meta().videos[id];
      fs.renameSync(tmp, path.join(dir, file));
      if (old && old.file !== file) fs.rmSync(path.join(dir, old.file), { force: true });
      const m = meta();
      m.videos[id] = { file, type, size, name: String(name || file).slice(0, 120), uploadedAt: Date.now(), by };
      settings.set('tour', m);
      return { video: m.videos[id] };
    },
    remove(id) {
      const m = meta();
      const v = m.videos[id];
      if (!v) return false;
      fs.rmSync(path.join(dir, v.file), { force: true });
      delete m.videos[id];
      settings.set('tour', m);
      return true;
    },
    /** Leftovers from uploads that were cut off (the server restarted mid-upload). */
    sweep() {
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir)) {
        if (!f.startsWith('.upload-')) continue;
        const p = path.join(dir, f);
        try { if (Date.now() - fs.statSync(p).mtimeMs > 6 * 3600e3) fs.rmSync(p, { force: true }); } catch { /* gone already */ }
      }
    },
  };
  return svc;
}
