// Bundled after the reusable functions in spotify-shared-item.js.
const factRanks = { share: 0, script: 1, oembed: 2, related: 3, page: 4 };
const textFacts = ["title", "subtype", "artist", "albumTitle", "description", "publisher", "releaseDate",
  "language", "albumType"];
const numberFacts = ["durationMs", "trackNumber", "discNumber", "totalItems", "followers", "monthlyListeners"];
const relations = ["contains", "artist", "album", "series", "book", "owner", "seed"];
const playUri = /^spotify:(?:track|album|artist|playlist|show|episode|audiobook|chapter|station:(?:track|artist|album|playlist)):[a-z\d]{22}$/i;

class CatalogError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function requireCatalog(test, message, status = "invalid_request") {
  if (!test) throw new CatalogError(status, message);
}

function resourceIdentity(value) {
  const item = parseSpotify(value);
  return item?.uri && (item.kind === "local" || pageKinds.has(item.kind) && item.id) ? item : undefined;
}

function evidence(source, uri) {
  const fields = {};
  for (const key of textFacts) if (cleanText(source[key])) fields[key] = source[key].trim();
  for (const key of numberFacts) if (Number.isFinite(source[key])) fields[key] = source[key];
  for (const key of ["artists", "authors", "narrators"]) {
    const values = Array.isArray(source[key]) ? names(source[key]) : [];
    if (values.length) fields[key] = values;
  }
  if (typeof source.explicit === "boolean") fields.explicit = source.explicit;
  for (const key of ["artworkUrl", "previewUrl"]) if (webUrl(source[key])) fields[key] = source[key];
  for (const key of ["album", "owner", "series", "seed"]) {
    if (source[key]) fields[key] = entityRef({ ...source[key], name: source[key].name || source[key].title });
  }
  if (Array.isArray(source.artistDetails)) {
    const artists = source.artistDetails.map(a => entityRef(a)).filter(Boolean);
    if (artists.length) fields.artistDetails = artists;
  }
  const embed = embedAddress({ iframe_url: source.embedUrl });
  if (embed?.item.uri === uri) fields.embedUrl = player + httpParts(embed.src).path;
  return compact(fields);
}

function newEvent(type, body) {
  return { id: UUID.string(), type, at: new Date().toISOString(), ...body };
}

function observationFor(item, details, sourceRefs, origin = "page") {
  const facts = [], edges = [];
  function add(uri, source, values) {
    const fields = evidence(values, uri);
    facts.push({ uri, origin: source, fields });
    function link(role, ref) {
      if (!resourceIdentity(ref?.uri)) return;
      edges.push({ from: uri, relation: role, to: ref.uri });
      facts.push({ uri: ref.uri, origin: "related", fields: compact({ title: cleanText(ref.name || ref.title) }) });
    }
    for (const ref of fields.artistDetails || []) link("artist", ref);
    for (const key of ["album", "owner", "seed", "series"]) {
      const role = key === "series" && (fields.subtype === "audiobook-chapter" || item.kind === "chapter") ? "book" : key;
      link(role, fields[key]);
    }
  }
  add(item.uri, origin, details.page || {});
  if (item.seed) {
    add(item.uri, "related", { seed: item.seed });
    if (details.seedPage) add(item.seed.uri, "page", details.seedPage);
  }
  if (details.oembed) add(item.uri, "oembed", details.oembed);
  if (details.collection) {
    for (const { item: row, position } of details.collection.rows) {
      add(row.uri, "related", row);
      edges.push({ from: item.uri, relation: "contains", to: row.uri, position });
    }
  }
  return newEvent("observation", compact({ uri: item.uri, sourceRefs, facts, edges,
    coverage: details.collection?.coverage, status: item.status || "observed",
    httpStatus: details.httpStatus, retryAt: details.retryAt }));
}

const validCaptureId = value => typeof value === "string" && /^[a-zA-Z0-9_.-]{1,128}$/.test(value);
const receiptRef = (id, index) => "share/" + id + "/" + index;
const sameInputs = (a, b) => a.length === b.length && a.every((value, i) => value === b[i]);

