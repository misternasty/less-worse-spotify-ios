#!/usr/bin/env python3
"""Build the Spotify catalog, playback, playlist, and library shortcuts."""

import argparse
import base64
import json
from pathlib import Path
import plistlib
import re
import sqlite3
import subprocess
import tempfile
import uuid

ROOT = Path(__file__).resolve().parents[1]
DATABASE = Path.home() / "Library/Shortcuts/Shortcuts.sqlite"
NAME = "Spotify Share Tools"
PLAY_FOLDER = "Spotify Actions"


def uuid_string():
    return str(uuid.uuid4()).upper()


def generator_actions(database):
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        matches = db.execute(
            """
            SELECT a.ZDATA FROM ZSHORTCUT s
            JOIN ZSHORTCUTACTIONS a ON s.ZACTIONS = a.Z_PK
            WHERE trim(s.ZNAME) = ? AND coalesce(s.ZTOMBSTONED, 0) = 0
            """,
            ("Generate Spotify Action",),
        ).fetchall()
    if len(matches) != 1:
        raise ValueError("Expected one local shortcut named Generate Spotify Action.")
    return plistlib.loads(matches[0][0])


def read_varint(blob, start):
    result = 0
    for shift in range(0, 70, 7):
        byte = blob[start]
        start += 1
        result |= (byte & 0x7F) << shift
        if byte < 0x80:
            return result, start
    raise ValueError("Invalid SiriKit protobuf varint.")


def protobuf_fields(blob):
    index = 0
    while index < len(blob):
        start = index
        tag, index = read_varint(blob, index)
        number, wire = tag >> 3, tag & 7
        if wire == 0:
            value, index = read_varint(blob, index)
        else:
            if wire == 2:
                length, index = read_varint(blob, index)
            elif wire == 1:
                length = 8
            elif wire == 5:
                length = 4
            else:
                raise ValueError(f"Unsupported SiriKit protobuf wire type {wire}.")
            value = blob[index:index + length]
            index += length
            if len(value) != length:
                raise ValueError("Truncated SiriKit protobuf.")
        yield number, value, start, index


def xml_uids(value):
    if isinstance(value, plistlib.UID):
        return {"CF$UID": value.data}
    if isinstance(value, list):
        return [xml_uids(item) for item in value]
    if isinstance(value, dict):
        return {key: xml_uids(item) for key, item in value.items()}
    return value


def playback_template(actions):
    candidates = []
    for action in actions:
        value = action["WFWorkflowActionParameters"].get("WFTextActionText", "")
        if isinstance(value, dict):
            value = value.get("Value", {}).get("string", "")
        match = re.search(r'\bDONOR_BASE64\s*=\s*"([A-Za-z0-9+/=]+)"', value)
        if match:
            candidates.append(match[1])
    if len(candidates) != 1:
        raise ValueError("Could not find the SiriKit donor in Generate Spotify Action.")

    archive = plistlib.loads(base64.b64decode(candidates[0], validate=True))
    objects = archive["$objects"]
    root = objects[archive["$top"]["root"].data]
    pb = objects[root["backingStore"].data]
    if objects[pb["$class"].data]["$classname"] != "_INPBPlayMediaIntent":
        raise ValueError("The local donor does not hold an INPlayMediaIntent.")
    data = pb["bytes"]
    media, media_start, media_end = next((value, start, end)
        for number, value, start, end in protobuf_fields(data) if number == 2)
    fields = list(protobuf_fields(media))
    uri, title = [(value, start, end) for number, value, start, end in fields if number in (2, 3)]
    command_prefix = b"spotify:play-command:"
    if not uri[0].startswith(command_prefix) or uri[2] != title[1]:
        raise ValueError("The donor has an unexpected media item layout.")
    command = json.loads(base64.b64decode(uri[0][len(command_prefix):], validate=True))
    if isinstance(command.get("performance_measurements"), dict):
        command["performance_measurements"] = {
            key: 0 for key in command["performance_measurements"]
        }
    for key in ("playback_id", "session_id"):
        command.get("play_options", {}).pop(key, None)
    command.pop("req_id", None)
    pb["bytes"] = b"PLACEHOLDER"
    objects[root["identifier"].data] = "PLAYBACK_ARCHIVE_ID_PLACEHOLDER"
    archive_xml = plistlib.dumps(xml_uids(archive), sort_keys=False).decode("utf-8")
    return {
        "archive": archive_xml.replace(
            base64.b64encode(b"PLACEHOLDER").decode(), "PLAYBACK_PROTOBUF_PLACEHOLDER", 1
        ),
        "command": command,
        "protobufPrefix": list(data[:media_start]),
        "protobufSuffix": list(data[media_end:]),
        "mediaPrefix": list(media[:uri[1]]),
        "mediaSuffix": list(media[title[2]:]),
    }


def action(identifier, **parameters):
    if "." not in identifier:
        identifier = "is.workflow.actions." + identifier
    return {"WFWorkflowActionIdentifier": identifier, "WFWorkflowActionParameters": parameters}


def output(action_id, name):
    return {
        "WFSerializationType": "WFTextTokenAttachment",
        "Value": {"Type": "ActionOutput", "OutputUUID": action_id, "OutputName": name},
    }


def text_token(attachment):
    return {
        "WFSerializationType": "WFTextTokenString",
        "Value": {"string": "\ufffc", "attachmentsByRange": {"{0, 1}": attachment}},
    }


def inline(script, parameter, action_id=None):
    return action(
        "dk.simonbs.Scriptable.UnifiedRunScriptIntent",
        AppIntentDescriptor={
            "TeamIdentifier": "8NQFWJHC63",
            "BundleIdentifier": "dk.simonbs.Scriptable",
            "Name": "Scriptable",
            "AppIntentIdentifier": "UnifiedRunScriptIntent",
        },
        UUID=action_id or uuid_string(),
        source="javaScript",
        javaScript=script,
        inputType="text",
        text=text_token(parameter["Value"]),
        OpenWhenRun=False,
        ShowWhenRun=False,
    )


def shortcuts_intent(identifier, **parameters):
    return action(
        f"com.apple.shortcuts.{identifier}",
        AppIntentDescriptor={
            "TeamIdentifier": "0000000000",
            "BundleIdentifier": "com.apple.shortcuts",
            "Name": "Shortcuts",
            "AppIntentIdentifier": identifier,
        },
        **parameters,
    )


