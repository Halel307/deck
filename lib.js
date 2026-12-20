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
        published: typeof p.publishedUtc === 'string' ? p.publishedUtc : '',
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

// ---------- Library transfer (same format as the Windows app) ----------

export const TRANSFER_PREFIX = 'S44LIB1:';
const MAX_HISTORY = 2000;
const trackRow = t => [t.id, t.title || '', t.artist || '', t.dur | 0];

export async function encodeTransfer(lib) {
  const root = {
    v: 1,
    l: lib.liked.filter(t => isVideoId(t.id)).map(trackRow),
    p: lib.playlists.map(p => Object.assign({ n: p.name, t: p.tracks.filter(t => isVideoId(t.id)).map(trackRow) }, p.ytList ? { y: p.ytList } : {})),
    h: lib.history.filter(h => isVideoId(h.id)).slice(-MAX_HISTORY).map(h => [h.id, h.title || '', h.artist || '', Math.floor(h.at / 1000), h.sec | 0]),
  };
  const json = new TextEncoder().encode(JSON.stringify(root));
  return TRANSFER_PREFIX + toB64Url(await pump(new CompressionStream('deflate-raw'), json));
}

export const hasTransfer = text => /S44LIB1:[A-Za-z0-9_-]+/.test(String(text || ''));

export async function decodeTransfer(text) {
  const m = /S44LIB1:([A-Za-z0-9_-]+)/.exec(String(text || ''));
  if (!m) return null;
  try {
    const bytes = await pump(new DecompressionStream('deflate-raw'), fromB64Url(m[1]), 16 * 1024 * 1024);
    const root = JSON.parse(new TextDecoder().decode(bytes));
    const clip = (s, n) => (typeof s === 'string' ? s : '').slice(0, n);
    const tracks = arr => (Array.isArray(arr) ? arr : []).filter(r => Array.isArray(r) && isVideoId(r[0])).slice(0, 5000)
      .map(r => ({ id: r[0], title: clip(r[1], 200), artist: clip(r[2], 200), dur: Number.isInteger(r[3]) && r[3] >= 0 && r[3] < 86400 ? r[3] : 0 }));
    return {
      liked: tracks(root?.l),
      playlists: (Array.isArray(root?.p) ? root.p : []).slice(0, 500).filter(p => p && typeof p === 'object')
        .map(p => ({ name: clip(p.n, 80).trim() || 'Playlist', y: typeof p.y === 'string' ? p.y : null, tracks: tracks(p.t) })),
      history: (Array.isArray(root?.h) ? root.h : []).slice(0, MAX_HISTORY)
        .filter(h => Array.isArray(h) && isVideoId(h[0]) && Number.isInteger(h[3]) && h[3] > 1e9 && h[3] < 1e10 && Number.isInteger(h[4]) && h[4] >= 0 && h[4] <= 86400)
        .map(h => ({ id: h[0], title: clip(h[1], 200), artist: clip(h[2], 200), at: h[3] * 1000, sec: h[4] })),
    };
  } catch {
    return null;
  }
}

/** Adds what's new. Nothing is deleted or renamed. Returns counts. */
export function mergeTransfer(lib, d, newId) {
  const copy = t => ({ id: t.id, title: t.title, artist: t.artist, dur: t.dur | 0 });
  let likes = 0, created = 0, updated = 0, plays = 0;
  const liked = new Set(lib.liked.map(t => t.id));
  for (const t of d.liked) if (!liked.has(t.id)) { liked.add(t.id); lib.liked.push(copy(t)); likes++; }
  for (const p of d.playlists) {
    const have = (p.y && lib.playlists.find(x => x.ytList === p.y)) || lib.playlists.find(x => x.name.toLowerCase() === p.name.toLowerCase());
    if (!have) {
      lib.playlists.push(Object.assign({ id: newId(), name: p.name, created: Date.now(), tracks: p.tracks.map(copy) }, p.y ? { ytList: p.y } : {}));
      created++;
      continue;
    }
    const ids = new Set(have.tracks.map(t => t.id));
    const add = p.tracks.filter(t => !ids.has(t.id) && ids.add(t.id));
    if (add.length) { have.tracks.push(...add.map(copy)); updated++; }
  }
  const seen = new Set(lib.history.map(h => h.id + '|' + Math.floor(h.at / 1000)));
  for (const h of d.history) {
    const k = h.id + '|' + Math.floor(h.at / 1000);
    if (!seen.has(k)) { seen.add(k); lib.history.push({ ...h }); plays++; }
  }
  if (plays) lib.history.sort((a, b) => a.at - b.at);
  return { likes, created, updated, plays };
}

