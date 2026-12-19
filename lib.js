// Pure helpers. No DOM here, so they run in tests too.

export const BUILT_IN_ADMINS = ['536115464905162780'];
export const GITHUB_OWNER = 'Halel307';
export const ACCESS_FILE = 's44-access.json';
export const SHARED_FILE = 's44-shared.json';
export const DISCORD_APP_ID = '1583913299664310384';

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const isVideoId = s => typeof s === 'string' && VIDEO_ID.test(s);

// ---------- Titles ----------

const NOISE = /\s*[([]\s*(official\s*)?(music\s*|lyric[s]?\s*|hd\s*|4k\s*|audio\s*|video\s*|visuali[sz]er\s*|clip\s*|explicit\s*|remaster(ed)?\s*(\d{4})?\s*|color\s*coded\s*|mv\s*)+[)\]]/gi;
const PIPE_NOISE = /\s*\|\s*official.*$/i;
const CHANNEL_NOISE = /\s*(VEVO|\s-\sTopic|Official)$/i;
const DASHES = [' - ', ' – ', ' — ', ' ~ '];

export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const tidy = s => s.replace(/\s+/g, ' ').trim().replace(/^[\s\-|]+|[\s\-|]+$/g, '');

export function cleanChannel(channel) {
  const c = decodeEntities(channel).trim().replace(CHANNEL_NOISE, '').trim();
  return c || 'Unknown artist';
}

/** Turns a YouTube title and channel into { artist, title }. */
export function parseTitle(raw, channel) {
  let t = decodeEntities(raw).trim().replace(NOISE, '').replace(PIPE_NOISE, '').replace(/"/g, '').trim();
  for (const d of DASHES) {
    const i = t.indexOf(d);
    if (i > 0) return { artist: tidy(t.slice(0, i)), title: tidy(t.slice(i + d.length)) };
  }
  return { artist: cleanChannel(channel), title: tidy(t) };
}

export function parseDuration(iso) {
  const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso || '');
  if (!m) return 0;
  return (+(m[1] || 0)) * 86400 + (+(m[2] || 0)) * 3600 + (+(m[3] || 0)) * 60 + (+(m[4] || 0));
}

export function formatTime(sec) {
  if (!(sec > 0)) return '0:00';
  sec = Math.floor(sec);
  const h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

// ---------- Links ----------

export function parseVideoId(text) {
  text = String(text || '').trim();
  if (VIDEO_ID.test(text)) return text;
  const m = /(?:v=|youtu\.be\/|\/shorts\/|\/embed\/|\/live\/|\/v\/)([A-Za-z0-9_-]{11})/.exec(text);
  return m ? m[1] : null;
}

export function parsePlaylistId(text) {
  const m = /[?&]list=([A-Za-z0-9_-]+)/.exec(String(text || '').trim());
  if (!m) return null;
  return m[1].startsWith('RD') ? null : m[1]; // RD… are auto-made mixes; the API can't read them
}

/** A watch_videos link (the "Play my queue" button). Returns video ids or null. */
export function parseQueueLink(text) {
  const m = /youtube\.com\/watch_videos\?(?:[^ ]*&)?video_ids=([A-Za-z0-9_,%-]+)/i.exec(String(text || '').trim());
  if (!m) return null;
  let raw;
  try { raw = decodeURIComponent(m[1]); } catch { return null; }
  const ids = [...new Set(raw.split(',').map(s => s.trim()).filter(isVideoId))].slice(0, 200);
  return ids.length ? ids : null;
}

// ---------- Share codes (same format as the Windows app) ----------

export const SHARE_PREFIX = 'S44PL1:';
const MAX_TRACKS = 1000;

async function pump(stream, bytes, limit) {
  const writer = stream.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const parts = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    parts.push(value);
    total += value.length;
    if (limit && total > limit) { reader.cancel().catch(() => {}); throw new Error('too big'); }
  }
  const out = new Uint8Array(total);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const toB64Url = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
};

