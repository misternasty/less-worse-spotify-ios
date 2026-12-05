import Foundation
import WebKit

// Run from the repository root with swift tools/test_spotify_web_playback.swift.
let source = try String(contentsOfFile: "iphone/spotify-web-playback.js", encoding: .utf8)
let library = source.components(separatedBy: "// Standalone Scriptable entry point.")[0]
let fixture = #"""
<!doctype html>
<aside data-testid="now-playing-bar">
  <div data-testid="now-playing-widget-v2">
    <a data-testid="context-item-link" href="/album/0000000000000000000001?highlight=spotify:track:0000000000000000000002">Song One</a>
    <div data-testid="now-playing-widget-v2-byline"><a href="/artist/0000000000000000000003">Artist One</a></div>
  </div>
  <button data-testid="control-button-playpause" aria-label="Play"></button>
  <button data-testid="control-button-skip-back"></button>
  <button data-testid="control-button-skip-forward"></button>
  <button data-testid="control-button-shuffle" aria-label="Enable Shuffle for Test Playlist"></button>
  <button data-testid="control-button-repeat" aria-label="Enable repeat" aria-checked="false"></button>
  <div data-testid="playback-progressbar"><input type="range" min="0" max="190000" step="5000" value="10000"></div>
  <div data-testid="volume-bar"><input type="range" min="0" max="1" step="0.1" value="0.6"></div>
  <button data-testid="volume-bar-toggle-mute-button" aria-label="Mute"></button>
  <button aria-label="Connect to a device"></button>
</aside>
<script>
  const el = id => document.querySelector(`[data-testid="${id}"]`);
  const loadTrack = (title, id) => {
    const link = el('context-item-link');
    link.textContent = title;
    link.href = `/album/0000000000000000000001?highlight=spotify:track:000000000000000000000${id}`;
  };
  const flip = (element, a, b) => element.onclick = () => {
    element.setAttribute('aria-label', element.getAttribute('aria-label') === a ? b : a);
  };
  flip(el('control-button-playpause'), 'Play', 'Pause');
  flip(el('control-button-shuffle'), 'Enable Shuffle for Test Playlist', 'Disable Shuffle for Test Playlist');
  flip(el('volume-bar-toggle-mute-button'), 'Mute', 'Unmute');
  el('control-button-skip-back').onclick = () => loadTrack('Song One', 2);
  el('control-button-skip-forward').onclick = () => loadTrack('Song Two', 4);
  const repeat = el('control-button-repeat');
  repeat.onclick = () => repeat.setAttribute('aria-checked',
    { false: 'true', true: 'mixed', mixed: 'false' }[repeat.getAttribute('aria-checked')]);
  let acknowledgeVolume = true;
  for (const selector of ['playback-progressbar', 'volume-bar']) {
    const input = el(selector).querySelector('input');
    input.oninput = () => {
      if (selector !== 'volume-bar' || acknowledgeVolume) input.setAttribute('value', input.value);
    };
  }
  let currentDevice = 'Desk';
  const connect = document.querySelector('button[aria-label="Connect to a device"]');
  const panel = () => document.querySelector('aside[aria-label="Connect to a device"]');
  const render = () => {
    panel()?.remove();
    const newPanel = document.createElement('aside');
    newPanel.setAttribute('aria-label','Connect to a device');
    newPanel.innerHTML = `<div aria-label="Current device"><div data-testid="device-picker-row-sidepanel"><p>${currentDevice}</p></div></div>`;
    const other = document.createElement('div');
    other.dataset.testid = 'device-picker-row-sidepanel';
    const otherName = currentDevice === 'Desk' ? 'Kitchen' : 'Desk';
    other.innerHTML = `<div role="button" aria-disabled="false" aria-describedby="onClickHint"><p data-testid="list-row-title">${otherName}</p></div>`;
    other.onclick = () => { currentDevice = otherName; render(); };
    newPanel.append(other);
    document.body.append(newPanel);
  };
  connect.onclick = () => panel() ? panel().remove() : render();
  window.fetch = async (url, options) => {
    if (options.credentials !== 'omit' || !url.endsWith('/album/0000000000000000000001')) throw Error('Unexpected request');
    return { ok: true, text: async () => `
      <meta property="og:url" content="${url}">
      <script id="initialState" type="text/plain">${btoa(JSON.stringify({entities:{items:{
        'spotify:album:0000000000000000000001': {name: 'Album One'}
      }}}))}<\/script>` };
  };
