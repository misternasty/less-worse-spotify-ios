import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = path => fs.readFileSync(new URL("../iphone/" + path, import.meta.url), "utf8");
const parser = read("spotify-shared-item.js").split("function list(value)")[0];
const player = read("spotify-web-playback.js").split("// Standalone Scriptable entry point.")[0];
const activity = read("spotify-web-activity.js");
const media = (kind, id) => "spotify:" + kind + ":" + String(id).padStart(22, "0");
const track = (id, uid = "t" + id) => ({ uri: media("track", id), uid, name: "Track " + id });
const plain = value => JSON.parse(JSON.stringify(value));

function setup(services = {}, loader) {
  const ctx = vm.createContext({ setTimeout });
  vm.runInContext(parser + player + activity, ctx);
  const map = new Map(Object.entries(services).map(([name, service]) => [Symbol(name), service]));
  const platform = { getRegistry: () => ({ _map: map, resolve: key => map.get(key) }), getGraphQLLoader: () => loader };
  const request = (input, surface = "queue") => ctx.spotifyActivityRequest(input, surface);
  const run = async (input, surface = "queue", markWrite = () => {}) =>
    plain(await ctx.spotifyActivityInPage(await request(input, surface), platform, markWrite));
  return { ctx, request, run, platform };
}

test("normalizes share captions and catalog references, validates requests", async () => {
  const { ctx, request } = setup();
  assert.deepEqual(plain((await request("A song https://open.spotify.com/intl-us/track/0000000000000000000001?si=ignored")).items),
    [{ kind: "track", uri: media("track", 1) }]);
  assert.deepEqual(plain((await request({ op: "add", items: [{ ref: media("album", 2) }, "0000000000000000000001"] })).items),
    [{ kind: "album", uri: media("album", 2) }, { kind: "track", uri: media("track", 1) }]);
  assert.deepEqual(plain((await request("remove\n1, 2")).indices), [1, 2]);
  assert.equal((await request("move\n2 1")).from, 2);
  await assert.rejects(request({ op: "move", from: 0, to: 1 }), /positive/);
  await assert.rejects(request({ op: "add", items: [media("artist", 1)] }), /track, album, playlist/);
  await assert.rejects(request({ op: "tracks", offset: 0, limit: 101 }, "recents"), /100/);
  assert.equal((await ctx.spotifyActivity("open", "recents")).openUrl, "spotify:internal:recents");
  assert.equal((await ctx.spotifyActivity("open", "queue")).destination, "nowPlaying");
});

test("expands authenticated collection pages in order before any queue write", async () => {
  const offsets = [];
  const albumOffsets = [];
  const playlist = media("playlist", 2);
  const album = media("album", 3);
  const playlistRows = Array.from({ length: 100 }, (_, n) => track(n + 1)).concat(track(1), null, {
    ...track(101), isPlayable: false
  });
  let badPlaylistPage = false, badAlbumPage = false;
  const { run } = setup({ PlaylistAPI: { getContents(ref, { offset, limit }) {
    assert.equal(ref, playlist);
    assert.equal(limit, 100);
    offsets.push(offset);
    return { offset: badPlaylistPage && offset ? 0 : offset, totalLength: playlistRows.length,
      items: playlistRows.slice(offset, offset + limit) };
  }}}, (operation, config) => {
    assert.equal(operation.name, "getAlbumNameAndTracks");
    assert.equal(config.uri, album);
    assert.equal(config.limit, 100);
    albumOffsets.push(config.offset);
    return { data: { albumUnion: { __typename: "Album", tracksV2: {
      items: [{ track: track(90 + config.offset) }],
      pagingInfo: badAlbumPage ? {} : { nextOffset: config.offset === 0 ? 1 : null }
    } } } };
  });
  const markWrite = () => assert.fail("Expansion must finish before sending a queue command.");
  const plan = await run({ op: "add", items: [album, playlist], dryRun: true }, "queue", markWrite);
  assert.equal(plan.status, "ok");
  assert.deepEqual(offsets, [0, 100]);
  assert.deepEqual(albumOffsets, [0, 1]);
  assert.equal(plan.requestedCount, 103);
  assert.equal(plan.skippedCount, 2);
  const ids = plan.items.map(item => item.uri);
  assert.deepEqual(ids.slice(0, 4), [90, 91, 1, 2].map(id => media("track", id)));
  assert.deepEqual(ids.slice(-2), [100, 1].map(id => media("track", id)));
  badPlaylistPage = true;
  assert.equal((await run({ op: "add", items: [album, playlist] }, "queue", markWrite)).status, "collection_unavailable");
  badAlbumPage = true;
  assert.equal((await run({ op: "add", items: [album] }, "queue", markWrite)).status, "collection_unavailable");
});