const fromB64Url = s => {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  s += '='.repeat((4 - s.length % 4) % 4);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

export async function encodeShareCode(name, tracks) {
  const t = tracks.filter(x => isVideoId(x.id)).slice(0, MAX_TRACKS).map(x => [x.id, x.title || '', x.artist || '', x.dur | 0]);
  const json = new TextEncoder().encode(JSON.stringify({ n: name, t }));
  return SHARE_PREFIX + toB64Url(await pump(new CompressionStream('deflate-raw'), json));
}

/** Finds a share code anywhere in the text. Null when there is none or it is damaged. */
export async function decodeShareCode(text) {
  const m = /S44PL1:([A-Za-z0-9_-]+)/.exec(String(text || ''));
  if (!m) return null;
  try {
    const bytes = await pump(new DecompressionStream('deflate-raw'), fromB64Url(m[1]), 2 * 1024 * 1024);
    const root = JSON.parse(new TextDecoder().decode(bytes));
    const clip = (s, n) => (typeof s === 'string' ? s : '').slice(0, n);
    const tracks = [];
    for (const r of Array.isArray(root?.t) ? root.t : []) {
      if (!Array.isArray(r) || !isVideoId(r[0])) continue;
      const d = Number.isInteger(r[3]) && r[3] >= 0 && r[3] < 86400 ? r[3] : 0;
      tracks.push({ id: r[0], title: clip(r[1], 200), artist: clip(r[2], 200), dur: d });
      if (tracks.length >= MAX_TRACKS) break;
    }
    if (!tracks.length) return null;
    const name = clip(root.n, 80).trim();
    return { name: name || 'Shared playlist', tracks };
  } catch {
    return null;
  }
}

// ---------- Lyrics ----------

export function parseLrc(lrc) {
  if (!lrc) return [];
  let offset = 0;
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const off = /^\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (off) { offset = +off[1] / 1000; continue; }
    const stamps = [...raw.matchAll(/\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, '').trim();
    for (const s of stamps) lines.push({ time: +s[1] * 60 + parseFloat(s[2].replace(':', '.')), text });
  }
  lines.sort((a, b) => a.time - b.time);
  for (const l of lines) l.time = Math.max(0, l.time - offset);
  return lines;
}

export function lyricIndexAt(lines, sec) {
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= sec + 0.15) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/** Picks the best LRCLIB hit: has lyrics, close in length, synced first. */
export function pickLyrics(hits, dur) {
  if (!Array.isArray(hits)) return null;
  let usable = hits.filter(h => h && (h.instrumental || (h.syncedLyrics || '').trim() || (h.plainLyrics || '').trim()));
  if (dur > 0) usable = usable.filter(h => Math.abs((h.duration || 0) - dur) <= 8);
  usable.sort((a, b) => (!!(b.syncedLyrics || '').trim() - !!(a.syncedLyrics || '').trim())
    || (dur > 0 ? Math.abs(a.duration - dur) - Math.abs(b.duration - dur) : 0));
  return usable[0] || null;
}

// ---------- Access ----------

/** Lenient JSON: allows // comments and trailing commas, like the Windows app. */
export function parseLooseJson(text) {
  try { return JSON.parse(text); } catch { /* fall through */ }
  const stripped = String(text)
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? '')
    .replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(stripped);
}

export function parseAccess(text) {
  try {
    const j = parseLooseJson(text) || {};
    const list = k => (Array.isArray(j[k]) ? j[k] : [])
      .map(e => ({ id: String(e?.id ?? '').trim(), name: String(e?.name ?? '') }))
      .filter(e => /^\d{1,25}$/.test(e.id));
    return { admins: list('admins'), allowed: list('allowed') };
  } catch {
    return null;
  }
}

/**
 * 'admin', 'user' or 'denied'. Built-in admins can never be locked out;
 * when there is an online list it decides for everyone else.
 */
export function checkAccess(id, online) {
  if (!id || !/^\d+$/.test(id)) return 'denied';
  if (BUILT_IN_ADMINS.includes(id)) return 'admin';
  if (!online) return 'denied';
  if (online.admins.some(a => a.id === id)) return 'admin';
  return online.allowed.some(a => a.id === id) ? 'user' : 'denied';
}

export function parseShared(text) {
  try {
    const j = JSON.parse(text);
    const seen = new Set();
    return (Array.isArray(j?.playlists) ? j.playlists : [])
      .filter(p => p && typeof p.id === 'string' && p.id && !seen.has(p.id) && seen.add(p.id))
      .map(p => ({
        id: p.id,
        name: String(p.name || 'Shared playlist'),
        by: String(p.by || ''),
        tracks: (Array.isArray(p.tracks) ? p.tracks : [])
          .filter(t => isVideoId(t?.videoId))
          .map(t => ({ id: t.videoId, title: String(t.title || ''), artist: String(t.artist || ''), dur: t.durationSec | 0 })),
      }))
      .filter(p => p.tracks.length)
      .slice(0, 100);
  } catch {
    return [];
  }
}

// ---------- Queue ----------

export function shuffled(arr, keepFirst) {
  const a = arr.slice();
  const start = keepFirst ? 1 : 0;
  for (let i = a.length - 1; i > start; i--) {
    const j = start + Math.floor(Math.random() * (i - start + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