export function transferSummary(s) {
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const parts = [];
  if (s.likes) parts.push(pl(s.likes, 'new liked song'));
  if (s.created) parts.push(pl(s.created, 'new playlist'));
  if (s.updated) parts.push(`${pl(s.updated, 'playlist')} topped up`);
  if (s.plays) parts.push(`${s.plays} plays for stats`);
  return parts.length ? 'Added ' + parts.join(', ') + '.' : 'Nothing new: you already had all of it.';
}

// ---------- Gist files written by the admin (same shapes as the Windows app) ----------

export const UPDATE_FILE = 's44-update.json';
export const GIST_DESCRIPTION = 'S44 MP access list (edited from the S44 app)';

export function accessToJson(list) {
  return JSON.stringify({
    admins: list.admins.map(e => ({ id: e.id, name: e.name })),
    allowed: list.allowed.map(e => ({ id: e.id, name: e.name })),
    updated: new Date().toISOString(),
  }, null, 2);
}

export const isValidDiscordId = id => /^\d{15,21}$/.test(id);

/** Adds or updates someone. Admin and allowed never both hold the same ID. */
export function putAccess(list, id, name, admin) {
  if (!isValidDiscordId(id)) throw new Error('Paste a Discord user ID (17 to 20 digits).');
  name = String(name || '').trim().slice(0, 40) || 'Member';
  list.admins = list.admins.filter(e => e.id !== id);
  list.allowed = list.allowed.filter(e => e.id !== id);
  (admin ? list.admins : list.allowed).push({ id, name });
}

export function removeAccess(list, id) {
  list.admins = list.admins.filter(e => e.id !== id);
  list.allowed = list.allowed.filter(e => e.id !== id);
}

export function sharedToJson(shared) {
  return JSON.stringify({
    playlists: shared.map(p => ({
      id: p.id, name: p.name, by: p.by, publishedUtc: p.published || new Date().toISOString(),
      tracks: p.tracks.map(t => ({ videoId: t.id, title: t.title, artist: t.artist, durationSec: t.dur | 0 })),
    })),
    updatedUtc: new Date().toISOString(),
  }, null, 2);
}

export function publishShared(shared, playlist, by) {
  const rest = shared.filter(p => p.id !== playlist.id);
  return [{ id: playlist.id, name: playlist.name, by, published: new Date().toISOString(),
    tracks: playlist.tracks.map(t => ({ id: t.id, title: t.title, artist: t.artist, dur: t.dur | 0 })) }, ...rest].slice(0, 100);
}

export const isSafeUrl = u => { try { const x = new URL(u); return x.protocol === 'https:' && u.length <= 500; } catch { return false; } };
export const isVersion = v => /^v?\d+(\.\d+){0,3}$/i.test(String(v || '').trim());

export function updateToJson(version, url, note) {
  return JSON.stringify({ version: version.trim().replace(/^v/i, ''), url: url.trim(), note: (note || '').trim(), posted: new Date().toISOString() }, null, 2);
}

export function parseUpdate(text) {
  try { const j = JSON.parse(text); return isVersion(j?.version) && isSafeUrl(j?.url) ? { version: j.version, url: j.url, note: String(j.note || '') } : null; }
  catch { return null; }
}

// ---------- Stats ----------

export function periodStart(period, now = Date.now()) {
  const d = new Date(now);
  if (period === 'week') return now - 7 * 864e5;
  if (period === 'month') return now - 30 * 864e5;
  if (period === 'year') return new Date(d.getFullYear(), 0, 1).getTime();
  return 0;
}

export function buildStats(history, from, to = Infinity) {
  const plays = history.filter(h => h.at >= from && h.at < to);
  const seconds = plays.reduce((a, h) => a + (h.sec || 0), 0);
  const tally = key => {
    const m = new Map();
    for (const h of plays) {
      const k = key(h);
      if (!k) continue;
      const e = m.get(k) || { key: k, plays: 0, sec: 0, sample: h };
      e.plays++; e.sec += h.sec || 0;
      m.set(k, e);
    }
    return [...m.values()].sort((a, b) => b.plays - a.plays || b.sec - a.sec);
  };
  const days = new Set(plays.map(h => new Date(h.at).toDateString())).size;
  return {
    plays: plays.length,
    minutes: Math.round(seconds / 60),
    days,
    songs: tally(h => h.id).slice(0, 10).map(e => ({ id: e.key, title: e.sample.title, artist: e.sample.artist, plays: e.plays })),
    artists: tally(h => h.artist).slice(0, 5).map(e => ({ name: e.key, plays: e.plays, minutes: Math.round(e.sec / 60) })),
  };
}

/** Moves an upcoming item (after pos) to another upcoming spot. */
export function moveUpcoming(items, pos, from, to) {
  if (from === to || from <= pos || to <= pos || from >= items.length || to >= items.length) return false;
  const [t] = items.splice(from, 1);
  items.splice(to, 0, t);
  return true;
}
