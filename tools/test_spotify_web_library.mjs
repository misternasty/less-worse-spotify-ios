import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import fs from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const read = file => fs.readFileSync(new URL("../iphone/" + file, import.meta.url), "utf8");
const parser = read("spotify-shared-item.js").split("function list(value)")[0];
const activity = read("spotify-web-activity.js");
const helpers = activity.slice(activity.indexOf("function spotifyActivityPlatform("), activity.indexOf("function spotifyQueueRevision("));
const library = read("spotify-web-library.js");
const media = (kind, n) => "spotify:" + kind + ":" + String(n).padStart(22, "0");
const track = (n, uid = "t" + n) => ({ uri: media("track", n), name: "Track " + n, uid, artists: [] });
const list = (n, other = {}) => ({ type: "playlist", uri: media("playlist", n), name: "Playlist " + n, ...other });
const folder = (n, name, items = []) => {
  const hash = String(n).padStart(16, "0");
  return { type: "folder", hash, uri: "spotify:user:fixture:folder:" + hash + ":" + encodeURIComponent(name), name, items };
};
const plain = value => JSON.parse(JSON.stringify(value));

function fixture(services) {
  const ctx = vm.createContext({ setTimeout, TextEncoder, crypto: webcrypto, atob, Blob });
  vm.runInContext(parser + helpers + library, ctx);
  const map = new Map(Object.entries(services).map(([name, service]) => [Symbol(name), service]));
  const platform = { getRegistry: () => ({ _map: map, resolve: k => map.get(k) }) };
  const request = (input, surface = "playlist") => ctx.spotifyLibraryRequest(input, surface);
  const run = async (input, surface = "playlist", write = () => {}) =>
    plain(await ctx.spotifyLibraryInPage(await request(input, surface), platform, write));
  return { request, run, ctx };
}

const paged = (all, offset, limit) => ({ offset, totalLength: all.length, items: all.slice(offset, offset + limit) });

test("playlist membership reads every page and keeps duplicate positions and absolute indices", async () => {
  const rows = [...Array.from({ length: 101 }, (_, i) => track(i + 1)), track(1, "extra"), null];
  const requests = [];
  const { run, request } = fixture({ PlaylistAPI: {
    getMetadata: () => {},
    getContents(uri, { offset, limit }) {
      requests.push([uri, offset]);
      return paged(rows, offset, limit);
    }
  } });
  const p = media("playlist", 1);
  const t = media("track", 1);
  const contains = await run({ op: "contains", playlist: p, tracks: [{ ref: t }, media("track", 200)] });
  assert.deepEqual(requests.map(([, i]) => i), [0, 100]);
  assert.deepEqual(contains.items.map(x => [x.contains, x.positions]), [[true, [1, 102]], [false, []]]);
  const tracks = await run({ op: "tracks", playlist: p, offset: 100, limit: 2 });
  assert.equal(tracks.nextOffset, 102);
  assert.deepEqual(tracks.items.map(x => [x.position, x.uid]), [[101, "t101"], [102, "extra"]]);
  const parsed = await request("!spotify\neditDescription\n" + p + "\nA\nB");
  assert.equal(parsed.description, "A\nB");
  await assert.rejects(request({ op: "edit", playlist: p, coverJpegBase64: "not-a-photo" }), /JPEG/);
});

test("your library includes nested private playlists, result types, paging and exact artist credits", async () => {
  const artist = { uri: media("artist", 1), name: "Same artist" };
  const other = { uri: media("artist", 2), name: "Same artist" };
  const rows = Array.from({ length: 303 }, (_, i) => ({ ...track(i + 1), artists: [other, ...(i % 101 === 0 ? [artist] : [])] }));
  const p1 = list(1, { isOwnedBySelf: true, permissions: { isPrivate: true } });
  const p2 = list(2, { owner: { username: "spotify", displayName: "Spotify" } });
  const p3 = list(3, { owner: { username: "elsewhere" } });
  const nested = folder(2, "New", [p1]);
  const tree = folder(0, "<root>", [p2, folder(1, "First", [nested, p3]), folder(3, "New"), { type: "placeholder" }]);
  const { run } = fixture({ RootlistAPI: { getContents: () => tree }, LibraryAPI: {
    contains: (...tracks) => tracks.map(x => x === rows[0].uri),
    getTracks: ({ offset, limit }) => paged(rows, offset, Math.min(100, limit)),
    getContents: ({ offset, limit, filters }) => paged(filters[0] === "Artists" ?
      [artist, null] : [{ uri: media("album", 1), name: "An album", artists: [artist] }], offset, limit)
  } });
  const all = await run({ op: "savedPlaylists", all: true }, "library");
  assert.deepEqual(all.items.map(x => x.by), ["spotify", "you", "other"]);
  assert.equal(all.unavailableCount, 1);
  const owned = await run({ op: "savedPlaylists", by: "you" }, "library");
  assert.deepEqual(owned.items[0].folder.path, ["First", "New"]);
  assert.equal(owned.items[0].visibility, "private");
  assert.equal((await run({ op: "folder", playlist: p2.uri })).location, "root");
  assert.equal((await run({ op: "folder", playlist: list(9).uri })).location, "unlisted");
  assert.equal((await run("folders")).count, 3);
  const liked = await run({ op: "isLiked", tracks: [rows[0].uri, rows[1].uri] }, "library");
  assert.deepEqual(liked.items.map(x => x.liked), [true, false]);
  const filtered = await run({ op: "likedByArtist", artist: artist.uri, all: true }, "library");
  assert.equal(filtered.scannedRows, 303);
  assert.deepEqual(filtered.items.map(x => x.position), [1, 102, 203]);
  assert.equal((await run("followedArtists", "library")).items[0].kind, "artist");
  assert.equal((await run("likedAlbums", "library")).items[0].kind, "album");
});