def catalog_source():
    parser = (ROOT / "iphone/spotify-shared-item.js").read_text()
    library, marker, _ = parser.partition("// Standalone Scriptable entry point.")
    if not marker:
        raise ValueError("Missing shared-item script entry point.")
    return library + (ROOT / "iphone/spotify-catalog.js").read_text()


ARG = 'const parameter = [args.shortcutParameter].flat()[0] ?? args.texts?.[0] ?? "";\n'
EXTENSION = {"Value": {"Type": "ExtensionInput"}, "WFSerializationType": "WFTextTokenAttachment"}


def play_action_source(template):
    play_source = (ROOT / "iphone/spotify-play-action.js").read_text()
    library, marker, _ = play_source.partition("// Standalone Scriptable entry point.")
    if not marker:
        raise ValueError("Missing playback script entry point.")
    return "const playbackTemplate = " + json.dumps(template, ensure_ascii=True) + ";\n\n" + library


def play_clipboard_steps(uti_action, encoded):
    decoded_id, named_id, typed_id = [uuid_string() for _ in range(3)]
    return [
        action("base64encode", WFInput=encoded,
               WFEncodeMode="Decode", WFBase64LineBreakMode="None", UUID=decoded_id),
        action("setitemname", WFInput=output(decoded_id, "Base64 Encoded"),
               WFName="Spotify Play Action.plist", WFDontIncludeFileExtension=False, UUID=named_id),
        action("com.sindresorhus.Actions.SetUniformTypeIdentifier", AppIntentDescriptor=uti_action["AppIntentDescriptor"],
               typeIdentifier="com.apple.shortcuts.action", file=output(named_id, "Renamed Item"), UUID=typed_id),
        action("setclipboard", WFInput=output(typed_id, "File")),
    ]


def copy_play_steps(template, uti_action, item):
    steps = Steps()
    encoded = steps.js(play_action_source(template) + ARG + (
        'const item = typeof parameter === "string" ? JSON.parse(parameter) : parameter;\n'
        'return Data.fromString(playActionPlist(item)).toBase64String();'
    ), item)
    steps.extend(play_clipboard_steps(uti_action, encoded))
    steps.append(action("alert", WFAlertActionMessage="In Shortcuts, tap an action’s icon and paste the Play action above or below it.",
                        WFAlertActionCancelButtonShown=False))
    return steps


def workflow(template, uti_action):
    input_id, script_id, dictionary_id, menu_id, embed_id, checked_id = [uuid_string() for _ in range(6)]
    script_result = output(script_id, "Run Script Result")
    dictionary = output(dictionary_id, "Dictionary")
    capture = (
        '\nconst response = await catalogRequest({ v: 1, op: "capture", items: suppliedShare(args) });\n'
        'if (!response.item) throw new Error(response.message || response.status);\n'
        'return JSON.stringify(response.item, null, 2);'
    )
    actions = [
        action("gettext", WFTextActionText=text_token(EXTENSION["Value"]), UUID=input_id),
        inline(catalog_source() + capture, output(input_id, "Text"), script_id),
        action("is.workflow.actions.detect.dictionary", WFInput=script_result, UUID=dictionary_id),
    ]
    menu = {
        "View Item": [action("showresult", Text=text_token(script_result["Value"]))],
        "Copy Item JSON": [action("setclipboard", WFInput=script_result)],
        "Copy Embed HTML": [
            action("getvalueforkey", WFInput=dictionary, WFDictionaryKey="embedHtml", UUID=embed_id),
            inline(
                'const html = [args.shortcutParameter].flat()[0] ?? args.texts?.[0];\n'
                'if (typeof html !== "string" || !html) throw new Error("Spotify did not return an embed for this item.");\n'
                'return html;',
                output(embed_id, "Dictionary Value"),
                checked_id,
            ),
            action("setclipboard", WFInput=output(checked_id, "Run Script Result")),
        ],
        "Copy Play Action": copy_play_steps(template, uti_action, script_result),
    }
    actions.append(action("choosefrommenu", WFMenuPrompt="Spotify Shared Item", WFMenuItems=list(menu),
        GroupingIdentifier=menu_id, WFControlFlowMode=0))
    for label, steps in menu.items():
        actions.append(action("choosefrommenu", WFMenuItemTitle=label, GroupingIdentifier=menu_id, WFControlFlowMode=1))
        actions.extend(steps)
    actions.extend([
        action("choosefrommenu", GroupingIdentifier=menu_id, WFControlFlowMode=2, UUID=uuid_string()),
        action("is.workflow.actions.detect.dictionary", WFInput=dictionary),
    ])
    return package(NAME, actions, share=True)


def package(name, actions, share=False):
    return {
        "WFWorkflowName": name,
        "WFWorkflowClientVersion": "4300.0",
        "WFWorkflowMinimumClientVersion": 900,
        "WFWorkflowMinimumClientVersionString": "900",
        "WFWorkflowTypes": ["ActionExtension"] if share else [],
        "WFWorkflowInputContentItemClasses": ["WFURLContentItem", "WFStringContentItem"] if share else
            ["WFDictionaryContentItem", "WFStringContentItem", "WFURLContentItem"],
        "WFWorkflowOutputContentItemClasses": ["WFDictionaryContentItem", "WFStringContentItem"],
        "WFWorkflowHasOutputFallback": False,
        "WFWorkflowIcon": {"WFWorkflowIconStartColor": 431817727, "WFWorkflowIconGlyphNumber": 59558},
        "WFWorkflowImportQuestions": [],
        "WFWorkflowActions": actions,
    }


class Steps(list):
    """Produce a Shortcuts action and a reference to its output together."""

    def add(self, identifier, name, **parameters):
        uid = uuid_string()
        self.append(action(identifier, UUID=uid, **parameters))
        return output(uid, name)

    def js(self, code, value):
        uid = uuid_string()
        self.append(inline(code, value, uid))
        return output(uid, "Run Script Result")

    def key(self, value, key):
        return self.add("getvalueforkey", "Dictionary Value", WFInput=value, WFDictionaryKey=key)

    def condition(self, value, comparison=100, equals=None):
        group = uuid_string()
        if equals is not None:
            # The iOS editor cannot determine a dictionary value's comparison type.
            # A Text action gives both the imported editor and runtime a string operand.
            value = self.add("gettext", "Text", WFTextActionText=text_token(value["Value"]))
        params = {"WFInput": {"Type": "Variable", "Variable": value}, "WFCondition": comparison}
        if equals is not None:
            params["WFConditionalActionString"] = equals
        self.append(action("conditional", GroupingIdentifier=group, WFControlFlowMode=0, **params))
        return group

    def end(self, group):
        return self.add("conditional", "If Result", GroupingIdentifier=group, WFControlFlowMode=2)

    def otherwise(self, group):
        self.append(action("conditional", GroupingIdentifier=group, WFControlFlowMode=1))

    def run(self, name, value=None, workflow_id=None):
        params = {"WFWorkflowName": name}
        if workflow_id:
            params["WFWorkflow"] = {"workflowName": name, "workflowIdentifier": workflow_id, "isSelf": False}
        if value is not None:
            params["WFInput"] = value
        return self.add("runworkflow", "Shortcut Result", **params)