// Each publish uses a fresh *physical* filename. FileManager.move overwrites its
// destination, so a caller-supplied ID must never be used as that filename.
class CatalogFiles {
  constructor() {
    this.fm = FileManager.local();
    this.dir = this.fm.joinPath(this.fm.libraryDirectory(), "SpotifyCatalog/v1");
    if (!this.fm.fileExists(this.dir)) {
      try { this.fm.createDirectory(this.dir, true); }
      catch (error) { if (!this.fm.fileExists(this.dir)) throw error; }
    }
  }
  read() {
    const events = [];
    for (const name of this.fm.listContents(this.dir).sort()) {
      if (!name.endsWith(".json")) continue;
      const data = jsonValue(this.fm.readString(this.fm.joinPath(this.dir, name)));
      requireCatalog(data?.v === 1 && Array.isArray(data.events), "Unreadable catalog file " + name, "storage_error");
      events.push(...data.events);
    }
    return events;
  }
  write(events) {
    if (!events.length) return;
    const path = this.fm.joinPath(this.dir, UUID.string());
    this.fm.writeString(path + ".pending", JSON.stringify({ v: 1, events }));
    this.fm.move(path + ".pending", path + ".json");
  }
}

function validEvent(e) {
  const validRef = s => typeof s === "string" && s.length > 0;
  const validUri = s => !!s && resourceIdentity(s)?.uri === s;
  const whole = n => Number.isSafeInteger(n) && n >= 0;
  const keys = (obj, allowed) => obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).every(key => allowed.includes(key));
  const header = ["id", "at", "type"];
  if (!e || !validCaptureId(e.id) || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) return false;
  if (e.type === "capture") return keys(e, [...header, "captureId", "inputs"]) && validCaptureId(e.captureId) && Array.isArray(e.inputs) &&
    e.inputs.length > 0 && e.inputs.every(s => !!parseSpotify(s));
  if (e.retryAt !== undefined && !whole(e.retryAt)) return false;
  if (e.type === "resolution") return keys(e, [...header, "links", "retryAt"]) && Array.isArray(e.links) && e.links.every(l =>
    keys(l, ["ref", "destination"]) && /^share\/[\w.-]+\/\d+$/.test(l.ref) && !!parseSpotify(l.destination));
  if (e.type !== "observation" || !keys(e, [...header, "uri", "facts", "edges", "sourceRefs", "coverage", "status", "httpStatus", "retryAt"]) ||
      !validUri(e.uri) || !Array.isArray(e.facts) || !Array.isArray(e.edges) || !validRef(e.status) ||
      !Array.isArray(e.sourceRefs) || !e.sourceRefs.every(validRef)) return false;
  const c = e.coverage;
  if (c !== undefined && (!keys(c, ["offset", "observedCount", "identifiedCount", "reportedTotal", "nextOffset"]) ||
      ![c.offset, c.observedCount, c.identifiedCount].every(whole) || c.identifiedCount > c.observedCount ||
      [c.reportedTotal, c.nextOffset].some(n => n != null && !whole(n)))) return false;
  const uris = new Set(e.facts.map(f => f?.uri));
  return uris.has(e.uri) && e.facts.every(f => keys(f, ["uri", "origin", "fields"]) && validUri(f.uri) &&
    Object.hasOwn(factRanks, f.origin) && f.fields && typeof f.fields === "object" && !Array.isArray(f.fields)) &&
    e.edges.every(edge => keys(edge, ["from", "relation", "to", "position"]) &&
      uris.has(edge.from) && uris.has(edge.to) && relations.includes(edge.relation) &&
      (edge.position === undefined || whole(edge.position)));
}

