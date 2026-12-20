import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  encodeTransfer, decodeTransfer, mergeTransfer, transferSummary, hasTransfer, accessToJson, parseAccess, putAccess, removeAccess,
  sharedToJson, parseShared, publishShared, parseUpdate, updateToJson, buildStats, moveUpcoming,
} from '../lib.js';

// Made by the Windows app (LibraryTransfer.Encode).
const FROM_WINDOWS = 'S44LIB1:q1YqU7Iy1FHKUbKKjlZKRAAlHaXg_Lx0hZhSAwM3ZyDPUUnHyMAwNlZHqQCotlopT8lKyb0yFyhTAtabhABAsZDyfCDppKRjaQnSUglUHOBToVQLZGcQY5WhuaWZoaGlkYGBjqGRQWxsLQA';
let n = 0;
const newId = () => 'id' + (++n);

test('transfer code from the Windows app merges in', async () => {
  const d = await decodeTransfer(FROM_WINDOWS);
  const lib = { liked: [], playlists: [], history: [] };
  const s = mergeTransfer(lib, d, newId);
  assert.deepEqual(s, { likes: 1, created: 1, updated: 0, plays: 1 });
  assert.equal(lib.playlists[0].ytList, 'PLx');
  assert.equal(lib.history[0].at, Date.UTC(2026, 11, 1, 10));
  assert.equal(transferSummary(mergeTransfer(lib, d, newId)), 'Nothing new: you already had all of it.');
});

test('transfer round trip and top-up by name', async () => {
  const lib = { liked: [{ id: 'aaaaaaaaaaa', title: 'A', artist: 'x', dur: 1 }], playlists: [{ id: 'p', name: 'Gym', tracks: [{ id: 'bbbbbbbbbbb', title: 'B', artist: 'y', dur: 2 }] }], history: [] };
  const code = await encodeTransfer(lib);
  assert.ok(hasTransfer('x ' + code));
  const other = { liked: [], playlists: [{ id: 'q', name: 'gym', tracks: [{ id: 'ccccccccccc', title: 'C', artist: 'z', dur: 3 }] }], history: [] };
  const s = mergeTransfer(other, await decodeTransfer(code), newId);
  assert.equal(s.updated, 1);
  assert.equal(other.playlists[0].tracks.length, 2);
  for (const bad of ['S44LIB1:', 'S44LIB1:AAAA', 'nope']) assert.equal(await decodeTransfer(bad), null);
});

test('access edits keep the Windows format', () => {
  const list = parseAccess('{"admins":[{"id":"536115464905162780","name":"Owner"}],"allowed":[]}');
  putAccess(list, '287700000000001234', 'Kai', false);
  putAccess(list, '287700000000001234', 'Kai', true); // promote: moves, no duplicate
  assert.equal(list.allowed.length, 0);
  assert.equal(list.admins.length, 2);
  assert.throws(() => putAccess(list, '12', 'x', false));
  removeAccess(list, '287700000000001234');
  const back = parseAccess(accessToJson(list));
  assert.deepEqual(back.admins.map(a => a.id), ['536115464905162780']);
  assert.match(accessToJson(list), /"updated"/);
});

test('shared list writes what the Windows app reads', () => {
  let shared = publishShared([], { id: 'p1', name: 'Gym', tracks: [{ id: 'aaaaaaaaaaa', title: 'T', artist: 'A', dur: 12 }] }, 'Sol');
  shared = publishShared(shared, { id: 'p1', name: 'Gym 2', tracks: [{ id: 'aaaaaaaaaaa', title: 'T', artist: 'A', dur: 12 }] }, 'Sol');
  const json = JSON.parse(sharedToJson(shared));
  assert.equal(json.playlists.length, 1);
  assert.deepEqual(Object.keys(json.playlists[0].tracks[0]), ['videoId', 'title', 'artist', 'durationSec']);
  assert.equal(parseShared(sharedToJson(shared))[0].name, 'Gym 2');
});

test('update notice', () => {
  assert.equal(parseUpdate(updateToJson('v0.3.0', 'https://x.example/a', 'hi')).version, '0.3.0');
  assert.equal(parseUpdate(updateToJson('0.3', 'http://x.example', '')), null);
});

test('stats and queue moves', () => {
  const h = [
    { id: 'aaaaaaaaaaa', title: 'A', artist: 'X', at: 1000, sec: 120 },
    { id: 'aaaaaaaaaaa', title: 'A', artist: 'X', at: 2000, sec: 60 },
    { id: 'bbbbbbbbbbb', title: 'B', artist: 'Y', at: 3000, sec: 60 },
  ];
  const s = buildStats(h, 0);
  assert.equal(s.minutes, 4);
  assert.equal(s.songs[0].plays, 2);
  assert.equal(s.artists[0].name, 'X');
  const items = [0, 1, 2, 3];
  assert.ok(moveUpcoming(items, 1, 3, 2));
  assert.deepEqual(items, [0, 1, 3, 2]);
  assert.equal(moveUpcoming(items, 1, 1, 3), false);
});
