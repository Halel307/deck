import {
  BUILT_IN_ADMINS, GITHUB_OWNER, ACCESS_FILE, SHARED_FILE, DISCORD_APP_ID,
  isVideoId, parseTitle, parseDuration, formatTime, parseVideoId, parsePlaylistId, parseQueueLink,
  encodeShareCode, decodeShareCode, parseLrc, lyricIndexAt, pickLyrics, parseAccess, checkAccess, parseShared, shuffled,
  encodeTransfer, decodeTransfer, mergeTransfer, transferSummary, hasTransfer,
  UPDATE_FILE, GIST_DESCRIPTION, accessToJson, putAccess, removeAccess, sharedToJson, publishShared,
  isSafeUrl, isVersion, updateToJson, parseUpdate, periodStart, buildStats, moveUpcoming,
} from './lib.js';

const CFG = window.S44_CONFIG || {};
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;
const bigThumb = id => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
const watchUrl = id => `https://www.youtube.com/watch?v=${id}`;
const songs = n => n === 1 ? '1 song' : `${n} songs`;
const copyTrack = t => ({ id: t.id, title: t.title, artist: t.artist, dur: t.dur | 0 });
const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');

// ---------- Saved data (this phone only) ----------

const LIB_KEY = 's44.lib';
const lib = Object.assign({
  liked: [], playlists: [], history: [],
  queue: { items: [], pos: -1 }, shuffle: false, repeat: 'off', ownKey: '',
}, readJson(LIB_KEY));

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') || undefined; } catch { return undefined; }
}
function writeJson(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { toast('Phone storage is full. Delete some playlists.'); }
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(LIB_KEY, lib), 300);
}
addEventListener('pagehide', () => writeJson(LIB_KEY, lib));

// ---------- Toast and copy ----------

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2800);
}

async function copyText(text, done) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) { toast("Couldn't copy. Try again."); return; }
  }
  toast(done);
}

// =====================================================================
// Door: Discord sign-in + the access list
// =====================================================================

const AUTH_KEY = 's44.auth';
const ACCESS_KEY = 's44.access';
const STATE_KEY = 's44.oauthState';
const SIGNIN_PREFIX = 'S44IN:';
const redirectUri = () => location.origin + location.pathname;
const isStandalone = () => navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;

let auth = readJson(AUTH_KEY) || null; // { token, exp, user }
let online = readJson(ACCESS_KEY) || null; // { at, gistId, access, shared }
let role = 'denied';
let pendingHandoff = '';

function setGate(state, msg = '') {
  $('gate').dataset.state = state;
  $('gate-msg').textContent = msg;
}

function avatarUrl(u) {
  if (!u) return '';
  if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128`;
  let n = 0;
  try { n = Number((BigInt(u.id) >> 22n) % 6n); } catch { /* keep 0 */ }
  return `https://cdn.discordapp.com/embed/avatars/${n}.png`;
}

function bindUser() {
  const u = auth?.user;
  document.querySelectorAll('[data-bind]').forEach(el => {
    const k = el.dataset.bind;
    if (k === 'avatar') el.src = avatarUrl(u);
    else if (k === 'userName') el.textContent = u ? (u.global_name || u.username) : '';
    else if (k === 'userHandle') el.textContent = u ? '@' + u.username : '';
    else if (k === 'userId') el.textContent = u?.id || '';
    else if (k === 'userRole') el.textContent = role === 'admin' ? 'ADMIN ACCESS' : 'MEMBER';
  });
  $('admin-btn').hidden = role !== 'admin';
}

function startSignIn() {
  const state = newId() + (isStandalone() ? 'p' : 'b');
  localStorage.setItem(STATE_KEY, state);
  const q = new URLSearchParams({
    client_id: DISCORD_APP_ID, response_type: 'token', redirect_uri: redirectUri(), scope: 'identify', state, prompt: 'none',
  });
  location.href = `https://discord.com/oauth2/authorize?${q}`;
}

/** Reads Discord's answer from the address (#access_token=…) after sign-in. */
function takeOAuthReturn() {
  if (!location.hash.includes('access_token=') && !location.hash.includes('error=')) return null;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', location.pathname + location.search);
  if (p.get('error')) return { error: p.get('error_description') || p.get('error') };
  const state = p.get('state') || '';
  const expected = localStorage.getItem(STATE_KEY);
  localStorage.removeItem(STATE_KEY);
  // A state from this browser must match. With none stored, sign-in started in the home screen app (separate storage).
  if (expected && expected !== state) return { error: 'Sign-in check failed. Try again.' };
  const token = p.get('access_token');
  const exp = Date.now() + (+p.get('expires_in') || 604800) * 1000;
  return { token, exp, fromApp: state.endsWith('p') && !expected };
}

