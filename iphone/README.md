# Spotify shortcuts for iPhone

For the full shortcut list, user-facing actions, input and output types, and known UX gaps, see the [Spotify Shortcuts reference](actions-reference.md).

## Install the catalog

Open each signed file in Shortcuts and choose **Add Shortcut**. Keep these names so the workflows can call one another.

| Shortcut | What to use it for |
| --- | --- |
| [Spotify Catalog](Spotify%20Catalog.shortcut) | Call the local catalog from another shortcut with a dictionary or JSON request. |
| [Find Spotify Item](Find%20Spotify%20Item.shortcut) | Search cached titles, artists, albums and owners. Returns the selected item as a dictionary. |
| [Play from Catalog](Play%20from%20Catalog.shortcut) | Search or pass a ref. Play a registered favorite, open an item in Spotify, or create a named playback shortcut. |
| [Spotify Share Tools](Spotify%20Share%20Tools.shortcut) | Receive links from the Share Sheet, save them on this iPhone and display or copy the first item. |

The scripts are bundled in the shortcuts. Install Scriptable on the iPhone. **Create Play Shortcut** and **Copy Play Action** also use Actions. iOS can ask for permission the first time one shortcut calls another or passes its input to Scriptable. [Scriptable](https://apps.apple.com/us/app/scriptable/id1405459188) · [Actions](https://apps.apple.com/us/app/actions/id1586435171)

To try the whole path, share **Upbeat Apoplexy** with **Spotify Share Tools**, then search for **Hey I Don't Work Here** or **Tom Cardy** in **Find Spotify Item**. A search for the playlist in **Play from Catalog** runs the saved **Play Upbeat Apoplexy** shortcut on this installation. If you shared a playlist before the `itemV3` fix, update **Spotify Share Tools** and **Spotify Catalog** from the signed files above, then share the playlist again to fetch its current first page. [Example playlist](https://open.spotify.com/playlist/31A9RawDFbaOtuuWVLbUzz) · [Current playlist coverage](actions-reference.md#spotify-catalog)

## Save a playback shortcut

In **Play from Catalog**, choose a playable item and tap **Create Play Shortcut**. It copies the Spotify Play card, creates **Play _item title_** in **Spotify Actions**, and opens the editor. Add **Nothing**, tap its action icon, and choose **Paste Above**. Then remove **Nothing**. **Copy Play Action** is available for inserting the card into an existing shortcut.

The supplied workflow uses the synced **Spotify Actions** folder on this installation. Create that folder in Shortcuts before rebuilding for a different library. [Apple’s folder guide](https://support.apple.com/en-asia/guide/shortcuts/apd113493874/ios)

### Export a shortcut that already contains the Play action

On the Mac that has **Generate Spotify Action** and Node.js, pass a catalog `playInput` URI and title to the builder. `--sign` uses Apple’s Shortcuts signing service. Open the resulting file and choose **Add Shortcut**, then move it to **Spotify Actions**. Shortcuts can sync the installed shortcut to iPhone. [Apple’s signing guide](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac)

```sh
python3 tools/build_spotify_shortcut.py \
  --play-uri 'spotify:track:3OUaTEgKLHVIb0ZMavyPY7' \
  --title "Hey I Don't Work Here" \
  --output "Play Hey I Don't Work Here.shortcut" --sign
```

## Spotify Share Tools

Open [Spotify Share Tools.shortcut](Spotify%20Share%20Tools.shortcut) in Shortcuts and choose **Add Shortcut**. The signed file includes the scripts. It uses the current **Run Script** action from Scriptable and the **Set Uniform Type Identifier** action from Actions for copying a playback action. Tested on iOS 27.2.1 with Scriptable 1.8.4 and Actions 4.2.0. [Scriptable](https://apps.apple.com/us/app/scriptable/id1405459188) · [Actions](https://apps.apple.com/us/app/actions/id1586435171)

1. In Spotify, open a shareable item and tap **Share**. Swipe across Spotify's sharing apps to **More**, then tap **View More** if iOS collapses the list of actions.
2. Choose **Spotify Share Tools**. If Shortcuts asks, allow it to pass the shared item to Scriptable.
3. Choose **View Item** for the enriched JSON, **Copy Item JSON** for the raw JSON, or **Copy Embed HTML** for a paste-ready `iframe` when Spotify publishes an embed.
4. For playback, choose **Copy Play Action**. In a shortcut that already has an action, tap that action's icon and choose **Paste Above** or **Paste Below**. If you're starting with an empty shortcut, add a **Nothing** action to get a paste target. The generated Spotify **Play** card uses the shared item and fills in its title automatically.

The lookup takes a Spotify URL, short link, media URI, or a caption containing a link. If the app only offers **Copy link**, you can copy it and run [Spotify Shared Item](spotify-shared-item.js) in Scriptable. The lookup uses Spotify's public page and oEmbed without Spotify Web API credentials. It returns details for the item you shared, even while Spotify is paused. [Spotify's sharing guide](https://support.spotify.com/us/article/share-from-spotify/) · [Spotify's oEmbed reference](https://developer.spotify.com/documentation/embeds/reference/oembed)

| Spotify share | Output |
| --- | --- |
| Track, album, artist, playlist, podcast, episode | Catalog URI and public details. An iframe when Spotify returns an embed for the same item. |
| Audiobook and chapter | Book and chapter links are recognized. Spotify can publish books under `/show/` and chapters under `/episode/`, with `subtype` identifying the content when the page exposes it. |
| Radio, station, and mixes | Radio and mixes can share as playlists. A seeded station carries a `seed` object and includes seed details if available. |
| Profile, clip, concert, countdown, music video | Typed links with public metadata when available. |
| Jam, Blend, collaborator invites, and other app links | Original destination and invite parameters are preserved. Catalog details depend on whether the share identifies an item with a public page. |
| Local track URI | Title, artist, album, and duration from the URI. |

Image-only shares need an accompanying link. Private, expired, and app-only links may return `link_only` or `unresolved`. Spotify controls which items embed and what each listener can play. Playback cards use the same Spotify SiriKit format as **Generate Spotify Action**. Playback was verified on the connected iPhone with **Upbeat Apoplexy**. Other item types use the same action format and depend on Spotify accepting the URI. [Spotify on creating embeds](https://developer.spotify.com/documentation/embeds/tutorials/creating-an-embed)

### Use the result in another shortcut

The shortcut returns a dictionary after the menu branch completes. Use **Get Dictionary Value** to read keys such as `kind`, `subtype`, `id`, `uri`, `title`, `artist`, `artists`, `album`, `durationMs`, `owner`, `series`, or `embedHtml`. Metadata fields appear as Spotify supplies them. `url` is the query-free catalog URL when available. `shareUrl` keeps the exact link provided and `openUrl` can hold the expanded destination with a start time or invitation. Use `url` for a clean catalog link and `openUrl` when the original link's options matter.

For a lookup without the share menu, save [spotify-shared-item.js](spotify-shared-item.js) as **Spotify Shared Item** in Scriptable and run it with the share link as text input. The standalone script returns a dictionary in Shortcuts and previews the JSON inside Scriptable. [Scriptable inputs](https://docs.scriptable.app/args/) · [Scriptable output](https://docs.scriptable.app/script/)

## Call the catalog from another shortcut

Add **Dictionary** (or **Text** containing JSON), then **Run Shortcut → Spotify Catalog**. Its result has a version, a status and the fields for that operation. Use **Get Dictionary Value** to read them. For **Find Spotify Item** and **Play from Catalog**, pass a search string, an exact URI, a receipt ref, or a dictionary such as `{"q":"Tom Cardy","kinds":["track"]}`. Running either from its tile prompts for a query.

| Operation | Request fields | Result |
| --- | --- | --- |
| `capture` | `items` (a link, caption or ordered list), optional `captureId` and `network` | One receipt per occurrence and the first `item`. Inputs are saved before any network access or menu. The default fetches public details. Set `network: false` to save immediately offline. |
| `get` | `ref` | `item`, field-level `provenance`, and, when applicable, a `receipt`, collection `coverage` and `lastAttempt`. A ref can be a URI, URL, receipt, or `{"kind":"album","id":"…"}`. |
| `search` | `q`, optional `kinds`, `scope`, `limit` (default 50) | Ranked `items` with labels, subtitles and stable refs, plus the total before limiting. Scope is `shared`, `discovered` or `all`. Kinds can include semantic subtypes such as `audiobook`. |
| `related` | `ref`, optional `relation`, `direction` (`out` or `in`), `history` | Unique related `items` and individual `edges` with source refs. Relations are `contains`, `artist`, `album`, `owner`, `series`, `book` and `seed`. |
| `ensure` | `ref`, `fields`, optional `network: true` | The item and `missing`. Explicit network permission allows a lookup of the requested target when a field is missing, including a retry of an unresolved short link. A rate-limited request can return `retryAt` in milliseconds since the Unix epoch. |
| `observe` | `ref`, `item` (or `metadata`), optional `sourceRef` | Merges known fields and returns the resource and related refs. Use it to feed a script's existing result into the cache. |
| `format` | `ref`, `as` | Returns `value` for `uri`, `webUrl`, `openUrl`, `embedHtml` or `playInput`, or `unavailable`. Playback input is a dictionary containing `uri` and `title`. |
| `export` / `import` | No extra fields for export. For import, pass the export as `backup`. | A versioned JSON archive, or the number of new events merged. Re-importing the same archive adds zero events. |

These are independent requests. Pass each as the input to **Spotify Catalog**.

```json
{"v":1,"op":"search","q":"Tom Cardy","kinds":["track"],"scope":"all"}
```

```json
{"v":1,"op":"related","ref":"spotify:track:3OUaTEgKLHVIb0ZMavyPY7","direction":"in","relation":"contains"}
```

```json
{"v":1,"op":"ensure","ref":"spotify:album:0bh9TnPCRsV5oJYb5K8Ytp","fields":["releaseDate"],"network":true}
```

A receipt ref looks like `share/my-batch/0`. Use it with `format` and `as: "openUrl"` to recover that particular invite or playback moment. Using a resource URI with `as: "webUrl"` gives the clean public URL. Collection positions are zero-based. `coverage.observedCount` counts supplied positions, `identifiedCount` counts recognized items, and `reportedTotal` is Spotify's stated collection size. Earlier positions carry observation times and a `historical` flag. A song can occur at multiple positions.

**Backup and restore.** For an exact JSON file, run `{"v":1,"op":"export","reply":"json"}`, follow it with **Set Name** (for example `spotify-catalog.json`) and **Save File**. To restore, read the file as text, set that text as the `backup` value in a dictionary with numeric `v` set to `1` and `op` set to `import`, and run **Spotify Catalog**. The archive contains the original shared URLs, including any invite parameters. The active store lives in Scriptable's local Library under `SpotifyCatalog/v1`. A second device has its own store. [Scriptable FileManager](https://scriptable.app/docs/reference/filemanager/#librarydirectory)

**App callbacks.** Set `reply: "json"` when a caller expects text. Open `shortcuts://x-callback-url/run-shortcut?name=Spotify%20Catalog&input=text&text=REQUEST&x-success=CALLBACK`, replacing each uppercase placeholder with its individually URL-encoded value. Read the JSON in the callback's `result` parameter. The receiving app chooses its callback URL. [Apple's x-callback-url contract](https://support.apple.com/en-asia/guide/shortcuts/apdcd7f20a6f/ios)

The catalog covers your shares and items observed on public pages. Open a known target with **Open URLs**. Spotify's native add-to-library and add-to-playlist actions still require Spotify-typed entities. See the design for the iPhone binding tests and the evidence each transport provides. [Local catalog design](catalog-design.md)

The [capability research](capability-research.md) covers public collection limits, live playback options, and the verified native album and playlist bindings.

### Rebuild on this Mac

Run these commands from the project root. The builder reads the saved **Generate Spotify Action** donor from the Mac's local Shortcuts library. It binds **Play Upbeat Apoplexy** if present. To bind another saved Play shortcut, add `--favorite 'spotify:kind:id=Exact Saved Name'` when building. The named shortcut must also be available on the iPhone. [Builder](../tools/build_spotify_shortcut.py) · [Catalog implementation](spotify-catalog.js) · [Apple's Shortcuts command-line reference](https://support.apple.com/guide/shortcuts-mac/run-shortcuts-from-the-command-line-apd455c82f02/mac)

```sh
python3 tools/build_spotify_shortcut.py --output-dir iphone --sign
SPOTIFY_CATALOG_LIVE=1 node --test tools/test_spotify_{catalog,shared_item}.mjs
python3 tools/build_spotify_device_check.py "${TMPDIR}Verify Spotify Catalog.shortcut"
```

Add `--only-play` to rebuild just **Play from Catalog**.

Omit `SPOTIFY_CATALOG_LIVE=1` for fixture-only tests. To repeat the native check, install the generated **Verify Spotify Catalog** on the phone, share the example playlist once, then run the check. It exercises native dictionary and JSON transport, offline search, track-to-album lookup, missing-field enrichment, iframe output, backup replay, and exact selection. Its cold-search timings include reading and replaying the on-device files.

## Scriptable Spotify Web Session

Run **Spotify Web Session** on an iPhone with Scriptable installed. It manages the browser session shared by **Spotify Web Playback**, **Spotify Queue**, and **Spotify Recents**. [Spotify Web Session.shortcut](Spotify%20Web%20Session.shortcut)

- **Sign In to Spotify** opens Spotify's sign-in page in Scriptable. When the Web Player appears, close the WebView using **×** or **Done**. The shortcut checks the session in a fresh WebView and reports whether sign-in persisted. An existing sign-in returns its status immediately.
- **Authentication Status** checks a fresh Web Player response in the background. `signedIn` reflects Spotify's authentication flag. `playbackCapable` reports whether Spotify enabled playback for that browser profile. To check the active Connect session and device, use **Check Player Layout** or **Read Playback State** in **Spotify Web Playback**.
- **Sign Out of Spotify** asks for confirmation, then runs Spotify's normal browser logout. Spotify expires the Web Player session cookies, and the shortcut verifies that a fresh WebView reports a guest session. To switch accounts, sign out and then sign in to the other account. [Spotify's Web Player sign-out instructions](https://support.spotify.com/us/article/how-to-log-out/)

From another shortcut, use **Run Shortcut → Spotify Web Session** with a dictionary or JSON text. The shortcut skips its menu and returns a Shortcuts dictionary. Sign-in opens Scriptable when Spotify requires interaction.

| Operation | Example input |
| --- | --- |
| Check authentication | `{"v":1,"op":"status"}` |
| Sign in | `{"v":1,"op":"signIn"}` |
| Sign out | `{"v":1,"op":"signOut","confirm":true}` |

The response includes `scope: "scriptable_webview"`, `status`, `signedIn`, `playbackCapable`, and `observedAt`. Treat `unknown` or `unconfirmed` as an indeterminate result and check status again. An explicit Boolean `confirm: true` is required for a programmatic sign-out. WebKit holds the Spotify credentials. Shortcuts receives only the report.

The [standalone Scriptable source](spotify-web-playback.js) accepts the same session requests as a shortcut parameter. Enable **Run in App** on a standalone Scriptable action that presents sign-in.

```sh
python3 tools/build_spotify_shortcut.py \
  --web-session 'iphone/Spotify Web Session.shortcut' --sign
```

## Spotify Web Playback prototype

### Run from Safari on iPhone

Sign in at `open.spotify.com` in the Safari app. With the Spotify page open, choose **Share → Spotify Safari Player → Read Playback State**. Allow access to spotify.com if prompted. The shortcut displays JSON and returns a Shortcuts dictionary. Its menu also offers Play, Pause, Next Track, Previous Track, Toggle Shuffle, Toggle Repeat, List Connect Devices, and Check Player Layout. [Spotify Safari Player.shortcut](Spotify%20Safari%20Player.shortcut) · [Apple’s Run JavaScript on Web Page action](https://support.apple.com/en-gb/guide/shortcuts/apd218e2187d/9.0/ios/26)

The shortcut selects **Continue** if it finds the English **You are listening on** card. This keeps playback on the current device. The tested mobile layout exposes track progress but gives the shortcut no mute or volume control or absolute seek command. Device transfer is outside the Safari menu. Safari needs an active webpage from the share sheet. Start in the Safari app so the command menu can open. [Playback findings](capability-research.md#scriptable-web-playback-prototype)

### Run from Scriptable or another shortcut

With Scriptable installed, choose **Sign In to Spotify** in **Spotify Web Session** to set up the shared browser session. Start Spotify on a Connect output, then choose **Read Playback State**, **Play**, or **Pause** in **Spotify Web Playback**. These commands leave the WebView hidden. The tested setup used iPhone 15, iOS 27.2.1, Scriptable 1.8.5, and the Spotify app on the Mac as the Connect output. [Spotify Web Playback.shortcut](Spotify%20Web%20Playback.shortcut) · [How the background session starts](capability-research.md#background-connect-in-scriptable)

From another shortcut, use **Run Shortcut → Spotify Web Playback** with a dictionary or JSON text. The result is a dictionary and the input skips the command menu. For example, `{"v":1,"op":"seek","positionMs":90000}` asks a compatible Connect output to seek to 1 minute 30 seconds.

| `op` | Inputs and result |
| --- | --- |
| `diagnose` | `layout` with the boot phase, page visibility, and Spotify’s reported sign-in and playback capability when available. |
| `state` | `state` with playback (`playing`, `paused`, `idle`, or `unknown`), `track` (title, artist, album, and URIs when available), `shuffle`, `repeat` (`off`, `context`, or `one`), `durationMs`, `positionMs`, `muted`, `volumePercent`, and the active Connect device. Fields Spotify does not report are `null`. |
| `play`, `pause`, `togglePlay`, `next`, `previous` | Updated state after the Web Player acknowledges the command. `previous` may restart the current track. |
| `toggleShuffle`, `toggleRepeat` | Updated state. Repeat follows Spotify’s three-state cycle. |
| `seek`, `setVolume` | `positionMs` (whole milliseconds) or `volumePercent` (0–100). The current track or device can limit these commands. |
| `device`, `devices`, `setDevice` | Active device or reported Connect devices. To transfer, pass the exact `name` of an available output. A duplicate name or the hidden WebView itself is rejected. |
| `toggleMute` | Returns `unsupported`. The tested Connect output reported volume without a separate mute state or command. |

An acknowledged background command returns `status: "ok"` and `source: "spotify-connect"`. Explicit commands that match the current state return `changed: false`. `connect_timeout` means the Web Player did not provide Connect state before the startup deadline. Read `state` before retrying a toggle or skip that returns `unconfirmed`. This integration depends on Spotify's internal Web Player state and can require an update when Spotify changes its page. The iPhone test verified an unpresented WebView during a shortcut run. Lock-screen execution and audio output from the WebView itself remain unverified.

The [standalone Scriptable source](spotify-web-playback.js) can also run with a shortcut parameter. It opens the Web Player when launched directly without a parameter.

```sh
swift tools/test_spotify_web_playback.swift
python3 tools/build_spotify_shortcut.py \
  --web-playback 'iphone/Spotify Web Playback.shortcut' --sign
python3 tools/build_spotify_shortcut.py \
  --safari-player 'iphone/Spotify Safari Player.shortcut' --sign
```

See [the playback check and request capture](capability-research.md#scriptable-web-playback-prototype) for the tested surfaces and the redacted shuffle request shape.

## Spotify Queue and Recents

Import the signed [Spotify Queue](Spotify%20Queue.shortcut) and [Spotify Recents](Spotify%20Recents.shortcut) shortcuts. Install Scriptable and run **Spotify Web Session → Sign In to Spotify** if needed. Start or resume playback on the Spotify Connect device whose queue you want to read or edit. Recents works with or without playback.

### Queue

- **View Queue** shows the current track, numbered manual entries, and upcoming items from Spotify’s playback context.
- **Add to Queue** accepts track, album, and playlist links. You can also use the Spotify share sheet. Albums and playlists are expanded in order before Spotify receives the queue command.
- **Remove from Manual Queue** accepts one or more positions or track IDs. **Move in Manual Queue** takes the source and destination positions, such as `1 3`. Count positions from 1 in the **Manual queue** section. A track ID selects all its manual occurrences.
- **Save Queue as Private Playlist** offers **Use Date** or **Enter Name**. It saves the currently reported upcoming tracks in order, including manual entries. It leaves out the current track.
- **Open Now Playing in Spotify** opens the full native player. Tap its Queue icon to reach the queue.

### Recents

- **Recently Played Tracks** shows dated plays. Repeated plays can appear separately.
- **Recent Albums and Playlists** shows play contexts from the same feed, including Liked Songs when present.
- **Open Recents in Spotify** opens the native Recents screen directly.

Use **Run Shortcut** with a dictionary or JSON text to get data for another shortcut. For example, pass `{"op":"list"}` to **Spotify Queue**, or `{"op":"tracks","offset":0,"limit":100}` to **Spotify Recents**. Check `status` and pass the returned `nextOffset` to read a later Recents page. A queue caller can supply the last list result’s `revision` with a position-based edit. [Full commands and result fields](actions-reference.md#queue-and-recently-played)

```sh
node --test tools/test_spotify_web_activity.mjs
python3 tools/build_spotify_shortcut.py --queue 'iphone/Spotify Queue.shortcut' --sign
python3 tools/build_spotify_shortcut.py --recents 'iphone/Spotify Recents.shortcut' --sign
```

## Spotify Playlist and Library

Import the signed [Spotify Playlist](Spotify%20Playlist.shortcut) and [Spotify Library](Spotify%20Library.shortcut) shortcuts. Install Scriptable and run [Spotify Web Session](Spotify%20Web%20Session.shortcut) → **Sign In to Spotify** if needed. The two shortcuts reuse that session for live background requests. They return native dictionaries to **Run Shortcut** callers and include Spotify URIs and links that can be passed to other shortcuts.

### Spotify Playlist

- Share a Spotify playlist to the shortcut to see its first page of tracks. From the tile, **Check Whether a Track Is in a Playlist** searches every page and shows every matching position.
- **Find Playlist Folder** shows the path or explains whether the playlist is at the root of Your Library or unsaved. **List Folders**, **Create Folder**, and **Move Playlist to Folder** use the saved folder tree. You can enter a folder’s exact name, its full `Parent / Child` path, or `root` for the top level. Use the folder URI if two paths are identical.
- **Create Private Playlist** starts an empty playlist. A caller can also supply initial tracks, a folder, and details. **Edit Playlist** offers name, description, public/private access, and cover replacement. The cover action takes a photo, resizes it, and sends a JPEG to Spotify.
- **Remove Duplicate Tracks** keeps the first occurrence of each exact Spotify track. **Move a Track** takes current and destination positions starting at 1. Both show a preview before applying changes. Refresh the preview if Spotify reports a conflict.

### Spotify Library

- **Saved Playlists** offers **All Saved Playlists**, **By You**, and **By Spotify**, including saved playlists inside folders and private playlists accessible to the signed-in account.
- **Liked Tracks**, **Liked Albums**, and **Followed Artists** display the first page. Share a track to check its like status. Share an artist to find their credited tracks in Liked Songs. A full artist scan may take several seconds in a large library.
- **Play Liked Songs** targets the active Spotify Connect device. Start Spotify on the device you want to use first. **Open Liked Songs in Spotify** hands off to the native app.

### Playlist AI and cover art

Import [Spotify Playlist AI](Spotify%20Playlist%20AI.shortcut) alongside **Spotify Playlist**. Choose a new or existing playlist to draft a name, description, and cover prompt, or choose **Suggest Track Order** for an editable playlist with up to 40 items. Pick **On-Device Apple Intelligence** on compatible hardware, **Ask ChatGPT App** with the ChatGPT app installed, or copy the prompt and paste a model’s JSON response. The ChatGPT option sends the brief and any playlist title, track titles, artist names, and album titles included in the prompt to ChatGPT. Review the draft and choose whether to apply it.

On a device with Apple Intelligence and Image Playground enabled, install [Spotify Playlist Cover](Spotify%20Playlist%20Cover.shortcut). Use **Generate Cover in Image Playground** from the AI draft, or run **Spotify Playlist Cover** on its own with a text prompt and get an image back. Use **Copy Cover Prompt** if you generate the image elsewhere, then choose **Spotify Playlist → Edit Playlist → Change Cover Photo** with the saved image. The paired iPhone 15 supports the ChatGPT route. The local Apple model and Image Playground require a supported iPhone or Mac. [Apple Intelligence in Shortcuts](https://support.apple.com/guide/shortcuts/use-apple-intelligence-in-shortcuts-tpg3vrvwmclv/ios)

### Call from another shortcut

Use **Run Shortcut → Spotify Playlist** or **Spotify Library** with a dictionary or JSON text. The initial page defaults to 50 results. Pass `nextOffset` back as `offset` for the next page or use `all: true` for a full read. Check `status` before using the result. [Inputs, outputs, and more examples](actions-reference.md#playlists-and-library)

```json
{"v":1,"op":"savedPlaylists","by":"you","limit":30}
```

```json
{"v":1,"op":"tracks","playlist":"spotify:playlist:31A9RawDFbaOtuuWVLbUzz","all":true}
```

```sh
node --test tools/test_spotify_web_library.mjs
python3 tools/build_spotify_shortcut.py --playlist 'iphone/Spotify Playlist.shortcut' --sign
python3 tools/build_spotify_shortcut.py --library 'iphone/Spotify Library.shortcut' --sign
python3 tools/build_spotify_shortcut.py --playlist-ai 'iphone/Spotify Playlist AI.shortcut' --sign
python3 tools/build_spotify_shortcut.py --playlist-cover 'iphone/Spotify Playlist Cover.shortcut' --sign
```

## Deprecated Last.fm Now Playing

Use **Spotify Web Playback → Read Playback State** to read the live Connect session. The old Scriptable helper is available for existing callers. To migrate a shortcut, pass `{"v":1,"op":"state"}` to **Run Shortcut → Spotify Web Playback** and read `state.playback` and `state.track` from the result. [Field mapping and migration](actions-reference.md#deprecated-lastfm-now-playing) · [Legacy script](lastfm-now-playing.js)

## Open Now Playing

Create a shortcut with a **URL** action set to `spotify:now-playing` and an **Open URLs** action. This target is present in the bundle's URI rewrites. Confirm it opens the expected screen on your phone with Spotify already playing. The URL action delegates navigation to Spotify. [Apple's Open URLs documentation](https://support.apple.com/en-us/guide/shortcuts/apdaf74d75a5/ios)

For a no-account music match while Spotify is audible, try Apple's **Recognize Music** control in Control Center. For use inside a shortcut, look for **Shazam It** and send the result to **Quick Look**. Confirm behavior with the playback route you use, such as headphones or Spotify Connect. A match is an audio identification, and an absent match leaves Spotify's state unknown. [Apple's Shazam guide](https://support.apple.com/en-us/118570) · [Apple's Shortcuts release notes](https://support.apple.com/en-us/101583)

## Verify the action list on iPhone

In the Shortcuts editor, open **Apps → Spotify** and compare the listed actions with [the map](../README.md#app-intents). Check **Play Media** through recent or suggested actions after asking Siri to play a known item on Spotify. For iOS 26, the 13 App Intents with an explicit iOS 27 minimum are outside the device's availability range. The existing SiriKit handling is declared separately.

On iPhone you can also try a shortcut with **Receive What's On Screen** enabled and **Show Result** for the shortcut input. Invoke it using Back Tap from Spotify's Now Playing screen. Apple delivers onscreen input from participating apps. Whether Spotify supplies an item on that screen remains to be verified. [Apple's onscreen input guide](https://support.apple.com/en-us/guide/shortcuts/apd350ce757a/ios) · [Back Tap setup](https://support.apple.com/en-us/guide/shortcuts/apd897693606/ios)
