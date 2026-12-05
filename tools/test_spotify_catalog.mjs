import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";

const read = name => readFileSync(new URL("../iphone/" + name, import.meta.url), "utf8");
const code = read("spotify-shared-item.js").split("// Standalone Scriptable entry point.")[0] + read("spotify-catalog.js");
const web = "https://open.spotify.com";
const playlist = "spotify:playlist:31A9RawDFbaOtuuWVLbUzz";
const track = "spotify:track:3OUaTEgKLHVIb0ZMavyPY7";
const album = "spotify:album:0bh9TnPCRsV5oJYb5K8Ytp";
const artist = "spotify:artist:0hQBkU2vuMYXucmd89JUSw";
const episode = "spotify:episode:7makk4oTQel546B0PZlDM5";
const book = "spotify:show:4ez5NQopq7PCIFjdtCtLPu";
const link = uri => web + "/" + uri.slice(8).replace(":", "/");
const embed = uri => web + "/oembed?url=" + encodeURIComponent(link(uri));
const local = "spotify:local:Tom+Cardy:Demo:Practice:0";

function page(uri, data) {
  const state = { entities: { items: { [uri]: { uri, ...data } } }, session: { token: "never-store-this" } };
  return '<meta property="og:url" content="' + link(uri) + '"><script id="initialState">' +
    Buffer.from(JSON.stringify(state)).toString("base64") + "</script>";
}
const artistData = { uri: artist, profile: { name: "Tom Cardy" } };
const trackData = { uri: track, name: "Hey I Don't Work Here", artists: { items: [artistData] },
  albumOfTrack: { uri: album, name: "Big Dumb Idiot" }, duration: { totalMilliseconds: 0 }, contentRating: { label: "NONE" } };
function playlistPage(rows) {
  return page(playlist, { name: "Upbeat Apoplexy", ownerV2: { data: { uri: "spotify:user:yokoboji", name: "yokoboji" } },
    content: { totalCount: 388, pagingInfo: { nextOffset: rows.length }, items: rows.map(v => ({ itemV2: { data: v } })) } });
}