test("queue mutations preserve order and distinguish duplicate occurrences", async () => {
  const context = [track(5, "context-five"), track(8, "context-eight")];
  const queue = { current: track(9, "current-nine"), queued: [], nextUp: context };
  const sends = [];
  const service = {
    getQueue: () => queue,
    addToQueue(rows) {
      sends.push("add");
      queue.queued.push(...rows.map(({ uri }, index) => ({ uri, uid: "manual-" + index })));
    },
    reorderQueue([entry], { before, after }) {
      sends.push("move");
      queue.queued.splice(queue.queued.indexOf(entry), 1);
      queue.queued.splice(queue.queued.indexOf(before ?? after) + Number(Boolean(after)), 0, entry);
    },
    removeFromQueue(entries) {
      sends.push("remove");
      queue.queued = queue.queued.filter(item => !entries.includes(item));
    },
  };
  const { run } = setup({ PlayerAPI: service, ConnectDevicesAPI: { getActiveDevice: () => ({ id: "d", name: "Speaker" }) } });
  const before = await run({ op: "list" });
  assert.equal(before.current.uri, media("track", 9));
  assert.equal(before.device, "Speaker");
  assert.deepEqual(before.items.map(item => [item.section, item.position]), [["nextUp", 1], ["nextUp", 2]]);
  const add = await run({ op: "add", items: [media("track", 5), media("track", 6), media("track", 5)], revision: before.revision });
  assert.equal(add.status, "ok");
  assert.equal(add.queuedCount, 3);
  assert.deepEqual(sends, ["add"]);
  assert.equal((await run({ op: "move", from: 1, to: 2, revision: before.revision })).status, "queue_changed");
  const move = await run({ op: "move", from: 2, to: 1, revision: add.revision });
  assert.equal(move.status, "ok");
  assert.deepEqual(move.items.slice(0, 3).map(row => [row.uri, row.index]), [6, 5, 5].map((id, i) => [media("track", id), i + 1]));
  const indexed = await run({ op: "remove", index: 2, revision: move.revision });
  assert.equal(indexed.queuedCount, 2);
  const byId = await run({ op: "remove", trackId: "0000000000000000000005", revision: indexed.revision });
  assert.equal(byId.queuedCount, 1);
  assert.deepEqual(byId.items.slice(1).map(item => item.uri), context.map(item => item.uri));
  assert.deepEqual(sends, ["add", "move", "remove", "remove"]);
  assert.equal((await run({ op: "remove", index: 2 })).status, "invalid_request");
  queue.queued.push(track(5, ""));
  assert.equal((await run({ op: "remove", index: 2 })).status, "ambiguous_item");
});

test("saving the queue verifies privacy and preserves duplicate tracks in order", async () => {
  const queue = { current: track(9), queued: [track(1), track(1, "dup")],
    nextUp: [{ name: "Local", uri: "spotify:local:A:B:C:100" }, track(2)] };
  const uri = media("playlist", 3);
  const order = [], written = [];
  let isPrivate = true;
  const { run } = setup({
    PlayerAPI: { getQueue: () => queue },
    RootlistAPI: { createPlaylist(name) { order.push("create"); assert.equal(name, "My Queue"); return uri; } },
    PlaylistPermissionsAPI: {
      setBasePermission(ref, value) { assert.equal(ref, uri); assert.equal(value, "BLOCKED"); order.push("set private"); },
      getBasePermission() { order.push("check privacy"); return isPrivate ? "BLOCKED" : "VIEWER"; },
    },
    PlaylistAPI: {
      add(ref, items) { assert.equal(ref, uri); order.push("write"); written.push(...items); },
      getContents(ref, { offset }) {
        assert.equal(ref, uri);
        return { offset, totalLength: written.length, items: written.map(uri => ({ uri })) };
      },
    },
  });
  const save = await run({ op: "savePlaylist", name: "My Queue" });
  assert.equal(save.status, "ok");
  assert.equal(save.playlist.private, true);
  assert.equal(save.savedCount, 3);
  assert.equal(save.skippedCount, 1);
  assert.deepEqual(order, ["create", "set private", "check privacy", "write"]);
  assert.deepEqual(written, [1, 1, 2].map(id => media("track", id)));
  isPrivate = false;
  const partial = await run({ op: "savePlaylist", name: "My Queue", scope: "queued" });
  assert.equal(partial.status, "playlist_partial");
  assert.equal(partial.requestedCount, 2);
  assert.equal(partial.playlist.uri, uri);
  assert.equal(written.length, 3);
});

test("Recents keeps played dates, context, pagination and duplicates and filters out saves", async () => {
  const date = { timestamp: Date.UTC(2026, 11, 5) };
  const row = (kind, id, tags, name) => ({
    uri: media(kind, id), name, addedAt: date,
    formatListAttributes: Object.entries(tags).map(([key, value]) => ({ key, value })),
  });
  const played = { recent_type_played: "", group_id_7: "" };
  const children = [row("track", 1, played, "Played One"), row("track", 1, played, "Played again")];
  children[0].parent = { uri: media("album", 5), name: "Parent album" };
  children[0].contributors = [{ uri: media("artist", 2), name: "Artist" }];
  children[0].unrelatedSecret = "spotify_session_fixture";
  const rows = [
    row("playlist", 2, { recent_type_played: "", children_group_id: "7" }, "Played Playlist"),
    ...children,
    row("track", 3, { recent_type_saved: "" }, "Saved Only"),
    row("album", 5, { recent_type_played: "" }, "Played Album"),
    row("track", 7, {}, "Unclassified"),
  ];
  const { run } = setup({ RecentsAPI: { getContents(offset, limit) {
    assert.equal(offset, 150);
    assert.equal(limit, 10);
    return { items: { items: rows, offset, nextOffset: 160, totalCount: 260 } };
  }}});
  const plays = await run({ op: "tracks", offset: 150, limit: 10 }, "recents");
  assert.equal(plays.datePrecision, "day");
  assert.equal(plays.scannedRows, 6);
  assert.equal(plays.nextOffset, 160);
  assert.deepEqual(plays.items.map(item => item.feedIndex), [152, 153]);
  assert.equal(plays.items[0].playedOn, "2026-12-05");
  assert.equal(plays.items[0].context.uri, media("playlist", 2));
  assert.equal(plays.items[0].album.title, "Parent album");
  assert.equal(plays.items[0].artist, "Artist");
  assert.ok(!JSON.stringify(plays).includes("spotify_session_fixture"));
  const contexts = await run({ op: "collections", offset: 150, limit: 10 }, "recents");
  assert.deepEqual(contexts.items.map(item => item.kind), ["playlist", "album"]);
});