</script>
"""#

let checks = #"""
const check = (actual, expected) => {
  if (actual !== expected) throw Error(`Expected ${expected}; received ${actual}`);
};
const Timer = { schedule(ms, repeats, callback) {
  const id = setTimeout(callback, ms);
  return { invalidate: () => clearTimeout(id) };
}};
const run = async (op, fields) => {
  let request;
  try { request = playbackRequest({ v: 1, op, ...fields }); }
  catch { return { status: 'invalid_request' }; }
  const ready = await prepareSpotifyPlayer(op, spotifyPageSession(), spotifyPlayerAvailability,
    ms => new Promise(resolve => setTimeout(resolve, ms)), 8000);
  return ready.status === 'ok' && op !== 'diagnose' ? spotifyWebPlayer(request) : ready;
};
const state = (await run('state')).state;
check(state.track.uri, 'spotify:track:0000000000000000000002');
check(state.track.title, 'Song One');
check(state.track.artist, 'Artist One');
check(state.track.album.title, 'Album One');
check(state.durationMs, 190000);
check(state.positionMs, 10000);
check(state.volumePercent, 60);
check(state.playback, 'paused');
check((await run('play')).state.playback, 'playing');
check((await run('play')).changed, false);
check((await run('togglePlay')).state.playback, 'paused');
check((await run('pause')).changed, false);
check((await run('next')).state.track.title, 'Song Two');
check((await run('previous')).state.track.title, 'Song One');
check((await run('toggleShuffle')).state.shuffle, true);
for (const mode of ['context', 'one', 'off']) check((await run('toggleRepeat')).state.repeat, mode);
check((await run('toggleMute')).state.muted, true);
check((await run('toggleMute')).state.muted, false);
check((await run('seek', {positionMs: 33000})).state.positionMs, 35000);
check((await run('seek', {positionMs: 191000})).status, 'invalid_request');
check((await run('setVolume', {volumePercent: 76})).state.volumePercent, 80);
check((await run('setVolume', {volumePercent: '80'})).status, 'invalid_request');
acknowledgeVolume = false;
const ignored = await run('setVolume', {volumePercent: 50});
check(ignored.status, 'unconfirmed');
check(ignored.state.volumePercent, 80);
check((await run('device')).device.name, 'Desk');
check((await run('devices')).devices.length, 2);
check((await run('setDevice', {name: 'Kitchen'})).device.name, 'Kitchen');
check((await run('setDevice', {name: 'Missing'})).status, 'device_unavailable');
check(panel(), null);
el('now-playing-bar').remove();
check((await run('state')).status, 'unsupported');
document.body.insertAdjacentHTML('beforeend', '<button data-testid="login-button">Log in</button>');
check((await run('state')).status, 'sign_in_required');

document.body.innerHTML = `<div data-testid="bottom-tab-navigation"></div>
  <section><button data-testid="entity-play-button">Play</button><button>Continue</button></section>
  <script type="text/plain" id="initialState"></` + 'script>';
const bootstrap = document.getElementById('initialState');
const setSession = (anonymous, capable) => bootstrap.textContent =
  btoa(JSON.stringify({session: {isAnonymous: anonymous, features: {isMWPAndPlaybackCapable: capable}}}));
setSession(false, false);
const disabled = await run('state');
check(disabled.status, 'unsupported');
check(disabled.layout.phase, 'playback_disabled');
check(disabled.layout.playbackCapable, false);
check(disabled.layout.signedIn, true);
setSession(true, true);
check((await run('state')).status, 'sign_in_required');
bootstrap.textContent = 'unreadable';
check(spotifyPageSession(), null);
setSession(false, true);
const counts = {other:0, keep:0, transfer:0, expand:0, miniPlay:0};
for (const button of document.querySelectorAll('section button')) button.onclick = () => counts.other++;
const dialog = () => {
  const card = document.createElement('div');
  card.innerHTML = '<span>You are listening on</span><strong>Desk</strong><button>Continue</button><button>Listen on this phone</button>';
  card.children[2].onclick = () => counts.keep++;
  card.children[3].onclick = () => counts.transfer++;
  document.body.append(card);
  return card;
};
const card = dialog();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const stuck = await prepareSpotifyPlayer('play', spotifyPageSession(), spotifyPlayerAvailability, () => wait(5), 50);
check(stuck.status, 'handoff_required');
check(counts.keep, 1);
card.hidden = true;
check(spotifyPlayerAvailability(false,false,spotifyPageSession()).phase, 'loading');
check(counts.keep, 1);
card.remove();