test("duplicate cleanup and reorder use occurrence IDs and reject stale previews", async () => {
  const playlist = list(1, { canEditItems: true, canRemove: true });
  const a = track(1, "old"), b = track(2), c = track(1, "new"), d = track(3);
  let rows = [a, b, c, d];
  const events = [];
  const service = {
    getMetadata: () => playlist,
    getContents: (_, { offset, limit }) => paged(rows, offset, limit),
    remove(_, items) {
      events.push(["remove", ...items.map(x => x.uid)]);
      rows = rows.filter(row => !items.some(x => x.uid === row.uid));
    },
    move(_, items, { before, after }) {
      events.push(["move", ...items.map(x => x.uid)]);
      const block = items.map(x => rows.find(row => x.uid === row.uid));
      rows = rows.filter(row => !items.some(x => x.uid === row.uid));
      rows.splice(rows.findIndex(row => row.uid === (before ?? after).uid) + Number(Boolean(after)), 0, ...block);
    }
  };
  const { run } = fixture({ PlaylistAPI: service });
  const preview = await run({ op: "dedupe", playlist: playlist.uri, dryRun: true });
  assert.deepEqual(preview.items.map(x => [x.position, x.uid]), [[3, "new"]]);
  assert.deepEqual(events, []);
  await run({ op: "reorder", playlist: playlist.uri, from: 1, to: 3 });
  assert.equal((await run(preview.apply)).status, "conflict");
  const cleaned = await run({ op: "dedupe", playlist: playlist.uri });
  assert.equal(cleaned.status, "ok");
  assert.deepEqual(events, [["move", "old"], ["remove", "old"]]);
  assert.deepEqual(rows.map(x => x.uid), ["t2", "new", "t3"]);
  const reordered = await run({ op: "reorder", playlist: playlist.uri, order: [3, 1, 2] });
  assert.equal(reordered.changed, true);
  assert.deepEqual(rows.map(x => x.uid), ["t3", "t2", "new"]);
  const duplicateOrder = await run({ op: "reorder", playlist: playlist.uri, order: [3, 3, 1] });
  assert.equal(duplicateOrder.status, "invalid_request");
  service.move = () => {}; // Some Web Player builds swallow mutation errors.
  assert.equal((await run({ op: "reorder", playlist: playlist.uri, from: 1, to: 2 })).status, "partial");
});

