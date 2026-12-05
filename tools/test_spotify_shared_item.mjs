import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../iphone/spotify-shared-item.js", import.meta.url), "utf8");
const player = "https://open.spotify.com";
const track = "4cOdK2wGLETKBW3PvgPWqT";
const playlist = "31A9RawDFbaOtuuWVLbUzz";
const show = "4ez5NQopq7PCIFjdtCtLPu";
const episode = "7makk4oTQel546B0PZlDM5";

class MockRequest {
  static fixtures = new Map();

  constructor(url) {
    this.url = url;
  }
  async loadString() {
    const { body = "", statusCode = 404, url, redirects = [] } = MockRequest.fixtures.get(this.url) || {};
    for (const destination of redirects) {
      if (!this.onRedirect({ url: destination })) {
        this.response = { url: this.url, statusCode: 302 };
        return "";
      }
    }
    this.response = { statusCode, url: url || this.url };
    return body;
  }
}

function fixture(path, { body = "", url, redirects, statusCode = 200 }) {
  MockRequest.fixtures.set(path, { body, url, redirects, statusCode });
}

function title(name, path) {
  return `<meta property="og:title" content="${name}"><meta property="og:url" content="${player}${path}">`;
}
function initialState(uri, entity) {
  const state = { entities: { items: { [uri]: entity } }, session: { token: "discard-me" } };
  return `<script id="initialState" type="text/plain">${Buffer.from(JSON.stringify(state)).toString("base64")}</script>`;
}
function embed(path, data) {
  fixture(player + "/oembed?url=" + encodeURIComponent(player + path), { body: JSON.stringify(data) });
}
async function run(parameter, Request = MockRequest, pasteboard = "", additionalArgs = {}) {
  let result;
  const context = {
    args: { shortcutParameter: parameter, urls: [], ...additionalArgs },
    config: { runsInApp: false },
    Request,
    Data: { fromBase64String: text => ({ toRawString: () => Buffer.from(text, "base64").toString("utf8") }) },
    Script: { setShortcutOutput: value => { result = value; }, complete() {} },
    Pasteboard: { pasteString: () => pasteboard },
  };
  await vm.runInNewContext("(async () => {" + source + "})()", context);
  return JSON.parse(JSON.stringify(result));
}

test("Scriptable text and URL inputs survive an empty shortcut parameter", async () => {
  const link = "spotify:local:Artist:Album:Explicit+Input:42";
  const clipboard = "spotify:local:Other:Album:Clipboard:10";
  for (const provided of [{ urls: [link] }, { texts: [link] }]) {
    assert.equal((await run([], MockRequest, clipboard, provided)).title, "Explicit Input");
  }
  await assert.rejects(run("ordinary text", MockRequest, clipboard), /Share a Spotify link/);
});

test("normalizes shared links and parses a track with separate artist entities", async () => {
  const path = "/track/" + track;
  const uri = "spotify:track:" + track;
  fixture(player + path, {
    body: title("A &amp; B", path) + initialState(uri, {
      name: "A & B", firstArtist: { items: [{ profile: { name: "Élodie" } }] },
      otherArtists: { items: [{ profile: { name: "Björn" } }] }, duration: { totalMilliseconds: 213573 },
    }),
  });
  embed(path, { iframe_url: player + "/embed" + path + "?si=secret", title: "Wrong title" });
  const share = player + "/intl-fr" + path + "?si=private-id";
  const item = await run(["See this:", "Try " + share + " today."]);
  assert.equal(item.kind, "track");
  assert.equal(item.url, player + path);
  assert.equal(item.shareUrl, share);
  assert.equal(item.title, "A & B");
  assert.deepEqual(item.artists, ["Élodie", "Björn"]);
  assert.equal(item.durationMs, 213573);
  assert.ok(item.embedHtml.includes('title="A &amp; B"'));
  assert.ok(!item.embedHtml.includes("secret") && !item.embedHtml.includes("private-id"));
  assert.ok(!JSON.stringify(item).includes("discard-me"));
});

test("classifies audiobooks published under show URLs", async () => {
  const path = "/show/" + show;
  const uri = "spotify:show:" + show;
  fixture(player + path, { body: title("Fourth Wing", path) + initialState(uri, {
    __typename: "Audiobook", name: "Fourth Wing", authorsV2: [{ name: "Rebecca Yarros" }],
    narrators: [{ name: "Teddy Hamilton" }, { name: "Rebecca Soler" }],
    pages: { totalCount: 45 },
  }) });
  const item = await run(uri);
  assert.equal(item.kind, "show");
  assert.equal(item.subtype, "audiobook");
  assert.deepEqual(item.authors, ["Rebecca Yarros"]);
  assert.deepEqual(item.narrators, ["Teddy Hamilton", "Rebecca Soler"]);
  assert.equal(item.totalItems, 45);
});

test("preserves episode time and skips an embed for another item", async () => {
  const path = "/episode/" + episode;
  fixture(player + path, { body: title("Episode from Page", path) });
  embed(path, { iframe_url: player + "/embed/playlist/" + playlist });
  assert.equal((await run(player + path + "?t=42&si=test")).embed, undefined);
  embed(path, { iframe_url: player + "/embed" + path });
  const item = await run({ url: player + path + "?t=42&si=test" });
  assert.equal(item.startSeconds, 42);
  assert.equal(item.embed.url, player + "/embed" + path + "?t=42");
});

test("preserves both short link and invite path without using a third-party redirect", async () => {
  const invite = player + "/blend/invitation?token=private%2Dtoken";
  const short = "https://spotify.link/aKnownInvite";
  fixture(short, { url: invite, redirects: ["https://spotify.app.link/aKnownInvite", invite] });
  const item = await run(short);
  assert.equal(item.kind, "blend");
  assert.equal(item.openUrl, invite);
  assert.equal(item.shareUrl, short);
  assert.equal(item.status, "link_only");
  const unsafe = "https://spotify.link/anUnsupportedRedirect";
  fixture(unsafe, { url: "https://example.org", redirects: ["https://example.org"] });
  assert.equal((await run(unsafe)).status, "unresolved");
  await assert.rejects(run("https://open.spotify.com.example.org/track/" + track), /Share a Spotify link/);
});

test("handles radio seeds, legacy playlists, profiles, and local URIs", async () => {
  const station = await run("spotify:station:track:" + track);
  assert.equal(station.kind, "station");
  assert.equal(station.seed.id, track);
  assert.equal(station.seed.title, "A & B");
  assert.equal(station.embed, undefined);
  const old = await run("spotify:user:some.user:playlist:" + playlist);
  assert.equal(old.uri, "spotify:playlist:" + playlist);
  assert.equal(old.status, "link_only");
  assert.equal((await run("https://open.spotify.com/user/r%C3%A9mi")).id, "rémi");
  const local = await run("", MockRequest, "spotify:local:An+Artist:A+B:Good+Song:120");
  assert.equal(local.status, "local_only");
  assert.equal(local.title, "Good Song");
  assert.equal(local.durationMs, 120000);
  assert.equal(local.url, undefined);
});
