// Run Script body. The builder supplies playbackTemplate from Generate Spotify Action.

function varint(number) {
  const bytes = [];
  while (number >= 128) {
    bytes.push((number & 127) | 128);
    number = Math.floor(number / 128);
  }
  bytes.push(number);
  return bytes;
}

function byteField(number, bytes) {
  return [(number << 3) | 2, ...varint(bytes.length), ...bytes];
}

function utf8(value) {
  return Data.fromString(value).getBytes();
}

function playArchive(item) {
  const supported = /^spotify:(?:track|album|artist|playlist|show|episode|audiobook|chapter|station:(?:track|artist|album|playlist)):[a-z\d]{22}$/i;
  if (!supported.test(item.uri || "")) {
    throw new Error("There is no Play action for this share. Open the original link in Spotify.");
  }
  // Use the catalog title and preserve Unicode in the Siri action.
  const title = String(item.title || item.seed?.title || item.uri).slice(0, 240);
  const name = title.replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");
  const prefix = "spotify:play-command:";
  const cmd = JSON.parse(JSON.stringify(playbackTemplate.command));
  let leaf = cmd;
  const wrappers = [];
  while (leaf.action?.startsWith(prefix)) {
    wrappers.push(leaf);
    leaf = JSON.parse(Data.fromBase64String(leaf.action.slice(prefix.length)).toRawString());
  }

  leaf.context.uri = item.uri;
  leaf.context.url = "context://" + item.uri;
  leaf.feedback_details.uri = item.uri;
  const titleKey = Object.prototype.hasOwnProperty.call(leaf.feedback_details, "playlist_name")
    ? "playlist_name" : "track_name";
  leaf.feedback_details[titleKey] = name;
  delete leaf.feedback_details.artwork;
  delete leaf.feedback_details._;
  // Reuse the generator's playback options with its unshuffled, non-repeating defaults.
  const opts = leaf.play_options;
  opts.player_options_override.shuffling_context = false;
  opts.player_options_override.repeating_context = false;
  opts.playback_id = UUID.string().toLowerCase().replace(/-/g, "");
  opts.session_id = UUID.string().toLowerCase();
  leaf.req_id = opts.session_id;

  let encoded = Data.fromString(JSON.stringify(leaf)).toBase64String();
  for (const wrapper of wrappers.reverse()) {
    wrapper.action = prefix + encoded;
    encoded = Data.fromString(JSON.stringify(wrapper)).toBase64String();
  }
  const media = [
    ...playbackTemplate.mediaPrefix,
    ...byteField(2, utf8(prefix + encoded)),
    ...byteField(3, utf8(name)),
    ...playbackTemplate.mediaSuffix
  ];
  const pb = [
    ...playbackTemplate.protobufPrefix,
    ...byteField(2, media),
    ...playbackTemplate.protobufSuffix
  ];
  return playbackTemplate.archive
    .replace("PLAYBACK_PROTOBUF_PLACEHOLDER", Data.fromBytes(pb).toBase64String())
    .replace("PLAYBACK_ARCHIVE_ID_PLACEHOLDER", UUID.string());
}

function playShortcutName(item) {
  const title = String(item.title || item.seed?.title || "")
    .replace(/[\u0000-\u001F\u007F]/g, " ").replace(/\s+/g, " ").trim();
  const [ , kind, ...id ] = item.uri.split(":");
  const fallback = `${kind[0].toUpperCase()}${kind.slice(1)} ${id.at(-1).slice(0, 6)}`;
  return "Play " + Array.from(title && title !== item.uri ? title : fallback).slice(0, 100).join("").trimEnd();
}

function playActionPlist(item) {
  if (!item || typeof item !== "object") throw new Error("Pass a Spotify item dictionary.");
  const intentData = Data.fromString(playArchive(item)).toBase64String();
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>WFWorkflowActionIdentifier</key><string>is.workflow.actions.sirikit.donation.handle</string>
<key>WFWorkflowActionParameters</key><dict>
<key>IntentData</key><data>${intentData}</data>
<key>ForceExecutionOnPhone</key><false/>
<key>UUID</key><string>${UUID.string()}</string>
<key>ShowWhenRun</key><true/>
</dict></dict></plist>`;
}

// Standalone Scriptable entry point.
const parameter = [args.shortcutParameter].flat()[0] ?? args.texts?.[0];
const item = typeof parameter === "string" ? JSON.parse(parameter) : parameter;
Script.setShortcutOutput(Data.fromString(playActionPlist(item)).toBase64String());
Script.complete();
