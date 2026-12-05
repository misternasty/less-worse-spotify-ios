// Deprecated. Use Spotify Web Playback with { v: 1, op: "state" } for live Spotify playback.
// This standalone Scriptable bridge remains available for existing Last.fm callers.

const userKey = "less-worse-spotify.lastfm.username";
const apiKey = "less-worse-spotify.lastfm.api-key";

async function editSettings() {
  const dialog = new Alert();
  dialog.title = "Last.fm Now Playing (Deprecated)";
  dialog.message = "Use Spotify Web Playback for new shortcuts. To keep using Last.fm, enter your username and API key. A blank API key keeps the saved key.";
  dialog.addTextField("Username", Keychain.contains(userKey) ? Keychain.get(userKey) : "");
  dialog.addSecureTextField("API key");
  dialog.addAction("Save and Check Now Playing");
  dialog.addCancelAction("Cancel");
  if (await dialog.presentAlert() < 0) return false;

  const username = dialog.textFieldValue(0).trim();
  const key = dialog.textFieldValue(1).trim();
  if (!username || (!key && !Keychain.contains(apiKey))) {
    throw new Error("A Last.fm username and API key are required.");
  }
  Keychain.set(userKey, username);
  if (key) Keychain.set(apiKey, key);
  return true;
}

async function getNowPlaying() {
  if (!Keychain.contains(userKey) || !Keychain.contains(apiKey)) {
    throw new Error("Run Last.fm Now Playing in Scriptable to save your settings.");
  }
  const username = encodeURIComponent(Keychain.get(userKey));
  const key = encodeURIComponent(Keychain.get(apiKey));
  const request = new Request(
    "https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks&format=json&limit=1" +
    "&user=" + username + "&api_key=" + key
  );
  request.timeoutInterval = 8;
  request.onRedirect = () => null;

  let data;
  try {
    data = await request.loadJSON();
  } catch {
    throw new Error("Could not read the Last.fm response.");
  }
  if (data?.error) throw new Error("Last.fm returned error code " + data.error + ".");
  if (request.response.statusCode !== 200 || !Array.isArray(data?.recenttracks?.track)) {
    throw new Error("Last.fm did not return a track list.");
  }

  const track = data.recenttracks.track.find(item => String(item?.["@attr"]?.nowplaying) === "true");
  const result = {
    source: "last.fm",
    observedAt: new Date().toISOString(),
    status: track ? "now_playing" : "no_now_playing_marker"
  };
  if (track) {
    result.title = track.name || "";
    result.artist = track.artist?.["#text"] || "";
    result.album = track.album?.["#text"] || "";
    result.lastFmUrl = track.url || "";
  }
  return result;
}

if (!config.runsInApp || await editSettings()) {
  const result = await getNowPlaying();
  if (config.runsInApp) {
    await QuickLook.present(JSON.stringify(result, null, 2));
  } else {
    Script.setShortcutOutput(result);
  }
}
Script.complete();