def catalog_workflow():
    steps = Steps()
    raw = steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    body = (
        'const q = typeof parameter === "string" ? jsonValue(parameter) : parameter;\n'
        'const result = await catalogRequest(q);\n'
        'return JSON.stringify({mode: q?.reply === "json" ? "json" : "dictionary", payload: JSON.stringify(result)});'
    )
    result = steps.js(catalog_source() + "\n" + ARG + body, raw)
    envelope = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=result)
    mode = steps.key(envelope, "mode")
    payload = steps.key(envelope, "payload")
    group = steps.condition(mode, 4, "json")
    steps.add("gettext", "Text", WFTextActionText=text_token(payload["Value"]))
    steps.otherwise(group)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=payload)
    # The last action returns its native value to Run Shortcut, including its type.
    steps.end(group)
    return package("Spotify Catalog", steps)


def playback_menu(steps, choices, prompt="Spotify Web Player"):
    menu = uuid_string()
    steps.append(action("choosefrommenu", WFMenuPrompt=prompt, WFMenuItems=list(choices),
                        GroupingIdentifier=menu, WFControlFlowMode=0))
    for label, op in choices.items():
        steps.append(action("choosefrommenu", WFMenuItemTitle=label, GroupingIdentifier=menu, WFControlFlowMode=1))
        steps.add("gettext", "Text", WFTextActionText=op)
    return steps.add("choosefrommenu", "Menu Result", GroupingIdentifier=menu, WFControlFlowMode=2)


def web_player_source():
    script = (ROOT / "iphone/spotify-web-playback.js").read_text()
    library, marker, _ = script.partition("// Standalone Scriptable entry point.")
    if not marker:
        raise ValueError("Missing Web Player script entry point.")
    return library


def web_playback_workflow(safari=False):
    library = web_player_source()
    shared, _, _ = library.partition("// Session management.")
    _, _, playback = library.partition("// Playback implementation.")
    if not playback or shared == library:
        raise ValueError("Missing Web Player source sections.")
    steps = Steps()
    if safari:
        choice = playback_menu(steps, {"Read Playback State": "state", "Play": "play", "Pause": "pause",
                                       "Next Track": "next", "Previous Track": "previous",
                                       "Toggle Shuffle": "toggleShuffle", "Toggle Repeat": "toggleRepeat",
                                       "List Connect Devices": "devices", "Check Player Layout": "diagnose"})
        # The only interpolated value comes from the fixed menu above.
        prefix = "const op = '"
        session_parser = shared[shared.index("function spotifyPageSession("):shared.index("function webViewDeadline(")]
        page_code = session_parser + playback[playback.index("function spotifyPlayerAvailability("):
                                              playback.index("// Background WebView playback.")]
        js = prefix + "\ufffc';\n" + page_code + """
spotifySafariPlayback(op).then(result => completion(JSON.stringify(result)),
  () => completion(JSON.stringify({v: 1, op, status: "page_error"})));"""
        token = {"WFSerializationType": "WFTextTokenString", "Value": {"string": js,
                 "attachmentsByRange": {f"{{{len(prefix)}, 1}}": choice["Value"]}}}
        result = steps.add("runjavascriptonwebpage", "JavaScript Result", WFInput=EXTENSION, WFJavaScript=token)
        steps.append(action("showresult", Text=text_token(result["Value"])))
        steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=result)
        workflow = package("Spotify Safari Player", steps, share=True)
        workflow["WFWorkflowInputContentItemClasses"] = ["WFSafariWebPageContentItem"]
        return workflow
    library = shared + playback
    has_input = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(has_input)
    playback_menu(steps, {"Read Playback State": "state", "Play": "play", "Pause": "pause",
                          "Next Track": "next", "Previous Track": "previous",
                          "Toggle Shuffle": "toggleShuffle", "Toggle Repeat": "toggleRepeat",
                          "List Connect Devices": "devices", "Open Web Player": "open",
                          "Check Player Layout": "diagnose"})
    request = steps.end(has_input)

    is_open = steps.condition(request, 4, "open")
    opened = steps.js(library + '\nreturn JSON.stringify(await spotifyPlayback("open"));', request)
    # The Spotify login and Web Player must be presented in the app for this branch.
    steps[-1]["WFWorkflowActionParameters"]["OpenWhenRun"] = True
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=opened)
    steps.otherwise(is_open)
    result = steps.js(library + "\n" + ARG + "return JSON.stringify(await spotifyPlayback(parameter));", request)
    dictionary = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=result)
    from_shortcut = steps.condition(EXTENSION)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=dictionary)
    steps.otherwise(from_shortcut)
    steps.append(action("showresult", Text=text_token(result["Value"])))
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=dictionary)
    steps.end(from_shortcut)
    steps.end(is_open)
    return package("Spotify Web Playback", steps)