function renderFull() {
  document.body.insertAdjacentHTML('beforeend', `<div data-testid="npv-container">
    <button aria-label="Close"></button>
    <div data-testid="npv-metadata-container"><div><div><a href="/track/0000000000000000000002">Song One</a></div>
      <div><a href="/artist/0000000000000000000003">Artist One, Artist Two</a></div></div><div></div></div>
    <button data-testid="npv-play-button" aria-label="Play"></button>
    <button data-testid="npv-shuffle-button" aria-label="Enable shuffle"></button>
    <button data-testid="npv-repeat-button" aria-label="Enable repeat"></button>
    <div data-testid="npv-progress-bar-wrapper"><input type="range" min="0" max="190" value="12"></div>
    <button data-testid="npv-connect-active-button">Desk</button>
    </div>`);
  el('npv-container').querySelector('button[aria-label="Close"]').onclick = () => el('npv-container').remove();
  flip(el('npv-play-button'), 'Play', 'Pause');
  el('npv-connect-active-button').onclick = () => {
    document.body.insertAdjacentHTML('beforeend', `<div data-testid="connect-view-container"><button data-testid="connect-view-close-button">Close</button>
      <ul><li><button><svg></svg><div><span>Desk</span><span>Spotify Connect</span></div></button></li>
      <li><button disabled><div><span>Kitchen</span><span>Spotify Connect</span></div></button></li>
      <li><button><div><span>This Web Browser</span></div></button></li></ul></div>`);
    el('connect-view-close-button').onclick = () => el('connect-view-container').remove();
  };
}
const mini = document.createElement('div');
mini.dataset.testid = 'floating-now-playing-bar';
mini.innerHTML = '<button data-test-id="play-pause-button"></button>';
mini.firstChild.onclick = e => { counts.miniPlay++; e.stopPropagation(); };
mini.onclick = () => { counts.expand++; renderFull(); };
setTimeout(() => {
  document.body.append(mini);
  const prompt = dialog();
  prompt.children[2].onclick = () => { counts.keep++; setTimeout(() => prompt.remove(), 70); };
}, 2700);
const layout = (await run('diagnose')).layout;
check(layout.layout, 'mobile');
check(layout.sawHandoff, true);
check(layout.openedMiniPlayer, true);
check(counts.keep, 2);
check(counts.transfer, 0);
check(counts.expand, 1);
check(counts.miniPlay, 0);
check(counts.other, 0);
const mobileState = (await spotifySafariPlayback('state')).state;
check(mobileState.playback, 'paused');
check(mobileState.track.uri, 'spotify:track:0000000000000000000002');
check(mobileState.track.artist, 'Artist One, Artist Two');
check(mobileState.durationMs, 190000);
check(mobileState.positionMs, 12000);
check(mobileState.device.name, 'Desk');
check(mobileState.volumePercent, null);
check(!!el('npv-container'), true);
check((await run('seek', {positionMs: 100000})).status, 'unsupported');
const mobileDevices = await spotifySafariPlayback('devices');
check(mobileDevices.device.name, 'Desk');
check(mobileDevices.devices[1].available, false);
check(el('connect-view-container'), null);
el('npv-connect-active-button').dataset.testid = 'npv-connect-button';
check((await spotifySafariPlayback('devices')).device.name, 'This Web Browser');
el('npv-container').remove();
check((await spotifySafariPlayback('play')).state.playback, 'playing');
check(el('npv-container'), null);
check(counts.miniPlay, 0);