async function fetchDiscordUser(token) {
  const r = await fetch('https://discord.com/api/v10/users/@me', { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 401) throw Object.assign(new Error('expired'), { expired: true });
  if (!r.ok) throw new Error('discord ' + r.status);
  const u = await r.json();
  return { id: u.id, username: u.username, global_name: u.global_name, avatar: u.avatar };
}

async function signInWithToken(token, exp) {
  setGate('checking');
  try {
    const user = await fetchDiscordUser(token);
    auth = { token, exp, user };
    writeJson(AUTH_KEY, auth);
    await checkDoor(true);
  } catch (e) {
    setGate('signin', e.expired ? 'That sign-in ran out. Sign in again.' : "Couldn't reach Discord. Check your internet connection.");
  }
}

async function readGist(id) {
  const r = await fetch(`https://api.github.com/gists/${encodeURIComponent(id)}`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!r.ok) throw new Error('gist ' + r.status);
  const g = await r.json();
  const text = async f => {
    if (!f) return null;
    if (!f.truncated) return f.content;
    if (!String(f.raw_url).startsWith('https://gist.githubusercontent.com/')) return null;
    const rr = await fetch(f.raw_url);
    return rr.ok ? rr.text() : null;
  };
  const accessText = await text(g.files?.[ACCESS_FILE]);
  const sharedText = await text(g.files?.[SHARED_FILE]);
  const updateText = await text(g.files?.[UPDATE_FILE]);
  return { at: Date.now(), gistId: id, access: accessText ? parseAccess(accessText) : null, shared: sharedText ? parseShared(sharedText) : [],
    update: updateText ? parseUpdate(updateText) : null };
}

/** Finds the admin's list (a public gist). Null when there is none yet. */
async function fetchOnline() {
  if (online?.gistId) {
    try { return await readGist(online.gistId); } catch { /* it may have moved: look again */ }
  }
  for (let page = 1; page <= 3; page++) {
    const r = await fetch(`https://api.github.com/users/${GITHUB_OWNER}/gists?per_page=100&page=${page}`, { headers: { Accept: 'application/vnd.github+json' } });
    if (!r.ok) throw new Error('github ' + r.status);
    const list = await r.json();
    const g = list.find(x => x.files && x.files[ACCESS_FILE]);
    if (g) return readGist(g.id);
    if (list.length < 100) return null;
  }
  return null;
}

async function refreshOnline(force) {
  if (!force && online && Date.now() - online.at < 5 * 60 * 1000) return true;
  try {
    const found = await fetchOnline();
    online = found || { at: Date.now(), gistId: null, access: null, shared: [] };
    writeJson(ACCESS_KEY, online);
    return true;
  } catch {
    return !!online; // offline: keep the last list we saw
  }
}

async function checkDoor(force) {
  bindUser();
  if (!auth?.user) { setGate('signin'); return; }
  setGate('checking');
  const ok = await refreshOnline(force);
  if (!ok) { setGate('offline'); return; }
  role = checkAccess(auth.user.id, online?.access || null);
  bindUser();
  if (role === 'denied') { setGate('denied'); return; }
  openApp();
}

function signOut() {
  auth = null;
  localStorage.removeItem(AUTH_KEY);
  closeApp();
  setGate('signin');
}

function initGate() {
  $('gate-signin').onclick = startSignIn;
  $('gate-retry').onclick = () => checkDoor(true);
  $('gate-retry2').onclick = () => checkDoor(true);
  $('gate-signout').onclick = signOut;
  $('gate-copy-id').onclick = () => copyText(auth?.user?.id || '', 'ID copied. Send it to the admin.');
  $('gate-paste-open').onclick = () => setGate('paste');
  $('gate-paste-back').onclick = () => setGate('signin');
  $('gate-copy-code').onclick = () => copyText(pendingHandoff, 'Code copied. Now open S44 from your home screen.');
  $('gate-use-here').onclick = () => {
    const [token, exp] = pendingHandoff.slice(SIGNIN_PREFIX.length).split('.');
    signInWithToken(token, +exp);
  };
  $('gate-code-go').onclick = () => {
    const v = $('gate-code').value.trim();
    const m = /S44IN:([A-Za-z0-9_-]+)\.(\d+)/.exec(v);
    if (!m) { $('gate-msg').textContent = "That isn't a sign-in code."; return; }
    signInWithToken(m[1], +m[2]);
  };

  const back = takeOAuthReturn();
  if (back?.error) {
    // prompt=none fails when the app was never approved: ask properly once.
    if (/consent|interaction|login_required/i.test(back.error)) {
      const q = new URLSearchParams({ client_id: DISCORD_APP_ID, response_type: 'token', redirect_uri: redirectUri(), scope: 'identify', state: newId() + (isStandalone() ? 'p' : 'b') });
      localStorage.setItem(STATE_KEY, q.get('state'));
      location.href = `https://discord.com/oauth2/authorize?${q}`;
      return;
    }
    setGate('signin', back.error);
    return;
  }
  if (back?.token) {
    if (back.fromApp && !isStandalone()) {
      // iPhone sent the sign-in to Safari, whose storage the home screen app can't see. Hand it over.
      pendingHandoff = `${SIGNIN_PREFIX}${back.token}.${back.exp}`;
      setGate('handoff');
      return;
    }
    signInWithToken(back.token, back.exp);
    return;
  }
  if (auth && auth.exp < Date.now() + 60_000) { auth = null; localStorage.removeItem(AUTH_KEY); }
  checkDoor(false);
}

// =====================================================================
// YouTube Data API (search, playlists). Playback is YouTube's own player.
// =====================================================================

const effectiveKey = () => (lib.ownKey || CFG.apiKey || '').trim();

class YtError extends Error {}

async function yt(path) {
  const key = effectiveKey();
  if (!key) throw new YtError('Search needs a key. Paste a song link instead, or add a key in Setup.');
  let r;
  try { r = await fetch(`https://www.googleapis.com/youtube/v3/${path}&key=${encodeURIComponent(key)}`); }
  catch { throw new YtError("Couldn't connect. Check your internet connection."); }
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const reason = j?.error?.errors?.[0]?.reason || '';
  if (/quota/i.test(reason)) throw new YtError("Today's search limit is used up. It resets at midnight Pacific time. Links still work.");
  if (/keyInvalid|badRequest/i.test(reason)) throw new YtError('The search key was refused. Check it in Setup.');
  if (/forbidden|referer|ipRefererBlocked|accessNotConfigured/i.test(reason) || r.status === 403) throw new YtError('The search key is not allowed from this page.');
  if (r.status === 404) throw new YtError("That playlist doesn't exist or is private.");
  throw new YtError(`YouTube answered ${r.status}.`);
}

async function ytVideos(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const j = await yt(`videos?part=snippet,contentDetails,status&id=${batch.join(',')}`);
    const byId = new Map();
    for (const v of j.items || []) {
      if (v.status && v.status.embeddable === false) continue;
      const { artist, title } = parseTitle(v.snippet?.title, v.snippet?.channelTitle);
      byId.set(v.id, { id: v.id, title, artist, dur: parseDuration(v.contentDetails?.duration) });
    }
    for (const id of batch) if (byId.has(id)) out.push(byId.get(id));
  }
  return out;
}

async function ytSearch(q) {
  const j = await yt(`search?part=snippet&type=video&videoEmbeddable=true&videoSyndicated=true&videoCategoryId=10&maxResults=25&q=${encodeURIComponent(q)}`);
  return ytVideos((j.items || []).map(i => i.id?.videoId).filter(isVideoId));
}

async function ytPlaylist(id) {
  const meta = await yt(`playlists?part=snippet&id=${encodeURIComponent(id)}`);
  const title = meta.items?.[0]?.snippet?.title;
  if (!title) throw new YtError("That playlist doesn't exist or is private.");
  const ids = [];
  let page = '';
  do {
    const j = await yt(`playlistItems?part=contentDetails&maxResults=50&playlistId=${encodeURIComponent(id)}${page ? '&pageToken=' + encodeURIComponent(page) : ''}`);
    for (const it of j.items || []) if (isVideoId(it.contentDetails?.videoId)) ids.push(it.contentDetails.videoId);
    page = j.nextPageToken || '';
  } while (page && ids.length < 1000);
  return { title, tracks: await ytVideos([...new Set(ids)]) };
}