def web_session_workflow():
    library, marker, _ = web_player_source().partition("// Playback implementation.")
    if not marker:
        raise ValueError("Missing Web Player session source.")
    steps = Steps()
    has_input = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(has_input)
    choice = playback_menu(steps, {"Authentication Status": "status", "Sign In to Spotify": "signIn",
                                   "Sign Out of Spotify": "signOut"}, "Spotify Web Session")
    signout = steps.condition(choice, 4, "signOut")
    steps.append(action("alert", WFAlertActionTitle="Sign out of Spotify in Scriptable?",
                        WFAlertActionMessage="Spotify Web Playback will need a new sign-in.",
                        WFAlertActionCancelButtonShown=True))
    steps.add("gettext", "Text", WFTextActionText='{"v":1,"op":"signOut","confirm":true}')
    steps.otherwise(signout)
    steps.add("gettext", "Text", WFTextActionText=text_token(choice["Value"]))
    steps.end(signout)
    request = steps.end(has_input)

    raw = steps.js(library + ARG + "return JSON.stringify(await spotifySession(parameter));", request)
    checked = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=raw)
    login = steps.condition(steps.key(checked, "status"), 4, "foreground_required")
    steps.append(action("alert", WFAlertActionTitle="Sign in on Spotify's page",
                        WFAlertActionMessage="When the Web Player opens, close it to verify your sign-in.",
                        WFAlertActionCancelButtonShown=True))
    opened = steps.js(library + '\nreturn JSON.stringify(await spotifySession("signIn", true));', request)
    steps[-1]["WFWorkflowActionParameters"]["OpenWhenRun"] = True
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=opened)
    steps.otherwise(login)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=checked)
    result = steps.end(login)

    from_shortcut = steps.condition(EXTENSION)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=result)
    steps.otherwise(from_shortcut)
    message = steps.key(result, "message")
    steps.append(action("showresult", Text=text_token(message["Value"])))
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=result)
    steps.end(from_shortcut)
    return package("Spotify Web Session", steps)


def web_desktop_source():
    parser = (ROOT / "iphone/spotify-shared-item.js").read_text().partition("function list(value)")[0]
    library = web_player_source()
    common = library.partition("// Session management.")[0]
    boot = library[library.index("function spotifyBootConnect("):library.index("function spotifyConnectStore(")]
    return parser + common + boot


def web_activity_source():
    return web_desktop_source() + (ROOT / "iphone/spotify-web-activity.js").read_text()


def web_library_source():
    activity = (ROOT / "iphone/spotify-web-activity.js").read_text()
    page = activity[activity.index("function spotifyActivityPlatform("):activity.index("function spotifyQueueRevision(")]
    return web_desktop_source() + page + (ROOT / "iphone/spotify-web-library.js").read_text()


def web_activity_workflow(surface):
    queue = surface == "queue"
    name = "Spotify Queue" if queue else "Spotify Recents"
    steps = Steps()
    has_input = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(has_input)
    if queue:
        def prompt_for(op, prompt):
            value = steps.add("ask", "Provided Input", WFAskActionPrompt=prompt, WFInputType="Text")
            prefix = op + "\n"
            return {"WFSerializationType": "WFTextTokenString", "Value": {"string": prefix + "\ufffc",
                    "attachmentsByRange": {f"{{{len(prefix)}, 1}}": value["Value"]}}}

        choices = {
            "View Queue": ("list", None),
            "Add to Queue": ("add", "Paste track, album, or playlist links or URIs."),
            "Remove from Manual Queue": ("remove", "Enter queue positions or track IDs, separated by commas."),
            "Move in Manual Queue": ("move", "Enter the old position and new position, for example 1 3."),
            "Save Queue as Private Playlist": ("savePlaylist", None),
            "Open Now Playing in Spotify": ("open", None),
        }
        group = uuid_string()
        steps.append(action("choosefrommenu", WFMenuPrompt=name, WFMenuItems=list(choices),
                            GroupingIdentifier=group, WFControlFlowMode=0))
        for label, (op, prompt) in choices.items():
            steps.append(action("choosefrommenu", WFMenuItemTitle=label, GroupingIdentifier=group, WFControlFlowMode=1))
            if op == "savePlaylist":
                names = uuid_string()
                steps.append(action("choosefrommenu", WFMenuPrompt="Playlist Name", WFMenuItems=["Use Date", "Enter Name"],
                                    GroupingIdentifier=names, WFControlFlowMode=0))
                steps.append(action("choosefrommenu", WFMenuItemTitle="Use Date", GroupingIdentifier=names, WFControlFlowMode=1))
                steps.add("gettext", "Text", WFTextActionText=op)
                steps.append(action("choosefrommenu", WFMenuItemTitle="Enter Name", GroupingIdentifier=names, WFControlFlowMode=1))
                steps.add("gettext", "Text", WFTextActionText=prompt_for(op, "Name the private playlist."))
                steps.add("choosefrommenu", "Menu Result", GroupingIdentifier=names, WFControlFlowMode=2)
            else:
                steps.add("gettext", "Text", WFTextActionText=prompt_for(op, prompt) if prompt else op)
        steps.add("choosefrommenu", "Menu Result", GroupingIdentifier=group, WFControlFlowMode=2)
    else:
        playback_menu(steps, {"Recently Played Tracks": "tracks", "Recent Albums and Playlists": "collections",
                              "Open Recents in Spotify": "open"}, name)
    request = steps.end(has_input)
    code = web_activity_source() + "\n" + ARG + f"""
const result = await spotifyActivity(parameter, {json.dumps(surface)});
const preview = spotifyActivityPreview(result);
const text = typeof parameter === "string" ? parameter.trim() : "";
const firstLine = text.split(/\\r?\\n/, 1)[0];
const shared = {str(queue).lower()} && !text.startsWith("{{") && !text.startsWith("[") &&
  !["add", "remove", "savePlaylist"].includes(firstLine) && shareLinks(text).length > 0;
return JSON.stringify({{ payload: JSON.stringify(result), preview, sharePreview: shared ? preview : undefined,
  openUrl: result.openUrl }});"""
    raw = steps.js(code, request)
    result = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=raw)
    address = steps.key(result, "openUrl")
    opening = steps.condition(address)
    steps.add("openurl", "Open URLs", WFInput=address)
    steps.otherwise(opening)
    from_shortcut = steps.condition(EXTENSION)
    if queue:
        preview = steps.key(result, "sharePreview")
        from_share = steps.condition(preview)
        steps.append(action("showresult", Text=text_token(preview["Value"])))
        steps.end(from_share)
    steps.otherwise(from_shortcut)
    preview = steps.key(result, "preview")
    steps.append(action("showresult", Text=text_token(preview["Value"])))
    steps.end(from_shortcut)
    steps.end(opening)
    payload = steps.key(result, "payload")
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=payload)
    workflow = package(name, steps, share=queue)
    if queue:
        workflow["WFWorkflowInputContentItemClasses"].append("WFDictionaryContentItem")
    return workflow


def text_parts(*parts):
    value = {"string": "", "attachmentsByRange": {}}
    for part in parts:
        if isinstance(part, str):
            value["string"] += part
        else:
            offset = len(value["string"].encode("utf-16-le")) // 2
            value["attachmentsByRange"][f"{{{offset}, 1}}"] = part["Value"]
            value["string"] += "\ufffc"
    return {"WFSerializationType": "WFTextTokenString", "Value": value}


