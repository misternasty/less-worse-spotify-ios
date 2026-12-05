#!/usr/bin/env python3
"""Build a signed iPhone acceptance check for the catalog's real Shortcuts inputs and outputs."""

import argparse
import json
import plistlib
from pathlib import Path
import subprocess
import tempfile

from build_spotify_shortcut import ARG, Steps, action, catalog_source, package


def device_check():
    playlist = "spotify:playlist:31A9RawDFbaOtuuWVLbUzz"
    track = "spotify:track:3OUaTEgKLHVIb0ZMavyPY7"
    album = "spotify:album:0bh9TnPCRsV5oJYb5K8Ytp"
    steps = Steps()
    lines = []

    def text_value(value):
        return steps.add("gettext", "Text", WFTextActionText=value)

    def call(op, **params):
        request = text_value(json.dumps({"v": 1, "reply": "json", "op": op, **params}))
        return steps.run("Spotify Catalog", request)

    def check(result, predicate, message):
        code = ARG + 'const r = JSON.parse(parameter);\n'
        code += f'if (!({predicate})) throw new Error({json.dumps(message)} + " (" + r.status + ")");\n'
        lines.append(steps.js(code + "return " + json.dumps(message) + ';', result))

    # One native dictionary request and a default dictionary response.
    raw = text_value(json.dumps({"v": 1, "op": "get", "ref": playlist}))
    request = steps.add("is.workflow.actions.detect.dictionary", "Dictionary", WFInput=raw)
    native = steps.run("Spotify Catalog", request)
    kind = steps.add("getitemtype", "Type", WFInput=native)
    lines.append(steps.js(ARG + 'if (parameter !== "Dictionary") throw new Error("Expected Dictionary, got " + parameter);'
                          'return "Native Dictionary input and output";', kind))
    check(call("get", ref=playlist), 'r.item?.title === "Upbeat Apoplexy" && r.item.coverage?.identifiedCount > 0',
          "Recovered the shared playlist and its coverage")
    check(call("search", q="Tom Cardy", kinds=["track"]), f'r.items.some(x => x.ref === "{track}")',
          "Found the track by artist offline")
    check(call("related", ref=track, relation="album"), f'r.items.some(x => x.ref === "{album}")',
          "Followed the track to its album")
    check(call("ensure", ref=album, fields=["releaseDate"], network=True),
          'r.item?.releaseDate?.startsWith("2022-12-09") && !r.missing?.length', "Found the album release date")
    check(call("format", ref=playlist, **{"as": "embedHtml"}), 'r.value?.includes("/embed/playlist/31A9RawDFbaOtuuWVLbUzz")',
          "Formatted the playlist iframe")
    exported = call("export")
    restore = steps.js(ARG + 'return JSON.stringify({v: 1, op: "import", reply: "json", backup: parameter});', exported)
    check(steps.run("Spotify Catalog", restore), 'r.status === "imported" && r.added === 0', "Replayed the JSON backup")
    selected = steps.run("Find Spotify Item", text_value(track))
    uri = steps.key(selected, "uri")
    lines.append(steps.js(ARG + f'if (parameter !== "{track}") throw new Error("Find returned " + parameter);'
                          'return "Selected the exact track without a picker";', uri))
    lines.append(steps.js(catalog_source() + '''
const times = [];
let size, coverage;
for (let i = 0; i < 3; i++) {
  const start = Date.now();
  const view = new SpotifyCatalog(new CatalogFiles()).view;
  view.search({q: "Tom Cardy", kinds: ["track"]});
  times.push(Date.now() - start);
  size = view.resources.size;
  coverage = view.get("spotify:playlist:31A9RawDFbaOtuuWVLbUzz").coverage;
}
return size + " resources. Cold replay + search: " + times.join(", ") + " ms. Playlist: " +
  coverage.identifiedCount + " identified of " + coverage.reportedTotal + " reported.";''', uri))
    summary = {"WFSerializationType": "WFTextTokenString", "Value": {
        "string": "\n".join("\ufffc" for _ in lines),
        "attachmentsByRange": {"{%d, 1}" % (2 * i): line["Value"] for i, line in enumerate(lines)},
    }}
    steps.append(action("showresult", Text=summary))
    return package("Verify Spotify Catalog", steps)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Destination for the signed Verify Spotify Catalog.shortcut")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / "check.shortcut"
        source.write_bytes(plistlib.dumps(device_check(), fmt=plistlib.FMT_BINARY, sort_keys=False))
        subprocess.run(["shortcuts", "sign", "--mode", "anyone", "--input", str(source),
                        "--output", str(args.output)], check=True)