/** One video from a link, without spending search quota. */
async function videoFromLink(id) {
  try {
    const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(watchUrl(id))}`);
    if (r.status === 401 || r.status === 403) return { blocked: true };
    if (r.ok) {
      const j = await r.json();
      const { artist, title } = parseTitle(j.title, j.author_name);
      return { track: { id, title, artist, dur: 0 } };
    }
  } catch { /* the page may not be allowed to ask; fall back below */ }
  if (effectiveKey()) {
    try { const [t] = await ytVideos([id]); if (t) return { track: t }; return { blocked: true }; } catch { /* fall through */ }
  }
  return { track: { id, title: 'YouTube video', artist: 'Loading name…', dur: 0 } }; // filled in when it plays
}

// Search cache: the same search twice costs nothing.
const CACHE_KEY = 's44.searchCache';
const searchCache = readJson(CACHE_KEY) || {};
function cacheGet(q) {
  const e = searchCache[q.toLowerCase()];
  return e && Date.now() - e.at < 7 * 864e5 ? e.tracks : null;
}
function cachePut(q, tracks) {
  searchCache[q.toLowerCase()] = { at: Date.now(), tracks };
  const keys = Object.keys(searchCache);
  if (keys.length > 300) keys.sort((a, b) => searchCache[a].at - searchCache[b].at).slice(0, keys.length - 300).forEach(k => delete searchCache[k]);
  writeJson(CACHE_KEY, searchCache);
}

// =====================================================================
// Player: YouTube's IFrame player, always visible on the deck (200×200).
// =====================================================================

let player = null, playerReady = false, pendingLoad = null;
let ytState = -1, wantPlay = false, hintTimer = 0, errorRun = 0;
let curPos = 0, curDur = 0, dragging = false, listenedFrom = 0, listenedSec = 0;

function loadPlayerApi() {
  if (window.YT || document.querySelector('script[data-yt]')) return;
  window.onYouTubeIframeAPIReady = () => {
    player = new YT.Player('player', {
      width: 200, height: 200,
      playerVars: { playsinline: 1, controls: 1, rel: 0, fs: 0, iv_load_policy: 3, enablejsapi: 1, origin: location.origin },
      events: {
        onReady: () => {
          playerReady = true;
          if (pendingLoad) { const p = pendingLoad; pendingLoad = null; loadIntoPlayer(p.id, p.autoplay); }
        },
        onStateChange: e => onPlayerState(e.data),
        onError: e => onPlayerError(e.data),
      },
    });
  };
  const s = document.createElement('script');
  s.src = 'https://www.youtube.com/iframe_api';
  s.dataset.yt = '1';
  s.onerror = () => toast("Couldn't load YouTube's player. Check your internet connection.");
  document.head.appendChild(s);
}

function loadIntoPlayer(id, autoplay) {
  $('player-slot').classList.add('has-video');
  if (!playerReady) { pendingLoad = { id, autoplay }; return; }
  if (autoplay) player.loadVideoById(id); else player.cueVideoById(id);
  wantPlay = autoplay;
  clearTimeout(hintTimer);
  if (autoplay) {
    hintTimer = setTimeout(() => { if (wantPlay && ytState !== 1 && ytState !== 3) $('tap-hint').hidden = false; }, 2500);
  }
}

function onPlayerState(s) {
  ytState = s;
  if (s === 1) {
    $('tap-hint').hidden = true;
    errorRun = 0;
    fillFromPlayer();
  }
  if (s === 0) {
    recordListen(true);
    if (sleep.endOfSong) { stopForSleep(); return; }
    next(true);
  }
  renderDeck();
}

function onPlayerError(code) {
  const t = currentTrack();
  const why = code === 100 ? 'was removed or is private' : code === 101 || code === 150 ? "can't be played outside YouTube" : "couldn't be played";
  toast(`"${t?.title || 'This song'}" ${why}. Skipping.`);
  if (++errorRun >= 5) { errorRun = 0; return; }
  setTimeout(() => next(true), 1500);
}

/** Songs added from a link get their real name and length once YouTube loads them. */
function fillFromPlayer() {
  const t = currentTrack();
  if (!t || !player?.getVideoData) return;
  const d = player.getVideoData();
  if (d?.video_id !== t.id) return;
  let changed = false;
  if (t.artist === 'Loading name…' && d.title) {
    const p = parseTitle(d.title, d.author);
    for (const list of allTrackLists()) for (const x of list) if (x.id === t.id && x.artist === 'Loading name…') { x.title = p.title; x.artist = p.artist; }
    changed = true;
  }
  const dur = Math.round(player.getDuration?.() || 0);
  if (!t.dur && dur > 0) { for (const list of allTrackLists()) for (const x of list) if (x.id === t.id && !x.dur) x.dur = dur; changed = true; }
  if (changed) { save(); renderNow(); loadLyrics(t); }
}

function allTrackLists() {
  return [lib.queue.items, lib.liked, ...lib.playlists.map(p => p.tracks)];
}

setInterval(() => {
  if (!playerReady || !player?.getCurrentTime) return;
  const playing = ytState === 1;
  curPos = player.getCurrentTime() || 0;
  curDur = player.getDuration() || currentTrack()?.dur || 0;
  if (playing) {
    if (listenedFrom === 0) listenedFrom = Date.now();
    listenedSec += 0.25;
  }
  renderTime();
  syncLyrics();
  if (sleep.at && Date.now() >= sleep.at) stopForSleep();
}, 250);

function recordListen(finished) {
  const t = currentTrack();
  if (t && (listenedSec >= 20 || finished)) {
    lib.history.push({ id: t.id, title: t.title, artist: t.artist, at: listenedFrom || Date.now(), sec: Math.round(listenedSec) });
    if (lib.history.length > 3000) lib.history.splice(0, lib.history.length - 3000);
    save();
  }
  listenedSec = 0;
  listenedFrom = 0;
}

// ---------- Queue ----------

const Q = lib.queue;
const currentTrack = () => Q.items[Q.pos] || null;

function playCurrent(autoplay = true) {
  const t = currentTrack();
  if (!t) return;
  loadIntoPlayer(t.id, autoplay);
  curPos = 0;
  curDur = t.dur;
  save();
  renderNow();
  renderQueue();
  markCurrent();
  loadLyrics(t);
}

function playContext(list, index, shuffle = lib.shuffle) {
  if (!list.length) return;
  recordListen(false);
  const items = list.map(copyTrack);
  if (shuffle) {
    const first = items[index] || items[0];
    Q.items = [first, ...shuffled(items.filter((_, i) => i !== index))];
    Q.pos = 0;
  } else {
    Q.items = items;
    Q.pos = Math.max(0, Math.min(index, items.length - 1));
  }
  playCurrent();
}

function next(auto = false) {
  if (!Q.items.length) return;
  if (!auto) recordListen(false);
  if (auto && lib.repeat === 'one') { player?.seekTo(0, true); player?.playVideo(); return; }
  if (Q.pos + 1 < Q.items.length) Q.pos++;
  else if (lib.repeat === 'all') Q.pos = 0;
  else { if (auto) { wantPlay = false; renderDeck(); } else toast('End of the queue'); return; }
  playCurrent();
}

function prev() {
  if (!Q.items.length) return;
  if (curPos > 3 || Q.pos === 0) { player?.seekTo(0, true); return; }
  recordListen(false);
  Q.pos--;
  playCurrent();
}

function playPause() {
  if (!currentTrack()) { nav('search'); return; }
  if (!playerReady) { toast('The player is still loading…'); return; }
  if (ytState === 1 || ytState === 3) { wantPlay = false; player.pauseVideo(); }
  else {
    wantPlay = true;
    const loaded = player.getVideoData?.()?.video_id;
    if (loaded !== currentTrack().id) loadIntoPlayer(currentTrack().id, true);
    else player.playVideo();
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { if (wantPlay && ytState !== 1 && ytState !== 3) $('tap-hint').hidden = false; }, 2500);
  }
}

function addNext(t) {
  if (!currentTrack()) { playContext([t], 0, false); return; }
  Q.items.splice(Q.pos + 1, 0, copyTrack(t));
  save(); renderQueue(); renderDeck();
  toast('Playing next');
}

function addLast(t) {
  if (!currentTrack()) { playContext([t], 0, false); return; }
  Q.items.push(copyTrack(t));
  save(); renderQueue(); renderDeck();
  toast('Added to queue');
}

function removeFromQueue(i) {
  if (i === Q.pos) { toast("That's playing now"); return; }
  Q.items.splice(i, 1);
  if (i < Q.pos) Q.pos--;
  save(); renderQueue(); renderDeck();
}

function toggleShuffle() {
  lib.shuffle = !lib.shuffle;
  if (lib.shuffle && Q.pos >= 0) Q.items = [...Q.items.slice(0, Q.pos + 1), ...shuffled(Q.items.slice(Q.pos + 1))];
  save(); renderDeck(); renderQueue();
  toast(lib.shuffle ? 'Shuffle on' : 'Shuffle off');
}

function cycleRepeat() {
  lib.repeat = { off: 'all', all: 'one', one: 'off' }[lib.repeat] || 'off';
  save(); renderDeck();
  toast({ off: 'Repeat off', all: 'Repeat all', one: 'Repeat this song' }[lib.repeat]);
}

// ---------- Likes and playlists ----------

const isLiked = id => lib.liked.some(t => t.id === id);

function toggleLike(t) {
  if (!t) return;
  const i = lib.liked.findIndex(x => x.id === t.id);
  if (i >= 0) lib.liked.splice(i, 1); else lib.liked.unshift(copyTrack(t));
  save();
  toast(i >= 0 ? 'Removed from Liked Songs' : 'Added to Liked Songs');
  renderDeck(); renderLibrary(); renderHome();
  if (view.page === 'list') renderList();
}

function createPlaylist(name) {
  const base = name || 'My playlist';
  let n = base, k = 2;
  while (lib.playlists.some(p => p.name === n)) n = `${base} ${k++}`;
  const p = { id: newId(), name: n, created: Date.now(), tracks: [] };
  lib.playlists.unshift(p);
  save();
  return p;
}

function addToPlaylist(t, p) {
  p ??= createPlaylist();
  if (p.tracks.some(x => x.id === t.id)) { toast(`Already in ${p.name}`); return; }
  p.tracks.push(copyTrack(t));
  save();
  toast(`Added to ${p.name}`);
  renderLibrary(); renderHome();
  if (view.page === 'list') renderList();
}

// =====================================================================
// Pages
// =====================================================================

const view = { page: 'home', list: null, history: [] }; // list: { kind, id }
const rowCtx = new Map(); // container id -> { kind, tracks }

function nav(page, push = true) {
  if (push && view.page !== page) view.history.push(view.page);
  view.page = page;
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.dataset.page === page));
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.nav === page));
  $('pages').scrollTop = 0;
  if (page === 'home') renderHome();
  if (page === 'library') renderLibrary();
  if (page === 'queue') renderQueue();
  if (page === 'lyrics') renderLyrics();
  if (page === 'setup') renderSetup();
  if (page === 'stats') renderStats();
  if (page === 'admin') { if (role !== 'admin') { nav('home', false); return; } renderAdmin(); }
}

function showIf(name, on) {
  document.querySelectorAll(`[data-show="${name}"]`).forEach(el => (el.hidden = !on));
}

function rowHtml(t, i, opts = {}) {
  const cur = currentTrack()?.id === t.id && (opts.queueIndex === undefined || opts.queueIndex === Q.pos);
  const grip = opts.grip ? '<button class="grip" data-grip aria-label="Drag to move">≡</button>' : '';
  const count = opts.count ? `<span class="count">${opts.count}×</span>` : '';
  return `<div class="trk${cur ? ' current' : ''}" data-i="${i}">${grip}${count}
    <img class="thumb" loading="lazy" src="${thumb(t.id)}" alt="" onerror="this.style.visibility='hidden'">
    <div class="meta"><b>${esc(t.title)}</b><small>${esc(t.artist)}${isLiked(t.id) ? ' · ♥' : ''}</small></div>
    <span class="time">${t.dur ? formatTime(t.dur) : ''}</span>
    <button class="more" data-more="${i}" aria-label="More">⋯</button>
  </div>`;
}

function renderRows(containerId, kind, tracks, extra = {}) {
  rowCtx.set(containerId, { kind, tracks, ...extra });
  const offset = extra.offset || 0;
  $(containerId).innerHTML = tracks.map((t, i) => rowHtml(t, i, kind === 'queue'
    ? { queueIndex: i + offset, grip: containerId === 'queue-rows' }
    : { count: extra.counts?.[i] })).join('');
}

function markCurrent() {
  for (const [id, ctx] of rowCtx) {
    const el = $(id);
    if (!el) continue;
    el.querySelectorAll('.trk').forEach(r => {
      const i = +r.dataset.i;
      const t = ctx.tracks[i];
      const cur = t && currentTrack()?.id === t.id && (ctx.kind !== 'queue' || i + (ctx.offset || 0) === Q.pos);
      r.classList.toggle('current', !!cur);
    });
  }
}

// Tiles (cartridges)

const likedTile = () => ({ kind: 'liked', name: 'Liked Songs', sub: songs(lib.liked.length), glyph: '♥' });
const historyTile = () => ({ kind: 'history', name: 'Recently played', sub: 'Your history', glyph: '◷' });
const playlistTile = p => ({ kind: 'playlist', id: p.id, name: p.name, sub: songs(p.tracks.length), glyph: '♫' });
const sharedTile = s => ({ kind: 'shared', id: s.id, name: s.name, sub: `By ${s.by || 'admin'} · ${songs(s.tracks.length)}`, glyph: '⇪' });
const sharedLists = () => online?.shared || [];

function renderTiles(containerId, tiles) {
  const el = $(containerId);
  el.innerHTML = tiles.map((t, i) => `<button class="tile" data-tile="${i}">
    <div class="reels"><span>${t.glyph}</span><span><i></i><i></i></span></div>
    <div class="sticker">${esc(t.name)}</div>
    <div class="sub">${esc(t.sub)}</div></button>`).join('');
  el._tiles = tiles;
}

function tracksFor(kind, id) {
  if (kind === 'liked') return lib.liked;
  if (kind === 'history') return recentTracks(200);
  if (kind === 'playlist') return lib.playlists.find(p => p.id === id)?.tracks || [];
  if (kind === 'shared') return sharedLists().find(s => s.id === id)?.tracks || [];
  return [];
}

function recentTracks(n) {
  const seen = new Set(), out = [];
  for (let i = lib.history.length - 1; i >= 0 && out.length < n; i--) {
    const h = lib.history[i];
    if (seen.has(h.id)) continue;
    seen.add(h.id);
    out.push({ id: h.id, title: h.title, artist: h.artist, dur: lib.liked.find(t => t.id === h.id)?.dur || 0 });
  }
  return out;
}

function onRepeat() {
  const since = Date.now() - 30 * 864e5;
  const count = new Map();
  for (const h of lib.history) if (h.at >= since) count.set(h.id, (count.get(h.id) || 0) + 1);
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
    .map(([id]) => recentTracks(500).find(t => t.id === id)).filter(Boolean);
}

function renderHome() {
  const h = new Date().getHours();
  $('greeting').textContent = h < 5 ? 'UP LATE' : h < 12 ? 'GOOD MORNING' : h < 18 ? 'GOOD AFTERNOON' : 'GOOD EVENING';
  const shared = sharedLists();
  showIf('hasShared', shared.length > 0);
  renderTiles('home-shared', shared.slice(0, 4).map(sharedTile));
  renderTiles('home-tiles', [likedTile(), ...lib.playlists.slice(0, 5).map(playlistTile)]);
  const rep = onRepeat();
  showIf('hasRepeat', rep.length > 0);
  renderRows('home-repeat', 'home', rep);
  const rec = recentTracks(10);
  showIf('hasRecent', rec.length > 0);
  renderRows('home-recent', 'home', rec);
}

function renderLibrary() {
  const shared = sharedLists();
  showIf('hasShared', shared.length > 0);
  renderTiles('lib-shared', shared.map(sharedTile));
  renderTiles('lib-tiles', [likedTile(), ...lib.playlists.map(playlistTile), historyTile()]);
}

function openTile(t) {
  view.list = { kind: t.kind, id: t.id };
  renderList();
  nav('list');
}

function renderList() {
  const l = view.list;
  if (!l) return;
  const tracks = tracksFor(l.kind, l.id);
  const p = l.kind === 'playlist' ? lib.playlists.find(x => x.id === l.id) : null;
  const s = l.kind === 'shared' ? sharedLists().find(x => x.id === l.id) : null;
  const name = l.kind === 'liked' ? 'Liked Songs' : l.kind === 'history' ? 'Recently played' : (p || s)?.name || '';
  $('list-label').textContent = l.kind === 'shared' ? `SHARED BY ${(s?.by || 'ADMIN').toUpperCase()}` : l.kind === 'history' ? 'HISTORY' : 'PLAYLIST';
  const title = $('list-title');
  title.value = name;
  title.readOnly = !p;
  const secs = tracks.reduce((a, t) => a + (t.dur || 0), 0);
  $('list-sub').textContent = tracks.length ? `${songs(tracks.length)} · ${secs >= 3600 ? `${Math.floor(secs / 3600)} hr ${Math.floor(secs % 3600 / 60)} min` : `${Math.floor(secs / 60)} min`}` : 'No songs yet';
  const img = $('list-cover');
  img.hidden = !tracks.length || l.kind === 'liked' || l.kind === 'history';
  if (!img.hidden) img.src = bigThumb(tracks[0].id);
  $('list-glyph').textContent = { liked: '♥', history: '◷', shared: '⇪' }[l.kind] || '♫';
  $('list-save').hidden = l.kind !== 'shared';
  $('list-erase').hidden = !p;
  const pub = $('list-publish');
  pub.hidden = role !== 'admin' || !(p || s);
  pub.textContent = s || (p && sharedLists().some(x => x.id === p.id)) ? 'UNPUBLISH' : 'PUBLISH';
  $('list-empty').hidden = tracks.length > 0;
  renderRows('list-rows', l.kind === 'playlist' || l.kind === 'liked' ? l.kind : 'list', tracks, { listId: l.id });
}

function renderQueue() {
  const cur = currentTrack();
  showIf('hasNow', !!cur);
  renderRows('queue-now', 'queue', cur ? [cur] : [], { offset: Q.pos });
  const up = Q.items.slice(Q.pos + 1);
  const secs = up.reduce((a, t) => a + (t.dur || 0), 0);
  $('queue-head').textContent = up.length ? `NEXT UP · ${songs(up.length)} · ${Math.round(secs / 60)} MIN` : 'NEXT UP';
  $('queue-empty').hidden = up.length > 0;
  $('queue-drag-hint').hidden = up.length < 2;
  $('queue-sleep').textContent = sleepLabel();
  renderRows('queue-rows', 'queue', up, { offset: Q.pos + 1 });
}

function renderSetup() {
  bindUser();
  const own = !!lib.ownKey;
  $('key-status').textContent = own ? 'Using your own key.' : CFG.apiKey ? 'Search is built in. You can add your own key if the daily limit runs out.' : 'No search key in this build. Song and playlist links still work.';
  $('key-input').value = lib.ownKey;
  $('setup-version').textContent = `S44 MP MOBILE · ${CFG.version || 'dev'}`;
}

// ---------- Deck ----------

function renderNow() {
  const t = currentTrack();
  $('now-title').textContent = t ? t.title : 'Nothing playing';
  $('now-artist').textContent = t ? t.artist : 'Search for a song to start';
  renderDeck();
}

function renderDeck() {
  const t = currentTrack();
  const playing = ytState === 1 || ytState === 3;
  $('play-glyph').textContent = playing ? '❚❚' : '▶';
  $('led-play').classList.toggle('on', ytState === 1);
  $('lcd-state').textContent = ytState === 1 ? 'PLAY' : ytState === 3 ? 'LOAD' : t ? 'PAUSE' : 'STOP';
  $('lcd-counter').textContent = t ? `TRK ${String(Q.pos + 1).padStart(2, '0')}/${String(Q.items.length).padStart(2, '0')}` : 'TRK --/--';
  $('flag-shuf').classList.toggle('on', lib.shuffle);
  $('flag-rpt').classList.toggle('on', lib.repeat !== 'off');
  $('flag-rpt').textContent = lib.repeat === 'one' ? 'RPT 1' : 'RPT';
  $('flag-like').classList.toggle('on', !!t && isLiked(t.id));
  $('flag-sleep').classList.toggle('on', !!(sleep.at || sleep.endOfSong));
  $('k-shuf').classList.toggle('on', lib.shuffle);
  $('k-rpt').classList.toggle('on', lib.repeat !== 'off');
  $('k-like').classList.toggle('on', !!t && isLiked(t.id));
}

function renderTime() {
  $('lcd-time').textContent = formatTime(curPos);
  $('pos').textContent = formatTime(curPos);
  $('dur').textContent = formatTime(curDur);
  if (!dragging) {
    const v = curDur > 0 ? Math.round(curPos / curDur * 1000) : 0;
    $('seek').value = v;
    $('seek').style.setProperty('--p', v / 10 + '%');
  }
}

// ---------- Lyrics ----------

const lyricsCache = new Map();
let lyrics = { id: '', lines: [], plain: '', msg: 'Play a song to see its lyrics.' };
let lyricIdx = -2;

async function loadLyrics(t) {
  if (!t) return;
  if (lyrics.id === t.id && lyricsCache.has(t.id)) return;
  lyrics = { id: t.id, lines: [], plain: '', msg: 'Looking for lyrics…' };
  lyricIdx = -2;
  renderLyrics();
  let hit = lyricsCache.get(t.id);
  if (hit === undefined) {
    try {
      const q = (u) => fetch(u).then(r => (r.ok ? r.json() : null)).catch(() => null);
      const e = encodeURIComponent;
      hit = null;
      if (t.dur > 0) {
        const exact = await q(`https://lrclib.net/api/get?artist_name=${e(t.artist)}&track_name=${e(t.title)}&duration=${t.dur}`);
        if (exact && (exact.instrumental || exact.syncedLyrics || exact.plainLyrics)) hit = exact;
      }
      if (!hit) {
        let hits = await q(`https://lrclib.net/api/search?artist_name=${e(t.artist)}&track_name=${e(t.title)}`);
        if (!hits?.length) hits = await q(`https://lrclib.net/api/search?q=${e(t.artist + ' ' + t.title)}`);
        hit = pickLyrics(hits, t.dur);
      }
    } catch { hit = null; }
    lyricsCache.set(t.id, hit);
  }
  if (currentTrack()?.id !== t.id) return;
  lyrics = {
    id: t.id,
    lines: parseLrc(hit?.syncedLyrics),
    plain: hit?.plainLyrics || '',
    msg: !hit ? 'No lyrics found for this song.' : hit.instrumental ? 'Instrumental.' : '',
  };
  lyricIdx = -2;
  renderLyrics();
}

