// Bundled with the shared-link parser and Web Player bootstrap by build_spotify_shortcut.py.
async function spotifyActivityRequest(input, surface) {
  const queue = surface === "queue";
  const operations = queue ? ["open", "list", "add", "remove", "move", "savePlaylist"] :
    ["open", "list", "tracks", "collections"];
  if (typeof input === "string") {
    const text = input.trim();
    const [choice, ...lines] = text.split(/\r?\n/);
    const argument = lines.join("\n");
    if (text.startsWith("{") || text.startsWith("[")) input = JSON.parse(text);
    else if (!text || operations.includes(text)) input = { op: text || "list" };
    else if (queue && choice === "remove") {
      const selectors = argument.trim().split(/[\s,]+/);
      input = { op: choice, indices: selectors.filter(x => /^\d{1,8}$/.test(x)).map(Number),
        items: selectors.filter(x => !/^\d{1,8}$/.test(x)) };
    } else if (queue && choice === "move") {
      const [from, to, ...extra] = argument.trim().split(/[\s,]+/).map(Number);
      input = { op: choice, from, to: extra.length ? NaN : to };
    } else if (queue && choice === "savePlaylist") input = { op: choice, name: argument };
    else if (queue) input = { op: "add", items: choice === "add" ? argument : text };
  }
  if (Array.isArray(input)) input = { op: "add", items: input };
  const op = input?.op ?? (queue && (input?.uri || input?.url || input?.ref) ? "add" : "list");
  if ((input?.v !== undefined && input.v !== 1) || !operations.includes(op)) {
    throw Error("Supply a supported version 1 " + surface + " operation.");
  }
  if (input != null && typeof input !== "object") throw Error("Supply a dictionary or a supported operation.");
  const request = { op, surface };
  if (!queue) {
    request.offset = input?.offset ?? 0;
    request.limit = input?.limit ?? 100;
    if (!Number.isSafeInteger(request.offset) || request.offset < 0 ||
        !Number.isSafeInteger(request.limit) || request.limit < 1 || request.limit > 100) {
      throw Error("Use a nonnegative offset and a limit of 1 to 100 Recents feed rows.");
    }
    return request;
  }
  if (input?.revision !== undefined) {
    if (typeof input.revision !== "string") throw Error("Supply the revision string from List Queue.");
    request.revision = input.revision;
  }
  if (op === "move") {
    if (![input.from, input.to].every(i => Number.isSafeInteger(i) && i > 0)) {
      throw Error("Supply positive from and to positions in the manual queue.");
    }
    Object.assign(request, { from: input.from, to: input.to });
  }
  if (op === "savePlaylist") {
    request.scope = input.scope ?? "upcoming";
    if (!["queued", "upcoming"].includes(request.scope) ||
        (input.name !== undefined && typeof input.name !== "string")) {
      throw Error("Use scope queued or upcoming and an optional playlist name.");
    }
    const now = new Date();
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(n => String(n).padStart(2, "0")).join("-");
    request.name = input.name?.trim() || "Spotify Queue " + date;
  }
  if (op === "add" || op === "remove") {
    const values = [input.items ?? (op === "add" ? input : input.trackId ?? [])].flat();
    const kinds = op === "add" ? ["track", "album", "playlist"] : ["track"];
    const refs = await Promise.all(values.flatMap(value => {
      const ref = value?.uri ?? value?.url ?? value?.ref ?? value;
      const bare = typeof ref === "string" && idPattern.test(ref.trim());
      const links = bare ? ["spotify:track:" + ref.trim()] : shareLinks(ref);
      if (!links.length && String(ref).trim()) throw Error("Supply Spotify links, URIs, or track IDs.");
      return links.map(async link => {
        let item = parseSpotify(link);
        if (item?.kind === "short-link") item = await expandShort(item);
        if (!kinds.includes(item?.kind)) throw Error("Use a Spotify " + kinds.join(", ") + " link or URI.");
        return { kind: item.kind, uri: item.uri };
      });
    }));
    request.items = refs;
    if (op === "add") {
      if (!refs.length) throw Error("Supply at least one track, album, or playlist.");
      request.dryRun = input.dryRun === true;
    } else {
      request.indices = [input.indices ?? input.index ?? []].flat();
      if (!request.indices.every(i => Number.isSafeInteger(i) && i > 0) ||
          (!request.indices.length && !refs.length)) {
        throw Error("Supply manual-queue indices starting at 1, or track IDs or URIs.");
      }
    }
  }
  return request;
}

