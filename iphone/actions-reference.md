# Spotify Shortcuts reference

Updated December 5, 2026. This reference covers the workflows and scripts in this workspace. Setup and rebuild commands are in the iPhone guide. Spotify's own action and type declarations are in the bundle map. [iPhone guide](README.md) · [Spotify iOS interface map](../README.md#app-intents)

## Choose a shortcut

| I want to… | Where to run it | Implementation route |
| --- | --- | --- |
| Save a share, copy its link data or embed, or prepare a Play card | Spotify → Share → More → [Spotify Share Tools](Spotify%20Share%20Tools.shortcut) | Scriptable fetches public Spotify pages and oEmbed, then saves a local receipt. **Copy Play Action** creates a SiriKit action. |
| Search or pick something I have cached | [Find Spotify Item](Find%20Spotify%20Item.shortcut) tile, or **Run Shortcut** with a query or ref | Local Scriptable catalog search and a native Shortcuts picker. |
| Read, enrich, relate, format, or back up cached items in another shortcut | **Run Shortcut →** [Spotify Catalog](Spotify%20Catalog.shortcut) | Local Scriptable store, with public Spotify page requests for enrichment. |
| Open a cached item, play a registered favorite, or make a reusable Play shortcut | [Play from Catalog](Play%20from%20Catalog.shortcut) tile, or **Run Shortcut** with a query or ref | Spotify universal links or `spotify:` URIs for navigation. Saved SiriKit Play actions for playback. |
| Sign in, check sign-in, or sign out | [Spotify Web Session](Spotify%20Web%20Session.shortcut) tile or **Run Shortcut** | Spotify account pages in Scriptable WebKit and a hidden session check. |
| Inspect now playing or control a Connect device in the background | [Spotify Web Playback](Spotify%20Web%20Playback.shortcut) tile or **Run Shortcut** | Hidden Scriptable WebView running Spotify's Web Player and using its Connect state and controls. |
| Read, change, or save the active device’s upcoming queue | [Spotify Queue](Spotify%20Queue.shortcut) tile, Spotify share sheet, or **Run Shortcut** | Hidden Scriptable WebView using the desktop Web Player’s queue and playlist services. The native player opens through a Spotify URI. |
| Read played tracks and play contexts or open Recents | [Spotify Recents](Spotify%20Recents.shortcut) tile or **Run Shortcut** | Hidden Scriptable WebView using the feed behind the Web Player’s Recents page, or a Spotify URI for native Recents. |
| Check playlist membership or edit playlists and folders | [Spotify Playlist](Spotify%20Playlist.shortcut) tile, playlist Share Sheet, or **Run Shortcut** | Hidden Scriptable WebView using Spotify’s desktop playlist, permissions, and root-list services. |
| Read saved playlists, Liked Songs, albums and artists, or play Liked Songs | [Spotify Library](Spotify%20Library.shortcut) tile, track/artist Share Sheet, or **Run Shortcut** | Hidden Scriptable WebView using the account library and Connect services. A Spotify URI opens native Liked Songs. |
| Draft playlist details, cover art, or a track order | [Spotify Playlist AI](Spotify%20Playlist%20AI.shortcut) and [Spotify Playlist Cover](Spotify%20Playlist%20Cover.shortcut) | Shortcuts model or ChatGPT app for text, native Image Playground for art, and the background Web Player for approved playlist edits. |
| Inspect or control playback from the browser I have open | Safari on iPhone → open a signed-in `open.spotify.com` page → Share → [Spotify Safari Player](Spotify%20Safari%20Player.shortcut) | **Run JavaScript on Web Page** reads and operates the rendered Safari player. |