test("folder and playlist writes use the chosen position and verify privacy before editing or adding", async () => {
  const rows = [];
  const p = list(1, { permissions: { canAdministratePermissions: true, isPrivate: false }, canEditMetadata: true, images: [] });
  const nested = folder(2, "Inbox");
  const tree = folder(0, "<root>", [nested, folder(3, "Also", [folder(4, "Inbox")])]);
  let permission = "VIEWER";
  const events = [];
  const rootService = {
    getContents: () => tree,
    createFolder(name, position) {
      assert.deepEqual(plain(position), { before: { uri: "spotify:end-group:" + nested.hash } });
      const f = folder(7, name);
      nested.items.push(f);
      return { uri: f.uri };
    },
    createPlaylist(name, position) {
      assert.equal(name, "New playlist");
      assert.equal(position.before, "start");
      events.push("allocate");
      tree.items.unshift(p);
      return p.uri;
    },
    move(items, position) {
      assert.deepEqual(plain(items), [{ uri: p.uri }]);
      assert.deepEqual(plain(position), { before: { uri: "spotify:end-group:" + nested.hash } });
      tree.items.splice(tree.items.indexOf(p), 1);
      nested.items.push(p);
    }
  };
  const { run } = fixture({
    RootlistAPI: rootService,
    PlaylistAPI: {
      getMetadata: () => p,
      getContents: (_, { offset, limit }) => paged(rows, offset, limit),
      updateDetails(_, fields) {
        events.push("details");
        if ("name" in fields) p.name = fields.name;
        if ("description" in fields) p.description = fields.description;
        if (fields.imageUploadToken) p.images = [{ url: "https://i.scdn.co/image/new-cover" }];
      },
      add(_, uris) {
        assert.equal(permission, "BLOCKED");
        events.push("tracks");
        rows.push(...uris.map(uri => ({ uri })));
      },
      uploadImage: async image => {
        assert.equal(image.type, "image/jpeg");
        assert.equal(image.size, 6);
        return "accepted";
      }
    },
    PlaylistPermissionsAPI: {
      getBasePermission: () => permission,
      setBasePermission(_, state) {
        permission = state;
        events.push(state);
      }
    }
  });
  assert.equal((await run({ op: "createFolder", name: "New", folder: "Inbox" })).status, "ambiguous_folder");
  assert.equal((await run({ op: "createFolder", name: "New", folder: ["Inbox"] })).folder.parentUri, nested.uri);
  assert.equal((await run({ op: "create", name: "Incomplete cover", coverJpegBase64: "/9j/AAAA" })).status, "invalid_request");
  assert.deepEqual(events, []);
  const created = await run({ op: "create", name: "Sample", description: "Sample description", tracks: [track(1).uri, track(1).uri] });
  assert.deepEqual(events, ["allocate", "BLOCKED", "details", "tracks"]);
  assert.equal(created.status, "ok");
  assert.equal(created.playlist.visibility, "private");
  assert.equal(created.savedCount, 2);
  const preview = await run({ op: "moveToFolder", playlist: p.uri, folder: nested.uri, dryRun: true });
  assert.equal(preview.fromFolder, null);
  assert.equal((await run(preview.apply)).folder.uri, nested.uri);
  assert.equal((await run({ ...preview.apply, folder: "root" })).status, "conflict");
  assert.equal((await run({ op: "edit", playlist: p.uri, coverJpegBase64: "/9j//v/Z", visibility: "public" })).status, "ok");
  assert.deepEqual(events.slice(-2), ["details", "VIEWER"]);
  assert.equal(permission, "VIEWER");
  assert.equal(p.images.length, 1);
  assert.equal((await run({ op: "edit", playlist: p.uri, name: "Private title", visibility: "private" })).status, "ok");
  assert.deepEqual(events.slice(-2), ["BLOCKED", "details"]);
});

test("model plans reject malformed text and non-permutations; playback needs an active device", async () => {
  const tracks = [track(1), track(2)];
  const playlist = list(1, { canEditItems: true, totalLength: 2 });
  const played = [];
  const current = { context: { uri: playlist.uri }, isPaused: true };
  const { run, ctx } = fixture({
    PlaylistAPI: { getMetadata: () => playlist, getContents: (_, { offset, limit }) => paged(tracks, offset, limit) },
    ConnectDevicesAPI: { getActiveDevice: () => ({ name: "Fixture" }) },
    PlayerAPI: {
      getState: () => current,
      play(context, meta, opts) {
        played.push(plain({ context, meta, opts }));
        Object.assign(current, { context: { uri: "spotify:user:fixture:collection" }, shuffle: opts.shuffle, isPaused: false, item: tracks[0] });
      }
    }
  });
  const start = await run({ op: "aiPrompt", playlist: playlist.uri, purpose: "order" });
  assert.equal(start.base.items.length, 2);
  assert.equal((await ctx.spotifyLibrary({ op: "aiPlan", base: start.base, modelOutput: '{"order":[1,1]}' }, "playlist")).status, "invalid_model_output");
  const plan = await ctx.spotifyLibrary({ op: "aiPlan", base: start.base, modelOutput: '```json\n{"order":[2,1]}\n```' }, "playlist");
  assert.deepEqual(plain(plan.apply.order), [2, 1]);
  assert.equal(plan.apply.revision, start.base.revision);
  const details = await ctx.spotifyLibrary({ op: "aiPrompt", purpose: "details", brief: "Bossa nova" }, "playlist");
  const draft = await ctx.spotifyLibrary({ op: "aiPlan", base: details.base, modelOutput: {
    name: "Bossa Nova", description: "Gentle rhythms", coverPrompt: "A guitar by a window"
  } }, "playlist");
  assert.deepEqual(plain(draft.apply), { op: "create", name: "Bossa Nova", description: "Gentle rhythms" });
  assert.equal((await run({ op: "playLiked", dryRun: true }, "library")).status, "ok");
  assert.deepEqual(played, []);
  const playback = await run({ op: "playLiked", shuffle: true }, "library");
  assert.equal(playback.playing, true);
  assert.equal(played[0].context.uri, "spotify:collection:tracks");
  assert.equal((await ctx.spotifyLibrary("openLiked", "library")).openUrl, "spotify:collection:tracks");
});