// These functions run within Spotify's top-level Web Player page.
function spotifyActivityPlatform() {
  const main = document.getElementById("main");
  const key = main && Object.keys(main).find(name => name.startsWith("__reactContainer$"));
  const root = key && main[key]?.stateNode?.current;
  const stack = root ? [root] : [];
  for (let i = 0; i < 240 && stack.length; i++) {
    const node = stack.pop();
    const props = node.memoizedProps;
    const platform = props?.platform ?? props?.value?.platform;
    if (typeof platform?.getRegistry === "function" && typeof platform.getGraphQLLoader === "function") return platform;
    if (node.sibling) stack.push(node.sibling);
    if (node.child) stack.push(node.child);
  }
  return null;
}

function spotifyActivityService(platform, name) {
  const registry = platform?.getRegistry();
  if (typeof registry?._map?.keys !== "function" || typeof registry.resolve !== "function") return null;
  const key = Array.from(registry._map.keys()).find(key => key?.description === name);
  return key ? registry.resolve(key) : null;
}

function spotifyActivityRef(uri) {
  if (uri === "spotify:collection:tracks") return { kind: "collection", uri,
    url: "https://open.spotify.com/collection/tracks" };
  if (typeof uri !== "string") return null;
  if (uri.startsWith("spotify:local:")) return { kind: "local", uri };
  const match = /^spotify:(track|album|playlist|artist|episode|show|chapter|audiobook):([a-z\d]{22})$/i.exec(uri);
  return match ? { kind: match[1], id: match[2], uri, url: "https://open.spotify.com/" + match[1] + "/" + match[2] } : null;
}

function spotifyActivityCredits(entries = []) {
  return (Array.isArray(entries) ? entries : []).filter(item => item?.name).map(item => ({
    ...spotifyActivityRef(item.uri), name: item.name
  }));
}

function spotifyActivityItem(entry) {
  const ref = spotifyActivityRef(entry?.uri);
  if (!entry || !ref && !entry.name) return null;
  const artists = spotifyActivityCredits(entry.artists ?? entry.contributors);
  const album = entry.album ?? (spotifyActivityRef(entry.parent?.uri)?.kind === "album" ? entry.parent : null);
  return { ...ref, title: entry.name ?? null, artist: artists.map(item => item.name).join(", ") || null, artists,
    album: album ? { ...spotifyActivityRef(album.uri), title: album.name ?? null } : null,
    durationMs: entry.duration?.milliseconds ?? (Number.isFinite(entry.duration) ? entry.duration : null) };
}

function spotifyQueueRevision(queue) {
  return JSON.stringify(queue.queued.map(item => [item.uri ?? "", item.uid ?? ""]));
}

function spotifyQueueSnapshot(queue, device) {
  const queued = queue.queued.map((row, index) => ({
    ...spotifyActivityItem(row), index: index + 1, section: "queued"
  }));
  const nextUp = queue.nextUp.map(row => spotifyActivityItem(row)).filter(Boolean);
  const items = [...queued, ...nextUp.map(row => ({ ...row, section: "nextUp" }))];
  return { current: spotifyActivityItem(queue.current), device: device?.name ?? null, revision: spotifyQueueRevision(queue),
    queuedCount: queued.length, nextUpCount: nextUp.length, items: items.map((item, i) => ({ ...item, position: i + 1 })) };
}

function spotifySameQueueOccurrence(a, b) {
  return a.uid && b.uid ? a.uid === b.uid : Boolean(a.uri && a.uri === b.uri);
}