The signed shortcuts embed their scripts. Install Scriptable for the catalog and Scriptable Web Player shortcuts. **Copy Play Action** and **Create Play Shortcut** also need the Actions app for the clipboard type. Keep the shipped names for **Run Shortcut** calls. Use **Spotify Share Tools** for new installs. The folder also contains the earlier **Spotify Share Tools 2** export. [Installation details](README.md#install-the-catalog)

## Shares and the local catalog

### Spotify Share Tools

**Input** is Share Sheet URL or text, including a caption containing one or more Spotify links. The shortcut writes a receipt for every recognized occurrence before enrichment or the menu. The menu acts on the first item and returns its dictionary after the selected branch completes. Use the catalog's `capture` operation for the full receipt list.

| Menu action | What the user gets |
| --- | --- |
| **View Item** | JSON preview of the item and its available metadata. |
| **Copy Item JSON** | JSON text on the clipboard. |
| **Copy Embed HTML** | A paste-ready `iframe` string on the clipboard when oEmbed supplies a matching entity. An unavailable embed produces a shortcut error. |
| **Copy Play Action** | A typed Shortcuts action on the clipboard for a supported catalog URI. Paste it above or below an existing action in the Shortcuts editor. |

Items can include `kind`, `id`, `uri`, `title`, `artist`, `artists`, `album`, `durationMs`, `owner`, `series`, `embedHtml`, and `playInput`. Fields depend on the page and the item type. `url` is the clean catalog URL, `shareUrl` preserves the supplied web link, and `openUrl` is the destination for that share, including a playback offset or invite parameters where present.

The parser recognizes tracks, albums, artists, playlists, podcasts, episodes, audiobooks and chapters, stations, profiles, clips, concerts, countdowns, videos, and local-track URIs. Share-only routes such as Jam, Blend, and collaborator invites can be captured with limited or no catalog metadata. An image-only share needs an accompanying link. A local-track URI carries its own metadata. [Share type details](README.md#spotify-share-tools)

**Spotify Shared Item** is also available as a standalone Scriptable script. Give it a URL, URI, or text, or run it after copying a link. It resolves the first recognized link, previews JSON in Scriptable, and returns an item dictionary when called from Shortcuts. Standalone runs do a lookup without writing a catalog receipt. [Standalone source](spotify-shared-item.js)

### Spotify Catalog

Use **Run Shortcut → Spotify Catalog** with a Shortcuts dictionary or JSON text. Include numeric `v: 1` and string `op`. The response contains `v` and `status`. The default output is a native dictionary. Use `reply: "json"` for JSON text, including for Apple's `shortcuts://x-callback-url/run-shortcut` callback. [Backup and callback setup](README.md#call-the-catalog-from-another-shortcut)

| `op` | Input fields | Result fields and behavior |
| --- | --- | --- |
| `capture` | `items` link, URI, caption, or list. Optional string `captureId`, Boolean `network` | `captureId`, `receipts[]`, and first `item`. Public enrichment runs by default. `network: false` saves the inputs offline. |
| `get` | `ref` | Cached `item` and available `provenance`, `receipt`, `coverage`, and `lastAttempt`. |
| `search` | Text `q`. Optional string list `kinds`, `scope` (`all`, `shared`, `discovered`), integer `limit` (default 50) | Ranked `items[]`, `labels[]`, `choices` by label, and `total` before limiting. Local titles, artists, albums, and other cached credits can match. |
| `related` | `ref`. Optional `relation`, `direction` (`out` or `in`), Boolean `history` | Unique related `items[]` and individual `edges[]`. Relations are `contains`, `artist`, `album`, `owner`, `series`, `book`, and `seed`. Collection edges retain positions and observations. |
| `ensure` | `ref`. Optional string list `fields` (default `["title"]`) and Boolean `network` | Item lookup plus `missing[]`. With `network: true`, a missing field can trigger a public lookup of that target. Can return `retryAt` as Unix milliseconds if rate limited. |
| `observe` | `ref` and dictionary `item` (or `metadata`). Optional string `sourceRef` | Merges supplied facts for the item's URI. Returns the record and `related[]` refs. A recognized `item.uri` can supply the identity. |
| `format` | `ref` and `as` (`uri`, `webUrl`, `openUrl`, `embedHtml`, `playInput`) | `value` is text for URL, URI, or embed exports. `playInput` is a `{uri, title}` dictionary. An existing item can return `unavailable` for a missing format. |
| `export` | `v` and `op` | Versioned archive with `format: "spotify-catalog"` and `events[]`. Use `reply: "json"` to save the exact JSON text. |
| `import` | `backup` archive as a dictionary or JSON text | `status: "imported"` and integer `added`. Re-import adds zero events for a previously imported archive. |

`ref` can be a canonical `spotify:` URI, known URL, typed `{kind, id}` dictionary, or an occurrence ref such as `share/my-batch/0`. A receipt ref restores a particular share's destination. The store is a JSON event journal in Scriptable's local `SpotifyCatalog/v1` Library directory. Each device has its own journal. A backup contains the original shared URLs. [Catalog storage design](catalog-design.md#capture-and-storage) · [Catalog implementation](spotify-catalog.js)

To see known playlist or album entries, call `related` with `relation: "contains"` and read `get.coverage` for the same collection ref. Use the ordered `edges` for positions and duplicates, and `items` for unique records. Positions are zero-based. `coverage.observedCount` counts supplied rows, `identifiedCount` counts parsed rows, and `reportedTotal` is Spotify's count. `nextOffset`, when present, is page evidence. The shortcut currently has no pagination operation.

Playlist captures read both `itemV2` and `itemV3` rows. The December 5 live test cached all 30 entries supplied for **Upbeat Apoplexy**, which reported 388 items. An offline search for **Tom Cardy** found **Hey I Don't Work Here** and its link to **Big Dumb Idiot**. Share a previously affected playlist again after updating to populate its current first page. Album collection parsing uses `tracksV2`. [Example playlist](https://open.spotify.com/playlist/31A9RawDFbaOtuuWVLbUzz) · [Collection parser](spotify-shared-item.js#L390) · [Pagination research](capability-research.md#playlist-items-and-pagination)

### Find Spotify Item

Run the tile for a search prompt, or pass a search string, exact URI, known URL, receipt ref, or dictionary such as `{"q":"Tom Cardy","kinds":["track"]}`. The dictionary can also take `scope`, `limit`, or an exact `ref`. Multiple matches open a picker. A single match returns immediately. The output is the selected item dictionary. An empty search result shows a message and yields no item. Use the catalog's `search` operation when the caller needs a list without any picker or alert. [Find Spotify Item shortcut](Find%20Spotify%20Item.shortcut)

## Open or play a catalog item

**Play from Catalog** takes the same input as **Find Spotify Item** and returns the selected item dictionary after a successful branch. The action's result describes the item. For live confirmation of playback, read `state` from **Spotify Web Playback**. [Play from Catalog shortcut](Play%20from%20Catalog.shortcut)

| Selection or menu action | What happens | Implementation route |
| --- | --- | --- |
| Registered favorite | Runs the saved shortcut bound to the exact URI, such as **Play Upbeat Apoplexy** on this installation. | **Run Shortcut** bound at build time. The tested favorite plays through Spotify's donated SiriKit action. |
| **Open in Spotify** or a link-only result | Opens the selected `openUrl`. A link-only result goes straight to navigation. | **Open URLs** with a Spotify universal link or `spotify:` URI. The system chooses the app or browser for a web link. |
| **Copy Play Action** | Copies the fixed-target Play card. Add **Nothing** if the editor is empty, tap the action icon, and paste above or below. | A serialized `INPlayMediaIntent` donor action. **Actions** marks the clipboard file as `com.apple.shortcuts.action`. |
| **Create Play Shortcut** | Copies the card, creates **Play _item title_** in the configured **Spotify Actions** folder, and opens the editor. Add **Nothing**, choose **Paste Above**, then remove **Nothing**. | Shortcuts' own folder navigation and workflow creation actions, followed by manual insertion of the SiriKit card. The folder binding is specific to the library used at build time. |
| Generate a filled shortcut on Mac | Run `tools/build_spotify_shortcut.py` with `--play-uri`, `--title`, `--output`, and `--sign`. Open the resulting `.shortcut` to add it. | Node and the local **Generate Spotify Action** donor build a one-action shortcut with the SiriKit card already in it. |

The serializer takes a `{uri, title}` item and makes a fixed action. Its validator accepts canonical track, album, artist, playlist, show, episode, audiobook and chapter URIs, and stations seeded by a track, artist, album, or playlist. The device check proved playlist playback. Other accepted URI types depend on Spotify's runtime support. [Play card source](spotify-play-action.js) · [Mac command example](README.md#export-a-shortcut-that-already-contains-the-play-action)

For direct navigation in another shortcut, pass a formatted `openUrl` or `webUrl` to **Open URLs**. The device also opened a live search using `spotify:search:<URL-encoded query>`. That path opens Spotify's foreground search and yields no structured results. `spotify:now-playing` is a navigation route from the bundle map. Its execution on iPhone is unverified. [URL scheme map](../README.md#url-schemes-and-parameters) · [Search probe](capability-research.md#background-search-and-library-queries)

## Spotify Web Session

Run the tile for the menu, or pass a dictionary or JSON request to **Run Shortcut → Spotify Web Session**. The automation path skips the menu and returns a dictionary. [Session setup](README.md#scriptable-spotify-web-session)

| Menu action | Example request | What the user gets |
| --- | --- | --- |
| **Authentication Status** | `{"v":1,"op":"status"}` | A fresh background check of sign-in and whether Spotify enabled Web Player playback for this browser profile. |
| **Sign In to Spotify** | `{"v":1,"op":"signIn"}` | Reuses an existing sign-in. Otherwise it presents Spotify's sign-in page in Scriptable. Close the web view when the player appears to verify the saved session. |
| **Sign Out of Spotify** | `{"v":1,"op":"signOut","confirm":true}` | The menu prompts for confirmation. A caller must supply Boolean `confirm: true`. Spotify's browser logout expires session cookies, then a fresh WebView checks for a guest session. |

The dictionary includes `v`, `op`, `status`, `scope: "scriptable_webview"`, `signedIn` and `playbackCapable` (both Boolean or null), `visibility`, `observedAt` (ISO timestamp), `message`, and sometimes `reason`. `signed_in` and `signed_out` are verified Web Player responses. `unknown` and `unconfirmed` call for another status check. A missing sign-out confirmation returns `confirmation_required`. An unpresented standalone script can return `foreground_required` for sign-in. Scriptable WebKit keeps the credentials and shares the session with **Spotify Web Playback**. The response exposes status fields. [Scriptable WebView reference](https://scriptable.app/docs/reference/webview/) · [Spotify logout guide](https://support.spotify.com/us/article/how-to-log-out/)

## Live playback and Connect control

### Spotify Web Playback

Sign in through **Spotify Web Session**. For playback controls, load an item on a compatible Spotify Connect output. Run the tile for the menu, or call **Run Shortcut → Spotify Web Playback** with a dictionary or JSON text, such as `{"v":1,"op":"state"}`. It returns a native dictionary. **Open Web Player** presents a foreground WebView and returns `status: "closed"` after dismissal. To call that foreground branch, pass plain text `open`. Other operations use a hidden WebView. [Playback setup](README.md#run-from-scriptable-or-another-shortcut)

| Function | Exposure | Request fields beyond `v` and `op` | Main result on success |
| --- | --- | --- | --- |
| Read playback, track, artist, album, time, duration, shuffle, repeat, volume, mute, and active device | **Read Playback State** or `state` | None | `state` dictionary with fields below. |
| Play or pause explicitly | **Play**, **Pause**, or `play`, `pause` | None | Updated `state`, Boolean `changed`. `play` resumes the current item. |
| Toggle play/pause | Caller `togglePlay` | None | Updated `state`, Boolean `changed`. |
| Skip forward or back | **Next Track**, **Previous Track**, or `next`, `previous` | None | Updated `state`, Boolean `changed`. Spotify may restart the current track on **Previous Track**. |
| Toggle shuffle or cycle repeat | **Toggle Shuffle**, **Toggle Repeat**, or `toggleShuffle`, `toggleRepeat` | None | Updated `state`, Boolean `changed`. Repeat cycles through `off`, `context`, and `one` as Spotify allows. |
| Seek to an absolute position | Caller `seek` | Nonnegative whole `positionMs`, within the track duration | Updated `state`, Boolean `changed`. |
| Set volume | Caller `setVolume` | Numeric `volumePercent` from 0 through 100 | Updated `state`, Boolean `changed`. Connect reports the observed percentage rounded to a whole number. |
| Get the active device | Caller `device` | None | `device` dictionary or null. |
| List Connect devices | **List Connect Devices** or `devices` | None | `device` and `devices[]`. Each row includes `name`, `type`, `active`, and `available`. |
| Transfer playback | Caller `setDevice` | Exact `name` of a single available output from `devices` | Updated `device`, `devices[]`, and Boolean `changed`. Duplicate names and the hidden WebView are rejected. |
| Toggle mute | Caller `toggleMute` | None | `unsupported`. The background route exposes volume and will return a mute state if Spotify reports it. |
| Diagnose startup | **Check Player Layout** or `diagnose` | None | `layout` with boot phase, visibility, sign-in and capability flags, and Connect diagnostics when available. |

`state.playback` is `playing`, `paused`, `idle`, or `unknown`. `state.track` is a dictionary or null. Its available fields include `kind`, `uri`, `url`, `title`, `artist` (display string), `artists[]`, and `album` (dictionary with `title` and identity when known). `state.shuffle` and `state.muted` are Boolean or null. `state.repeat` is a string or null. `state.positionMs`, `state.durationMs`, and `state.volumePercent` are numbers or null. An item can remain loaded while paused. The device can omit fields or restrict commands.

Background results carry `status`, `op`, `source: "spotify-connect"`, `observedAt`, and `layout` when the Connect path runs. `ok` confirms an observation or acknowledgment. `changed: false` means the requested state was already satisfied. Handle `sign_in_required` with **Spotify Web Session** and use `diagnose` for `connect_timeout` or startup failures. For `unconfirmed` after a toggle or skip, read state before retrying. An unavailable control or output can return `unsupported` or `device_unavailable`. [Scriptable playback source](spotify-web-playback.js)

The WebView loads Spotify's own playback-capable mobile page. The script waits for the page's Connect store and dispatches the same playback actions it uses. A normal Spotify web login is sufficient for the tested route. [Background Connect verification](capability-research.md#background-connect-in-scriptable)

The standalone Scriptable script also accepts playback or session requests as a shortcut parameter and returns a dictionary. Running it directly in Scriptable without input opens the Web Player. Foreground sign-in needs **Run in App** for a standalone Scriptable action. [Scriptable source](spotify-web-playback.js)

### Spotify Safari Player

**Input** is the active Spotify webpage provided by Safari's Share Sheet on iPhone. It shows a menu for **Read Playback State**, **Play**, **Pause**, **Next Track**, **Previous Track**, **Toggle Shuffle**, **Toggle Repeat**, **List Connect Devices**, and **Check Player Layout**. It displays JSON and returns a dictionary with `status`, `op`, and `layout`, plus `state`, `devices`, or command details where applicable. The state follows the same general vocabulary as the Connect result. Fields depend on what the rendered page exposes. This route can fetch an item's public page for album details.

Safari requires its own sign-in. The shortcut can choose **Continue** on the English **You are listening on** prompt to keep the current Connect output. Its menu has no seek, volume, mute, or transfer commands. The in-Shortcuts **Show Web View** share-menu experiment stalled, so use the standalone Safari app for this route. [Safari setup](README.md#run-from-safari-on-iphone) · [Device observations](capability-research.md#scriptable-web-playback-prototype)

## Queue and recently played

The shortcuts use the desktop profile of Spotify’s Web Player in a hidden Scriptable WebView. They share the sign-in managed by **Spotify Web Session**. This profile provides the queue, paginated collection, and Recents services that the prototypes use. Their native open actions also work without a Web Player sign-in. [Setup](README.md#spotify-queue-and-recents) · [Implementation and verification](capability-research.md#queue-and-recents-in-scriptable)

### Spotify Queue

Run from its tile for a menu. Share a Spotify track, album, or playlist link to append it. With **Run Shortcut**, pass a dictionary or JSON text with `op` and the fields below. Each result includes `v`, `op`, `status`, `source`, and `observedAt`. Errors and unconfirmed commands include a `message`.

| `op` | Input | Result |
| --- | --- | --- |
| `open` | None | `open_requested` with `openUrl` set to the native Now Playing screen. The Queue icon is one tap away. |
| `list` | None | `current`, `device`, `revision`, `queuedCount`, `nextUpCount`, and ordered `items`. Each item has a one-based `position` in the whole list and a `section` of `queued` or `nextUp`. Items in `queued` also have a one-based `index` in that section. |
| `add` | `items` as a link, URI, bare track ID, or list of those. Item dictionaries can supply `uri`, `url`, or `ref`. Set `dryRun: true` for a preview. | On success, the updated queue and `requestedCount` / `skippedCount`. A preview returns resolved track references and counts without a queue command. The shortcut reads playable album and playlist tracks page by page and keeps their order. |
| `remove` | One-based `index` or `indices`, `trackId`, or `items` containing track references. Position and track selectors may be combined. | Updated snapshot when confirmed. Each index selects one occurrence. A track ID or URI selects all matching manual entries. |
| `move` | One-based `from` and `to` within the manual queue. | Updated snapshot when confirmed. |
| `savePlaylist` | Optional `name` and `scope`. `upcoming` includes both sections and is the default. `queued` selects only the manual entries. | `playlist` with a URI and URL, plus counts. The default title is `Spotify Queue YYYY-MM-DD`. The shortcut checks privacy before adding tracks and reads back the saved order. If Spotify reports partial success, the result includes the playlist link when available. |

Editing applies to the manual queue. `nextUp` is Spotify’s current context window and can change as playback advances. The list may include episodes or local items. Playlist saving includes Spotify catalog tracks and reports the rest as skipped. Item fields include `kind`, `id`, `uri`, `url`, `title`, `artist`, `artists`, `album`, and `durationMs` when Spotify supplies them.

Pass `revision` from a prior read to abort an edit if the manual queue has changed. Refresh after `queue_changed`. If an edit returns `unconfirmed`, read the queue or check Your Library before retrying. Duplicates that Spotify cannot distinguish can return `ambiguous_item` for positional edits. [Spotify’s queue controls](https://support.spotify.com/us/article/play-queue/)

### Spotify Recents

Run from its tile for a preview or to open native Recents through `spotify:internal:recents`. From **Run Shortcut**, pass `op: "tracks"`, `"collections"`, `"list"` for both, or `"open"`. Web reads accept `offset` (default `0`) and `limit` (1–100, default `100`). `collections` covers played albums, playlists, and Liked Songs. The feed also contains saves, which are filtered out of these results.

The result dictionary includes `items`, `offset`, `nextOffset`, `totalRows`, `scannedRows`, and `datePrecision: "day"`. The counts and offsets refer to the underlying feed before filtering. Follow `nextOffset` until it is `null`, including after a page with zero matching plays. Items keep Spotify’s order and have a `playedOn` calendar date when available. Tracks can have a `context` link if its header is in the same page. Repeated plays remain separate rows. [Web Player Recents](https://open.spotify.com/recents) · [Spotify’s Recents description](https://support.spotify.com/us/article/recent-activity/)

## Playlists and library

**Spotify Playlist** and **Spotify Library** take a native dictionary or JSON text. The request has `op` and optional `v: 1`. Results have `v`, `op`, `status`, `source`, and `observedAt`. A Spotify link, URI, ID, or object with `uri`, `url`, `ref`, or `id` can identify a requested playlist, track, or artist. The shortcut uses WebKit’s sign-in from **Spotify Web Session** and fetches account data on demand. [Setup and tile menus](README.md#spotify-playlist-and-library) · [Service findings](capability-research.md#playlists-and-library-in-scriptable)

### Spotify Playlist

| `op` | Input | Result |
| --- | --- | --- |
| `tracks` | `playlist`, optional `offset`, `limit`, `all` | Ordered `items[]`, paging fields, and a snapshot `revision` when the result covers the whole playlist. The Share Sheet uses this operation. |
| `details` | `playlist` | `playlist` with title, description, owner, count, cover URL, visibility and available edit permissions. |
| `contains` | `playlist`, `track` or `tracks[]` (1–100) | One `{uri, contains, positions[]}` per input after scanning every page. One input also returns top-level `contains` and `positions`. |
| `folder` | `playlist` | `location` (`root`, `folder`, `unlisted`, or `multiple`), `folder` when unique, and `locations[]`. |
| `folders` | None | `items[]`, `count`. Each folder includes `uri`, `id`, `title`, `path[]`, `parentUri`, and `directPlaylistCount`. |
| `createFolder` | `name`, optional parent `folder`, optional `dryRun` | Created `folder` and `changed`, or a preview of the name and parent. |
| `moveToFolder` | `playlist`, `folder`, optional `expectedFolder` from a preview, optional `dryRun` | Playlist and `fromFolder`/`folder`. A preview includes `apply` when a move is needed. The playlist must have a unique saved location. |
| `create` | `name`, optional `description`, `visibility`, `folder`, `tracks[]` (up to 250), `coverJpegBase64`, `dryRun` | New `playlist`, `folder`, `requestedCount`, and `savedCount`. Initial tracks keep input order and duplicates. Default visibility is `private`. |
| `edit` | `playlist` and one or more of `name`, `description`, `visibility`, `coverJpegBase64`. Optional `dryRun` | Updated `playlist` and `changed`. Use an empty description to clear it. `visibility` is `private` or `public`. |
| `dedupe` | `playlist`, optional `revision` and `dryRun` | `removedCount`, `remainingCount`, and `revision`. A preview returns the duplicate occurrences in `items` and the `apply` request. |
| `reorder` | `playlist`, one-based `from` and `to`, or `order[]` as a full permutation of original one-based positions. Optional `revision` and `dryRun` | `moveCount`, `count`, and `revision`. A preview returns the first 50 proposed rows and the `apply` request. |

Folder selectors accept a Spotify folder URI, folder ID, exact name, `Parent / Child` path string, or a list of path components. Use `root` for the top level. Playlist rows have one-based `position` and Spotify’s occurrence `uid` as available. Dedupe compares full Spotify track URIs and retains the first occurrence. The reorder permutation can include repeats of the same track through their distinct positions. An ambiguous ID, stale revision, insufficient permission, or change exceeding 40 Spotify move requests prevents the operation. Apply requests generated by previews include the checked revision or source folder. If a mutation reports `partial` or `unconfirmed`, refresh the playlist or library before retrying. [Spotify playlist folders](https://support.spotify.com/us/article/playlist-folders/)

Playlist names use 1–100 characters, descriptions up to 300. A supplied cover must be a complete Base64 JPEG up to 256 KiB. The tile prepares a 512-pixel-wide JPEG from the selected photo. Public/private changes set Spotify’s base access permission. Profile publishing is a separate setting. [Spotify cover upload](https://support.spotify.com/us/article/add-playlist-cover/) · [Spotify playlist privacy](https://support.spotify.com/uk/article/playlist-privacy-and-access/)

### Spotify Library

| `op` | Input | Result |
| --- | --- | --- |
| `savedPlaylists` | Optional `by` (`all`, `you`, `spotify`, `other`), `offset`, `limit`, `all` | `items[]` with owner, visibility, and folder when available. `unavailableCount` counts root-list entries Spotify could not identify. `by` matches the owner. |
| `likedTracks` | Optional `offset`, `limit`, `all` | Spotify track `items[]` with artist credits, album, and other available fields. |
| `isLiked` | `track` or `tracks[]` (1–100) | `{uri, liked}` per track. One input also returns top-level `liked`. Sharing a track runs this check. |
| `likedAlbums` | Optional `offset`, `limit`, `all` | Saved album `items[]`. |
| `followedArtists` | Optional `offset`, `limit`, `all` | Followed artist `items[]`. |
| `likedByArtist` | `artist`, optional `offset`, `limit`, `all` | `artist`, matching track `items[]`, `matchedCount`. Matches any exact artist credit. The tile and artist Share Sheet use `all: true`. |
| `playLiked` | Optional Boolean `shuffle` or `dryRun` | `collection` and `device`. If confirmed, returns `playing: true` and the playing `item` as available. |
| `openLiked` | None | `open_requested` and `openUrl` (`spotify:collection:tracks`). Opens the iOS app. |

Paged results include zero-based `offset`, `total`, `scannedRows`, and `nextOffset`. `limit` is 1–100 and defaults to 50. `all: true` scans past the first page from the supplied offset. For `likedByArtist`, follow `nextOffset` even when the current page has no matches. Offsets refer to unfiltered Liked Songs rows for that operation. Item dictionaries include the identifiers and metadata Spotify supplies, such as `kind`, `id`, `uri`, `url`, `title`, `artists`, `album`, and `addedAt`.

### Spotify Playlist AI and Spotify Playlist Cover

**Spotify Playlist AI** takes tile input or a dictionary with `purpose` (`details` or `order`), `brief`, and an optional `playlist` for `details`. `order` requires an editable playlist with 1–40 items. It previews a validated draft, then returns the draft if kept or the Spotify mutation result if applied. Model text output is validated as JSON. The model’s positions must form a permutation of that exact playlist snapshot. [Apple’s Use Model action](https://support.apple.com/guide/shortcuts/use-apple-intelligence-in-shortcuts-tpg3vrvwmclv/ios)

Call **Spotify Playlist** directly with `{ "op": "aiPrompt", "purpose": "details", "brief": "Early-morning jazz" }` to get `{modelPrompt, base}`. Use `purpose: "order"` and a playlist to get a prompt with original positions and a revision. Call `aiPlan` with `base` and `modelOutput` (dictionary or JSON text) to get an unapplied `apply` request. A details draft also returns `name`, `description`, and `coverPrompt`. For reordered previews, `items[]` includes `originalPosition`. An `aiPrompt` for details without a playlist and any `aiPlan` run locally in Scriptable without Spotify network access.

**Spotify Playlist Cover** accepts a text prompt and returns a native image from Image Playground. **Spotify Playlist AI** can preview the generated cover and submit it with the name and description after confirmation. You can also copy the prompt, generate and save the image separately, and choose it from the Playlist shortcut’s cover menu.

## Native Spotify actions and research boundaries

| Capability | User exposure and I/O today | Evidence and route |
| --- | --- | --- |
| **Open Album** and **Open Playlist** with fixed targets | Two device probes used a literal saved `target` with full Spotify URI and a title. They opened the specified item. No catalog generator for these App Intents is shipped. | Spotify App Intents. The equivalent runtime dictionary produced the empty target picker. |
| **Play Something**, **Add to Your Library**, **Add or Remove from Your Library**, **Add to Playlist**, and other native Open actions | Spotify's own action picker exposes these where registered. Their inputs are Spotify entity types or an entity union. The catalog supplies ordinary dictionaries and URIs. | Spotify App Intents. There is no shipped conversion to a runtime `SpotifyAudioEntityCases` member or other native Spotify entity. |
| **Create a Playlist** and **Play Radio** | **Create a Playlist** takes optional text `prompt`. **Play Radio** takes no input. The bundle declares no return type for either. | Spotify App Intents available through Spotify's action picker. |
| Live catalog search | Use foreground `spotify:search:` for live search, or local `search` for structured cached items. **Spotify Library** reads the signed-in account’s saved items. | The SiriKit `INSearchForMediaIntent` probe opened Search with results and returned zero items to Shortcuts. |
| All playlist tracks or artist discography | **Spotify Playlist → `tracks`** can read all signed-in playlist pages. **Spotify Library → `likedByArtist`** reads liked songs credited to an artist. Full artist discography remains a research item. | Desktop Web Player for live pages. Public pages supply the catalog’s collection captures. |

[Native entity binding tests](capability-research.md#native-spotify-entities) · [SiriKit search probe](capability-research.md#sirikit-search-probe) · [Full intent input inventory](../README.md#app-intents)

## UX polish and verification

| Surface | Where a follow-up would help |
| --- | --- |
| Share Tools | Show a short item preview and a saved-link count. Hide or explain **Copy Embed HTML** and **Copy Play Action** for unsupported items before the user selects them. |
| Find and Catalog | Offer a **Search on Spotify** handoff after a cache miss. Surface collection coverage in a human-readable view. |
| Play from Catalog | The clipboard insertion is the biggest manual step. The existing Mac export already contains the Play card. An equivalent on-device import flow would need its own verification. |
| Web Session | Offer a direct route back to the playback shortcut after sign-in. First-run permission and closing the web view currently happen in separate screens. |
| Web Playback | Add a compact status view with the active device. Add interactive seek, volume and device selection if caller-only operations should also be available from the tile. |
| Queue and Recents | Queue edits use typed positions. The Recents tile displays the first feed page, with further pages available to callers. |
| Playlist and Library | Folder moves use typed names or paths. A folder picker would help when names repeat. Library menus preview the first page, with pagination available to callers. |
| Playlist AI and Cover | The text model and Image Playground depend on device capabilities. The AI tile also supports ChatGPT and pasted JSON, and its cover prompt can be handed to an image generator on another device. |
| Safari Player | Keep the Safari Share Sheet requirement visible during setup. Missing controls depend on the rendered page and device. |

Live iPhone checks on iOS 27.2.1 verified hidden state reads and Play/Pause on a Mac Connect output, dictionary calls for devices and session status, and the sign-out confirmation. A separate on-device probe verified shuffle, repeat, seek, and volume on that Mac. First-time sign-in was exercised with WebKit fixtures, and Spotify's logout cleared synthetic cookies in an isolated WebKit session. Skips and transfer have WebKit fixture coverage. Live transfer, local audio output from the hidden WebView, and lock-screen execution remain unverified. [Playback test findings](capability-research.md#background-connect-in-scriptable) · [WebKit test source](../tools/test_spotify_web_playback.swift)

On December 5 all 16 catalog and share tests passed with the live playlist test enabled. A signed verification shortcut ran the same parser in Scriptable 1.8.5 on iOS 27.2.1 against a temporary catalog. It cached all 30 rows supplied for Upbeat Apoplexy and found the track and album from the saved records. [Live catalog test](../tools/test_spotify_catalog.mjs#L332)

## Deprecated Last.fm Now Playing

Use **Spotify Web Playback → Read Playback State** for new and migrated shortcuts. Replace **Run Script → Last.fm Now Playing** with **Run Shortcut → Spotify Web Playback** and pass `{"v":1,"op":"state"}`. Check top-level `status` for `ok`, then read `state.playback` and the item fields below. The Scriptable session is set up through **Spotify Web Session**.

| Legacy Last.fm field | Spotify Web Playback field |
| --- | --- |
| `status: "now_playing"` | `state.playback: "playing"` |
| `status: "no_now_playing_marker"` | No direct equivalent. Handle the explicit `paused`, `idle`, and `unknown` values as needed. |
| `title`, `artist`, `album` | `state.track.title`, `state.track.artist`, `state.track.album.title` |
| `lastFmUrl` | Use `state.track.url` when you want the Spotify link. |

The legacy script remains available for existing callers. It uses saved Last.fm configuration and the `user.getrecenttracks` endpoint. It takes no Shortcuts input and returns a dictionary containing `source`, `observedAt`, `status`, and item fields when Last.fm supplies the marker. [Legacy script](lastfm-now-playing.js)
