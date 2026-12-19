import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseTitle, parseDuration, formatTime, parseVideoId, parsePlaylistId, parseQueueLink,
  encodeShareCode, decodeShareCode, parseLrc, lyricIndexAt, pickLyrics, parseAccess, checkAccess, parseShared, shuffled,
} from '../lib.js';

// Made by the Windows app (S44.Core ShareCode.Encode), so both apps read each other's codes.
const FROM_WINDOWS = 'S44PL1:q1bKU7JS8kksSVXIy0zPKFGIKTUyNzRW0lEqUbKKjlZKRACgWHB-XjpQhYGBmzOQ56ikY2RgGKsTrZSEAEDxkPJ8IOmkpGNpGRtbCwA';

test('titles', () => {
  assert.deepEqual(parseTitle('Artist B - Song B (Official Video)', 'BVEVO'), { artist: 'Artist B', title: 'Song B' });
  assert.deepEqual(parseTitle('Song A', 'Artist A - Topic'), { artist: 'Artist A', title: 'Song A' });
  assert.deepEqual(parseTitle('Tom &amp; Jerry — Hi [Lyrics]', ''), { artist: 'Tom & Jerry', title: 'Hi' });
  assert.equal(parseDuration('PT3M5S'), 185);
  assert.equal(parseDuration('PT1H'), 3600);
  assert.equal(formatTime(3725), '1:02:05');
  assert.equal(formatTime(0), '0:00');
});

test('links', () => {
  assert.equal(parseVideoId('https://youtu.be/dQw4w9WgXcQ?t=3'), 'dQw4w9WgXcQ');
  assert.equal(parseVideoId('https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=PL1'), 'dQw4w9WgXcQ');
  assert.equal(parseVideoId('hello world'), null);
  assert.equal(parsePlaylistId('https://youtube.com/playlist?list=PLabc_-1'), 'PLabc_-1');
  assert.equal(parsePlaylistId('https://youtube.com/watch?v=x&list=RDabc'), null);
  assert.deepEqual(parseQueueLink('https://www.youtube.com/watch_videos?video_ids=aaaaaaaaaaa,bbbbbbbbbbb,bad,aaaaaaaaaaa'), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  assert.deepEqual(parseQueueLink('youtube.com/watch_videos?x=1&video_ids=aaaaaaaaaaa%2Cbbbbbbbbbbb'), ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  assert.equal(parseQueueLink('https://www.youtube.com/watch?v=aaaaaaaaaaa'), null);
});

test('share codes round trip and match the Windows app', async () => {
  const tracks = Array.from({ length: 40 }, (_, i) => ({ id: `vid${String(i).padStart(8, '0')}`, title: `Song ${i} ü ✓`, artist: `A${i}`, dur: 100 + i }));
  const code = await encodeShareCode('Gym', tracks);
  assert.match(code, /^S44PL1:[A-Za-z0-9_-]+$/);
  const d = await decodeShareCode(`try this ${code} :)`);
  assert.equal(d.name, 'Gym');
  assert.equal(d.tracks.length, 40);
  assert.deepEqual(d.tracks[39], tracks[39]);

  const w = await decodeShareCode(FROM_WINDOWS);
  assert.equal(w.name, 'Late night ✓');
  assert.deepEqual(w.tracks.map(t => [t.id, t.title, t.dur]), [['aaaaaaaaaaa', 'Song ü', 201], ['bbbbbbbbbbb', 'Two', 99]]);

  for (const bad of ['', 'hello', 'S44PL1:', 'S44PL1:!!!!', 'S44PL1:AAAA']) assert.equal(await decodeShareCode(bad), null);
});

test('lyrics', () => {
  const lines = parseLrc('[offset:+500]\n[00:10.00]one\n[00:05.50][00:20.00]two\nno stamp');
  assert.deepEqual(lines.map(l => [l.time, l.text]), [[5, 'two'], [9.5, 'one'], [19.5, 'two']]);
  assert.equal(lyricIndexAt(lines, 0), -1);
  assert.equal(lyricIndexAt(lines, 10), 1);
  const best = pickLyrics([
    { duration: 100, plainLyrics: 'x' },
    { duration: 300, syncedLyrics: '[00:01]a' },
    { duration: 103, syncedLyrics: '[00:01]b' },
  ], 100);
  assert.equal(best.syncedLyrics, '[00:01]b');
});

test('access', () => {
  const online = parseAccess('{ // ok\n "admins":[{"id":"402200000000009012"}], "allowed":[{"id":" 111111111111111111 ","name":"Kai"},], }');
  assert.equal(checkAccess('536115464905162780', null), 'admin'); // built-in admin, always
  assert.equal(checkAccess('536115464905162780', { admins: [], allowed: [] }), 'admin');
  assert.equal(checkAccess('402200000000009012', online), 'admin');
  assert.equal(checkAccess('111111111111111111', online), 'user');
  assert.equal(checkAccess('222222222222222222', online), 'denied');
  assert.equal(checkAccess('111111111111111111', null), 'denied');
  assert.equal(checkAccess('', online), 'denied');
  assert.equal(parseAccess('nope'), null);
});

test('shared playlists from the Windows app format', () => {
  const s = parseShared(JSON.stringify({ playlists: [
    { id: 'p1', name: 'Gym', by: 'Sol', tracks: [{ videoId: 'aaaaaaaaaaa', title: 'T', artist: 'A', durationSec: 12 }, { videoId: 'bad' }] },
    { id: 'p1', name: 'dupe', tracks: [{ videoId: 'aaaaaaaaaaa' }] },
    { id: 'p2', name: 'empty', tracks: [] },
  ] }));
  assert.equal(s.length, 1);
  assert.deepEqual(s[0].tracks, [{ id: 'aaaaaaaaaaa', title: 'T', artist: 'A', dur: 12 }]);
  assert.deepEqual(parseShared('x'), []);
});

test('shuffle keeps everything', () => {
  const a = [1, 2, 3, 4, 5, 6];
  const s = shuffled(a, true);
  assert.equal(s[0], 1);
  assert.deepEqual([...s].sort(), a);
});
