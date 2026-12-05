// Scriptable: Spotify Shared Item. Run inline in Shortcuts or save as a script.
const player = "https://open.spotify.com";
const shortHosts = new Set([
  "spotify.link", "spotify.app.link", "spotify-alternate.app.link", "to.spotify.com"
]);
const playerHosts = new Set(["open.spotify.com", "play.spotify.com"]);
const webHosts = new Set(["spotify.com", "www.spotify.com", "wl.spotify.com"]);
const mediaKinds = new Set([
  "track", "album", "artist", "playlist", "show", "episode", "audiobook", "chapter"
]);
const pageKinds = new Set([
  ...mediaKinds, "user", "station", "concert", "concert-campaign", "clip",
  "podcast-chapter", "prerelease", "music-video", "music-video-prerelease"
]);
const embedKinds = new Set(["track", "album", "artist", "playlist", "show", "episode"]);
const routeKinds = new Set(["blend", "jam", "room", "socialsession", "chat-invite", "tokenenabled"]);
const idPattern = /^[a-z\d]{22}$/i;
const nonRoute = /[\u0000-\u0020\u007f/#?\\%]/;

function httpParts(value) {
  const match = /^https?:\/\/([a-z\d.-]+)(\/[^?#\s]*)?(\?[^#\s]*)?(#[^\s]*)?$/i.exec(value || "");
  if (!match) return null;
  const [, host, path = "/", query = "", fragment = ""] = match;
  return { host: host.toLowerCase(), path, query, fragment };
}

function decode(value) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function standardItem(kind, id, basePath = kind + "/" + encodeURIComponent(id), uriId = id) {
  return { kind, id, uri: "spotify:" + kind + ":" + uriId, url: player + "/" + basePath };
}

function readRoute(parts) {
  const [type = "", id, ...rest] = parts;
  const kind = type.toLowerCase();
  const path = parts.map(encodeURIComponent).join("/");
  if (mediaKinds.has(kind) && idPattern.test(id || "") && !rest.length) {
    return standardItem(kind, id);
  }
  if (kind === "user" && id && !id.includes(":")) {
    if (rest.length === 2 && rest[0] === "playlist" && idPattern.test(rest[1])) {
      return standardItem("playlist", rest[1]);
    }
    if (!rest.length) return standardItem(kind, id, "user/" + encodeURIComponent(id), encodeURIComponent(id));
  }
  if (kind === "station" || kind === "radio") {
    const station = { kind: "station", url: player + "/" + path };
    if (id && !rest.length && idPattern.test(id)) {
      return standardItem("station", id, path);
    }
    if (id && rest.length === 1 && mediaKinds.has(id) && idPattern.test(rest[0])) {
      return { ...standardItem("station", id + ":" + rest[0], path), seed: standardItem(id, rest[0]) };
    }
    return { ...station, uri: "spotify:" + parts.join(":") };
  }
  if (pageKinds.has(kind) && !mediaKinds.has(kind) && kind !== "user" && id) {
    return standardItem(kind, parts.slice(1).join(":"), path);
  }
  return { kind: routeKinds.has(kind) ? kind : "app-route", url: player + "/" + path };
}

function parseSpotify(value) {
  if (typeof value !== "string") return null;
  if (/^spotify:local:/i.test(value)) {
    const fields = value.slice(14).split(":");
    if (fields.length !== 4) return null;
    const [artist, album, title, seconds] = fields.map(s => decode(s.replace(/\+/g, " ")));
    return {
      kind: "local", uri: value, title, artist, albumTitle: album,
      ...(/^\d{1,9}$/.test(seconds) ? { durationMs: Number(seconds) * 1000 } : {})
    };
  }
  const appUrl = /^spotify:\/\/([^?#]+)([?#].*)?$/i.exec(value);
  const uri = /^spotify:([^/?#]+)$/i.exec(value);
  const http = httpParts(value);
  if (http && shortHosts.has(http.host)) return { kind: "short-link", url: value };
  if (http && webHosts.has(http.host)) return { kind: "app-route", url: value };
  if (!uri && !appUrl && (!http || !playerHosts.has(http.host))) return null;

  const path = appUrl?.[1] || uri?.[1] || http.path;
  const parts = path.split(uri ? ":" : "/").filter(Boolean).map(decode);
  if (parts.some(part => nonRoute.test(part) || part === "." || part === "..")) {
    return http ? { kind: "app-route", url: value, openUrl: value } : null;
  }
  if (/^intl-[a-z-]+$/i.test(parts[0] || "")) parts.shift();
  const isEmbed = parts[0] === "embed";
  if (isEmbed) parts.shift();
  const videoPrefix = parts[0] === "video" && parts[1] === "track";
  if (videoPrefix) parts.shift();
  const videoSuffix = parts.length === 3 && parts[2] === "video" && mediaKinds.has(parts[0]);
  if (videoSuffix) parts.pop();
  const item = readRoute(parts);
  if (!item.uri && (uri || appUrl)) item.uri = "spotify:" + parts.join(":");
  if (videoPrefix || videoSuffix) item.variant = "video";
  // The share destination can carry invite tokens, playback offsets or an attribution ID.
  // Keep it separate from the query-free catalog URL.
  if (http) {
    if (!isEmbed) item.openUrl = value;
    const offset = /(?:^\?|&)t=(\d{1,9})(?:s)?(?:&|$)/.exec(http.query)?.[1];
    if (offset !== undefined) item.startSeconds = Number(offset);
  }
  return item;
}

function textValues(input) {
  if (Array.isArray(input)) return input.flatMap(textValues);
  if (typeof input === "string") return [input];
  if (!input || typeof input !== "object") return [];
  return [input.shareUrl, input.url, input.uri, input.text].flatMap(textValues);
}

function shareLinks(input) {
  if (Array.isArray(input)) return input.flatMap(shareLinks);
  if (input && typeof input === "object") {
    // A Shortcuts content item sometimes supplies multiple representations of the same URL.
    for (const value of [input.shareUrl, input.url, input.uri, input.text]) {
      const links = shareLinks(value);
      if (links.length) return links;
    }
    return [];
  }
  if (typeof input !== "string") return [];
  const text = input.trim();
  if (text && !/\s/.test(text) && parseSpotify(text)) return [text];
  const tokens = text.match(/(?:https?:\/\/|spotify:)[^\s<>"()[\]{}]+/gi) || [];
  return tokens.map(token => token.replace(/[,.!'’]+$/, "")).filter(raw => parseSpotify(raw));
}

function suppliedShare(arguments_) {
  const candidates = [arguments_.shortcutParameter, arguments_.urls, arguments_.texts];
  return candidates.find(value => shareLinks(value).length) ??
    candidates.find(value => textValues(value).some(text => text.trim()));
}

function itemFromInput(input) {
  const raw = shareLinks(input)[0];
  if (raw) return { ...parseSpotify(raw), ...(httpParts(raw) ? { shareUrl: raw } : {}) };
  throw new Error("Share a Spotify link or copy one to the clipboard, then run Spotify Shared Item.");
}

function cleanText(value) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function unescapeHtml(value) {
  const names = {
    amp: "&", quot: '"', apos: "'", lt: "<", gt: ">", nbsp: "\u00a0",
    ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", hellip: "…"
  };
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (!name.startsWith("#")) {
      const key = name.toLowerCase();
      return Object.prototype.hasOwnProperty.call(names, key) ? names[key] : entity;
    }
    const hex = name[1].toLowerCase() === "x";
    const value = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : entity;
  });
}

function tagAttributes(tag) {
  const fields = Object.create(null);
  for (const [, name, value] of tag.matchAll(/([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g)) {
    fields[name.toLowerCase()] = unescapeHtml(value.slice(1, -1)).trim();
  }
  return fields;
}

function documentLinks(html) {
  const metas = new Map();
  const head = html.split(/<\/head\s*>/i, 1)[0];
  for (const [tag] of head.matchAll(/<(?:meta|link)(?=\s|\/?>)(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi)) {
    const attributes = tagAttributes(tag);
    const key = (attributes.property || attributes.name || attributes.rel || "").toLowerCase();
    const value = attributes.content || attributes.href;
    if (!key || !value) continue;
    const entries = metas.get(key) || [];
    entries.push(value);
    metas.set(key, entries);
  }
  return metas;
}

function jsonValue(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

async function request(url, accept, followShort = false) {
  try {
    const req = new Request(url);
    req.timeoutInterval = 7;
    req.headers = { Accept: accept, "Accept-Language": "en-US,en;q=0.9" };
    if (followShort) {
      req.headers = {
        ...req.headers,
        "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1"
      };
    }
    let destination = url;
    req.onRedirect = next => {
      const host = httpParts(next.url)?.host;
      if (!next.url.startsWith("https://") || (!playerHosts.has(host) && !(followShort && shortHosts.has(host)))) {
        return null;
      }
      destination = next.url;
      return next;
    };
    const body = await req.loadString();
    const status = req.response.statusCode;
    const headers = req.response.headers || {};
    const retry = Object.entries(headers).find(([key]) => key.toLowerCase() === "retry-after")?.[1];
    const retryAt = /^\d+$/.test(retry) ? Date.now() + Number(retry) * 1000 : Date.parse(retry);
    return { status, url: req.response.url || destination, body: status >= 200 && status < 300 ? body : "",
      retryAt: status === 429 ? (Number.isFinite(retryAt) ? retryAt : Date.now() + 60000) : undefined };
  } catch {
    return {};
  }
}

async function spotifyEmbed(url, attempt) {
  const response = await request(player + "/oembed?url=" + encodeURIComponent(url), "application/json");
  if (attempt && response.retryAt) attempt.retryAt = Math.max(attempt.retryAt || 0, response.retryAt);
  return jsonValue(response.body);
}

function embedAddress(value) {
  const src = cleanText(value?.iframe_url) || tagAttributes(/<iframe\b[^>]*>/i.exec(value?.html || "")?.[0] || "").src;
  const parts = httpParts(src);
  if (parts?.host !== "open.spotify.com" || !src.startsWith(player + "/embed/")) return null;
  const item = parseSpotify(src);
  return item?.id ? { src, item } : null;
}

async function expandShort(short, attempt) {
  const url = short.url.replace(/^http:/i, "https:");
  const [response, oembed] = await Promise.all([request(url, "text/html", true), spotifyEmbed(url, attempt)]);
  if (attempt && response.retryAt) attempt.retryAt = Math.max(attempt.retryAt || 0, response.retryAt);
  const meta = documentLinks(response.body || "");
  // Use the HTTP destination or a landing page's canonical URL before oEmbed.
  // A podcast's video embed may have the title of a single episode.
  const candidates = [response.url, meta.get("canonical")?.[0], meta.get("al:ios:url")?.[0], meta.get("og:url")?.[0]];
  const item = candidates.map(parseSpotify).find(entry => entry && entry.kind !== "short-link" &&
    (entry.uri || /^https:\/\/open\.spotify\.com\//i.test(entry.openUrl || "")));
  const target = item || embedAddress(oembed)?.item;
  return target ? { ...target, shareUrl: short.shareUrl || short.url } : short;
}

function list(value) {
  return Array.isArray(value) ? value : value?.items || [];
}

function names(values) {
  return [...new Set(values.map(value =>
    cleanText(typeof value === "string" ? value : value?.profile?.name || value?.name)).filter(Boolean))];
}

function matchingData(html, item) {
  const schema = [];
  let entity;
  for (const [, attrs, value] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = tagAttributes(attrs);
    if (attributes.type === "application/ld+json") {
      const data = jsonValue(value);
      schema.push(...list(data?.["@graph"] || (Array.isArray(data) ? data : [data])));
    } else if (attributes.id === "initialState") {
      // Inspect the single entity the public page was rendered for.
      const decoded = Data.fromBase64String(value.trim())?.toRawString();
      const items = jsonValue(decoded)?.entities?.items;
      entity = items && item.uri && Object.prototype.hasOwnProperty.call(items, item.uri) ? items[item.uri] : null;
    }
  }
  const matching = schema.find(data => {
    const candidate = parseSpotify(data?.url || data?.["@id"]);
    return candidate?.uri && candidate.uri === item.uri;
  });
  // Some pages have one unlinked JSON-LD object, for example a book served at /show/.
  const onlyBook = item.kind === "show" && schema.length === 1 && schema[0]?.["@type"] === "Audiobook";
  return { entity, schema: matching || (onlyBook ? schema[0] : undefined) };
}

function webUrl(value) {
  return typeof value === "string" && /^https:\/\/[a-z\d.-]+(?:[/?#]|$)/i.test(value) ? value : undefined;
}

function entityRef(value, fallback) {
  const name = cleanText(value?.name || value?.profile?.name || (typeof value === "string" ? value : undefined));
  const match = parseSpotify(value?.uri || value?.url || fallback);
  return name || match?.uri ? {
    ...(name ? { name } : {}),
    ...(match?.uri ? { kind: match.kind, id: match.id, uri: match.uri, url: match.url } : {})
  } : undefined;
}

function compact(properties) {
  return Object.fromEntries(Object.entries(properties).filter(([, value]) => value !== undefined));
}

function durationFrom(seconds, entity) {
  if (Number.isFinite(entity?.duration?.totalMilliseconds)) return entity.duration.totalMilliseconds;
  return /^\d{1,9}$/.test(seconds ?? "") ? Number(seconds) * 1000 : undefined;
}

function enrichment(html, item, observation) {
  const meta = documentLinks(html);
  const first = key => meta.get(key)?.[0];
  const { entity, schema } = matchingData(html, item);
  const pageIdentity = parseSpotify(first("og:url") || first("canonical") || first("al:ios:url"));
  const matchesPage = (!entity?.uri || entity.uri === item.uri) &&
    (pageIdentity?.uri ? pageIdentity.uri === item.uri : !!(entity || schema));
  if (!matchesPage) return {};
  if (observation && entity) observation.collection = collectionRows(entity, item);
  const title = cleanText(entity?.name || entity?.profile?.name || schema?.name || first("og:title"));
  if (!title) return {};
  const art = entity?.coverArt || entity?.albumOfTrack?.coverArt || entity?.visuals?.avatarImage ||
    entity?.avatar || list(entity?.images)[0];
  const image = list(art?.sources).slice().sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  const album = entityRef(entity?.albumOfTrack || schema?.inAlbum, first("music:album"));
  const artistValues = [...list(entity?.artists), ...list(entity?.firstArtist), ...list(entity?.otherArtists)];
  const artistNames = names(artistValues);
  const artists = artistNames.length ? artistNames : names(meta.get("music:musician_description") || []);
  const artistsInfo = artistValues.map(value => entityRef(value)).filter(Boolean);
  const owner = entityRef(entity?.ownerV2?.data || entity?.owner || schema?.creator, first("music:creator"));
  const series = entityRef(entity?.showOrAudiobook?.data || schema?.partOfSeries);
  const subtype = ({
    Audiobook: "audiobook", Chapter: "audiobook-chapter", Podcast: "podcast"
  })[entity?.__typename || schema?.["@type"]] ||
    (entity?.type === "AUDIOBOOK_CHAPTER" ? "audiobook-chapter" :
      item.kind === "playlist" && owner?.uri === "spotify:user:spotify" &&
      /^37i9dQZF1E/.test(item.id) && / Radio$/i.test(title) ? "radio" : undefined);
  const rating = entity?.contentRating?.label;
  const explicit = rating === "EXPLICIT" ? true : rating === "NONE" ? false : undefined;
  const authors = names(list(entity?.authorsV2).concat(schema?.author || []));
  const narrators = names(list(entity?.narrators).concat(schema?.readBy || []));
  const publisher = names([entity?.publisher || schema?.publisher])[0];
  const totalItems = entity?.content?.totalCount ?? entity?.tracksV2?.totalCount ?? entity?.pages?.totalCount;
  return compact({
    title,
    description: cleanText(entity?.description || entity?.profile?.biography?.text || first("og:description") || schema?.description),
    artist: artists.length ? artists.join(", ") : undefined,
    artists: artists.length ? artists : undefined,
    artistDetails: artistsInfo.length ? artistsInfo : undefined,
    album: album,
    albumUrl: album?.url,
    albumTitle: album?.name,
    owner,
    series,
    publisher,
    authors: authors.length && (subtype === "audiobook" || item.kind === "audiobook") ? authors : undefined,
    narrators: narrators.length ? narrators : undefined,
    artworkUrl: webUrl(first("og:image") || image?.url),
    durationMs: durationFrom(first("music:duration"), entity),
    releaseDate: cleanText(first("music:release_date") || entity?.releaseDate?.isoString || entity?.publishDate?.isoString || schema?.datePublished),
    language: cleanText(entity?.language?.code || schema?.inLanguage),
    trackNumber: entity?.trackNumber ?? (first("music:album:track") ? Number(first("music:album:track")) || undefined : undefined),
    albumType: item.kind === "album" ? cleanText(entity?.type)?.toLowerCase() : undefined,
    totalItems: Number.isFinite(totalItems) ? totalItems : undefined,
    followers: entity?.stats?.followers ?? entity?.followers,
    monthlyListeners: entity?.stats?.monthlyListeners,
    previewUrl: webUrl(first("og:audio") || list(entity?.previews?.audioPreviews)[0]?.url || entity?.preview?.audio?.url),
    explicit,
    subtype
  });
}

function escapeAttribute(value) {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function formatEmbed(oembed, item) {
  const address = embedAddress(oembed);
  if (!address || address.item.uri !== item.uri) return undefined;
  const path = httpParts(address.src).path;
  const video = address.item.variant === "video";
  const url = player + path + (item.startSeconds !== undefined && ["episode", "show"].includes(item.kind)
    ? "?t=" + item.startSeconds : "");
  const height = video ? 351 : ["track", "episode"].includes(item.kind) ? 152 : 352;
  const html = '<iframe data-testid="embed-iframe" title="' + escapeAttribute(item.title || "Spotify") +
    '" style="border-radius:12px" src="' + escapeAttribute(url) +
    '" width="100%" height="' + height + '" frameborder="0" allowfullscreen=""' +
    ' allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture" loading="lazy"></iframe>';
  return { url, html, width: "100%", height };
}

function playlistRowData(row) {
  const modern = row?.itemV3?.data;
  const typed = modern?.typedEntity?.data;
  const item = parseSpotify(modern?.uri ?? typed?.uri);
  if (!item?.id) return row?.itemV2?.data;

  // The public page can supply identity and playback metadata only in the traits.
  const identity = modern.identityTrait;
  const parent = identity?.contentHierarchyParent;
  const parentRef = entityRef({ uri: parent?.uri, name: parent?.identityTrait?.name });
  const contributors = item.kind === "track" ? identity?.contributors?.items : undefined;
  const experience = modern.consumptionExperienceTrait;
  const ratings = experience?.contentRatings;
  const explicit = Array.isArray(ratings) && ratings.includes("CONTENT_RATING_EXPLICIT");
  return {
    ...typed,
    uri: item.uri,
    name: cleanText(identity?.name) ?? typed?.name,
    artists: Array.isArray(contributors) && contributors.length ? contributors : typed?.artists,
    albumOfTrack: parentRef?.kind === "album" ? parentRef : typed?.albumOfTrack,
    showOrAudiobook: ["show", "audiobook"].includes(parentRef?.kind) ? { data: parentRef } : typed?.showOrAudiobook,
    duration: { totalMilliseconds: durationFrom(experience?.duration?.seconds, typed) },
    contentRating: explicit ? { label: "EXPLICIT" } : typed?.contentRating,
  };
}

function collectionRows(entity, parent) {
  const collection = parent.kind === "playlist" ? entity.content : parent.kind === "album" ? entity.tracksV2 : null;
  if (!Array.isArray(collection?.items)) return undefined;
  const offset = collection.pagingInfo?.offset ?? 0;
  const rows = [];
  collection.items.forEach((row, i) => {
    const data = parent.kind === "playlist" ? playlistRowData(row) : row?.track;
    const item = parseSpotify(data?.uri);
    if (!item?.id) return;
    const artists = list(data.artists);
    const credits = names(artists);
    const album = entityRef(data.albumOfTrack || (parent.kind === "album" ? entity : undefined));
    const label = data.contentRating?.label;
    rows.push({ position: offset + i, item: compact({ ...item, title: cleanText(data.name),
      artistDetails: artists.length ? artists.map(a => entityRef(a)).filter(Boolean) : undefined,
      artists: credits.length ? credits : undefined, artist: credits.length ? credits.join(", ") : undefined,
      album, albumTitle: album?.name, series: entityRef(data.showOrAudiobook?.data),
      durationMs: durationFrom(undefined, data), trackNumber: data.trackNumber, discNumber: data.discNumber,
      explicit: label === "EXPLICIT" ? true : label === "NONE" ? false : undefined }) });
  });
  return { rows, coverage: compact({ offset, observedCount: collection.items.length, identifiedCount: rows.length,
    reportedTotal: collection.totalCount, nextOffset: collection.pagingInfo?.nextOffset }) };
}

async function lookupItem(item, observation = {}, lookupSeed = true) {
  const result = { source: "spotify-share-link", ...item };
  if (item.kind === "local") return { ...result, status: "local_only" };
  if (item.kind === "short-link") return { ...result, status: "unresolved" };
  if (!pageKinds.has(item.kind) || !item.id) return { ...result, status: "link_only" };

  const [page, oembed] = await Promise.all([
    request(item.url, "text/html"),
    embedKinds.has(item.kind) ? spotifyEmbed(item.url, observation) : undefined
  ]);
  observation.httpStatus = page.status;
  if (page.retryAt) observation.retryAt = Math.max(observation.retryAt || 0, page.retryAt);
  const meta = page.body ? enrichment(page.body, item, observation) : {};
  observation.page = meta;
  const embedMatch = embedAddress(oembed)?.item;
  const sameEmbed = embedMatch?.uri && embedMatch.uri === item.uri;
  const isShowVideo = item.kind === "show" && embedMatch?.variant === "video";
  Object.assign(result, meta);
  if (meta.title) result.metadataSource = "page";
  if (!result.title && sameEmbed && !isShowVideo && cleanText(oembed.title)) {
    result.title = cleanText(oembed.title);
    result.metadataSource = "oembed";
  }
  if (!result.artworkUrl && sameEmbed && !isShowVideo && webUrl(oembed?.thumbnail_url)) {
    result.artworkUrl = oembed.thumbnail_url;
  }
  if (sameEmbed) observation.oembed = compact({
    title: !isShowVideo ? cleanText(oembed.title) : undefined,
    artworkUrl: !isShowVideo ? webUrl(oembed.thumbnail_url) : undefined,
    embedUrl: formatEmbed(oembed, item)?.url
  });
  if (lookupSeed && item.seed && !result.title && !(observation.retryAt > Date.now())) {
    const seedPage = await request(item.seed.url, "text/html");
    if (seedPage.retryAt) observation.retryAt = seedPage.retryAt;
    const seedMeta = seedPage.body ? enrichment(seedPage.body, item.seed) : {};
    observation.seedPage = seedMeta;
    Object.assign(result.seed, compact({ title: seedMeta.title, artist: seedMeta.artist, artworkUrl: seedMeta.artworkUrl }));
  }
  result.status = result.title ? "enriched" : "link_only";
  if (!result.title && page.status) result.pageStatus = page.status;
  const embed = formatEmbed(oembed, result);
  if (embed) {
    result.embed = embed;
    result.embedHtml = embed.html;
  }
  return result;
}

async function sharedItemDetails(input) {
  let item = itemFromInput(input);
  if (item.kind === "short-link") item = await expandShort(item);
  return await lookupItem(item);
}

// Standalone Scriptable entry point.
const input = suppliedShare(args) ?? Pasteboard.pasteString();
const result = await sharedItemDetails(input);
if (config.runsInApp) {
  await QuickLook.present(JSON.stringify(result, null, 2));
} else {
  Script.setShortcutOutput(result);
}
Script.complete();
