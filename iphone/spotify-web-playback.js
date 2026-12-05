// Run inside Scriptable. The page function also runs in WebKit tests.
const spotifyPlayerURL = "https://open.spotify.com/";

function spotifyPageSession(page = document) {
  if (location.origin !== "https://open.spotify.com") return null;
  try {
    const mobile = page.getElementById("initialState");
    const raw = (mobile ?? page.getElementById("appServerConfig"))?.textContent.trim();
    if (!raw) return null;
    const parsed = JSON.parse(raw.startsWith("{") ? raw : atob(raw));
    const session = mobile ? parsed.session : parsed;
    const flag = session?.features?.isMWPAndPlaybackCapable;
    return { playbackCapable: typeof flag === "boolean" ? flag : null,
      signedIn: typeof session?.isAnonymous === "boolean" ? !session.isAnonymous : null };
  } catch {
    return null;
  }
}

function webViewDeadline(task, milliseconds) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = Timer.schedule(milliseconds, false, () => reject(new Error("The WebView did not respond in time.")));
  });
  return Promise.race([task, timeout]).finally(() => timer.invalidate());
}

function spotifyWebVersion() {
  return /^\d+\.\d+/.exec(Device.systemVersion())?.[0] ?? "";
}

function spotifyOriginPage(view) {
  return webViewDeadline(view.loadHTML("<!doctype html><meta charset=utf-8><title>Spotify</title>",
    spotifyPlayerURL), 4000);
}

function spotifyWebWait(milliseconds) {
  return new Promise(resolve => Timer.schedule(milliseconds, false, resolve));
}

// Evaluated in a top-level WebView at the Web Player origin. WebKit supplies the session cookies.
async function spotifyFetchPage(version, readSession, profile = "session") {
  const origin = "https://open.spotify.com";
  if (location.origin !== origin || window.top !== window) return { phase: "unexpected_page" };
  const ua = navigator.userAgent;
  const mobile = /^\d+\.\d+$/.test(version) && /\b(?:iPhone|iPad)\b.*\bAppleWebKit\//.test(ua) &&
    /\bMobile\/\w+/.test(ua);
  if (!mobile && profile === "mobile") return { phase: "unsupported_browser" };
  const headers = { Accept: "text/html" };
  if (profile === "desktop" && mobile) {
    const engine = /\bAppleWebKit\/[\d.]+/.exec(ua)?.[0] ?? "AppleWebKit/605.1.15";
    headers["User-Agent"] = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) " + engine +
      " (KHTML, like Gecko) Version/" + version + " Safari/605.1.15";
  } else if (mobile) {
    const browser = /\bVersion\//.test(ua) ? ua : ua.replace(/ (Mobile\/\S+)/, " Version/" + version + " $1");
    headers["User-Agent"] = /\bSafari\//.test(browser) ? browser : browser + " Safari/604.1";
  }
  try {
    // iPhone WebKit honored User-Agent on a same-origin fetch. Scriptable's navigation did not.
    const response = await fetch(origin + "/", { headers, credentials: "same-origin", cache: "no-store", redirect: "error" });
    if (!response.ok || new URL(response.url).origin !== origin ||
        !/^text\/html\b/i.test(response.headers.get("Content-Type") || "")) return { phase: "page_unavailable" };
    const html = await response.text();
    const page = new DOMParser().parseFromString(html, "text/html");
    if (profile === "desktop" && !page.querySelector('script[src*="/build/web-player/web-player."]')) {
      return { phase: "desktop_unavailable" };
    }
    const flags = readSession(page);
    if (flags?.signedIn == null) return { phase: "unknown_session", flags };
    return { phase: "loaded", flags, html, policy: response.headers.get("Content-Security-Policy") };
  } catch {
    return { phase: "page_unavailable" };
  }
}

// Session management.
const spotifyAccountsOrigin = "https://accounts.spotify.com";

function spotifySessionRequest(input) {
  if (Array.isArray(input)) input = input[0];
  if (typeof input === "string") {
    const text = input.trim();
    try { input = text.startsWith("{") ? JSON.parse(text) : { op: text || "status" }; }
    catch { return null; }
  }
  const request = input ?? { op: "status" };
  if ((request.v !== undefined && request.v !== 1) || !["status", "signIn", "signOut"].includes(request.op)) return null;
  return { op: request.op, confirmed: request.confirm === true };
}

async function spotifySessionSnapshot() {
  try {
    const view = new WebView();
    const evaluate = code => webViewDeadline(view.evaluateJavaScript(code), 2800);
    await spotifyOriginPage(view);
    await evaluate(`globalThis.spotifySessionProbe = { phase: "loading" };
      (${spotifyFetchPage})(${JSON.stringify(spotifyWebVersion())}, ${spotifyPageSession}).then(({ phase, flags }) => {
        globalThis.spotifySessionProbe = { phase, ...flags, visibility: document.visibilityState };
      }); void 0`);
    const started = Date.now();
    do {
      const text = await evaluate("JSON.stringify(globalThis.spotifySessionProbe)");
      const snapshot = typeof text === "string" && JSON.parse(text);
      if (snapshot?.phase && snapshot.phase !== "loading") return snapshot;
      await spotifyWebWait(400);
    } while (Date.now() - started < 6500);
    return { phase: "probe_timeout" };
  } catch {
    return { phase: "browser_error" };
  }
}

function spotifyAccountPage(path) {
  return spotifyAccountsOrigin + "/" + path + "?continue=" + encodeURIComponent(spotifyPlayerURL);
}