def native_menu(steps, prompt, choices):
    group = uuid_string()
    steps.append(action("choosefrommenu", WFMenuPrompt=prompt, WFMenuItems=list(choices),
                        GroupingIdentifier=group, WFControlFlowMode=0))
    for label, build in choices.items():
        steps.append(action("choosefrommenu", WFMenuItemTitle=label, GroupingIdentifier=group, WFControlFlowMode=1))
        build()
    return steps.add("choosefrommenu", "Menu Result", GroupingIdentifier=group, WFControlFlowMode=2)


def ask_text(steps, prompt):
    return steps.add("ask", "Provided Input", WFAskActionPrompt=prompt, WFInputType="Text")


def jpeg_base64_steps(steps, image):
    sized = steps.add("is.workflow.actions.image.resize", "Resized Image", WFImage=image, WFImageResizeWidth="512")
    jpeg = steps.add("is.workflow.actions.image.convert", "Converted Image", WFInput=sized, WFImageFormat="JPEG",
                     WFImageCompressionQuality=0.7, WFImagePreserveMetadata=False)
    return steps.add("base64encode", "Base64 Encoded", WFInput=jpeg, WFEncodeMode="Encode", WFBase64LineBreakMode="None")


def web_library_menu(steps, surface):
    def command(op, *prompts):
        def build():
            parts = ["!spotify\n" + op]
            for prompt in prompts:
                parts.extend(["\n", ask_text(steps, prompt)])
            return steps.add("gettext", "Text", WFTextActionText=text_parts(*parts))
        return build

    playlist = "Paste a Spotify playlist link, URI, or ID."

    def edit_cover():
        target = ask_text(steps, playlist)
        photo = steps.add("selectphoto", "Photos", WFSelectMultiplePhotos=False)
        encoded = jpeg_base64_steps(steps, photo)
        steps.add("gettext", "Text", WFTextActionText=text_parts("!spotify\neditCover\n", target, "\n", encoded))

    def set_visibility():
        return native_menu(steps, "Who can open the playlist?", {
            "Make Private": command("editPrivate", playlist),
            "Make Public": command("editPublic", playlist),
        })

    def edit_menu():
        return native_menu(steps, "Edit Playlist", {
            "Change Name": command("editName", playlist, "New playlist name"),
            "Change Description": command("editDescription", playlist, "New playlist description"),
            "Change Visibility": set_visibility,
            "Change Cover Photo": edit_cover,
        })

    def saved_menu():
        return native_menu(steps, "Saved Playlists", {
            "All Saved Playlists": command("savedPlaylists"),
            "By You": command("ownedPlaylists"),
            "By Spotify": command("spotifyPlaylists"),
        })

    if surface == "library":
        return native_menu(steps, "Spotify Library", {
            "Saved Playlists": saved_menu,
            "Liked Tracks": command("likedTracks"),
            "Check If a Track Is Liked": command("isLiked", "Paste a Spotify track link, URI, or ID."),
            "Liked Tracks by Artist": command("likedByArtist", "Paste a Spotify artist link, URI, or ID."),
            "Liked Albums": command("likedAlbums"),
            "Followed Artists": command("followedArtists"),
            "Play Liked Songs": command("playLiked"),
            "Open Liked Songs in Spotify": command("openLiked"),
        })
    return native_menu(steps, "Spotify Playlist", {
        "View Tracks": command("tracks", playlist),
        "Check Whether a Track Is in a Playlist": command("contains", playlist, "Paste a Spotify track link, URI, or ID."),
        "Find Playlist Folder": command("folder", playlist),
        "List Folders": command("folders"),
        "Create Folder": command("createFolder", "New folder name"),
        "Move Playlist to Folder": command("moveToFolder", playlist, "Enter a folder name, Parent / Child path, URI, or root."),
        "Create Private Playlist": command("create", "New playlist name"),
        "Edit Playlist": edit_menu,
        "Remove Duplicate Tracks": command("dedupe", playlist),
        "Move a Track": command("reorder", playlist, "Enter its current and new positions, for example 1 3."),
    })


def web_library_workflow(surface):
    name = "Spotify Library" if surface == "library" else "Spotify Playlist"
    steps = Steps()
    has_input = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(has_input)
    web_library_menu(steps, surface)
    request = steps.end(has_input)
    code = web_library_source() + "\n" + ARG + f"""
const result = await spotifyLibrary(parameter, {json.dumps(surface)});
const text = typeof parameter === "string" ? parameter.trimStart() : "";
const fromTile = text.startsWith("!spotify\\n");
const fromShare = !text.startsWith("{{") && shareLinks(text).length > 0;
const preview = spotifyLibraryPreview(result);
const apply = fromTile && result.apply ? JSON.stringify(result.apply) : undefined;
return JSON.stringify({{ payload: JSON.stringify(result), preview,
  showPreview: !result.openUrl && (fromTile || fromShare) ? preview : undefined,
  apply, openUrl: result.openUrl }});"""
    raw = steps.js(code, request)
    envelope = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=raw)
    address = steps.key(envelope, "openUrl")
    opening = steps.condition(address)
    steps.add("openurl", "Open URLs", WFInput=address)
    steps.end(opening)
    preview = steps.key(envelope, "showPreview")
    previewing = steps.condition(preview)
    steps.append(action("showresult", Text=text_token(preview["Value"])))
    steps.end(previewing)
    if surface == "playlist":
        apply_request = steps.key(envelope, "apply")
        confirm = steps.condition(apply_request)

        def apply():
            updated_raw = steps.js(code, apply_request)
            updated = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=updated_raw)
            payload = steps.key(updated, "payload")
            result_text = steps.key(updated, "preview")
            steps.append(action("showresult", Text=text_token(result_text["Value"])))
            steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=payload)

        def keep_preview():
            steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=steps.key(envelope, "payload"))

        native_menu(steps, "Apply the previewed change?", {"Apply Change": apply, "Keep Preview": keep_preview})
        steps.otherwise(confirm)
        keep_preview()
        steps.end(confirm)
    else:
        steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=steps.key(envelope, "payload"))
    workflow = package(name, steps, share=True)
    workflow["WFWorkflowInputContentItemClasses"].append("WFDictionaryContentItem")
    return workflow