async function spotifyActivityCollection(platform, ref) {
  const playlist = ref.kind === "playlist" ? spotifyActivityService(platform, "PlaylistAPI") : null;
  const loader = ref.kind === "album" ? platform.getGraphQLLoader() : null;
  // The desktop player's own paged album query. Its transport applies the WebKit session.
  const albumQuery = { name: "getAlbumNameAndTracks", operation: "query",
    sha256Hash: "8628ad33de3267d7bef516c76a746979a5f98891a2c9eaff3dfec828abdcd983", value: null };
  const items = [];
  let skipped = 0, offset = 0, playlistTotal;
  do {
    let rows, next;
    if (playlist) {
      const page = await playlist.getContents(ref.uri, { offset, limit: 100 });
      if (page?.offset !== offset || !Array.isArray(page.items) ||
          !Number.isSafeInteger(page.totalLength) ||
          (playlistTotal !== undefined && playlistTotal !== page.totalLength)) throw Error("Unexpected playlist page.");
      rows = page.items;
      playlistTotal = page.totalLength;
      const end = offset + rows.length;
      if (end > playlistTotal) throw Error("Unexpected playlist length.");
      next = end === playlistTotal ? null : end;
    } else if (typeof loader === "function") {
      const reply = await loader(albumQuery, { uri: ref.uri, offset, limit: 100 });
      const page = reply?.data?.albumUnion?.tracksV2;
      if (reply?.errors?.length || reply?.data?.albumUnion?.__typename !== "Album" ||
          !Array.isArray(page?.items) ||
          (page?.pagingInfo?.offset != null && page.pagingInfo.offset !== offset)) throw Error("Unexpected album page.");
      rows = page.items.map(row => row?.track ?? row);
      next = page.pagingInfo?.nextOffset;
    } else {
      throw Error("The Web Player did not expose this collection service.");
    }
    if (next !== null && (!rows.length || !Number.isSafeInteger(next) || next !== offset + rows.length)) {
      throw Error("Spotify did not return consecutive collection pages.");
    }
    for (const row of rows) {
      const track = spotifyActivityRef(row?.uri);
      if (track?.kind === "track" && row.isPlayable !== false) items.push(track);
      else skipped++;
    }
    offset = next;
  } while (offset !== null);
  return { items, skipped };
}