function renderLyrics() {
  $('lyrics-msg').textContent = lyrics.msg;
  $('lyrics-msg').hidden = !lyrics.msg;
  const box = $('lyrics');
  if (lyrics.lines.length) {
    box.className = 'lyrics';
    box.innerHTML = lyrics.lines.map(l => `<p>${esc(l.text) || '♪'}</p>`).join('');
  } else {
    box.className = 'lyrics plain';
    box.innerHTML = lyrics.plain ? lyrics.plain.split('\n').map(l => `<p>${esc(l) || '&nbsp;'}</p>`).join('') : '';
  }
  lyricIdx = -2;
  syncLyrics();
}

function syncLyrics() {
  const idx = lyrics.lines.length ? lyricIndexAt(lyrics.lines, curPos) : -1;
  if (idx === lyricIdx) return;
  lyricIdx = idx;
  $('lcd-lyric').textContent = idx >= 0 ? (lyrics.lines[idx].text ? '♪ ' + lyrics.lines[idx].text : '') : '';
  const ps = $('lyrics').querySelectorAll('p');
  if (!lyrics.lines.length) return;
  ps.forEach((p, i) => { p.classList.toggle('active', i === idx); p.classList.toggle('past', i < idx); });
  if (view.page === 'lyrics' && ps[idx]) {
    const pages = $('pages');
    const target = ps[idx].offsetTop - pages.clientHeight / 3;
    pages.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  }
}