def playlist_cover_workflow():
    steps = Steps()
    incoming = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(incoming)
    ask_text(steps, "Describe the square playlist cover.")
    prompt = steps.end(incoming)
    image = steps.add("com.apple.GenerativePlaygroundApp.GenerateImageIntent", "Image", AppIntentDescriptor={
        "TeamIdentifier": "0000000000", "BundleIdentifier": "com.apple.GenerativePlaygroundApp",
        "Name": "Image Playground", "AppIntentIdentifier": "GenerateImageIntent"
    }, prompt=text_token(prompt["Value"]), saveToLibrary="never")
    show = steps.condition(EXTENSION, 101)
    steps.add("previewdocument", "Quick Look", WFInput=image)
    steps.end(show)
    steps.add("is.workflow.actions.detect.images", "Images", WFInput=image)
    result = package("Spotify Playlist Cover", steps)
    result["WFWorkflowOutputContentItemClasses"] = ["WFImageContentItem"]
    return result


def playlist_ai_workflow():
    steps = Steps()
    incoming = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(incoming)

    def prepare(purpose, existing):
        def build():
            playlist = ask_text(steps, "Paste a Spotify playlist link, URI, or ID.") if existing else ""
            brief = ask_text(steps, "Describe the sound, mood, or transition you want.")
            steps.add("gettext", "Text", WFTextActionText=text_parts(purpose + "\n", playlist, "\n", brief))
        return build

    native_menu(steps, "Spotify Playlist AI", {
        "Draft Details for a New Playlist": prepare("details", False),
        "Draft Details for an Existing Playlist": prepare("details", True),
        "Suggest Track Order": prepare("order", True),
    })
    form = steps.end(incoming)
    prepare_code = ARG + """
const text = String(parameter).trimStart();
const [purpose, playlist, ...brief] = text.split(/\\r?\\n/);
const request = text.startsWith("{") ? JSON.parse(text) :
  { purpose, ...(playlist ? { playlist } : {}), brief: brief.join("\\n") };
return JSON.stringify({ ...request, purpose: request.purpose ?? request.op, op: "aiPrompt" });"""
    start = steps.js(prepare_code, form)
    prepared = steps.run("Spotify Playlist", start)
    prompt = steps.key(prepared, "modelPrompt")
    ready = steps.condition(prompt)

    def local():
        steps.add("askllm", "Response", WFLLMModel="Apple Intelligence on Device",
                  WFLLMPrompt=text_token(prompt["Value"]))

    def chatgpt():
        steps.add("com.openai.chat.AskIntent", "Ask ChatGPT", AppIntentDescriptor={
            "TeamIdentifier": "2DC432GLL2", "BundleIdentifier": "com.openai.chat",
            "Name": "ChatGPT", "AppIntentIdentifier": "AskIntent",
        }, prompt=text_token(prompt["Value"]), ShowWhenRun=False)

    def paste():
        steps.append(action("setclipboard", WFInput=prompt))
        ask_text(steps, "The prompt was copied. Run it in your preferred model, then paste its JSON response.")

    model_result = native_menu(steps, "Choose a model for this playlist draft", {
        "On-Device Apple Intelligence": local,
        "Ask ChatGPT App": chatgpt,
        "Copy Prompt and Paste AI Response": paste,
    })
    # Use a separator that cannot occur literally in a JSON string.
    base = steps.key(prepared, "base")
    paired = steps.add("gettext", "Text", WFTextActionText=text_parts(base, "\n---- Spotify model output ----\n", model_result))
    validate = steps.js(ARG + """
const separator = "\\n---- Spotify model output ----\\n";
const index = parameter.indexOf(separator);
return JSON.stringify({ op: "aiPlan", base: JSON.parse(parameter.slice(0, index)),
  modelOutput: parameter.slice(index + separator.length) });""", paired)
    plan = steps.run("Spotify Playlist", validate)
    apply_request = steps.key(plan, "apply")
    valid = steps.condition(apply_request)
    formatted = steps.js(web_library_source() + "\n" + ARG +
                         "return spotifyLibraryPreview(JSON.parse(parameter));", plan)
    steps.append(action("showresult", Text=text_token(formatted["Value"])))

    def run_apply(request):
        response = steps.run("Spotify Playlist", request)
        preview = steps.js(web_library_source() + "\n" + ARG + "return spotifyLibraryPreview(JSON.parse(parameter));", response)
        steps.append(action("showresult", Text=text_token(preview["Value"])))
        steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=response)

    def apply():
        run_apply(apply_request)

    def keep():
        steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=plan)

    def copy_cover():
        cover = steps.key(plan, "coverPrompt")
        steps.append(action("setclipboard", WFInput=cover))
        keep()

    def generate_cover():
        cover_prompt = steps.key(plan, "coverPrompt")
        image = steps.run("Spotify Playlist Cover", cover_prompt)
        steps.add("previewdocument", "Quick Look", WFInput=image)

        def apply_with_cover():
            encoded = jpeg_base64_steps(steps, image)
            request = steps.add("setvalueforkey", "Dictionary", WFDictionary=apply_request,
                                WFDictionaryKey="coverJpegBase64", WFDictionaryValue=text_token(encoded["Value"]))
            run_apply(request)

        native_menu(steps, "Use this cover?", {"Apply Details and Cover": apply_with_cover, "Keep Draft": keep})

    draft = steps.key(plan, "coverPrompt")
    is_details = steps.condition(draft)
    native_menu(steps, "Use this draft?", {"Keep Draft": keep, "Copy Cover Prompt": copy_cover,
                "Generate Cover in Image Playground": generate_cover, "Apply Name and Description": apply})
    steps.otherwise(is_details)
    native_menu(steps, "Use this track order?", {"Keep Draft": keep, "Apply Order": apply})
    steps.end(is_details)
    steps.otherwise(valid)
    message = steps.key(plan, "message")
    steps.append(action("showresult", Text=text_token(message["Value"])))
    keep()
    steps.end(valid)
    steps.otherwise(ready)
    message = steps.key(prepared, "message")
    steps.append(action("showresult", Text=text_token(message["Value"])))
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=prepared)
    steps.end(ready)
    return package("Spotify Playlist AI", steps)