// The background transport works with Connect state and actions even with no player markup.
document.body.innerHTML = '<main id="main"></main>';
const desk = { id: 'desk', name: 'Desk', is_active: true, is_controllable: true, local: false, volume: 0.6 };
const kitchen = { id: 'kitchen', name: 'Kitchen', is_controllable: true, local: false, disallow_transfer_reason: null };
const local = { id: 'local', name: 'Mobile Web Player', local: true, disallow_transfer_reason: null };
const fake = { playback: { current: {
  paused: true, position: 15000, duration: 210000, shuffle: false, repeat_mode: 0, disallows: {},
  track_window: { current_track: {
    uri: 'spotify:track:0000000000000000000002', name: 'Song One',
    artists: [{ uri: 'spotify:artist:0000000000000000000003', name: 'Artist One' }],
    album: { uri: 'spotify:album:0000000000000000000001', name: 'Album One' }
  }}
}}, connect: { device: desk, devices: [desk, kitchen, local] }};
const current = fake.playback.current;
const sent = [];
const store = {
  getState: () => fake,
  dispatch(action) {
    sent.push(action.type);
    switch (action.type) {
      case 'TOGGLE_PLAY': current.paused = !current.paused; break;
      case 'TOGGLE_SHUFFLE': current.shuffle = !current.shuffle; break;
      case 'CYCLE_REPEAT_MODE': current.repeat_mode = (current.repeat_mode + 1) % 3; break;
      case 'SEEK': current.position = action.position; break;
      case 'SET_VOLUME': fake.connect.device.volume = action.volume; break;
      case 'NEXT_TRACK': current.track_window.current_track.uri = 'spotify:track:0000000000000000000004'; break;
      case 'SMART_PREVIOUS_TRACK': current.track_window.current_track.uri = 'spotify:track:0000000000000000000002'; break;
      case 'TRANSFER_CONTENT':
        fake.connect.device.is_active = false;
        fake.connect.device = fake.connect.devices.find(device => device.id === action.deviceId);
        fake.connect.device.is_active = true;
        break;
    }
  }
};
document.getElementById('main').__reactContainer$fixture = {
  stateNode: { current: { child: { memoizedProps: { value: { store }}}}}
};
check(spotifyConnectStore() === store, true);
const page = () => '<!doctype html><html><head><script id="initialState" type="application/json">' +
  btoa(JSON.stringify({session: {isAnonymous: anonymous, features: {isMWPAndPlaybackCapable: playbackCapable}},
    unrelated: 'private fixture data'})) +
  '</' + 'script></head></html>';