async function spotifySession(input, interactive = false) {
  const request = spotifySessionRequest(input);
  const op = request?.op ?? null;
  const report = (status, message, snapshot = {}) => ({ v: 1, op, status, scope: "scriptable_webview",
    signedIn: snapshot.signedIn ?? null, playbackCapable: snapshot.playbackCapable ?? null,
    visibility: snapshot.visibility ?? null, observedAt: new Date().toISOString(), message,
    ...(snapshot.phase && snapshot.phase !== "loaded" ? { reason: snapshot.phase } : {}) });
  if (!request) return report("invalid_request", "Supply a version 1 request with status, signIn, or signOut.");
  if (op === "signOut") {
    if (!request.confirmed) return report("confirmation_required", "Use Sign Out of Spotify or pass confirm as true.");
    try {
      const view = new WebView();
      // The Web Player uses this navigation to expire its HTTP-only session cookies.
      await webViewDeadline(view.loadURL(spotifyAccountPage("logout")), 10000);
    } catch {
      return report("unconfirmed", "Spotify's sign-out page could not load. Run Authentication Status to check the session.",
        { phase: "logout_unavailable" });
    }
  }

  let snapshot = await spotifySessionSnapshot();
  if (op === "signIn" && snapshot.signedIn !== true) {
    if (!interactive) return report("foreground_required", "Open Scriptable to sign in on Spotify's page.", snapshot);
    try {
      const view = new WebView();
      await webViewDeadline(view.loadURL(spotifyAccountPage("login")), 10000);
      const origin = await webViewDeadline(view.evaluateJavaScript("location.origin"), 2800);
      if (![spotifyAccountsOrigin, "https://open.spotify.com"].includes(origin)) throw new Error("Unexpected login page.");
      await view.present(true);
    } catch {
      return report("unknown", "Spotify's sign-in page could not open. Try Sign In to Spotify again.",
        { ...snapshot, phase: "login_unavailable" });
    }
    snapshot = await spotifySessionSnapshot();
  }

  if (op === "signOut" && snapshot.signedIn !== false) return report("unconfirmed",
    "Spotify sign-out could not be verified. Run Authentication Status to check the session.", snapshot);
  if (snapshot.signedIn === false) return report("signed_out", op === "signIn" ?
    "Spotify reports a guest session. Run Sign In to Spotify to try again." : "Signed out of Spotify in Scriptable.", snapshot);
  if (snapshot.signedIn !== true) return report("unknown", "Spotify's session could not be checked. Try Authentication Status again.", snapshot);
  const playback = snapshot.playbackCapable === true ? "Spotify enabled Web Player playback." :
    snapshot.playbackCapable === false ? "Spotify disabled Web Player playback for this browser profile." :
      "Spotify did not report Web Player playback capability.";
  return report("signed_in", "Signed in to Spotify in Scriptable. " + playback, snapshot);
}

// Playback implementation.
const spotifyPlayerOps = new Set([
  "open", "diagnose", "state", "device", "devices", "setDevice", "play", "pause", "togglePlay",
  "next", "previous", "toggleShuffle", "toggleRepeat", "seek", "toggleMute", "setVolume"
]);

function playbackRequest(input, defaultOp = "state") {
  if (Array.isArray(input)) input = input[0];
  if (typeof input === "string") {
    const text = input.trim();
    input = text.startsWith("{") ? JSON.parse(text) : { op: text || defaultOp };
  }
  const request = input ?? { op: defaultOp };
  if (request.v !== undefined && request.v !== 1) throw new Error("Use request version 1.");
  if (!spotifyPlayerOps.has(request.op)) throw new Error("Choose a supported playback operation.");
  if (request.op === "seek" && (!Number.isSafeInteger(request.positionMs) || request.positionMs < 0)) {
    throw new Error("Supply positionMs as a nonnegative integer.");
  }
  if (request.op === "setVolume" && (!Number.isFinite(request.volumePercent) ||
      request.volumePercent < 0 || request.volumePercent > 100)) {
    throw new Error("Supply volumePercent as a number from 0 to 100.");
  }
  if (request.op === "setDevice" && (typeof request.name !== "string" || !request.name.trim())) {
    throw new Error("Supply a device name from the devices result.");
  }
  const result = { op: request.op };
  if (request.op === "setDevice") result.name = request.name.trim();
  if (request.op === "seek") result.positionMs = request.positionMs;
  if (request.op === "setVolume") result.volumePercent = request.volumePercent;
  return result;
}