// ---------- Search and loading ----------

let searchSeq = 0;

async function doSearch(q) {
  q = q.trim();
  if (!q) return;
  if (await tryLoadShared(q)) { $('search-q').value = ''; return; }
  const listId = parsePlaylistId(q);
  if (listId && !(q.includes('v=') && parseVideoId(q))) { await importPlaylist(listId); return; }
  nav('search');
  const seq = ++searchSeq;
  const msg = $('search-msg');
  msg.textContent = 'Searching…';
  let found = [];
  try {
    const vid = parseVideoId(q);
    if (vid && (q.includes('/') || q.length === 11)) {
      const r = await videoFromLink(vid);
      found = r.track ? [r.track] : [];
      msg.textContent = r.blocked ? "That video can't be played here. It may be private or blocked from embedding." : '';
    } else {
      found = cacheGet(q);
      if (!found) { found = await ytSearch(q); cachePut(q, found); }
      msg.textContent = found.length ? '' : `Nothing found for "${q}".`;
    }
  } catch (e) {
    if (seq !== searchSeq) return;
    msg.textContent = e instanceof YtError ? e.message : "Couldn't connect. Check your internet connection.";
  }
  if (seq !== searchSeq) return;
  renderRows('search-rows', 'search', found);
}

async function tryLoadShared(text) {
  if (hasTransfer(text)) { await importTransfer(text); return true; }
  const code = await decodeShareCode(text);
  if (code) { addLoaded(code.name, code.tracks); return true; }
  const ids = parseQueueLink(text);
  if (!ids) return false;
  if (!effectiveKey()) { toast('Loading a queue link needs a search key. Add one in Setup.'); return true; }
  try {
    const tracks = await ytVideos(ids);
    if (!tracks.length) toast('None of those songs can be played here.');
    else addLoaded('Shared queue', tracks);
  } catch (e) { toast(e instanceof YtError ? e.message : "Couldn't connect."); }
  return true;
}

function addLoaded(name, tracks) {
  const p = createPlaylist(name);
  p.tracks = tracks.map(copyTrack);
  save();
  toast(`Loaded "${p.name}" with ${songs(tracks.length)}.`);
  openTile(playlistTile(p));
}

async function importPlaylist(listId) {
  const btn = $('load-btn');
  btn.disabled = true;
  btn.textContent = '…';
  try {
    const { title, tracks } = await ytPlaylist(listId);
    let p = lib.playlists.find(x => x.ytList === listId);
    const existed = !!p;
    p ??= createPlaylist(title);
    p.ytList = listId;
    p.tracks = tracks;
    save();
    toast(existed ? `Updated "${title}": ${songs(tracks.length)}.` : `Loaded "${title}" with ${songs(tracks.length)}.`);
    openTile(playlistTile(p));
  } catch (e) {
    toast(e instanceof YtError ? e.message : "Couldn't connect. Check your internet connection.");
  } finally {
    btn.disabled = false;
    btn.textContent = 'LOAD';
  }
}