def find_workflow():
    steps = Steps()
    group = steps.condition(EXTENSION)
    steps.add("gettext", "Text", WFTextActionText=text_token(EXTENSION["Value"]))
    steps.otherwise(group)
    steps.add("ask", "Provided Input", WFAskActionPrompt="Search your Spotify catalog", WFInputType="Text")
    query = steps.end(group)
    request = steps.js(ARG + '''
let input = parameter;
try { input = JSON.parse(parameter); } catch {}
const obj = input && typeof input === "object" ? input : {};
const q = obj.ref || obj.uri || obj.url || obj.q || (obj.kind && obj.id ? "spotify:" + obj.kind + ":" + obj.id : "");
return JSON.stringify({v: 1, op: "search", reply: "json", q: typeof input === "string" ? input : q,
  kinds: obj.kinds, scope: obj.scope, limit: obj.limit});''', query)
    raw = steps.run("Spotify Catalog", request)
    result = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=raw)
    status = steps.key(result, "status")
    group = steps.condition(status, 4, "found")
    labels = steps.key(result, "labels")
    # A single exact ref (including one handed in by another shortcut) needs no picker.
    total = steps.key(result, "total")
    single = steps.condition(total, 4, "1")
    steps.add("getitemfromlist", "Item from List", WFInput=labels, WFItemSpecifier="First Item")
    steps.otherwise(single)
    steps.add("choosefromlist", "Chosen Item", WFInput=labels, WFChooseFromListActionPrompt="Choose a Spotify item")
    label = steps.end(single)
    pair = {"WFSerializationType": "WFTextTokenString", "Value": {"string": "\ufffc\n\ufffc",
            "attachmentsByRange": {"{0, 1}": label["Value"], "{2, 1}": raw["Value"]}}}
    selection = steps.add("gettext", "Text", WFTextActionText=pair)
    request = steps.js(ARG + '''
const cut = parameter.indexOf("\\n");
const ref = JSON.parse(parameter.slice(cut + 1)).choices[parameter.slice(0, cut)];
if (!ref) throw new Error("Could not identify the selected catalog item.");
return JSON.stringify({v: 1, op: "get", ref});''', selection)
    found = steps.run("Spotify Catalog", request)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=steps.key(found, "item"))
    steps.otherwise(group)
    steps.append(action("showresult", Text="No matching Spotify items. Share an item with Spotify Share Tools to add it."))
    steps.append(action("nothing"))
    steps.end(group)
    return package("Find Spotify Item", steps)


def spotify_actions_folder():
    result = subprocess.run(["shortcuts", "list", "--folders", "--show-identifiers"],
                            check=True, capture_output=True, text=True)
    for line in result.stdout.splitlines():
        match = re.fullmatch(rf"{PLAY_FOLDER} \(([0-9A-Fa-f-]{{36}})\)", line)
        if match:
            return {"identifier": match[1], "title": {"key": PLAY_FOLDER},
                    "subtitle": {"key": PLAY_FOLDER}, "symbol": {"systemName": "folder"}}
    return None


def create_play_steps(template, uti, item, folder):
    steps = Steps()
    prepared = steps.js(play_action_source(template) + ARG + (
        'const item = typeof parameter === "string" ? JSON.parse(parameter) : parameter;\n'
        'const encoded = Data.fromString(playActionPlist(item)).toBase64String();\n'
        'return JSON.stringify({ name: playShortcutName(item), encoded });'
    ), item)
    details = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=prepared)
    name = steps.key(details, "name")
    steps.extend(play_clipboard_steps(uti, steps.key(details, "encoded")))
    # On iPhone, Create Shortcut uses the currently open folder for the new editor.
    if folder:
        steps.append(shortcuts_intent("OpenNavigationDestinationAction", target=folder, UUID=uuid_string()))
    steps.append(action("alert", WFAlertActionTitle="Spotify Play action copied",
                        WFAlertActionMessage="Add Nothing, tap its icon, and choose Paste Above. Then remove Nothing.",
                        WFAlertActionCancelButtonShown=False))
    create_id = uuid_string()
    steps.append(shortcuts_intent("CreateWorkflowAction", name=text_token(name["Value"]), UUID=create_id))
    created = output(create_id, "Create Shortcut")
    steps.append(shortcuts_intent("OpenWorkflowAction", target=created))
    return steps


def play_workflow(template, uti, favorites, folder):
    steps = Steps()
    item = steps.run("Find Spotify Item", EXTENSION)
    present = steps.condition(item)
    uri = steps.key(item, "uri")
    bindings = []
    for target, (name, workflow_id) in favorites.items():
        group = steps.condition(uri, 4, target)
        steps.run(name, workflow_id=workflow_id)
        steps.otherwise(group)
        bindings.append(group)
    address = steps.key(item, "openUrl")
    playable = steps.key(item, "playInput")
    group = steps.condition(playable)
    menu = uuid_string()
    options = {
        "Open in Spotify": [action("openurl", WFInput=address)],
        "Create Play Shortcut": create_play_steps(template, uti, playable, folder),
        "Copy Play Action": copy_play_steps(template, uti, playable),
    }
    steps.append(action("choosefrommenu", WFMenuPrompt="Use this Spotify item", WFMenuItems=list(options),
                        GroupingIdentifier=menu, WFControlFlowMode=0))
    for label, branch in options.items():
        steps.append(action("choosefrommenu", WFMenuItemTitle=label, GroupingIdentifier=menu, WFControlFlowMode=1))
        steps.extend(branch)
    steps.append(action("choosefrommenu", GroupingIdentifier=menu, WFControlFlowMode=2))
    steps.otherwise(group)
    steps.add("openurl", "Open URLs", WFInput=address)
    steps.end(group)
    for binding in reversed(bindings):
        steps.end(binding)
    steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=item)
    steps.otherwise(present)
    steps.append(action("nothing"))
    steps.end(present)
    return package("Play from Catalog", steps)


def registered_favorites(database, extra):
    default = "spotify:playlist:31A9RawDFbaOtuuWVLbUzz"
    bindings = {default: "Play Upbeat Apoplexy"}
    explicit = set()
    for entry in extra:
        uri, sep, name = entry.partition("=")
        if not sep or not re.fullmatch(r"spotify:[\w:-]+", uri) or not name.strip():
            raise ValueError("A favorite must have the form spotify:kind:id=Saved Shortcut.")
        bindings[uri] = name.strip()
        explicit.add(uri)
    resolved = {}
    with sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True) as db:
        for uri, name in bindings.items():
            matches = db.execute("SELECT ZNAME, ZWORKFLOWID FROM ZSHORTCUT WHERE trim(ZNAME)=? "
                                 "AND coalesce(ZTOMBSTONED,0)=0", (name,)).fetchall()
            if uri == default and not matches and uri not in explicit:
                continue
            if len(matches) != 1:
                raise ValueError(f"Expected one saved shortcut named {name!r}.")
            resolved[uri] = matches[0]
    return resolved