function harness(t, { live = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "spotify-catalog-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const calls = [], records = new Map(), controls = {};
  const fm = {
    libraryDirectory: () => root, joinPath: join, fileExists: existsSync, listContents: readdirSync,
    createDirectory: (p, recursive) => mkdirSync(p, { recursive }), readString: p => readFileSync(p, "utf8"),
    writeString: (p, v) => writeFileSync(p, v),
    move: (a, b) => { if (controls.failMove) throw Error("Disk full"); renameSync(a, b); },
  };
  class Request {
    constructor(url) { this.url = url; }
    async loadString() {
      calls.push(this.url);
      if (live) {
        const response = await fetch(this.url, { headers: { ...this.headers, "User-Agent": "Mozilla/5.0" },
          signal: AbortSignal.timeout(15000) });
        this.response = { statusCode: response.status, url: response.url, headers: Object.fromEntries(response.headers) };
        return response.text();
      }
      const fixture = records.get(this.url);
      const record = typeof fixture === "function" ? await fixture() : fixture;
      if (record?.url && !this.onRedirect({ url: record.url })) throw Error("Unexpected redirect");
      this.response = { statusCode: record?.status ?? (record ? 200 : 404), url: record?.url || this.url, headers: record?.headers };
      return record?.body || "";
    }
  }
  // Consecutive synthetic HTTP responses otherwise happen in the same millisecond.
  // Model their order explicitly. Production breaks simultaneous observations' ties by ID.
  let lastObservationAt = 0;
  class FixtureDate extends Date {
    constructor(...values) {
      if (!values.length) lastObservationAt = Math.max(Date.now(), lastObservationAt + 1);
      super(...(values.length ? values : [lastObservationAt]));
    }
  }
  const context = vm.createContext({ Date: FixtureDate, FileManager: { local: () => fm }, UUID: { string: randomUUID }, Request,
    Data: { fromBase64String: value => ({ toRawString: () => Buffer.from(value, "base64").toString("utf8") }) } });
  const run = vm.runInContext(code + "\ncatalogRequest;", context);
  async function invoke(op, p = {}) { return JSON.parse(JSON.stringify(await run({ v: 1, op, ...p }))); }
  return { root, calls, controls, records, run: invoke };
}

test("captures all originals, shares one fetch per target, preserves moments and has no clipboard dependency", async t => {
  const { run, calls, records } = harness(t);
  records.set(link(episode), { body: page(episode, { name: "Chapter", type: "AUDIOBOOK_CHAPTER",
    showOrAudiobook: { data: { uri: book, name: "Book" } } }) });
  records.set(embed(episode), { body: JSON.stringify({ iframe_url: web + "/embed/episode/" + episode.split(":")[2] }) });
  const one = link(episode) + "?t=0&si=one", two = link(episode) + "?t=42&si=two";
  const batch = { captureId: "batch", items: ["Hear " + one + " then " + two + ".", { shareUrl: one, uri: episode }, local] };
  const capture = await run("capture", batch);
  assert.equal(capture.status, "captured", capture.message);
  assert.deepEqual(capture.receipts.map(r => r.raw), [one, two, one, local]);
  assert.equal(capture.item.startSeconds, 0);
  assert.equal(capture.item.subtype, "audiobook-chapter");
  assert.equal(calls.filter(u => u === link(episode)).length, 1);
  for (const [i, s] of [[0, 0], [1, 42]]) {
    assert.match((await run("format", { ref: "share/batch/" + i, as: "embedHtml" })).value, new RegExp("\\?t=" + s + '"'));
  }
  assert.doesNotMatch((await run("format", { ref: episode, as: "embedHtml" })).value, /\?t=|si=/);
  assert.equal((await run("format", { ref: one, as: "webUrl" })).value, link(episode));
  assert.deepEqual((await run("related", { ref: episode, relation: "book" })).items.map(r => r.uri), [book]);
  assert.equal((await run("get", { ref: local })).item.durationMs, 0);
  const n = calls.length;
  assert.deepEqual((await run("capture", batch)).receipts, capture.receipts);
  assert.equal(calls.length, n);
  assert.equal((await run("capture", { ...batch, items: [two] })).status, "conflict");
  assert.notEqual((await run("capture", { items: [two], network: false })).captureId, "batch");
  assert.equal((await run("capture", { items: ["no URL"] })).status, "invalid_request");
});

test("a persisted receipt is visible during a suspended lookup, simultaneous captures both survive, unfinished files are ignored", async t => {
  const { run, records, controls, root } = harness(t);
  let release, started;
  const wait = new Promise(r => { release = r; });
  const entered = new Promise(r => { started = r; });
  records.set(link(track), async () => { started(); await wait; return { status: 404 }; });
  const running = run("capture", { captureId: "pending", items: track });
  await entered;
  assert.equal((await run("get", { ref: "share/pending/0" })).item.uri, track);
  const parallel = await run("capture", { captureId: "next", items: album, network: false });
  assert.equal(parallel.status, "captured");
  release(); await running;
  controls.failMove = true;
  assert.equal((await run("capture", { captureId: "failed", items: local })).status, "storage_error");
  assert.ok(readdirSync(join(root, "SpotifyCatalog/v1")).some(name => name.endsWith(".pending")));
  assert.equal((await run("get", { ref: "share/failed/0" })).status, "not_found");
  assert.equal((await run("search", { scope: "shared" })).total, 2);
  controls.failMove = false;
  assert.equal((await run("capture", { captureId: "failed", items: local })).status, "captured");
});

test("playlist and album rows form searchable, traceable relationships with ordered duplicates and partial coverage", async t => {
  const { run, records, calls } = harness(t);
  records.set(link(playlist), { body: playlistPage([trackData, trackData, { __typename: "NotFound" }]) });
  records.set(link(album), { body: '<meta name="music:release_date" content="2022-12-09">' +
    page(album, { name: "Big Dumb Idiot", artists: { items: [artistData] },
      tracksV2: { items: [{ track: { ...trackData, albumOfTrack: undefined } }], totalCount: 1, pagingInfo: { offset: 0, nextOffset: null } } }) });
  await run("capture", { captureId: "playlist", items: link(playlist) });
  const from = await run("get", { ref: playlist });
  assert.deepEqual(from.item.coverage, from.coverage);
  assert.deepEqual([from.coverage.observedCount, from.coverage.identifiedCount, from.coverage.reportedTotal, from.coverage.nextOffset], [3, 2, 388, 3]);
  const encoded = JSON.stringify(await run("export"));
  assert.doesNotMatch(encoded, /never-store-this|<script/);
  assert.equal(calls.length, 2);
  const search = await run("search", { q: "Tóm Cárdy", kinds: ["track"], scope: "discovered" });
  assert.equal(search.items[0].ref, track);
  assert.equal(search.items[0].subtitle, "Tom Cardy · Big Dumb Idiot");
  assert.equal((await run("search", { q: "Tom Cardy", kinds: ["track"], scope: "shared" })).total, 0);
  let members = await run("related", { ref: track, direction: "in", relation: "contains" });
  assert.deepEqual(members.edges.map(e => e.position), [0, 1]);
  assert.deepEqual(members.items.map(r => r.uri), [playlist]);
  assert.equal((await run("related", { ref: track, relation: "album" })).items[0].uri, album);
  assert.equal((await run("get", { ref: track })).provenance.title.sourceRefs[0], "share/playlist/0");
  assert.equal((await run("get", { ref: track })).item.explicit, false);
  const fields = { ref: { kind: "album", id: album.split(":")[2] }, fields: ["releaseDate"] };
  assert.deepEqual((await run("ensure", fields)).missing, ["releaseDate"]);
  assert.equal(calls.length, 2);
  assert.equal((await run("ensure", { ...fields, network: true })).item.releaseDate, "2022-12-09");
  assert.equal((await run("related", { ref: album, relation: "contains" })).items[0].uri, track);
  assert.equal((await run("get", { ref: album })).provenance.title.origin, "page");
  const count = calls.length;
  await run("ensure", { ...fields, network: true });
  assert.equal(calls.length, count);
  records.set(link(playlist), { body: playlistPage([trackData]) });
  await run("capture", { items: playlist });
  members = await run("related", { ref: playlist, relation: "contains" });
  assert.deepEqual(members.edges.map(e => [e.position, e.historical]), [[0, false], [1, true]]);
  assert.equal((await run("related", { ref: playlist, relation: "contains", history: true })).edges.length, 3);
});

test("itemV3 playlist rows add searchable tracks and relationships when an older capture missed them", async t => {
  const { run, records, calls } = harness(t);
  const legacyTrack = track.slice(0, -1) + "8";
  const typedTrack = track.slice(0, -1) + "9";
  const show = "spotify:show:2MAi0BvDc6GTFvKFPXnkCL";
  const modernTrack = {
    uri: track,
    identityTrait: {
      name: trackData.name,
      contributors: { items: [{ uri: artist, name: "Tom Cardy" }] },
      contentHierarchyParent: { uri: album, identityTrait: { name: "Big Dumb Idiot" } },
    },
    consumptionExperienceTrait: { duration: { seconds: 295 }, contentRatings: ["CONTENT_RATING_EXPLICIT"] },
    typedEntity: { data: { __typename: "Track" } },
  };
  const unavailable = { __typename: "NotFound" };
  const v3 = data => ({ itemV3: { data } });
  const mixed = [
    v3(modernTrack),
    v3(unavailable),
    v3(modernTrack),
    { ...v3(unavailable), itemV2: { data: { ...trackData, uri: legacyTrack } } },
    v3({
      uri: episode,
      identityTrait: { name: "Example Episode", contentHierarchyParent: { uri: show, identityTrait: { name: "Example Show" } } },
    }),
    v3({
      uri: typedTrack,
      typedEntity: { data: { ...trackData, uri: typedTrack, name: "Typed Track", trackNumber: 2, discNumber: 1 } },
    }),
  ];

  records.set(link(playlist), { body: playlistPage([unavailable]) });
  const original = await run("capture", { captureId: "before-fix", items: playlist });
  assert.equal(original.item.coverage.identifiedCount, 0);
  records.set(link(playlist), { body: page(playlist, {
    name: "Upbeat Apoplexy",
    content: { items: mixed, totalCount: 388, pagingInfo: { offset: 30, nextOffset: 36 } },
  }) });
  const refreshed = await run("capture", { captureId: "after-fix", items: playlist });
  assert.equal(refreshed.status, "captured", refreshed.message);
  const { coverage } = refreshed.item;
  assert.deepEqual([coverage.offset, coverage.observedCount, coverage.identifiedCount, coverage.reportedTotal, coverage.nextOffset],
    [30, 6, 5, 388, 36]);

  const n = calls.length;
  const members = await run("related", { ref: playlist, relation: "contains" });
  assert.deepEqual(members.edges.map(edge => [edge.position, edge.to]), [
    [30, track], [32, track], [33, legacyTrack], [34, episode], [35, typedTrack],
  ]);
  assert.deepEqual(members.items.map(row => row.uri), [track, legacyTrack, episode, typedTrack]);
  const results = await run("search", { q: "Tom Cardy", kinds: ["track"], scope: "discovered" });
  assert.ok(results.items.some(item => item.uri === track && item.subtitle === "Tom Cardy · Big Dumb Idiot"));
  const saved = await run("get", { ref: track });
  assert.equal(saved.item.title, trackData.name);
  assert.equal(saved.item.durationMs, 295000);
  assert.equal(saved.item.explicit, true);
  assert.deepEqual(saved.provenance.title.sourceRefs, ["share/after-fix/0"]);
  for (const [ref, relation, target] of [[track, "album", album], [track, "artist", artist], [episode, "series", show]]) {
    assert.deepEqual((await run("related", { ref, relation })).items.map(item => item.uri), [target]);
  }
  const { item: typed } = await run("get", { ref: typedTrack });
  assert.deepEqual([typed.title, typed.artist, typed.durationMs, typed.explicit, typed.trackNumber, typed.discNumber],
    ["Typed Track", "Tom Cardy", 0, false, 2, 1]);
  assert.equal(calls.length, n);
});

test("opaque links, legacy playlists, link aliases, offline retries and independent format capabilities", async t => {
  const { run, records, calls } = harness(t);
  const short = "https://spotify.link/catalog-test", jam = web + "/jam/invite?token=x.y!";
  const old = "spotify:user:test:playlist:" + playlist.split(":")[2];
  const capture = await run("capture", { items: [short, jam, old, local], network: false });
  assert.equal(capture.receipts[0].status, "unresolved");
  assert.equal((await run("format", { ref: jam, as: "openUrl" })).value, jam);
  assert.equal((await run("get", { ref: jam })).item.url, web + "/jam/invite");
  assert.equal((await run("format", { ref: jam, as: "webUrl" })).status, "unavailable");
  assert.equal((await run("format", { ref: jam, as: "playInput" })).status, "unavailable");
  assert.equal((await run("format", { ref: local, as: "webUrl" })).status, "unavailable");
  assert.equal((await run("get", { ref: old })).item.uri, playlist);
  const publicUrl = link(playlist) + "?si=keep";
  records.set(short, { url: publicUrl });
  records.set(link(playlist), { body: playlistPage([]) });
  const resolved = await run("ensure", { ref: capture.receipts[0].ref, network: true });
  assert.equal(resolved.receipt.raw, short);
  assert.equal(resolved.item.openUrl, publicUrl);
  assert.equal(resolved.item.title, "Upbeat Apoplexy");
  assert.deepEqual((await run("format", { ref: short, as: "playInput" })).value, { uri: playlist, title: "Upbeat Apoplexy" });
  assert.ok(!calls.includes(publicUrl));
  const books = await run("capture", { items: book, network: false });
  records.set(link(book), { body: page(book, { __typename: "Audiobook", name: "Audio Book" }) });
  assert.equal((await run("ensure", { ref: books.receipts[0].ref, network: true })).item.subtype, "audiobook");
  assert.equal((await run("search", { kinds: ["audiobook"] })).items[0].uri, book);
});

test("a seeded station links offline, ensure stays on target, and a share can enrich its seed", async t => {
  const { run, records, calls } = harness(t);
  const station = "spotify:station:track:" + track.split(":")[2];
  await run("capture", { items: station, network: false });
  assert.equal((await run("related", { ref: station, relation: "seed" })).items[0].uri, track);
  records.set(link(track), { body: page(track, trackData) });
  await run("ensure", { ref: station, network: true });
  assert.ok(!calls.includes(link(track)));
  const shared = await run("capture", { items: station });
  assert.equal(shared.item.seed.title, trackData.name);
  assert.equal(shared.item.seed.artist, "Tom Cardy");
  assert.equal(shared.item.playInput.title, trackData.name);
  assert.equal((await run("get", { ref: track })).provenance.title.origin, "page");
  const video = await run("capture", { items: link(track) + "/video", network: false });
  assert.equal(video.item.variant, "video");
  assert.equal((await run("get", { ref: track })).item.variant, undefined);
});

test("search disambiguates equal titles, keeps identifiers case-sensitive and merges fields by source", async t => {
  const { run, records } = harness(t);
  const other = track.slice(0, -1) + "8";
  for (const uri of [track, other]) await run("observe", { ref: uri, item: { title: "Same", durationMs: 0, explicit: false } });
  const found = await run("search", { q: "Sáme" });
  assert.equal(found.items.length, 2);
  assert.equal(new Set(found.labels).size, 2);
  assert.equal(found.choices[found.items[0].label], found.items[0].ref);
  assert.equal((await run("get", { ref: "Same" })).status, "ambiguous");
  assert.equal((await run("get", { ref: track.toLowerCase() })).status, "not_found");
  assert.equal((await run("search", { q: track.split(":")[2].toLowerCase() })).total, 0);
  records.set(link(track), { body: page(track, { name: "Direct Title" }) });
  await run("ensure", { ref: track, fields: ["releaseDate"], network: true });
  await run("observe", { ref: track, item: { title: "Older copy" } });
  records.set(link(track), { status: 404 });
  const partial = await run("ensure", { ref: track, fields: ["releaseDate"], network: true });
  assert.equal(partial.item.title, "Direct Title");
  assert.equal(partial.item.explicit, false);
  assert.equal(partial.item.durationMs, 0);
  assert.equal(partial.lastAttempt.httpStatus, 404);
  assert.equal((await run("observe", { ref: track, item: { uri: other, title: "wrong" } })).status, "conflict");
});

test("rate limiting survives separate invocations and suppresses further requests", async t => {
  const { run, records, calls } = harness(t);
  records.set(link(track), { status: 429, headers: { "Retry-After": "90" } });
  await run("capture", { items: [track, album] });
  const before = calls.length;
  const result = await run("ensure", { ref: album, fields: ["title"], network: true });
  assert.ok(result.retryAt > Date.now());
  assert.equal(calls.length, before);
});

test("versioned backups restore into a fresh store atomically and can be replayed", async t => {
  const src = harness(t), dst = harness(t);
  await src.run("capture", { captureId: "one", items: local });
  await src.run("observe", { ref: album, item: { title: "My album", unknownPrivateKey: "discard" } });
  const backup = await src.run("export");
  assert.doesNotMatch(JSON.stringify(backup), /unknownPrivateKey|discard/);
  assert.equal((await dst.run("import", { backup: JSON.stringify(backup) })).added, 2);
  assert.equal((await dst.run("import", { backup })).added, 0);
  assert.equal((await dst.run("get", { ref: album })).item.title, "My album");
  const conflict = structuredClone(backup);
  const changed = conflict.events.find(e => e.type === "capture");
  changed.id = randomUUID(); changed.inputs = [track];
  assert.equal((await dst.run("import", { backup: conflict })).status, "conflict");
  assert.deepEqual(await dst.run("export"), backup);
  assert.equal((await dst.run("import", { backup: { v: 1, format: "spotify-catalog", events: [{}] } })).status, "invalid_data");
  const altered = structuredClone(backup);
  altered.events.find(e => e.facts).facts[0].fields.unrelated = "outside the catalog";
  assert.equal((await dst.run("import", { backup: altered })).status, "invalid_data");
  assert.deepEqual(await dst.run("export"), backup);
});

test("live public playlist, offline artist search, then public album lookup", { skip: !process.env.SPOTIFY_CATALOG_LIVE }, async t => {
  const { run, calls } = harness(t, { live: true });
  const captured = await run("capture", { items: link(playlist) });
  assert.equal(captured.item?.title, "Upbeat Apoplexy", JSON.stringify(captured));
  const n = calls.length;
  const { coverage } = await run("get", { ref: playlist });
  const members = await run("related", { ref: playlist, relation: "contains" });
  assert.ok(coverage.identifiedCount > 0);
  assert.equal(members.edges.length, coverage.identifiedCount);
  assert.ok(members.edges.some(edge => edge.to === track));
  const result = await run("search", { q: "Tom Cardy", kinds: ["track"] });
  assert.ok(result.items.some(row => row.uri === track));
  assert.ok((await run("related", { ref: track, relation: "album" })).items.some(row => row.uri === album));
  assert.equal(calls.length, n);
  const updated = await run("ensure", { ref: album, fields: ["releaseDate"], network: true });
  assert.equal(updated.item.releaseDate, "2022-12-09");
  t.diagnostic(`Identified ${coverage.identifiedCount} of ${coverage.observedCount} supplied rows (${coverage.reportedTotal} reported).`);
});