let anonymous = false;
let playbackCapable = true;
let pageAvailable = true;
let documentWritten;
Object.defineProperty(navigator, 'userAgent', { value: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148' });
document.open = () => {};
document.write = html => { documentWritten = html; };
document.close = () => {};
window.fetch = async (url, options) => {
  check(url, location.origin + '/');
  check(options.credentials, 'same-origin');
  check(options.redirect, 'error');
  check(options.cache, 'no-store');
  check(options.headers['User-Agent'].includes('Version/27.2 Mobile/15E148 Safari/604.1'), true);
  if (!pageAvailable) return new Response(null, { status: 503 });
  return new Response(page(), { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy':
    "script-src 'self'; frame-ancestors 'none'" } });
};
const testFetch = window.fetch;
window.fetch = async (...args) => {
  const response = await testFetch(...args);
  Object.defineProperty(response, 'url', { value: location.origin + '/' });
  return response;
};
const Device = { systemVersion: () => '27.2.1' };
const navigations = [];
let presentations = 0, loginCompletes = false, logoutCompletes = false;
class WebView {
  async loadHTML(_, base) { check(base, location.origin + '/'); }
  async loadURL(address) {
    const url = new URL(address);
    check(url.origin, 'https://accounts.spotify.com');
    check(url.searchParams.get('continue'), location.origin + '/');
    navigations.push(url.pathname);
    if (url.pathname === '/logout' && logoutCompletes) anonymous = true;
  }
  async present(fullscreen) {
    check(fullscreen, true);
    presentations++;
    if (loginCompletes) anonymous = false;
  }
  async evaluateJavaScript(code) { return eval(code); }
}
const background = (op, fields) => spotifyPlayback({v: 1, op, ...fields});
const snapshot = await background('state');
check(snapshot.status, 'ok');
check(snapshot.source, 'spotify-connect');
check(snapshot.layout.playbackCapable, true);
check(snapshot.state.track.title, 'Song One');
check(snapshot.state.track.album.title, 'Album One');
check(snapshot.state.positionMs, 15000);
check(snapshot.state.muted, null);
check(snapshot.state.volumePercent, 60);
check(sent.length, 0);
check(documentWritten.includes("script-src 'self'"), true);
check(documentWritten.includes('frame-ancestors'), false);
check(documentWritten.indexOf('Content-Security-Policy') < documentWritten.indexOf('initialState'), true);
fake.playback.current = null;
check((await background('devices')).layout.trackLoaded, false);
setTimeout(() => { fake.playback.current = current; }, 700);
const delayed = await background('state');
check(delayed.layout.trackLoaded, true);
check(delayed.state.track.title, 'Song One');
check((await background('pause')).changed, false);
check((await background('play')).state.playback, 'playing');
check((await background('pause')).state.playback, 'paused');
check((await background('toggleShuffle')).state.shuffle, true);
for (const mode of ['context', 'one', 'off']) check((await background('toggleRepeat')).state.repeat, mode);
check((await background('seek', {positionMs: 32000})).state.positionMs, 32000);
check((await background('setVolume', {volumePercent: 75})).state.volumePercent, 75);
check((await background('next')).changed, true);
check((await background('previous')).changed, true);
check((await background('toggleMute')).status, 'unsupported');
check((await background('setDevice', {name: local.name})).status, 'device_unavailable');
fake.connect.devices.push({...kitchen, id: 'other-kitchen'});
check((await background('setDevice', {name: kitchen.name})).status, 'device_unavailable');
fake.connect.devices.pop();
check((await background('setDevice', {name: kitchen.name})).device.name, kitchen.name);
current.disallows.seeking = true;
check((await background('seek', {positionMs: 35000})).status, 'unsupported');
anonymous = true;
check((await background('state')).status, 'sign_in_required');

// Session reads never boot the player or expose unrelated HTML data.
check((await spotifySession()).status, 'signed_out');
check((await spotifySession('signIn')).status, 'foreground_required');
check(navigations.length, 0);
check((await spotifySession('signIn', true)).status, 'signed_out');
check(navigations.at(-1), '/login');
check(presentations, 1);
loginCompletes = true;
check((await spotifySession('signIn', true)).status, 'signed_in');
check(presentations, 2);
check((await spotifySession('signIn', true)).status, 'signed_in');
check(presentations, 2);

playbackCapable = false;
const session = await spotifySession('{"v":1,"op":"status"}');
check(session.status, 'signed_in');
check(session.scope, 'scriptable_webview');
check(session.signedIn, true);
check(session.playbackCapable, false);
check(JSON.stringify(session).includes('private fixture data'), false);
const navigationCount = navigations.length;
check((await spotifySession({v: 1, op: 'signOut', confirm: 'true'})).status, 'confirmation_required');
check((await spotifySession({v: 2, op: 'signOut', confirm: true})).status, 'invalid_request');
check(navigations.length, navigationCount);
check((await spotifySession({v: 1, op: 'signOut', confirm: true})).status, 'unconfirmed');
check(navigations.at(-1), '/logout');
logoutCompletes = true;
check((await spotifySession({v: 1, op: 'signOut', confirm: true})).status, 'signed_out');
check((await spotifySession('status')).signedIn, false);
pageAvailable = false;
const unavailable = await spotifySession('status');
check(unavailable.status, 'unknown');
check(unavailable.signedIn, null);
check(unavailable.reason, 'page_unavailable');
return 'Desktop and mobile playback, Safari share actions, background Connect, and Web Session passed in WebKit';
"""#

final class FixtureRunner: NSObject, WKNavigationDelegate {
    private let view = WKWebView()

    func start() {
        view.navigationDelegate = self
        view.loadHTMLString(fixture, baseURL: URL(string: "https://open.spotify.com/"))
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.callAsyncJavaScript(library + "\n" + checks, arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value):
                print(value)
                exit(0)
            case .failure(let error):
                FileHandle.standardError.write(Data("\(error)\n".utf8))
                exit(1)
            }
        }
    }
}

let runner = FixtureRunner()
runner.start()
RunLoop.main.run(until: Date().addingTimeInterval(110))
FileHandle.standardError.write(Data("WebKit fixture timed out\n".utf8))
exit(1)