async function doLoad(text) {
  text = text.trim();
  if (!text) return;
  if (await tryLoadShared(text)) { $('load-q').value = ''; return; }
  const listId = parsePlaylistId(text);
  if (!listId) { toast('Paste a playlist link (it has list= in it) or an S44 share code.'); return; }
  $('load-q').value = '';
  await importPlaylist(listId);
}

// ---------- Song menu ----------

function openSheet(title, sub, items) {
  $('sheet-title').textContent = title;
  $('sheet-sub').textContent = sub;
  const box = $('sheet-items');
  box.innerHTML = items.map((it, i) => `<button class="sheet-item" data-s="${i}">${esc(it.label)}</button>`).join('');
  box.onclick = e => {
    const b = e.target.closest('[data-s]');
    if (!b) return;
    const it = items[+b.dataset.s];
    closeSheet();
    it.run();
  };
  $('sheet').hidden = false;
  $('sheet-bg').hidden = false;
}
function closeSheet() { $('sheet').hidden = true; $('sheet-bg').hidden = true; }

function songMenu(ctx, i) {
  const t = ctx.tracks[i];
  if (!t) return;
  const items = [
    { label: 'Play next', run: () => addNext(t) },
    { label: 'Add to queue', run: () => addLast(t) },
    { label: isLiked(t.id) ? 'Remove from Liked Songs' : 'Add to Liked Songs', run: () => toggleLike(t) },
    { label: 'Add to playlist…', run: () => openSheet('Add to playlist', t.title, [
      { label: '+ New playlist', run: () => addToPlaylist(t, null) },
      ...lib.playlists.map(p => ({ label: p.name, run: () => addToPlaylist(t, p) })),
    ]) },
    { label: 'Copy YouTube link', run: () => copyText(watchUrl(t.id), 'Link copied') },
    { label: 'Open in YouTube', run: () => window.open(watchUrl(t.id), '_blank', 'noopener') },
  ];
  if (ctx.kind === 'playlist') items.push({ label: 'Remove from this playlist', run: () => {
    const p = lib.playlists.find(x => x.id === ctx.listId);
    if (!p) return;
    p.tracks = p.tracks.filter(x => x.id !== t.id);
    save(); renderList(); toast(`Removed from ${p.name}`);
  } });
  if (ctx.kind === 'liked') items.push({ label: 'Remove from Liked Songs', run: () => toggleLike(t) });
  if (ctx.kind === 'queue') items.push({ label: 'Remove from queue', run: () => removeFromQueue(i + (ctx.offset || 0)) });
  openSheet(t.title, t.artist, items);
}


// =====================================================================
// Sleep timer
// =====================================================================

const sleep = { at: 0, endOfSong: false };

function sleepLabel() {
  if (sleep.endOfSong) return 'SLEEP: END OF SONG';
  if (sleep.at) return `SLEEP: ${Math.max(1, Math.ceil((sleep.at - Date.now()) / 60000))} MIN`;
  return 'SLEEP: OFF';
}

function setSleep(min) {
  sleep.endOfSong = min === -1;
  sleep.at = min > 0 ? Date.now() + min * 60000 : 0;
  renderDeck(); renderQueue();
  toast(min === 0 ? 'Sleep timer off' : min === -1 ? 'Music stops after this song' : `Music stops in ${min} minutes`);
}

function stopForSleep() {
  sleep.at = 0;
  sleep.endOfSong = false;
  wantPlay = false;
  if (playerReady && (ytState === 1 || ytState === 3)) player.pauseVideo();
  renderDeck(); renderQueue();
  toast('Sleep timer: music stopped. Good night.');
}

setInterval(() => { if (sleep.at && view.page === 'queue') $('queue-sleep').textContent = sleepLabel(); }, 20000);

// =====================================================================
// Library transfer
// =====================================================================

async function importTransfer(text) {
  const d = await decodeTransfer(text);
  if (!d) { toast('That transfer code is damaged. Copy it again.'); return; }
  if (!confirm(`Add ${d.liked.length} liked songs, ${d.playlists.length} playlists and ${d.history.length} plays to this phone? Nothing here gets deleted.`)) return;
  const sum = mergeTransfer(lib, d, newId);
  save();
  renderHome(); renderLibrary();
  toast(transferSummary(sum));
}

// =====================================================================
// Stats
// =====================================================================

let statsPeriod = 'month';

function renderStats() {
  document.querySelectorAll('#stats-period button').forEach(b => b.classList.toggle('on', b.dataset.period === statsPeriod));
  const st = buildStats(lib.history, periodStart(statsPeriod));
  $('st-min').textContent = st.minutes.toLocaleString();
  $('st-plays').textContent = st.plays.toLocaleString();
  $('st-days').textContent = st.days;
  $('stats-empty').hidden = st.plays > 0;
  const max = st.artists[0]?.plays || 1;
  $('st-artists').innerHTML = st.artists.map(a => `<div class="bar"><span>${esc(a.name)}</span><i style="width:${Math.max(4, a.plays / max * 120)}px"></i><small>${a.plays} · ${a.minutes} min</small></div>`).join('');
  const list = st.songs.map(x => ({ id: x.id, title: x.title, artist: x.artist, dur: lib.liked.find(t => t.id === x.id)?.dur || 0 }));
  renderRows('st-songs', 'home', list, { counts: st.songs.map(x => x.plays) });
}

// =====================================================================
// Admin (same gist and file formats as the Windows Admin tab)
// =====================================================================

const GH_KEY = 's44.ghToken';
const ghToken = () => localStorage.getItem(GH_KEY) || '';
let adminBusy = false;