function spotifyRecentsDay(value) {
  if (!Number.isFinite(value?.timestamp)) return null;
  const date = new Date(value.timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

async function spotifyReadRecents(request, service) {
  const { offset, limit, op } = request;
  const page = (await service.getContents(offset, limit))?.items;
  if (!Array.isArray(page?.items) || page.offset !== offset || !Number.isSafeInteger(page.totalCount) ||
      page.totalCount < page.items.length || (page.nextOffset != null &&
      (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset))) {
    return { status: "unavailable", message: "Spotify did not return the expected Recents page." };
  }
  const tags = row => new Map((row?.formatListAttributes ?? []).map(({ key, value }) => [key, value]));
  const groups = new Map();
  for (const row of page.items) {
    const attrs = tags(row);
    if (attrs.has("recent_type_played") && attrs.has("children_group_id")) {
      const context = spotifyActivityRef(row.uri);
      if (context) groups.set(attrs.get("children_group_id"), { ...context, title: row.name ?? null });
    }
  }
  const items = page.items.flatMap((row, index) => {
    const attrs = tags(row);
    if (!attrs.has("recent_type_played") || attrs.has("recent_type_saved")) return [];
    const item = spotifyActivityItem(row);
    if (!item?.uri) return [];
    const track = item.kind === "track" && !attrs.has("children_group_id");
    const collection = ["album", "playlist", "collection"].includes(item.kind);
    if ((!track && !collection) || (op === "tracks" && !track) || (op === "collections" && !collection)) return [];
    const groupKey = [...attrs.keys()].find(key => /^group_id_/.test(key));
    return [{ ...item, playedOn: spotifyRecentsDay(row.addedAt), feedIndex: offset + index + 1,
      ...(track ? { context: groups.get(groupKey?.slice("group_id_".length)) ?? null } : {}) }];
  });
  return { status: "ok", items, offset, nextOffset: page.nextOffset ?? null, totalRows: page.totalCount,
    scannedRows: page.items.length, datePrecision: "day" };
}

async function spotifySaveQueue(platform, request, queue, markWrite) {
  const rows = request.scope === "queued" ? queue.queued : [...queue.queued, ...queue.nextUp];
  const tracks = rows.filter(row => spotifyActivityRef(row?.uri)?.kind === "track").map(row => row.uri);
  const counts = { requestedCount: tracks.length, skippedCount: rows.length - tracks.length };
  if (!tracks.length) return { status: "empty", ...counts, message: "The selected queue section has no Spotify tracks." };
  const root = spotifyActivityService(platform, "RootlistAPI");
  const permissions = spotifyActivityService(platform, "PlaylistPermissionsAPI");
  const playlists = spotifyActivityService(platform, "PlaylistAPI");
  if (typeof root?.createPlaylist !== "function" || typeof permissions?.setBasePermission !== "function" ||
      typeof permissions.getBasePermission !== "function" || typeof playlists?.add !== "function" ||
      typeof playlists.getContents !== "function") {
    return { status: "unsupported", message: "Spotify did not expose the playlist creation and privacy controls." };
  }
  let playlist;
  try {
    markWrite();
    playlist = spotifyActivityRef(await root.createPlaylist(request.name, { before: "start" }));
    if (playlist?.kind !== "playlist") return { status: "unconfirmed", ...counts,
      message: "Spotify did not confirm playlist creation. Check Your Library before retrying." };
    playlist.title = request.name;
    markWrite({ playlist, ...counts });
    await permissions.setBasePermission(playlist.uri, "BLOCKED");
    if (await permissions.getBasePermission(playlist.uri) !== "BLOCKED") return { status: "playlist_partial",
      playlist, ...counts, message: "The playlist was created, but privacy could not be verified. No tracks were added." };
    playlist.private = true;
    markWrite({ playlist, ...counts });
    for (let index = 0; index < tracks.length; index += 100) {
      const batch = tracks.slice(index, index + 100);
      await playlists.add(playlist.uri, batch, index ? { after: "end" } : { before: "start" });
    }
    const saved = await spotifyActivityCollection(platform, playlist);
    const savedCount = saved.items.length;
    if (JSON.stringify(saved.items.map(item => item.uri)) === JSON.stringify(tracks)) {
      return { status: "ok", playlist, savedCount, ...counts };
    }
    return { status: "playlist_partial", playlist, savedCount, ...counts,
      message: "The saved playlist did not match the queue snapshot. Open the playlist before retrying." };
  } catch {
    return { status: playlist ? "playlist_partial" : "unconfirmed", playlist, ...counts,
      message: "Spotify interrupted playlist creation. Check Your Library before retrying." };
  }
}

async function spotifyChangeQueue(request, player, read, markWrite, addition) {
  const before = read();
  if (!before.queue) return { status: "queue_unavailable", message: "Start Spotify on the device you want to control." };
  const { queue, device } = before;
  const summary = spotifyQueueSnapshot(queue, device);
  const fail = (status, message) => ({ status, message, ...summary });
  if (request.revision !== undefined && request.revision !== summary.revision) {
    return fail("queue_changed", "The manual queue changed. Read it again before editing.");
  }
  const entries = [...queue.queued];
  let expected, send, count;
  if (request.op === "add") {
    const tracks = addition.items;
    if (!tracks.length) return { ...fail("empty", "The supplied items contained no playable Spotify tracks."),
      skippedCount: addition.skippedCount };
    expected = [...entries, ...tracks];
    count = tracks.length;
    if (typeof player.addToQueue === "function") send = () => player.addToQueue(tracks.map(({ uri }) => ({ uri })));
  } else if (request.op === "remove") {
    if (request.indices.some(index => index > entries.length)) return fail("invalid_request", "An index is outside the manual queue.");
    const ids = new Set(request.items.map(item => item.uri));
    if ([...ids].some(uri => !entries.some(row => row.uri === uri))) {
      return fail("not_found", "A requested track is missing from the manual queue.");
    }
    const removed = entries.filter((row, index) => request.indices.includes(index + 1) || ids.has(row.uri));
    expected = entries.filter(row => !removed.includes(row));
    if (removed.some(row => [...expected, ...queue.nextUp].some(other => spotifySameQueueOccurrence(row, other)))) {
      return fail("ambiguous_item", "Spotify did not distinguish these duplicate occurrences. Edit them in the app.");
    }
    count = removed.length;
    if (typeof player.removeFromQueue === "function") send = () => player.removeFromQueue(removed);
  } else {
    const { from, to } = request;
    const row = entries[from - 1], anchor = entries[to - 1];
    if (!row || !anchor) return fail("invalid_request", "Both positions must be in the manual queue.");
    if (from === to) return { status: "ok", changed: false, ...summary };
    const upcoming = [...entries, ...queue.nextUp];
    if ([row, anchor].some(item => upcoming.filter(other => spotifySameQueueOccurrence(item, other)).length !== 1)) {
      return fail("ambiguous_item", "Spotify did not distinguish these duplicate occurrences. Edit them in the app.");
    }
    expected = [...entries];
    expected.splice(from - 1, 1);
    expected.splice(to - 1, 0, row);
    count = 1;
    if (typeof player.reorderQueue === "function") {
      send = () => player.reorderQueue([row], { [from < to ? "after" : "before"]: anchor });
    }
  }
  if (!send) return fail("unsupported", "The Web Player did not expose this queue control.");
  const counts = { requestedCount: count, ...(addition ? { skippedCount: addition.skippedCount } : {}) };
  const matchKey = item => request.op === "add" ? item.uri : [item.uri, item.uid ?? ""];
  const wanted = JSON.stringify(expected.map(matchKey));
  markWrite(counts);
  try { await send(); }
  catch { return { ...fail("unconfirmed", "Spotify did not acknowledge the queue command. Read the queue before retrying."), ...counts }; }
  const started = Date.now();
  do {
    const observed = read();
    if (observed.queue && observed.device?.id === device?.id &&
        JSON.stringify(observed.queue.queued.map(matchKey)) === wanted) {
      return { status: "ok", changed: true, ...counts, ...spotifyQueueSnapshot(observed.queue, observed.device) };
    }
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() - started < 5500);
  const after = read();
  return { status: "unconfirmed", ...counts, ...(after.queue ? spotifyQueueSnapshot(after.queue, after.device) : summary),
    message: "Spotify did not report the expected queue order. Read the queue before retrying." };
}

function spotifyActivityQueue(platform) {
  const player = spotifyActivityService(platform, "PlayerAPI");
  const devices = spotifyActivityService(platform, "ConnectDevicesAPI");
  const queue = player?.getQueue?.();
  const device = devices?.getActiveDevice?.();
  const ready = Boolean(queue?.current && Array.isArray(queue.queued) && Array.isArray(queue.nextUp));
  return { player, queue: ready ? queue : null, device };
}

async function spotifyActivityInPage(request, platform, markWrite) {
  if (request.surface === "recents") {
    const service = spotifyActivityService(platform, "RecentsAPI");
    return typeof service?.getContents === "function" ? spotifyReadRecents(request, service) :
      { status: "unsupported", message: "This Web Player did not expose the Recents feed." };
  }
  const read = () => spotifyActivityQueue(platform);
  let addition;
  if (request.op === "add") {
    addition = { items: [], skippedCount: 0 };
    try {
      for (const item of request.items) {
        if (item.kind === "track") addition.items.push(spotifyActivityRef(item.uri));
        else {
          const collection = await spotifyActivityCollection(platform, item);
          addition.items = addition.items.concat(collection.items);
          addition.skippedCount += collection.skipped;
        }
      }
    } catch {
      return { status: "collection_unavailable", message: "Spotify did not supply the complete album or playlist. The queue was not changed." };
    }
    if (request.dryRun) return { status: "ok", ...addition, requestedCount: addition.items.length, dryRun: true };
  }
  const { player, queue, device } = read();
  if (!queue) return { status: "queue_unavailable", message: "Start Spotify on the device you want to control." };
  if (request.op === "list") return { status: "ok", ...spotifyQueueSnapshot(queue, device) };
  if (request.op === "savePlaylist") {
    if (request.revision !== undefined && request.revision !== spotifyQueueRevision(queue)) {
      return { status: "queue_changed", message: "The manual queue changed. Read it again before saving." };
    }
    return spotifySaveQueue(platform, request, queue, markWrite);
  }
  return spotifyChangeQueue(request, player, read, markWrite, addition);
}

async function spotifyActivity(input, surface) {
  let command;
  const finish = (status, fields = {}) => ({ v: 1, op: command?.op ?? null, status,
    source: surface === "recents" ? "spotify-web-recents" : "spotify-connect-queue",
    observedAt: new Date().toISOString(), ...fields });
  try { command = await spotifyActivityRequest(input, surface); }
  catch (error) { return finish("invalid_request", { message: error instanceof SyntaxError ? "Supply valid JSON." : error.message }); }
  if (command.op === "open") {
    const recents = surface === "recents";
    return finish("open_requested", { source: "spotify-url-scheme", destination: recents ? "recents" : "nowPlaying",
      openUrl: recents ? "spotify:internal:recents" : "spotify:internal:now-playing" });
  }
  const needsQueue = surface === "queue" && !command.dryRun;
  const pageCode = [spotifyActivityPlatform, spotifyActivityService, spotifyActivityRef, spotifyActivityCredits,
    spotifyActivityItem, spotifyQueueRevision, spotifyQueueSnapshot, spotifySameQueueOccurrence, spotifyActivityCollection,
    spotifyRecentsDay, spotifyReadRecents, spotifySaveQueue, spotifyChangeQueue, spotifyActivityQueue,
    spotifyActivityInPage].join("\n");
  let layout, progress, mayHaveWritten = false;
  try {
    const view = new WebView();
    const evaluate = code => webViewDeadline(view.evaluateJavaScript(code), 2800);
    await spotifyOriginPage(view);
    await evaluate(`(${spotifyBootConnect})(${JSON.stringify(spotifyWebVersion())}, ${spotifyPageSession},
      ${spotifyFetchPage}, "desktop"); void 0`);
    const started = Date.now();
    do {
      layout = JSON.parse(await evaluate(`(() => {
        ${pageCode}
        const boot = globalThis.spotifyConnectBoot ?? { phase: "loading" };
        const platform = boot.phase === "connecting" && spotifyActivityPlatform();
        return JSON.stringify({ ...boot, profile: "desktop", visibility: document.visibilityState,
          platform: Boolean(platform), queue: ${needsQueue} && Boolean(platform && spotifyActivityQueue(platform).queue) });
      })()`));
      if (layout.platform && (!needsQueue || layout.queue)) break;
      if (!["loading", "connecting"].includes(layout.phase)) break;
      await spotifyWebWait(350);
    } while (Date.now() - started < 11500);
    if (!layout.platform || needsQueue && !layout.queue) {
      if (layout.phase === "sign_in_required") return finish("sign_in_required",
        { layout, message: "Sign in to Spotify with Spotify Web Session." });
      if (layout.platform) return finish("queue_unavailable",
        { layout, message: "Spotify did not report a queue. Start playback on a Connect device and try again." });
      return finish("unavailable", { layout, message: "The Web Player did not load its desktop services." });
    }
    mayHaveWritten = needsQueue && command.op !== "list";
    await evaluate(`(() => {
      ${pageCode}
      const command = ${JSON.stringify(command)};
      const probe = globalThis.spotifyActivityResult = { done: false, writing: false };
      const markWrite = fields => { probe.writing = true; probe.progress = fields; };
      spotifyActivityInPage(command, spotifyActivityPlatform(), markWrite).then(
        value => { probe.value = value; probe.done = true; },
        () => {
          probe.value = probe.writing ? { status: "unconfirmed", ...probe.progress,
            message: "Read the queue or check Your Library before retrying." } :
            { status: "unavailable", message: "Spotify could not read this data." };
          probe.done = true;
        });
    })(); void 0`);
    const sent = Date.now();
    do {
      progress = JSON.parse(await evaluate("JSON.stringify(globalThis.spotifyActivityResult)"));
      if (progress.done) return finish(progress.value.status, { layout, ...progress.value });
      await spotifyWebWait(250);
    } while (Date.now() - sent < 11500);
  } catch {
    // A timed-out write may have reached Spotify. Never repeat it automatically.
  }
  if (mayHaveWritten) return finish("unconfirmed", { layout, ...progress?.progress,
    message: "Spotify did not finish the request in time. Check the queue or Your Library before retrying." });
  return finish("unavailable", { layout, message: "Scriptable could not complete the Web Player request." });
}

function spotifyActivityPreview(result) {
  if (result.playlist && result.message) return result.message + "\n" + result.playlist.url;
  if (result.message) return result.message;
  if (result.playlist) return (result.playlist.title ?? "Spotify playlist") + "\n" + result.savedCount + " tracks saved\n" + result.playlist.url;
  if (result.dryRun) return result.requestedCount + " tracks ready to queue" +
    (result.skippedCount ? " · " + result.skippedCount + " skipped" : "");
  if (result.changed && result.op === "add") return result.requestedCount + " tracks added to the queue" +
    (result.skippedCount ? " · " + result.skippedCount + " skipped" : "");
  if (result.changed) return "Spotify confirmed the queue change.";
  if (!result.items?.length) return result.source === "spotify-web-recents" ?
    "No played items of this type in this Recents page." : "The upcoming queue is empty.";
  const label = item => (item.title ?? item.uri ?? "Unknown item") + (item.artist ? " · " + item.artist : "");
  if (result.source === "spotify-web-recents") {
    return result.items.map(item => (item.playedOn ? item.playedOn + "  " : "") + label(item)).join("\n");
  }
  const queued = result.items.filter(item => item.section === "queued");
  const next = result.items.filter(item => item.section === "nextUp");
  return [result.current ? "Now playing\n" + label(result.current) : null,
    queued.length ? "Manual queue\n" + queued.map(item => item.index + ". " + label(item)).join("\n") : "Manual queue is empty.",
    next.length ? "Coming up from Spotify\n" + next.map(label).join("\n") : null].filter(Boolean).join("\n\n");
}