function spotifyPlayerAvailability(continued, expanded, session) {
  const report = (phase, layout = "unknown") => ({
    phase, layout, documentState: document.readyState, visibility: document.visibilityState
  });
  if (location.hostname === "accounts.spotify.com") return report("sign_in_required");
  if (location.origin !== "https://open.spotify.com") return report("unexpected_page");
  const mobile = document.querySelector('[data-testid="bottom-tab-navigation"]') ||
    [...document.scripts].some(script => script.src.includes("/build/mobile-web-player/"));
  if (session?.signedIn === false) return report("sign_in_required", mobile ? "mobile" : "desktop");
  const visible = el => el && el.getClientRects().length > 0 && getComputedStyle(el).visibility === "visible" &&
    !el.closest('[hidden], [inert], [aria-hidden="true"]');
  const words = el => el.textContent.trim().replace(/\s+/g, " ").toLowerCase();
  // The mobile choice has no dialog role. Require both buttons and the listening heading in one card.
  for (const button of document.querySelectorAll("button")) {
    if (words(button) !== "continue" || !visible(button)) continue;
    for (let card = button.parentElement; card && card !== document.body; card = card.parentElement) {
      const buttons = [...card.querySelectorAll("button")].filter(visible);
      if (buttons.length > 2) break;
      if (buttons.length !== 2 || !buttons.some(b => words(b) === "listen on this phone")) continue;
      if (![...card.children].some(el => visible(el) && /^(?:you are|you['’]re) listening on$/i.test(words(el)))) continue;
      const canContinue = !button.disabled && button.getAttribute("aria-disabled") !== "true";
      if (!continued && canContinue) button.click();
      return { ...report("handoff", "mobile"), clickedContinue: !continued && canContinue };
    }
  }
  if (visible(document.querySelector('[data-testid="npv-container"] [data-testid="npv-play-button"]'))) {
    return report("ready", "mobile");
  }
  const mini = document.querySelector('[data-testid="floating-now-playing-bar"]');
  if (visible(mini)) {
    // Opening the bar reveals the labeled controls. Its child play button toggles playback.
    if (!expanded) mini.click();
    return report("expanding", "mobile");
  }
  if (visible(document.querySelector('[data-testid="now-playing-bar"] [data-testid="control-button-playpause"]'))) {
    return report("ready", "desktop");
  }
  if (document.querySelector('[data-testid="login-button"]') ||
      [...document.querySelectorAll('header button, header a, a[href^="https://accounts.spotify.com/"]')]
        .some(element => words(element) === "log in")) return report("sign_in_required", mobile ? "mobile" : "unknown");
  if (mobile && session?.playbackCapable === false) return report("playback_disabled", "mobile");
  return report("loading", mobile ? "mobile" : "unknown");
}

async function prepareSpotifyPlayer(op, session, inspect, wait, timeout) {
  const started = Date.now();
  let continued = false, sawHandoff = false, expanded = false, sample;
  do {
    sample = await inspect(continued, expanded, session);
    sawHandoff ||= sample.phase === "handoff";
    continued ||= !!sample.clickedContinue;
    expanded ||= sample.phase === "expanding";
    if (!["loading", "handoff", "expanding"].includes(sample.phase)) break;
    await wait(250);
  } while (Date.now() - started < timeout);
  const layout = { ...sample, playbackCapable: session?.playbackCapable ?? null,
    signedIn: session?.signedIn ?? null, sawHandoff,
    openedMiniPlayer: expanded, waitedMs: Date.now() - started };
  const failures = {
    sign_in_required: ["sign_in_required", "Sign into Spotify in this browser."],
    unexpected_page: ["unexpected_page", "Open a page on open.spotify.com."],
    handoff: ["handoff_required", "Choose Continue in the listening-device prompt to keep your current device."],
    playback_disabled: ["unsupported", "Spotify disabled playback for this mobile web session. Use the Share menu in a Safari page that shows the player."],
    expanding: ["unsupported", "Spotify showed the mobile bar but did not open its Now Playing view."],
    loading: ["unsupported", "Spotify did not show a playback bar before the wait ended."]
  };
  const [status, message] = failures[sample.phase] || ["ok"];
  return { v: 1, op, status, ...(message ? { message } : {}), layout };
}

async function spotifyWebPlayer(request) {
  // This function is serialized into the Spotify WebView and uses only the rendered page.
  const origin = "https://open.spotify.com";
  const byTest = (root, id) => root?.querySelector(`[data-testid="${id}"]`);
  const clean = value => value?.replace(/\s+/g, " ").trim() || null;
  const label = element => clean(element?.getAttribute("aria-label"));
  const text = element => clean(element?.textContent);
  const enabled = element => element && !element.disabled && element.getAttribute("aria-disabled") !== "true" &&
    element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const bar = () => byTest(document, "npv-container") || byTest(document, "now-playing-bar");
  const mobile = root => root?.dataset.testid === "npv-container";
  const sidebar = name => document.querySelector(`aside[aria-label="${name}"]`);
  const status = (value, detail = {}) => ({ v: 1, op: request.op, status: value,
    observedAt: new Date().toISOString(), ...detail });

  async function until(read, timeout) {
    const end = Date.now() + timeout;
    do {
      const result = read();
      if (result) return result;
      await pause(125);
    } while (Date.now() < end);
    return null;
  }

  function linkItems(href) {
    if (!href) return {};
    const ref = ([, kind, id]) => ({ kind, uri: `spotify:${kind}:${id}`, url: `${origin}/${kind}/${id}` });
    const spotifyURI = /^spotify:(track|album|episode|artist|show):([A-Za-z0-9]{22})$/.exec(href);
    if (spotifyURI) return { item: ref(spotifyURI), highlighted: null };
    const url = new URL(href, origin);
    if (url.origin !== origin) return {};
    const route = /^\/(?:intl-[a-z-]+\/)?(track|album|episode|artist|show)\/([A-Za-z0-9]{22})\/?$/.exec(url.pathname);
    const highlight = /^spotify:(track|episode):([A-Za-z0-9]{22})$/.exec(
      url.searchParams.get("highlight") || url.searchParams.get("uri") || ""
    );
    return { item: route ? ref(route) : null, highlighted: highlight ? ref(highlight) : null };
  }

  function nowPlaying(root) {
    if (mobile(root)) {
      const lines = byTest(root, "npv-metadata-container")?.firstElementChild?.children;
      const title = text(lines?.[0]);
      if (!title) return null;
      const item = linkItems(lines[0].querySelector("a[href]")?.getAttribute("href")).item;
      const artist = text(lines[1]);
      const artists = [...(lines[1]?.querySelectorAll("a[href]") ?? [])].flatMap(link => {
        const ref = linkItems(link.getAttribute("href")).item;
        return ref?.kind === "artist" ? [{ ...ref, name: null }] : [];
      });
      // Spotify can put several artist names in the first artist's link.
      return { kind: item?.kind ?? null, uri: item?.uri ?? null, url: item?.url ?? null,
        title, artist, artists, album: null };
    }
    const widget = byTest(root, "now-playing-widget-v2") || root?.querySelector('[aria-label^="Now playing:"]');
    const link = byTest(widget, "context-item-link") || widget?.querySelector("a[href]");
    const title = text(link);
    if (!title) return null;
    const href = link.getAttribute("href");
    const byline = byTest(widget, "now-playing-widget-v2-byline");
    const artists = [...(byline?.querySelectorAll('a[href*="/artist/"]') ?? [])]
      .map(a => ({ ...linkItems(a.getAttribute("href")).item, name: text(a) }));
    const { item, highlighted } = linkItems(href);
    const album = item?.kind === "album" ? { ...item, title: null } : null;
    let track = item && ["track", "episode"].includes(item.kind) ? item : highlighted;
    const panel = sidebar("Now playing view");
    const panelItem = panel?.querySelector('a[aria-label^="Now playing:"]');
    if (!track && panelItem?.getAttribute("href") === href) {
      // The context link at the head of this panel can identify the current item.
      const context = panel.querySelector('a[href*="?"][href*="uri="]');
      track = linkItems(context?.getAttribute("href")).highlighted;
    }
    return { kind: track?.kind ?? (album ? "track" : null), uri: track?.uri ?? null,
      url: track?.url ?? null, title, artist: text(byline), artists, album };
  }

  function timeMs(value) {
    if (!/^\d+(?::[0-5]\d){1,2}$/.test(value || "")) return null;
    return value.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000;
  }

  function reportedRange(element) {
    // Spotify writes this attribute on render. Assigning the input's value does not change it.
    const value = element?.getAttribute("value");
    return value && Number.isFinite(Number(value)) ? Number(value) : null;
  }

  function controls(root) {
    if (mobile(root)) {
      return {
        play: byTest(root, "npv-play-button"), next: byTest(root, "npv-skip-forward-button"),
        previous: byTest(root, "npv-skip-previous-button"), shuffle: byTest(root, "npv-shuffle-button"),
        repeat: byTest(root, "npv-repeat-button"),
        progress: byTest(root, "npv-progress-bar-wrapper")?.querySelector('input[type="range"]'),
        connect: byTest(root, "npv-connect-active-button") || byTest(root, "npv-connect-button")
      };
    }
    return {
      play: byTest(root, "control-button-playpause"),
      next: byTest(root, "control-button-skip-forward"),
      previous: byTest(root, "control-button-skip-back"),
      shuffle: byTest(root, "control-button-shuffle") ||
        byTest(root, "player-controls")?.querySelector('button[aria-label*="Shuffle" i]'),
      repeat: byTest(root, "control-button-repeat"),
      mute: byTest(root, "volume-bar-toggle-mute-button"),
      progress: byTest(root, "playback-progressbar")?.querySelector('input[type="range"]'),
      volume: byTest(root, "volume-bar")?.querySelector('input[type="range"]'),
      connect: root?.querySelector('button[aria-label="Connect to a device"]')
    };
  }

  function state() {
    const root = bar();
    const c = controls(root);
    const track = nowPlaying(root);
    const playLabel = label(c.play);
    const shuffleLabel = label(c.shuffle);
    const repeatLabel = label(c.repeat);
    const repeatChecked = c.repeat?.getAttribute("aria-checked");
    const muteLabel = label(c.mute);
    const onDevice = [...(root?.querySelectorAll("button") ?? [])]
      .map(text).find(value => value?.startsWith("Playing on "));
    const timeUnit = mobile(root) ? 1000 : 1;
    const duration = Number(c.progress?.max) * timeUnit;
    const elapsed = reportedRange(c.progress);
    const times = byTest(root, "npv-progress-bar-time-labels")?.children;
    const deviceName = text(byTest(root, "npv-connect-active-button")) || onDevice?.slice("Playing on ".length);
    const volume = reportedRange(c.volume);
    return {
      playback: playLabel === "Pause" ? "playing" : playLabel === "Play" ? (track ? "paused" : "idle") : "unknown",
      track,
      shuffle: /^Disable (?:Smart )?Shuffle/i.test(shuffleLabel) ? true :
        /^Enable (?:Smart )?Shuffle/i.test(shuffleLabel) ? false :
          c.shuffle?.getAttribute("aria-checked") === "true" ? true :
            c.shuffle?.getAttribute("aria-checked") === "false" ? false : null,
      repeat: repeatChecked === "mixed" || repeatLabel === "Disable repeat" ? "one" :
        repeatChecked === "true" || repeatLabel === "Enable repeat one" ? "context" :
          repeatChecked === "false" || repeatLabel === "Enable repeat" ? "off" : null,
      durationMs: track ? (duration > 0 ? duration : timeMs(text(times?.[1] || byTest(root, "playback-duration")))) : null,
      positionMs: track ? (elapsed !== null ? elapsed * timeUnit : timeMs(text(times?.[0] || byTest(root, "playback-position")) ||
        c.progress?.getAttribute("aria-valuetext")?.split("/")[0])) : null,
      muted: muteLabel === "Unmute" ? true : muteLabel === "Mute" ? false : null,
      volumePercent: volume === null ? null : Math.round(volume * 100),
      device: deviceName ? { name: deviceName } : null
    };
  }

  async function withAlbumTitle(snapshot) {
    const track = snapshot.track;
    const source = track?.album || (track?.kind === "track" && track.url ? track : null);
    if (!source) return snapshot;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2800);
    try {
      const response = await fetch(source.url, { credentials: "omit", redirect: "error", signal: controller.signal });
      if (!response.ok) return snapshot;
      const page = new DOMParser().parseFromString(await response.text(), "text/html");
      const url = page.querySelector('meta[property="og:url"]')?.content ||
        page.querySelector('link[rel="canonical"]')?.href;
      if (linkItems(url).item?.uri !== source.uri) return snapshot;
      const initial = text(byTest(page, "initialState") || page.getElementById("initialState"));
      let entity;
      if (initial) {
        const bytes = Uint8Array.from(atob(initial), char => char.charCodeAt(0));
        entity = JSON.parse(new TextDecoder().decode(bytes)).entities?.items?.[source.uri];
      }
      if (source.kind === "album") {
        const title = clean(page.querySelector('meta[property="og:title"]')?.content);
        source.title = clean(entity?.name || entity?.identityTrait?.name) ||
          title?.match(/^Listen to (.+) - Album by .+ \| Spotify$/)?.[1] || null;
      } else {
        const album = entity?.albumOfTrack || entity?.identityTrait?.contentHierarchyParent;
        const ref = linkItems(album?.uri || page.querySelector('meta[property="music:album"]')?.content).item;
        if (ref?.kind === "album") track.album = { ...ref, title: clean(album?.name || album?.identityTrait?.name) };
      }
    } catch {
      // Retain the album URI when its public page is unavailable.
    } finally {
      clearTimeout(timeout);
    }
    return snapshot;
  }

  function deviceRows(panel) {
    if (panel.dataset.testid === "connect-view-container") {
      const active = text(byTest(bar(), "npv-connect-active-button"));
      const buttons = [...panel.querySelectorAll("li button")];
      const rows = buttons.flatMap(button => {
        const name = text(button.querySelector("div > :first-child:not(svg)"));
        return name ? [{ name, button, available: !!enabled(button) }] : [];
      });
      const local = !active && byTest(bar(), "npv-connect-button");
      const matches = rows.filter(({ name }) => active ? name === active :
        local && /^This Web Browser$/i.test(name));
      return rows.map(row => ({ ...row, active: matches.length === 1 ? row === matches[0] : null }));
    }
    return [...panel.querySelectorAll('[data-testid="device-picker-row-sidepanel"]')].flatMap(row => {
      const active = !!row.closest('[aria-label="Current device"]');
      const name = text(byTest(row, "list-row-title") || row.querySelector("p"));
      if (!name) return [];
      const button = row.querySelector('[role="button"][aria-describedby^="onClickHint"]');
      return [{ name, active, available: active || !!enabled(button), button }];
    });
  }

  async function connectCommand() {
    const connect = controls(bar()).connect;
    if (request.op === "device" && mobile(bar()) && state().device) {
      return status("ok", { device: { ...state().device, active: true, available: true } });
    }
    if (!enabled(connect)) return status("unsupported", { message: "This view has no Connect picker." });
    const panel = () => byTest(document, "connect-view-container") || sidebar("Connect to a device");
    const wasOpen = !!panel();
    if (!wasOpen) connect.click();
    const open = await until(panel, 2600);
    if (!open) return status("unconfirmed", { message: "The Connect picker did not open." });
    try {
      const rows = () => deviceRows(panel() || open);
      let list = await until(() => {
        const current = rows();
        return current.length ? current : null;
      }, 2800) || [];
      const publicRows = () => list.map(({ button, ...device }) => device);
      if (request.op === "setDevice") {
        const matches = list.filter(device => device.name === request.name);
        if (matches.length !== 1 || !matches[0].available) {
          return status("device_unavailable", { devices: publicRows(),
            message: matches.length > 1 ? "Several devices have that name." : "That device is unavailable in the picker." });
        }
        const target = matches[0];
        if (!target.active) {
          target.button.click();
          const verified = await until(() => {
            list = rows();
            return list.some(device => device.name === target.name && device.active) ||
              state().device?.name === target.name;
          }, 4800);
          if (!verified) return status("unconfirmed", { devices: publicRows(),
            message: "Spotify did not confirm the device transfer." });
          if (!panel()) {
            return status("ok", { device: { name: target.name, active: true, available: true } });
          }
        }
      }
      if (request.op === "setDevice") list = rows();
      const devices = publicRows();
      const device = devices.find(item => item.active) || state().device;
      return status("ok", { device, ...(request.op === "device" ? {} : { devices }) });
    } finally {
      if (!wasOpen && panel()) {
        const close = byTest(panel(), "connect-view-close-button") || controls(bar()).connect;
        close?.click();
      }
    }
  }

  function setRange(element, value) {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    setValue.call(element, String(value));
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function sameItem(a, b) {
    if (!a || !b) return a === b;
    if (a.uri && b.uri) return a.uri === b.uri;
    return a.title === b.title && a.artist === b.artist && a.album?.uri === b.album?.uri;
  }

  if (location.origin !== origin) {
    return status("unexpected_page", { message: "Open Spotify in the Scriptable browser." });
  }
  if (!controls(bar()).play) return status("unsupported", { message: "Spotify did not show a playback bar in this view." });
  if (["device", "devices", "setDevice"].includes(request.op)) return await connectCommand();

  const before = state();
  const c = controls(bar());
  if (request.op === "state") {
    let snapshot = before;
    if (before.track && !before.track.uri && !sidebar("Now playing view")) {
      const nowButton = byTest(bar(), "cover-art-button");
      if (enabled(nowButton)) {
        nowButton.click();
        try {
          await until(() => sidebar("Now playing view")?.querySelector('a[href*="uri="]'), 1400);
          snapshot = state();
        } finally {
          if (sidebar("Now playing view")) byTest(bar(), "cover-art-button")?.click();
        }
      }
    }
    return status("ok", { state: await withAlbumTitle(snapshot) });
  }

  let control, verified, value;
  const started = Date.now();
  switch (request.op) {
    case "play":
    case "pause":
    case "togglePlay": {
      const target = request.op === "pause" || (request.op === "togglePlay" && before.playback === "playing")
        ? "paused" : "playing";
      if (before.playback === "unknown") break;
      if (before.playback === target || (before.playback === "idle" && request.op === "pause")) {
        return status("ok", { changed: false, state: before });
      }
      control = c.play;
      verified = next => next.playback === target;
      break;
    }
    case "next":
    case "previous":
      control = c[request.op];
      verified = next => next.track && (!sameItem(before.track, next.track) ||
        (before.positionMs !== null && next.positionMs !== null && before.positionMs - next.positionMs > 1500));
      break;
    case "toggleShuffle":
      if (before.shuffle === null) break;
      control = c.shuffle;
      verified = next => next.shuffle === !before.shuffle;
      break;
    case "toggleRepeat":
      if (!before.repeat) break;
      control = c.repeat;
      verified = next => !!next.repeat && next.repeat !== before.repeat;
      break;
    case "toggleMute":
      if (before.muted === null) break;
      control = c.mute;
      verified = next => next.muted === !before.muted;
      break;
    case "seek":
      // Mobile's range input steps playback. Assigning seconds to it cannot request an absolute seek.
      if (mobile(bar())) break;
      if (before.durationMs === null || before.positionMs === null) break;
      if (request.positionMs > before.durationMs) {
        return status("invalid_request", { message: "The position is past the track duration.", state: before });
      }
      control = c.progress;
      value = request.positionMs;
      verified = next => {
        const naturalPosition = before.positionMs + (before.playback === "playing" ? Date.now() - started : 0);
        return sameItem(before.track, next.track) && next.positionMs !== null &&
          Math.abs(next.positionMs - value) <= 2000 && Math.abs(next.positionMs - naturalPosition) > 1000;
      };
      break;
    case "setVolume":
      if (before.volumePercent === null) break;
      control = c.volume;
      value = request.volumePercent / 100;
      verified = next => next.volumePercent === Math.round(value * 100);
      break;
  }
  if (!enabled(control)) return status("unsupported", { state: before, message: "This control is unavailable in the current player." });
  if (value === undefined) control.click();
  else {
    const range = control.cloneNode();
    range.value = String(value);
    value = Number(range.value);
    const alreadySet = request.op === "seek" ? Math.abs(before.positionMs - value) <= 1000 :
      before.volumePercent === Math.round(value * 100);
    if (alreadySet) return status("ok", { changed: false, state: before });
    setRange(control, value);
  }
  // The remote device can take a moment to publish the new state.
  // The mobile play button can show an optimistic label for one second.
  await pause(mobile(bar()) && ["play", "pause", "togglePlay"].includes(request.op) ? 1250 : 300);
  const result = await until(() => {
    const next = state();
    return verified(next) ? next : null;
  }, 3400);
  return result ? status("ok", { changed: true, state: result }) :
    status("unconfirmed", { state: state(), message: "Spotify did not report the expected change." });
}

// Safari's share action supplies an existing page and its own completion callback.
async function spotifySafariPlayback(op) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const ready = await prepareSpotifyPlayer(op, spotifyPageSession(), spotifyPlayerAvailability, wait, 2400);
  try {
    if (ready.status !== "ok" || op === "diagnose") return ready;
    const result = await spotifyWebPlayer({ op });
    return { ...result, layout: ready.layout };
  } finally {
    if (ready.layout.openedMiniPlayer) {
      document.querySelector('[data-testid="npv-container"] button[aria-label="Close" i]')?.click();
    }
  }
}

// Background WebView playback.
function spotifyBootConnect(version, readSession, fetchPage, profile = "mobile") {
  const report = (phase, flags) => { globalThis.spotifyConnectBoot = { phase, ...flags }; };
  report("loading");
  void (async () => {
    try {
      const { phase, flags, html, policy } = await fetchPage(version, readSession, profile);
      if (phase !== "loaded") return report(phase, flags);
      if (!flags.signedIn) return report("sign_in_required", flags);
      if (profile === "mobile" && flags.playbackCapable !== true) return report("playback_disabled", flags);

      // Apply the server's script policy before anything executes. The view is top-level.
      const directives = policy?.split(";").map(value => value.trim()).filter(Boolean) || [];
      if (!directives.some(value => /^script-src\s/i.test(value)) ||
          directives.some(value => /^(?:sandbox|report-uri|report-to)\b/i.test(value)) ||
          !/<head\b[^>]*>/i.test(html)) return report("unexpected_policy", flags);
      const meta = document.createElement("meta");
      meta.httpEquiv = "Content-Security-Policy";
      meta.content = directives.filter(value => !/^frame-ancestors\b/i.test(value)).join("; ");
      document.open();
      document.write(html.replace(/<head\b[^>]*>/i, head => head + meta.outerHTML));
      document.close();
      report("connecting", flags);
    } catch {
      report("page_unavailable");
    }
  })();
}

function spotifyConnectStore() {
  // Identify the Redux provider by its playback and Connect slices.
  const main = document.getElementById("main");
  const root = main && Object.keys(main).find(key => key.startsWith("__reactContainer$"));
  const current = root && main[root]?.stateNode?.current;
  const stack = current ? [current] : [];
  for (let visited = 0; visited < 200 && stack.length; visited++) {
    const node = stack.pop();
    const props = node.memoizedProps;
    const store = props?.store ?? props?.value?.store;
    if (typeof store?.getState === "function" && typeof store?.dispatch === "function") {
      const state = store.getState();
      if (state?.playback && Array.isArray(state?.connect?.devices)) return store;
    }
    if (node.sibling) stack.push(node.sibling);
    if (node.child) stack.push(node.child);
  }
  return null;
}

function spotifyConnectPlayer(request, findStore) {
  const origin = "https://open.spotify.com";
  const boot = globalThis.spotifyConnectBoot || { phase: "loading" };
  const layout = { ...boot, layout: "mobile", visibility: document.visibilityState,
    documentState: document.readyState };
  if (location.origin !== origin) return { layout: { ...layout, phase: "unexpected_page" } };
  if (boot.phase !== "connecting") return { layout };
  const store = findStore();
  const data = store?.getState();
  const connect = data?.connect;
  const current = data?.playback?.current;
  const item = current?.track_window?.current_track;
  layout.storeFound = Boolean(store);
  layout.connectDevices = connect?.devices.length ?? 0;
  layout.trackLoaded = Boolean(item);
  layout.mobileBundleLoaded = typeof globalThis.rspackChunk?.push === "function";
  layout.mobileNavigation = !!document.querySelector('[data-testid="bottom-tab-navigation"]');
  layout.connectRegistration = performance.getEntriesByType("resource")
    .some(entry => entry.name.includes("/connect-state/v1/devices/"));
  if (!connect?.devices.length && !connect?.device && !current) return { layout };

  const ref = (kind, uri) => {
    const match = /^spotify:([a-z]+):([a-z0-9]{22})$/i.exec(uri || "");
    return match?.[1] === kind ? { kind, uri, url: origin + "/" + kind + "/" + match[2] } : null;
  };
  const kind = item?.uri?.split(":")[1];
  const catalogItem = ["track", "episode", "chapter"].includes(kind) ? ref(kind, item?.uri) : null;
  const artists = (item?.artists ?? []).filter(artist => artist?.name).map(artist => ({
    ...ref("artist", artist.uri), name: artist.name
  }));
  const album = item?.album?.name || item?.album?.uri ? {
    ...ref("album", item.album.uri), title: item.album.name || null
  } : null;
  const rawDevice = connect.device?.is_active === true ? connect.device :
    connect.devices.find(device => device?.is_active) ?? null;
  const isAvailable = device => Boolean(device.id && !device.local && !device.hidden &&
    (device.is_active || device.disallow_transfer_reason === null));
  const publicDevice = device => device?.name ? { name: device.name, type: device.type ?? null,
    active: device.id === rawDevice?.id, available: isAvailable(device) } : null;
  const devices = connect.devices.filter(device => device && !device.hidden).map(publicDevice).filter(Boolean);
  const device = publicDevice(rawDevice);
  const durationMs = Number.isFinite(current?.duration) && current.duration > 0 ? current.duration : null;
  const elapsed = current?.paused === false && Number.isFinite(current?.timestamp) ?
    Math.max(0, Date.now() - current.timestamp) : 0;
  const position = Number.isFinite(current?.position) ? current.position +
    elapsed * (current.playback_speed > 0 ? current.playback_speed : 1) : null;
  const volume = rawDevice?.volume;
  const state = {
    playback: !item ? (rawDevice ? "unknown" : "idle") :
      current.paused === true ? "paused" : current.paused === false ? "playing" : "unknown",
    track: item ? { kind: catalogItem?.kind ?? null, uri: catalogItem?.uri ?? null, url: catalogItem?.url ?? null,
      title: item.name || null, artist: artists.map(artist => artist.name).join(", ") || null, artists, album } : null,
    shuffle: typeof current?.shuffle === "boolean" ? current.shuffle : null,
    repeat: ["off", "context", "one"][current?.repeat_mode] ?? null,
    durationMs,
    positionMs: position === null ? null : Math.round(Math.max(0, Math.min(position, durationMs ?? Infinity))),
    muted: typeof rawDevice?.is_muted === "boolean" ? rawDevice.is_muted : null,
    volumePercent: Number.isFinite(volume) && volume >= 0 && volume <= 1 ? Math.round(volume * 100) : null,
    device
  };
  const result = { layout: { ...layout, phase: "ready" }, state, devices };
  if (!request) return result;
  const finish = (status, message) => ({ ...result, status, ...(message ? { message } : {}) });
  if (request.op === "setDevice") {
    const matches = connect.devices.filter(candidate => candidate && !candidate.hidden && candidate.name === request.name);
    if (matches.length !== 1 || !isAvailable(matches[0])) return finish("device_unavailable",
      matches.length > 1 ? "Several devices have that name." : "Spotify Connect did not offer that device for transfer.");
    const target = matches[0];
    if (target.id === rawDevice?.id) return finish("unchanged");
    store.dispatch({ type: "TRANSFER_CONTENT", deviceId: target.id });
    return finish("sent");
  }
  if (request.op === "toggleMute") return finish("unsupported", "The Connect client exposes volume without a mute command.");
  if (!rawDevice?.is_controllable || rawDevice.local || !item) return finish("device_unavailable",
    "Start Spotify playback on a Connect device that the Web Player can control.");

  const disallows = current.disallows ?? {};
  let action, blocked;
  switch (request.op) {
    case "play":
    case "pause":
    case "togglePlay": {
      const paused = request.op === "pause" || request.op === "togglePlay" && current.paused === false;
      if (current.paused === paused) return finish("unchanged");
      blocked = typeof current.paused !== "boolean" || (paused ? disallows.pausing : disallows.resuming);
      action = { type: "TOGGLE_PLAY" };
      break;
    }
    case "next":
    case "previous":
      blocked = request.op === "next" ? disallows.skipping_next : disallows.skipping_prev;
      action = { type: request.op === "next" ? "NEXT_TRACK" : "SMART_PREVIOUS_TRACK" };
      break;
    case "toggleShuffle":
      blocked = state.shuffle === null || disallows.toggling_shuffle;
      action = { type: "TOGGLE_SHUFFLE" };
      break;
    case "toggleRepeat":
      blocked = state.repeat === null || (state.repeat === "off" &&
        disallows.toggling_repeat_context && disallows.toggling_repeat_track);
      action = { type: "CYCLE_REPEAT_MODE" };
      break;
    case "seek":
      if (durationMs !== null && request.positionMs > durationMs) {
        return finish("invalid_request", "The position is past the track duration.");
      }
      blocked = durationMs === null || state.positionMs === null || disallows.seeking;
      if (!blocked && Math.abs(state.positionMs - request.positionMs) <= 1000) return finish("unchanged");
      action = { type: "SEEK", position: request.positionMs };
      break;
    case "setVolume":
      blocked = state.volumePercent === null;
      if (!blocked && state.volumePercent === Math.round(request.volumePercent)) return finish("unchanged");
      action = { type: "SET_VOLUME", volume: request.volumePercent / 100 };
      break;
  }
  if (!action || blocked) return finish("unsupported", "Spotify Connect did not allow this operation in the current state.");
  store.dispatch(action);
  return finish("sent");
}

function spotifyConnectAcknowledged(request, before, after, elapsed) {
  if (!after) return false;
  if (request.op === "setDevice") return after.device?.name === request.name;
  if (!before.device || after.device?.name !== before.device.name) return false;
  const beforeTrack = before.track?.uri ?? before.track?.title;
  const afterTrack = after.track?.uri ?? after.track?.title;
  const sameTrack = beforeTrack && beforeTrack === afterTrack;
  switch (request.op) {
    case "play": return after.playback === "playing";
    case "pause": return after.playback === "paused";
    case "togglePlay": return after.playback === (before.playback === "playing" ? "paused" : "playing");
    case "next":
    case "previous":
      return Boolean(beforeTrack && afterTrack && (!sameTrack || before.positionMs !== null && after.positionMs !== null &&
        before.positionMs - after.positionMs > 1500));
    case "toggleShuffle": return after.shuffle === !before.shuffle;
    case "toggleRepeat": return after.repeat !== null && before.repeat !== after.repeat;
    case "setVolume": return after.volumePercent === Math.round(request.volumePercent);
    case "seek": {
      if (!sameTrack || after.positionMs === null) return false;
      const advancing = before.playback === "playing" ? elapsed : 0;
      return after.positionMs >= request.positionMs - 1200 && after.positionMs <= request.positionMs + advancing + 1200 &&
        Math.abs(after.positionMs - before.positionMs - advancing) > 1000;
    }
    default: return false;
  }
}

async function spotifyBackgroundPlayback(view, request) {
  const start = Date.now();
  const evaluate = code => webViewDeadline(view.evaluateJavaScript(code), 2800);
  const read = (command = null) => evaluate("JSON.stringify((" + spotifyConnectPlayer + ")(" +
    JSON.stringify(command) + ", " + spotifyConnectStore + "))").then(JSON.parse);
  const report = (status, snapshot, detail) => ({ v: 1, op: request.op, status, source: "spotify-connect",
    observedAt: new Date().toISOString(), layout: { ...snapshot.layout, waitedMs: Date.now() - start }, ...detail });
  await spotifyOriginPage(view);
  await evaluate(`(${spotifyBootConnect})(${JSON.stringify(spotifyWebVersion())}, ${spotifyPageSession}, ${spotifyFetchPage}); void 0`);
  // Connect can report the active device before sending its current track.
  const needsTrack = !["diagnose", "device", "devices", "setDevice", "toggleMute"].includes(request.op);
  let snapshot;
  while (true) {
    snapshot = await read();
    const { phase, trackLoaded } = snapshot.layout;
    const pending = phase === "loading" || phase === "connecting" || phase === "ready" && needsTrack && !trackLoaded;
    if (!pending || Date.now() - start >= 11500) break;
    await spotifyWebWait(500);
  }
  if (snapshot.layout.phase !== "ready") {
    const messages = {
      sign_in_required: "Use Sign In to Spotify in Spotify Web Session, or Open Web Player here.",
      unsupported_browser: "This browser does not have the tested iPhone or iPad WebKit profile.",
      playback_disabled: "Spotify did not serve a playback-capable page to this browser.",
      connecting: "Spotify loaded, but Connect did not report a playback session or devices in time.",
      loading: "The Spotify page did not finish loading in time."
    };
    const phase = snapshot.layout.phase;
    const status = phase === "connecting" || phase === "loading" ? "connect_timeout" :
      phase === "sign_in_required" ? phase : "unsupported";
    return report(status, snapshot,
      { message: messages[phase] ?? "The Spotify Web Player could not start in the background." });
  }
  const deviceResult = sample => ({ device: sample.state.device, devices: sample.devices });
  if (request.op === "diagnose") return report("ok", snapshot);
  if (request.op === "state") return report("ok", snapshot, { state: snapshot.state });
  if (request.op === "device") return report("ok", snapshot, { device: snapshot.state.device });
  if (request.op === "devices") return report("ok", snapshot, deviceResult(snapshot));

  const sentAt = Date.now();
  const before = await read(request);
  const output = sample => request.op === "setDevice" ? deviceResult(sample) : { state: sample.state };
  if (before.layout.phase !== "ready") return report("device_unavailable", before,
    { message: "Spotify Connect became unavailable before the command ran." });
  if (before.status === "unchanged") return report("ok", before, { changed: false, ...output(before) });
  if (before.status !== "sent") return report(before.status, before, { message: before.message, ...output(before) });
  let after = before;
  do {
    await spotifyWebWait(250);
    const observed = await read();
    if (observed.layout.phase === "ready") after = observed;
    if (spotifyConnectAcknowledged(request, before.state, after.state, Date.now() - sentAt)) {
      return report("ok", after, { changed: true, ...output(after) });
    }
  } while (Date.now() - sentAt < 4600);
  return report("unconfirmed", after, { ...output(after), message: "Spotify did not report the expected change." });
}

async function spotifyPlayback(input, defaultOp) {
  let request;
  try {
    request = playbackRequest(input, defaultOp);
  } catch (error) {
    return { v: 1, status: "invalid_request", message: error.message };
  }

  let stage = "connect";
  try {
    const view = new WebView();
    if (request.op === "open") {
      stage = "load";
      await webViewDeadline(view.loadURL(spotifyPlayerURL), 10000);
      stage = "present";
      await view.present(true);
      return { v: 1, op: request.op, status: "closed" };
    }
    return await spotifyBackgroundPlayback(view, request);
  } catch (error) {
    const message = (error?.message || String(error)).replace(/https?:\/\/\S+/gi, "[URL]").slice(0, 240);
    return { v: 1, op: request.op, status: "browser_error", stage, message };
  }
}

// Standalone Scriptable entry point.
const playbackInput = [args.shortcutParameter].flat()[0] ?? args.plainTexts?.[0];
const hasSessionInput = playbackInput != null && (typeof playbackInput !== "string" || playbackInput.trim()) &&
  spotifySessionRequest(playbackInput);
const playbackResult = hasSessionInput ?
  await spotifySession(playbackInput, config.runsInApp) :
  await spotifyPlayback(playbackInput, config.runsInApp ? "open" : "state");
if (config.runsInApp && playbackResult.status !== "closed") {
  await QuickLook.present(JSON.stringify(playbackResult, null, 2));
} else {
  Script.setShortcutOutput(playbackResult);
}
Script.complete();