async function gh(method, path, token, body) {
  const r = await fetch(`https://api.github.com${path}`, {
    method,
    headers: Object.assign({ Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      token ? { Authorization: `Bearer ${token}` } : {}, body ? { 'Content-Type': 'application/json' } : {}),
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.ok) return r.json();
  const text = await r.text().catch(() => '');
  if (r.status === 401) throw new Error('GitHub didn\'t accept the token. Make a new one with the "gist" permission.');
  if (r.status === 403 && /rate limit/i.test(text)) throw new Error("GitHub's hourly limit was hit. Try again later.");
  if (r.status === 403 || r.status === 404) throw new Error('The token can\'t write gists. It needs the "gist" permission.');
  throw new Error(`GitHub answered ${r.status}.`);
}

async function checkToken(token) {
  const me = await gh('GET', '/user', token);
  if (String(me.login).toLowerCase() !== GITHUB_OWNER.toLowerCase())
    throw new Error(`That token belongs to GitHub account "${me.login}". Use a token from "${GITHUB_OWNER}".`);
}

/** Reads the newest copy, applies the change, writes only the files that changed. */
async function editGist(change, done) {
  const token = ghToken();
  if (!token) { toast('Connect GitHub first (A1).'); return false; }
  if (adminBusy) return false;
  adminBusy = true;
  renderAdmin();
  try {
    await checkToken(token);
    const fresh = await fetchOnline().catch(() => null);
    const state = {
      access: structuredClone(fresh?.access || online?.access || { admins: BUILT_IN_ADMINS.map(id => ({ id, name: 'Admin' })), allowed: [] }),
      shared: structuredClone(fresh?.shared || online?.shared || []),
    };
    const files = change(state);
    const gistId = fresh?.gistId || online?.gistId || null;
    const body = { description: GIST_DESCRIPTION, files: {} };
    if (files.access || !gistId) body.files[ACCESS_FILE] = { content: accessToJson(state.access) };
    if (files.shared) body.files[SHARED_FILE] = { content: sharedToJson(state.shared) };
    if (files.update) body.files[UPDATE_FILE] = { content: files.update };
    let id = gistId;
    if (gistId) await gh('PATCH', `/gists/${encodeURIComponent(gistId)}`, token, body);
    else id = (await gh('POST', '/gists', token, Object.assign(body, { public: true }))).id;
    online = { at: Date.now(), gistId: id, access: state.access, shared: state.shared,
      update: files.update ? parseUpdate(files.update) : (fresh?.update ?? online?.update ?? null) };
    writeJson(ACCESS_KEY, online);
    toast(done);
    return true;
  } catch (e) {
    toast(e instanceof TypeError ? "Couldn't reach GitHub. Check your internet connection." : e.message);
    return false;
  } finally {
    adminBusy = false;
    renderAdmin(); renderHome(); renderLibrary();
    if (view.page === 'list') renderList();
  }
}

function renderAdmin() {
  if (role !== 'admin') return;
  const has = !!ghToken();
  $('gh-status').textContent = has ? 'Connected. Changes save straight to the list.' : 'Not connected yet.';
  $('gh-connect').hidden = has;
  $('gh-forget').hidden = !has;
  const acc = online?.access;
  $('members-status').textContent = online?.gistId
    ? `Live list · ${(acc?.admins.length || 0) + (acc?.allowed.length || 0)} people. Members get changes when they reopen S44.`
    : 'No online list yet. Adding someone creates it.';
  const me = auth?.user?.id;
  const people = [
    ...BUILT_IN_ADMINS.filter(id => !acc?.admins.some(a => a.id === id)).map(id => ({ id, name: 'Admin', admin: true, builtIn: true })),
    ...(acc?.admins || []).map(e => ({ ...e, admin: true, builtIn: BUILT_IN_ADMINS.includes(e.id) })),
    ...(acc?.allowed || []).map(e => ({ ...e, admin: false })),
  ];
  $('members').innerHTML = people.map(p => `<div class="member">
      <div class="meta"><b>${esc(p.name || 'Member')}${p.id === me ? ' (you)' : ''}</b><small>${esc(p.id)}</small></div>
      <span class="tag${p.admin ? ' admin' : ''}">${p.builtIn ? 'BUILT-IN' : p.admin ? 'ADMIN' : 'MEMBER'}</span>
      <button data-remove="${esc(p.id)}" data-name="${esc(p.name || 'Member')}" aria-label="Remove" ${p.builtIn || p.id === me || adminBusy ? 'disabled' : ''}>✕</button>
    </div>`).join('');
  $('add-btn').disabled = adminBusy;
  $('add-btn').textContent = adminBusy ? 'SAVING…' : 'ADD';
  const shared = sharedLists();
  $('admin-shared').innerHTML = shared.length ? shared.map(x => `<div class="member">
      <div class="meta"><b>${esc(x.name)}</b><small>${songs(x.tracks.length)} · by ${esc(x.by || 'admin')}</small></div>
      <button data-unpublish="${esc(x.id)}" aria-label="Unpublish" ${adminBusy ? 'disabled' : ''}>✕</button></div>`).join('')
    : '<p class="small">Nothing shared yet.</p>';
  const u = online?.update;
  $('upd-status').textContent = u ? `Posted: ${u.version} · ${u.url}` : 'Nothing posted. Everyone on an older PC version will see your link.';
}

const myNickname = () => [...(online?.access?.admins || []), ...(online?.access?.allowed || [])].find(e => e.id === auth?.user?.id)?.name || 'Admin';

async function togglePublish() {
  const l = view.list;
  if (role !== 'admin' || !l) return;
  if (l.kind === 'shared') {
    const s = sharedLists().find(x => x.id === l.id);
    if (!s || !confirm(`Take "${s.name}" down for everyone?`)) return;
    if (await editGist(st => { st.shared = st.shared.filter(x => x.id !== s.id); return { shared: true }; }, `"${s.name}" was taken down.`)) nav('library');
    return;
  }
  const p = lib.playlists.find(x => x.id === l.id);
  if (!p) return;
  if (sharedLists().some(x => x.id === p.id)) {
    await editGist(st => { st.shared = st.shared.filter(x => x.id !== p.id); return { shared: true }; }, `"${p.name}" is no longer shared.`);
    return;
  }
  if (!p.tracks.length) { toast('Add some songs first.'); return; }
  if (!confirm(`Publish "${p.name}" for every S44 member? It goes in a public GitHub gist, so anyone with the link can see the song list.`)) return;
  const by = myNickname();
  await editGist(st => { st.shared = publishShared(st.shared, p, by); return { shared: true }; }, `"${p.name}" is shared with everyone.`);
}

// =====================================================================
// Queue drag (hold ≡)
// =====================================================================

function wireQueueDrag() {
  const box = $('queue-rows');
  let drag = null;
  box.addEventListener('pointerdown', e => {
    const grip = e.target.closest('[data-grip]');
    if (!grip) return;
    const row = grip.closest('.trk');
    const rows = [...box.querySelectorAll('.trk')];
    drag = { row, from: rows.indexOf(row), to: rows.indexOf(row), startY: e.clientY, h: row.offsetHeight, count: rows.length, rows };
    row.classList.add('dragging');
    grip.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  box.addEventListener('pointermove', e => {
    if (!drag) return;
    const dy = e.clientY - drag.startY;
    drag.row.style.transform = `translateY(${dy}px)`;
    drag.to = Math.max(0, Math.min(drag.count - 1, drag.from + Math.round(dy / drag.h)));
    drag.rows.forEach((r, i) => {
      if (r === drag.row) return;
      const shift = drag.from < drag.to && i > drag.from && i <= drag.to ? -drag.h : drag.from > drag.to && i >= drag.to && i < drag.from ? drag.h : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
  });
  const end = () => {
    if (!drag) return;
    const { from, to } = drag;
    drag.rows.forEach(r => { r.style.transform = ''; r.classList.remove('dragging'); });
    drag = null;
    const base = Q.pos + 1;
    if (moveUpcoming(Q.items, Q.pos, base + from, base + to)) save();
    renderQueue();
  };
  box.addEventListener('pointerup', end);
  box.addEventListener('pointercancel', end);
}

// =====================================================================
// Wiring
// =====================================================================

function onRowsClick(e) {
  const container = e.currentTarget;
  const ctx = rowCtx.get(container.id);
  if (!ctx) return;
  if (e.target.closest('[data-grip]')) return;
  const more = e.target.closest('[data-more]');
  if (more) { songMenu(ctx, +more.dataset.more); return; }
  const row = e.target.closest('.trk');
  if (!row) return;
  const i = +row.dataset.i;
  if (ctx.kind === 'queue') {
    const qi = i + (ctx.offset || 0);
    if (qi === Q.pos) { playPause(); return; }
    recordListen(false);
    Q.pos = qi;
    playCurrent();
    return;
  }
  const t = ctx.tracks[i];
  if (currentTrack()?.id === t.id) { playPause(); return; }
  playContext(ctx.tracks, i);
}

function onTilesClick(e) {
  const b = e.target.closest('[data-tile]');
  if (b) openTile(e.currentTarget._tiles[+b.dataset.tile]);
}

let appOpen = false;
function openApp() {
  $('gate').hidden = true;
  $('app').hidden = false;
  if (appOpen) { renderHome(); renderLibrary(); return; }
  appOpen = true;
  loadPlayerApi();
  renderNow();
  renderTime();
  nav('home', false);
  if (currentTrack()) { playCurrent(false); }
}

function closeApp() {
  $('app').hidden = true;
  $('gate').hidden = false;
  if (player?.pauseVideo) player.pauseVideo();
}

function wire() {
  document.querySelectorAll('.rows').forEach(el => el.addEventListener('click', onRowsClick));
  document.querySelectorAll('.tiles').forEach(el => el.addEventListener('click', onTilesClick));
  document.querySelectorAll('[data-nav]').forEach(b => b.addEventListener('click', () => nav(b.dataset.nav)));

  $('k-play').onclick = playPause;
  $('k-next').onclick = () => next(false);
  $('k-prev').onclick = prev;
  $('k-shuf').onclick = toggleShuffle;
  $('k-rpt').onclick = cycleRepeat;
  $('k-like').onclick = () => { if (currentTrack()) toggleLike(currentTrack()); };
  $('led-play').parentElement.onclick = () => nav('queue');

  const seek = $('seek');
  seek.addEventListener('input', () => {
    dragging = true;
    seek.style.setProperty('--p', seek.value / 10 + '%');
    $('pos').textContent = formatTime(seek.value / 1000 * curDur);
  });
  seek.addEventListener('change', () => {
    dragging = false;
    if (playerReady && curDur > 0) player.seekTo(seek.value / 1000 * curDur, true);
  });

  $('search-form').onsubmit = e => { e.preventDefault(); $('search-q').blur(); doSearch($('search-q').value); };
  $('load-form').onsubmit = e => { e.preventDefault(); $('load-q').blur(); doLoad($('load-q').value); };
  $('new-playlist').onclick = () => { const p = createPlaylist(); openTile(playlistTile(p)); setTimeout(() => $('list-title').select(), 50); };

  const title = $('list-title');
  const commitRename = () => {
    const p = view.list?.kind === 'playlist' && lib.playlists.find(x => x.id === view.list.id);
    if (!p) return;
    const n = title.value.trim();
    if (n && n !== p.name) { p.name = n; save(); renderLibrary(); }
    else title.value = p.name;
  };
  title.addEventListener('blur', commitRename);
  title.addEventListener('keydown', e => { if (e.key === 'Enter') title.blur(); });

  $('list-play').onclick = () => playContext(tracksFor(view.list.kind, view.list.id), 0, false);
  $('list-shuffle').onclick = () => {
    const l = tracksFor(view.list.kind, view.list.id);
    if (l.length) playContext(l, Math.floor(Math.random() * l.length), true);
  };
  $('list-share').onclick = async () => {
    const l = tracksFor(view.list.kind, view.list.id);
    if (!l.length) { toast('Add some songs first.'); return; }
    copyText(await encodeShareCode(title.value || 'Playlist', l), 'Share code copied. Friends paste it into SEEK or LOAD in S44.');
  };
  $('list-save').onclick = () => {
    const s = sharedLists().find(x => x.id === view.list.id);
    if (!s) return;
    const p = createPlaylist(s.name);
    p.tracks = s.tracks.map(copyTrack);
    save();
    toast(`Saved "${p.name}" to your library.`);
  };
  $('list-erase').onclick = () => {
    const p = lib.playlists.find(x => x.id === view.list.id);
    if (!p || !confirm(`Delete "${p.name}"? This can't be undone.`)) return;
    lib.playlists = lib.playlists.filter(x => x !== p);
    save();
    nav('library');
  };

  $('queue-clear').onclick = () => { Q.items = Q.items.slice(0, Q.pos + 1); save(); renderQueue(); renderDeck(); };
  $('queue-share').onclick = async () => {
    const up = Q.items.slice(Math.max(0, Q.pos));
    if (!up.length) { toast('The queue is empty.'); return; }
    const who = auth?.user ? (auth.user.global_name || auth.user.username) : 'a friend';
    copyText(await encodeShareCode(`Queue from ${who}`, up), 'Queue copied as a share code.');
  };

  $('key-form').onsubmit = e => {
    e.preventDefault();
    lib.ownKey = $('key-input').value.trim();
    save();
    renderSetup();
    toast(lib.ownKey ? 'Key saved on this phone.' : 'Using the built-in key.');
  };
  $('setup-signout').onclick = signOut;
  $('setup-clear-cache').onclick = () => { for (const k of Object.keys(searchCache)) delete searchCache[k]; writeJson(CACHE_KEY, searchCache); toast('Search cache cleared.'); };

  // Sleep timer
  $('queue-sleep').onclick = () => openSheet('Sleep timer', sleepLabel(), [
    ...[15, 30, 45, 60].map(m => ({ label: m === 60 ? '1 hour' : `${m} minutes`, run: () => setSleep(m) })),
    { label: 'End of this song', run: () => setSleep(-1) },
    { label: 'Off', run: () => setSleep(0) },
  ]);
  wireQueueDrag();

  // Transfer
  $('transfer-copy').onclick = async () => {
    const code = await encodeTransfer(lib);
    copyText(code, `Library copied (${Math.ceil(code.length / 1024)} KB). Paste it into S44 on your PC: SETUP → M6.`);
  };
  $('transfer-form').onsubmit = async e => {
    e.preventDefault();
    const v = $('transfer-in').value;
    if (!hasTransfer(v)) { toast('Paste a transfer code. It starts with S44LIB1:'); return; }
    await importTransfer(v);
    $('transfer-in').value = '';
  };

  // Stats
  $('stats-period').onclick = e => {
    const b = e.target.closest('[data-period]');
    if (b) { statsPeriod = b.dataset.period; renderStats(); }
  };

  // Admin
  $('list-publish').onclick = togglePublish;
  $('gh-form').onsubmit = async e => {
    e.preventDefault();
    const t = $('gh-token').value.trim();
    if (t.length < 20) { toast("That doesn't look like a GitHub token."); return; }
    try { await checkToken(t); }
    catch (err) { toast(err instanceof TypeError ? "Couldn't reach GitHub." : err.message); return; }
    localStorage.setItem(GH_KEY, t);
    $('gh-token').value = '';
    renderAdmin();
    toast('GitHub connected on this phone.');
  };
  $('gh-forget').onclick = () => { localStorage.removeItem(GH_KEY); renderAdmin(); toast('Token removed from this phone.'); };
  $('add-id').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, ''); });
  $('add-form').onsubmit = async e => {
    e.preventDefault();
    const id = $('add-id').value.trim(), name = $('add-name').value.trim() || 'Member', admin = $('add-admin').checked;
    if (!/^\d{15,21}$/.test(id)) { toast('Paste a Discord user ID (17 to 20 digits).'); return; }
    const ok = await editGist(st => { putAccess(st.access, id, name, admin); return { access: true }; }, `${name} can get in now (when they reopen S44).`);
    if (ok) { $('add-id').value = ''; $('add-name').value = ''; $('add-admin').checked = false; }
  };
  $('members').onclick = async e => {
    const b = e.target.closest('[data-remove]');
    if (!b || b.disabled) return;
    if (!confirm(`Remove ${b.dataset.name} (${b.dataset.remove}) from S44?`)) return;
    await editGist(st => { removeAccess(st.access, b.dataset.remove); return { access: true }; }, `${b.dataset.name} was removed.`);
  };
  $('admin-shared').onclick = async e => {
    const b = e.target.closest('[data-unpublish]');
    if (!b || b.disabled) return;
    const s = sharedLists().find(x => x.id === b.dataset.unpublish);
    if (!s || !confirm(`Take "${s.name}" down for everyone?`)) return;
    await editGist(st => { st.shared = st.shared.filter(x => x.id !== s.id); return { shared: true }; }, `"${s.name}" was taken down.`);
  };
  $('upd-form').onsubmit = async e => {
    e.preventDefault();
    const v = $('upd-ver').value.trim(), u = $('upd-url').value.trim(), n = $('upd-note').value;
    if (!isVersion(v)) { toast('Version should look like 0.3.0.'); return; }
    if (!isSafeUrl(u)) { toast('The download link must start with https://'); return; }
    if (!online?.gistId) { toast('Add someone once first, so there is a list to post into.'); return; }
    await editGist(() => ({ update: updateToJson(v, u, n) }), `Posted. PCs on an older version will show ${v} on their next start.`);
  };

  $('sheet-bg').onclick = closeSheet;
  $('sheet-cancel').onclick = closeSheet;

  // Coming back to the app: re-check the list now and then (removals apply here).
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && appOpen && auth?.user) {
      refreshOnline(false).then(() => {
        role = checkAccess(auth.user.id, online?.access || null);
        if (role === 'denied') { closeApp(); setGate('denied'); }
        else { renderHome(); renderLibrary(); }
      });
    }
  });
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

wire();
initGate();

// For the screenshot check only (never set on the real site).
if (CFG.demo) import('./demo.js').then(m => m.run({ lib, online: o => (online = o), openApp, nav, openTile, playlistTile, sharedTile, renderNow, renderQueue, setRole: r => (role = r), setAuth: a => (auth = a), bindUser, lyrics: l => { lyrics = l; renderLyrics(); }, setTime: (p, d) => { curPos = p; curDur = d; ytState = 1; renderTime(); renderDeck(); syncLyrics(); } }));