function orderedEvents(events) {
  const unique = new Map();
  for (const e of events) {
    requireCatalog(validEvent(e), "Invalid catalog event.", "invalid_data");
    const old = unique.get(e.id);
    requireCatalog(!old || stableJSON(old) === stableJSON(e), "Conflicting event " + e.id, "conflict");
    unique.set(e.id, e);
  }
  return [...unique.values()].sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function stableJSON(value) {
  return JSON.stringify(value, (_, obj) => obj && typeof obj === "object" && !Array.isArray(obj) ?
    Object.fromEntries(Object.keys(obj).sort().map(key => [key, obj[key]])) : obj);
}

class CatalogView {
  constructor(events) {
    this.events = orderedEvents(events);
    this.captures = new Map();
    this.conflicts = new Set();
    this.receipts = new Map();
    this.resources = new Map();
    this.aliases = new Map();
    this.shared = new Set();
    this.incoming = new Map();
    this.outgoing = new Map();
    this.attempts = new Map();
    this.retryAt = 0;
    for (const e of this.events) if (e.type === "capture") {
      const original = this.captures.get(e.captureId);
      if (!original) this.captures.set(e.captureId, e);
      else if (!sameInputs(original.inputs, e.inputs)) this.conflicts.add(e.captureId);
    }
    for (const [id, e] of this.captures) if (!this.conflicts.has(id)) this.addCapture(e);
    for (const e of this.events) {
      if (e.retryAt) this.retryAt = Math.max(this.retryAt, e.retryAt);
      if (e.type === "resolution") {
        for (const link of e.links) {
          const receipt = this.receipts.get(link.ref);
          if (receipt && (receipt.status === "unresolved" || !receipt.uri)) this.attach(receipt, link.destination, e);
        }
      }
      if (e.type === "observation" && !e.sourceRefs.some(ref => this.conflictingRef(ref))) this.addObservation(e);
    }
  }
  addCapture(e) {
    e.inputs.forEach((raw, ordinal) => {
      const ref = receiptRef(e.captureId, ordinal);
      const receipt = { ref, captureId: e.captureId, ordinal, raw, capturedAt: e.at };
      this.receipts.set(ref, receipt);
      this.attach(receipt, raw, e);
    });
  }
  conflictingRef(ref) {
    return typeof ref === "string" && ref.startsWith("share/") && this.conflicts.has(ref.split("/")[1]);
  }
  attach(receipt, destination, e) {
    const item = parseSpotify(destination);
    receipt.kind = item.kind;
    receipt.openUrl = item.openUrl || destination;
    receipt.status = item.kind === "short-link" ? "unresolved" : "link_only";
    if (e.type === "resolution" && receipt.status !== "unresolved") {
      receipt.resolutionEventId = e.id;
      receipt.resolvedAt = e.at;
    }
    if (item.startSeconds !== undefined) receipt.startSeconds = item.startSeconds;
    if (resourceIdentity(item.uri)) {
      receipt.uri = item.uri;
      receipt.status = item.kind === "local" ? "local_only" : "identified";
      const record = this.ensureRecord(item.uri);
      this.merge(record, evidence(item, item.uri), "share", e, [receipt.ref]);
      this.shared.add(item.uri);
      if (item.seed?.uri) {
        this.ensureRecord(item.seed.uri);
        this.addEdge({ from: item.uri, relation: "seed", to: item.seed.uri }, e, [receipt.ref]);
      }
    }
    this.aliases.set(receipt.raw, receipt.ref);
    this.aliases.set(destination, receipt.ref);
  }
  ensureRecord(uri) {
    if (!this.resources.has(uri)) {
      const { kind, id, url } = resourceIdentity(uri);
      this.resources.set(uri, { item: compact({ ref: uri, uri, kind, id, url }), provenance: {} });
    }
    return this.resources.get(uri);
  }
  merge(record, fields, origin, e, sources) {
    for (const [key, value] of Object.entries(fields)) {
      const prior = record.provenance[key];
      if (prior && (factRanks[prior.origin] > factRanks[origin] || factRanks[prior.origin] === factRanks[origin] &&
        (prior.at > e.at || prior.at === e.at && prior.eventId > e.id))) continue;
      const previous = record.item[key];
      record.item[key] = value?.uri && previous?.uri === value.uri ? { ...previous, ...value } : value;
      record.provenance[key] = { origin, eventId: e.id, at: e.at, sourceRefs: sources };
    }
  }
  addObservation(e) {
    for (const fact of e.facts) {
      const record = this.ensureRecord(fact.uri);
      this.merge(record, evidence(fact.fields, fact.uri), fact.origin, e, e.sourceRefs);
    }
    if (e.coverage) this.ensureRecord(e.uri).coverage = { ...e.coverage, eventId: e.id, at: e.at };
    for (const edge of e.edges) this.addEdge(edge, e, e.sourceRefs);
    if (e.status !== "observed") {
      this.attempts.set(e.uri, compact({ at: e.at, status: e.status, httpStatus: e.httpStatus, retryAt: e.retryAt }));
    }
  }
  addEdge(edge, e, sourceRefs) {
    const entry = { ...edge, eventId: e.id, at: e.at, sourceRefs };
    for (const [index, key] of [[this.outgoing, edge.from], [this.incoming, edge.to]]) {
      if (!index.has(key)) index.set(key, []);
      index.get(key).push(entry);
    }
  }
  row(ref) {
    const receipt = this.receipts.get(ref);
    const data = this.resources.get(receipt?.uri || ref)?.item;
    if (data) {
      const credit = (data.artistDetails || []).map(a => this.linkedName(a)).filter(Boolean).join(", ");
      const subtitle = [credit || data.artist || this.linkedName(data.owner) || this.linkedName(data.series),
        this.linkedName(data.album) || data.albumTitle].filter(Boolean).join(" · ");
      return compact({ ref, kind: data.kind, subtype: data.subtype, uri: data.uri, title: data.title, subtitle });
    }
    if (receipt) return { ref, kind: receipt.kind, title: receipt.kind, subtitle: receipt.raw };
  }
  linkedName(ref) { return ref && (this.resources.get(ref.uri)?.item.title || ref.name); }
  findRef(ref) {
    if (ref && typeof ref === "object") {
      ref = ref.ref || ref.uri || ref.url || (ref.kind && ref.id ? "spotify:" + ref.kind + ":" + ref.id : "");
    }
    if (typeof ref !== "string") return {};
    if (this.receipts.has(ref) || this.resources.has(ref)) return { ref };
    const alias = this.aliases.get(ref);
    if (alias) return { ref: alias };
    const parsed = resourceIdentity(ref);
    if (parsed) return { ref: this.resources.has(parsed.uri) ? parsed.uri : undefined, parsed };
    if (!ref || parseSpotify(ref) || ref.startsWith("share/")) return {};
    const matches = [...this.resources.values()].filter(({ item }) => item.id === ref || fold(item.title) === fold(ref));
    if (matches.length === 1) return { ref: matches[0].item.uri };
    return { candidates: matches.map(({ item }) => this.row(item.uri)) };
  }
  get(ref) {
    if (this.conflictingRef(ref?.ref || ref)) return { status: "conflict", message: "Conflicting capture inputs." };
    const hit = this.findRef(ref);
    if (!hit.ref) return hit.candidates?.length ? { status: "ambiguous", items: hit.candidates } : { status: "not_found" };
    const receipt = this.receipts.get(hit.ref);
    const record = this.resources.get(receipt?.uri || hit.ref);
    const destination = receipt && parseSpotify(receipt.openUrl);
    const item = record ? { ...record.item } : compact({ kind: receipt.kind, url: destination?.url, uri: destination?.uri });
    item.ref = hit.ref;
    if (receipt) {
      item.shareUrl = httpParts(receipt.raw) ? receipt.raw : undefined;
      item.openUrl = receipt.openUrl;
      item.startSeconds = receipt.startSeconds;
      if (destination?.variant) item.variant = destination.variant;
    } else item.openUrl = item.url || item.uri;
    if (item.album?.url) item.albumUrl = item.album.url;
    if (record?.coverage) item.coverage = record.coverage;
    if (item.seed?.uri) {
      const seed = this.resources.get(item.seed.uri)?.item;
      item.seed = compact({ ...item.seed, title: seed?.title || item.seed.name, artist: seed?.artist, artworkUrl: seed?.artworkUrl });
    }
    if (item.embedUrl) {
      item.embed = formatEmbed({ iframe_url: item.embedUrl }, item);
      item.embedHtml = item.embed?.html;
    }
    if (playUri.test(item.uri || "")) item.playInput = { uri: item.uri, title: item.title || item.seed?.title || item.uri };
    item.status = item.kind === "local" ? "local_only" : item.title ? "enriched" :
      receipt?.status === "unresolved" ? "unresolved" : "link_only";
    if (receipt) item.source = "spotify-share-link";
    const titleOrigin = record?.provenance.title?.origin;
    if (titleOrigin) item.metadataSource = titleOrigin;
    const attempt = this.attempts.get(item.uri);
    if (attempt?.httpStatus && !item.title) item.pageStatus = attempt.httpStatus;
    return compact({ status: item.title ? "found" : "partial", item: compact(item), receipt,
      provenance: record?.provenance, coverage: record?.coverage, lastAttempt: attempt });
  }
  search(req) {
    const scope = req.scope || "all", kinds = req.kinds;
    requireCatalog(["all", "shared", "discovered"].includes(scope) &&
      (!kinds || Array.isArray(kinds) && kinds.every(k => typeof k === "string")), "Invalid scope or kinds.");
    const raw = String(req.q ?? "").trim(), q = fold(raw);
    const exact = this.findRef(raw);
    const exactRef = exact.ref;
    const exactUri = this.receipts.get(exactRef)?.uri || exactRef;
    const isIdentity = !!(parseSpotify(raw) || this.receipts.has(raw));
    const candidates = [];
    function consider(row, shared, haystack, recency) {
      if (scope === "shared" && !shared || scope === "discovered" && shared ||
          kinds?.length && !kinds.includes(row.kind) && !kinds.includes(row.subtype)) return;
      const exactMatch = row.ref === exactRef || row.uri && row.uri === exactUri;
      const title = fold(row.title);
      let rank;
      if (isIdentity && exactMatch || raw && haystack.id === raw) rank = 0;
      else if (isIdentity || idPattern.test(raw)) return;
      else if (q && q === title) rank = 1;
      else if (q && title.includes(q)) rank = 2;
      else if (!q || q.split(/\s+/).every(word => fold([row.title, row.subtitle, ...haystack.text].join(" ")).includes(word))) rank = 3;
      else return;
      candidates.push({ row, rank, recency });
    }
    for (const { item, provenance } of this.resources.values()) {
      const row = this.row(item.uri === exactUri && this.receipts.has(exactRef) ? exactRef : item.uri);
      consider(row, this.shared.has(item.uri), { id: item.id, text: [...(item.artists || []), ...(item.authors || []),
        ...(item.narrators || []), item.publisher, item.album?.name, item.owner?.name, item.series?.name] },
        provenance.title?.at || "");
    }
    for (const receipt of this.receipts.values()) if (!receipt.uri) {
      consider(this.row(receipt.ref), true, { text: [receipt.raw] }, receipt.capturedAt);
    }
    candidates.sort((a, b) => a.rank - b.rank || b.recency.localeCompare(a.recency) ||
      (a.row.title || "").localeCompare(b.row.title || "") || a.row.ref.localeCompare(b.row.ref));
    const limit = req.limit ?? 50;
    requireCatalog(Number.isSafeInteger(limit) && limit >= 0, "limit must be a nonnegative integer.");
    const items = candidates.slice(0, limit).map(c => ({ ...c.row }));
    const counts = new Map();
    for (const row of items) {
      row.label = [row.title || row.uri || row.ref, row.subtitle, row.kind].filter(Boolean).join(" · ").replace(/\s+/g, " ");
      counts.set(row.label, (counts.get(row.label) || 0) + 1);
    }
    const choices = Object.create(null);
    for (const row of items) {
      if (counts.get(row.label) > 1) row.label += " · " + row.ref;
      choices[row.label] = row.ref;
    }
    return { status: items.length ? "found" : "not_found", items, total: candidates.length, choices,
      labels: items.map(row => row.label) };
  }
  related(req) {
    const hit = this.get(req.ref);
    if (!hit.item) return hit;
    const inward = req.direction === "in";
    requireCatalog(!req.direction || ["in", "out"].includes(req.direction), "direction must be in or out.");
    requireCatalog(!req.relation || relations.includes(req.relation), "Unknown relation.");
    const list = (inward ? this.incoming : this.outgoing).get(hit.item.uri) || [];
    let edges = list.filter(e => !req.relation || e.relation === req.relation);
    if (!req.history) {
      const latest = new Map();
      for (const e of edges) latest.set(JSON.stringify([e.from, e.relation, e.to, e.position]), e);
      edges = [...latest.values()];
    }
    edges = edges.map(e => ({ ...e, historical: e.position !== undefined &&
      this.resources.get(e.from)?.coverage?.eventId !== e.eventId }));
    const refs = new Set(edges.map(e => inward ? e.from : e.to));
    return { status: "found", items: [...refs].map(ref => this.row(ref)), edges };
  }
}

function fold(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
}

function formatCatalog(view, req) {
  const hit = view.get(req.ref);
  if (!hit.item) return hit;
  const item = hit.item;
  const catalogItem = view.resources.has(item.uri);
  const formats = { uri: catalogItem ? item.uri : undefined, webUrl: catalogItem ? item.url : undefined,
    openUrl: item.openUrl, embedHtml: item.embedHtml,
    playInput: item.playInput };
  requireCatalog(Object.hasOwn(formats, req.as), "Unknown output format.");
  const value = formats[req.as];
  return value === undefined ? { status: "unavailable" } : { status: "found", value };
}

class SpotifyCatalog {
  constructor(files) {
    this.files = files;
    this.view = new CatalogView(files.read());
  }
  refresh() { this.view = new CatalogView(this.files.read()); }
  publish(events) {
    if (!events.length) return;
    requireCatalog(events.every(validEvent), "Cannot publish invalid catalog data.", "invalid_data");
    this.files.write(events);
    this.refresh();
  }
  async resolveReceipts(refs) {
    const links = [], expanded = new Map();
    let retryAt = this.view.retryAt;
    for (const ref of refs) {
      const receipt = this.view.receipts.get(ref);
      if (receipt.kind !== "short-link" || retryAt > Date.now()) continue;
      if (!expanded.has(receipt.raw)) {
        const attempt = {};
        const target = await expandShort(parseSpotify(receipt.raw), attempt);
        retryAt = Math.max(retryAt, attempt.retryAt || 0);
        expanded.set(receipt.raw, target.openUrl || target.uri || target.url);
      }
      links.push({ ref, destination: expanded.get(receipt.raw) });
    }
    if (links.length) this.publish([newEvent("resolution", compact({ links, retryAt: retryAt || undefined }))]);
  }
  async fetchResource(uri, sourceRefs, lookupSeed = false) {
    if (this.view.retryAt > Date.now()) return;
    const item = resourceIdentity(uri);
    if (!item || item.kind === "local") return;
    const details = {};
    const result = await lookupItem(item, details, lookupSeed);
    this.publish([observationFor(result, details, sourceRefs)]);
  }
  async capture(req) {
    const inputs = shareLinks(req.items);
    requireCatalog(inputs.length, "Share a Spotify URL or URI.");
    const id = req.captureId ?? UUID.string();
    requireCatalog(validCaptureId(id), "Invalid captureId.");
    const old = this.view.captures.get(id);
    requireCatalog(!this.view.conflicts.has(id), "Conflicting capture inputs.", "conflict");
    requireCatalog(!old || sameInputs(old.inputs, inputs), "Capture ID has different inputs.", "conflict");
    if (!old) this.publish([newEvent("capture", { captureId: id, inputs })]);
    requireCatalog(!this.view.conflicts.has(id), "Conflicting capture inputs.", "conflict");
    const refs = inputs.map((_, i) => receiptRef(id, i));
    if (req.network !== false) {
      await this.resolveReceipts(refs);
      const byUri = new Map();
      for (const ref of refs) {
        const uri = this.view.receipts.get(ref).uri;
        if (!uri) continue;
        if (!byUri.has(uri)) byUri.set(uri, []);
        byUri.get(uri).push(ref);
      }
      for (const [uri, sources] of byUri) {
        const completed = old && this.view.events.some(e => e.type === "observation" && e.uri === uri &&
          e.status === "enriched" && e.sourceRefs.includes(sources[0]));
        if (!completed) await this.fetchResource(uri, sources, true);
      }
    }
    const receipts = refs.map(ref => this.view.receipts.get(ref));
    return { status: "captured", captureId: id, receipts, item: this.view.get(refs[0]).item };
  }
  async ensure(req) {
    const fields = req.fields ?? ["title"];
    requireCatalog(Array.isArray(fields) && fields.every(k => typeof k === "string"), "fields must be a list of keys.");
    let result = this.view.get(req.ref);
    if (["ambiguous", "conflict"].includes(result.status)) return result;
    const missing = () => fields.filter(key => !result.item || !Object.hasOwn(result.item, key) || result.item[key] == null);
    if (req.network === true && missing().length && this.view.retryAt <= Date.now()) {
      if (result.receipt?.kind === "short-link") {
        await this.resolveReceipts([result.receipt.ref]);
        result = this.view.get(req.ref);
      }
      const uri = result.item?.uri || this.view.findRef(req.ref).parsed?.uri;
      if (uri) {
        const sources = result.receipt ? [result.receipt.ref] : [...new Set([uri, ...(result.provenance?.title?.sourceRefs || [])])];
        await this.fetchResource(uri, sources);
        result = this.view.get(req.ref);
      }
    }
    const absent = missing();
    return compact({ ...result, status: result.item ? (absent.length ? "partial" : "found") : result.status,
      missing: absent, retryAt: absent.length && this.view.retryAt > Date.now() ? this.view.retryAt : undefined });
  }
  observe(req) {
    const data = req.item || req.metadata;
    const uri = this.view.get(req.ref).item?.uri || this.view.findRef(req.ref).parsed?.uri || resourceIdentity(data?.uri)?.uri;
    requireCatalog(uri && data && typeof data === "object" && !Array.isArray(data), "Supply a known URI and item metadata.");
    requireCatalog((!data.uri || resourceIdentity(data.uri)?.uri === uri) &&
      (!data.url || resourceIdentity(data.url)?.uri === uri), "Item identity differs from its target.", "conflict");
    const source = req.sourceRef || uri;
    requireCatalog(typeof source === "string", "sourceRef must be text.");
    const e = observationFor({ ...resourceIdentity(uri), ...evidence(data, uri) }, { page: data }, [source], "script");
    this.publish([e]);
    return { ...this.view.get(uri), related: [...new Set(e.edges.map(edge => edge.to))] };
  }
  restore(req) {
    const archive = typeof req.backup === "string" ? jsonValue(req.backup) : req.backup;
    requireCatalog(archive?.v === 1 && archive.format === "spotify-catalog" && Array.isArray(archive.events),
      "Expected a version 1 Spotify Catalog export.");
    for (const event of archive.events) {
      requireCatalog(validEvent(event), "Invalid event in catalog backup.", "invalid_data");
      for (const fact of event.facts || []) {
        requireCatalog(stableJSON(evidence(fact.fields, fact.uri)) === stableJSON(fact.fields),
          "Invalid resource fields in catalog backup.", "invalid_data");
      }
    }
    // Check all event and capture conflicts before publishing the import as one file.
    const merged = new CatalogView([...this.view.events, ...archive.events]);
    requireCatalog(![...merged.conflicts].some(id => !this.view.conflicts.has(id)), "Conflicting capture inputs.", "conflict");
    const known = new Set(this.view.events.map(e => e.id));
    const added = merged.events.filter(e => !known.has(e.id));
    this.publish(added);
    return { status: "imported", added: added.length };
  }
}

async function catalogRequest(req, files) {
  try {
    if (typeof req === "string") req = jsonValue(req);
    requireCatalog(req?.v === 1, "Pass a Spotify Catalog request dictionary with v set to 1.");
    const catalog = new SpotifyCatalog(files || new CatalogFiles());
    const view = catalog.view;
    let result;
    switch (req.op) {
      case "capture": result = await catalog.capture(req); break;
      case "observe": result = catalog.observe(req); break;
      case "get": result = view.get(req.ref); break;
      case "related": result = view.related(req); break;
      case "search": result = view.search(req); break;
      case "ensure": result = await catalog.ensure(req); break;
      case "format": result = formatCatalog(view, req); break;
      case "export": result = { status: "exported", format: "spotify-catalog", events: view.events }; break;
      case "import": result = catalog.restore(req); break;
      default: throw new CatalogError("invalid_request", "Unknown Spotify Catalog operation.");
    }
    return { v: 1, ...result };
  } catch (error) {
    return { v: 1, status: error.status || "storage_error", message: String(error.message || error) };
  }
}