def fixed_play_workflow(template, uri, title):
    # Use the iPhone serializer verbatim. Provide the Scriptable APIs it uses with Node primitives.
    script = '''
const { readFileSync } = require("node:fs");
const { randomUUID } = require("node:crypto");
const item = JSON.parse(readFileSync(0, "utf8"));
function data(buffer) {
  return { getBytes: () => Array.from(buffer), toRawString: () => buffer.toString("utf8"),
    toBase64String: () => buffer.toString("base64") };
}
const Data = {
  fromString: value => data(Buffer.from(value, "utf8")),
  fromBase64String: value => data(Buffer.from(value, "base64")),
  fromBytes: value => data(Buffer.from(value))
};
const UUID = { string: () => randomUUID().toUpperCase() };
''' + play_action_source(template) + '''
const plist = playActionPlist(item);
process.stdout.write(JSON.stringify({ name: playShortcutName(item), plist }));
'''
    result = subprocess.run(["node", "--input-type=commonjs", "-e", script],
                            input=json.dumps({"uri": uri, "title": title}), text=True, capture_output=True)
    if result.returncode:
        raise ValueError(result.stderr.strip())
    generated = json.loads(result.stdout)
    return package(generated["name"], [plistlib.loads(generated["plist"].encode())])


def write_workflow(data, path, sign=False):
    plist = plistlib.dumps(data, fmt=plistlib.FMT_BINARY, sort_keys=False)
    if sign:
        with tempfile.TemporaryDirectory() as temporary:
            source = Path(temporary) / f"{uuid_string()}.shortcut"
            signed = Path(temporary) / f"{uuid_string()}.shortcut"
            source.write_bytes(plist)
            subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", str(source),
                            "--output", str(signed)], check=True)
            plist = signed.read_bytes()
    path.write_bytes(plist)
    print(path.resolve())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DATABASE)
    outputs = parser.add_mutually_exclusive_group(required=True)
    outputs.add_argument("--output", type=Path, help="Write Spotify Share Tools, or one playback shortcut with --play-uri.")
    outputs.add_argument("--output-dir", type=Path, help="Build the four shortcuts in this directory.")
    outputs.add_argument("--web-playback", type=Path, help="Build Spotify Web Playback without a local playback donor.")
    outputs.add_argument("--safari-player", type=Path, help="Build Spotify Safari Player for the Safari share sheet.")
    outputs.add_argument("--web-session", type=Path, help="Build the Spotify Web Session shortcut for Scriptable.")
    outputs.add_argument("--queue", type=Path, help="Build the Spotify Queue shortcut for Scriptable.")
    outputs.add_argument("--recents", type=Path, help="Build the Spotify Recents shortcut for Scriptable.")
    outputs.add_argument("--playlist", type=Path, help="Build Spotify Playlist for Scriptable.")
    outputs.add_argument("--library", type=Path, help="Build Spotify Library for Scriptable.")
    outputs.add_argument("--playlist-ai", type=Path, help="Build Spotify Playlist AI.")
    outputs.add_argument("--playlist-cover", type=Path, help="Build Spotify Playlist Cover for Image Playground.")
    parser.add_argument("--sign", action="store_true", help="Sign the output files with Shortcuts.")
    parser.add_argument("--only-play", action="store_true", help="With --output-dir, build only Play from Catalog.")
    parser.add_argument("--play-uri", help="With --output, build a one-action shortcut for this Spotify URI.")
    parser.add_argument("--title", default="", help="Spotify item title for --play-uri.")
    parser.add_argument("--favorite", action="append", default=[], metavar="URI=NAME", help="Bind a saved playback shortcut.")
    args = parser.parse_args()
    if args.output and (args.only_play or args.favorite):
        parser.error("--only-play and --favorite require --output-dir")
    if args.output_dir and args.play_uri:
        parser.error("--play-uri requires --output")
    if args.title and not args.play_uri:
        parser.error("--title requires --play-uri")

    if args.playlist or args.library or args.playlist_ai or args.playlist_cover:
        if args.play_uri or args.only_play or args.favorite:
            parser.error("Build the playlist and library shortcuts separately from catalog actions.")
        if args.playlist_ai:
            data = playlist_ai_workflow()
        elif args.playlist_cover:
            data = playlist_cover_workflow()
        else:
            data = web_library_workflow("playlist" if args.playlist else "library")
        write_workflow(data, args.playlist or args.library or args.playlist_ai or args.playlist_cover, args.sign)
        return

    if args.queue or args.recents:
        if args.play_uri or args.only_play or args.favorite:
            parser.error("Build the activity shortcuts separately from catalog actions.")
        write_workflow(web_activity_workflow("queue" if args.queue else "recents"), args.queue or args.recents, args.sign)
        return

    if args.web_playback or args.safari_player or args.web_session:
        if args.play_uri or args.only_play or args.favorite:
            parser.error("Build the web player shortcuts separately from catalog actions.")
        data = web_session_workflow() if args.web_session else web_playback_workflow(safari=bool(args.safari_player))
        write_workflow(data, args.web_session or args.safari_player or args.web_playback, args.sign)
        return

    actions = generator_actions(args.database)
    template = playback_template(actions)
    if args.play_uri:
        write_workflow(fixed_play_workflow(template, args.play_uri, args.title), args.output, args.sign)
        return
    uti = next(action["WFWorkflowActionParameters"] for action in actions
               if action["WFWorkflowActionIdentifier"] == "com.sindresorhus.Actions.SetUniformTypeIdentifier")
    if args.output:
        write_workflow(workflow(template, uti), args.output, args.sign)
        return
    args.output_dir.mkdir(parents=True, exist_ok=True)
    play = play_workflow(template, uti, registered_favorites(args.database, args.favorite), spotify_actions_folder())
    workflows = [play] if args.only_play else [catalog_workflow(), find_workflow(), play, workflow(template, uti)]
    for data in workflows:
        path = args.output_dir / (data["WFWorkflowName"] + ".shortcut")
        write_workflow(data, path, args.sign)


if __name__ == "__main__":
    main()
