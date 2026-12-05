#!/usr/bin/env python3
"""Map the integration metadata in an installed Spotify iOS bundle."""

import argparse
import csv
import hashlib
import json
import mmap
import plistlib
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_BUNDLE = Path("/Applications/Spotify.app/Wrapper/Spotify.app")
INFO_KEYS = (
    "CFBundleIdentifier", "CFBundleShortVersionString", "CFBundleVersion",
    "CFBundleExecutable", "DTPlatformName", "DTSDKName", "MinimumOSVersion",
    "CFBundleURLTypes", "LSApplicationQueriesSchemes", "NSUserActivityTypes",
    "branch_universal_link_domains", "UISupportedExternalAccessoryProtocols",
    "UIBackgroundModes", "NSExtension",
)
ENTITLEMENT_KEYS = (
    "application-identifier", "com.apple.developer.associated-domains",
    "com.apple.developer.siri", "com.apple.developer.carplay-audio",
    "com.apple.security.application-groups",
)
RESOURCE_FILES = (
    "fallback.urimap", "Intents.intentdefinition", "Services.plist",
    "Metadata.appintents/extract.actionsdata", "Metadata.appintents/version.json",
    "minno-bridge.js.template", "genui-bridge.js.template",
    "en.lproj/AppIntentVocabulary.plist", "en.lproj/AppIntents_AppIntentsSystemImpl.strings",
    "en.lproj/AppIntents_SiriIntents.strings", "en.lproj/AppShortcuts.strings",
    "en.lproj/Intents.strings",
)
SYMBOL_ROW = re.compile(r"^\s+0x[\da-fA-F]+\s+(\S+)(.*)$")
SYMBOL_HEADING = re.compile(r"\[([^\]]+)\]:$")
IMPORT_RELEVANCE = re.compile(
    r"MPNowPlaying|MPRemoteCommand|MPMediaItemProperty|NSUserActivity|"
    r"IN(PlayMedia|SearchForMedia|UpdateMediaAffinity|SendMessage)|"
    r"WK(WebView|ScriptMessage|UserContent)|FromURL|AppRemote|AppProtocol"
)
ROUTING_LITERALS = (
    "x-callback-url", "x-success", "x-cancel", "x-error", "getPlayerState",
    "getPlaybackState", "spotify:now-playing", "spotify-action://",
)


def run(*args, input=None):
    return subprocess.run(args, input=input, capture_output=True, check=True).stdout


def load_plist(path):
    return plistlib.loads(path.read_bytes())


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def write_tsv(path, header, rows):
    with path.open("w", encoding="utf-8", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(header)
        writer.writerows(rows)


def inventory_bundles(bundle):
    paths = [bundle, *bundle.glob("Frameworks/*.framework"), *bundle.rglob("*.appex"),
             *bundle.glob("Watch/*.app")]
    entries = {}
    for path in sorted(paths):
        info = load_plist(path / "Info.plist")
        entry = {key: info[key] for key in INFO_KEYS if key in info}
        entitlements = run("/usr/bin/codesign", "-d", "--entitlements", "-", "--xml", str(path))
        if entitlements:
            selected = plistlib.loads(entitlements)
            entry["entitlements"] = {
                key: selected[key] for key in ENTITLEMENT_KEYS if key in selected
            }
        entries[path.relative_to(bundle).as_posix()] = entry
    return entries


def fingerprint(bundle, bundle_entries, ipa_path):
    names = set(RESOURCE_FILES)
    for relative, entry in bundle_entries.items():
        names.add((Path(relative) / "Info.plist").as_posix())
        names.add((Path(relative) / entry["CFBundleExecutable"]).as_posix())
    fingerprints = {}
    for name in sorted(names):
        with (bundle / name).open("rb") as stream:
            fingerprints[name] = {"sha256": hashlib.file_digest(stream, "sha256").hexdigest()}
    if ipa_path is None:
        return fingerprints
    with ZipFile(ipa_path) as ipa:
        prefix, = [
            n.removesuffix("Info.plist") for n in ipa.namelist()
            if n.startswith("Payload/") and n.count("/") == 2 and n.endswith(".app/Info.plist")
        ]
        for name, value in fingerprints.items():
            try:
                with ipa.open(prefix + name) as stream:
                    value["ipa_sha256"] = hashlib.file_digest(stream, "sha256").hexdigest()
            except KeyError:
                value["ipa_sha256"] = None
            value["ipa_matches"] = value["sha256"] == value["ipa_sha256"]
    return fingerprints


def describe_binary(path):
    architectures = run("/usr/bin/lipo", "-archs", str(path)).decode().split()
    layouts = {}
    for architecture in architectures:
        output = run("/usr/bin/otool", "-arch", architecture, "-l", str(path)).decode()
        encryption = re.search(r"cryptoff (\d+)\s+cryptsize (\d+)\s+cryptid (\d+)", output)
        cryptoff, cryptsize, cryptid = map(int, encryption.groups()) if encryption else (0, 0, 0)
        sections = []
        for match in re.finditer(
            r"sectname (\S+)\s+segname (\S+)\s+addr (0x[\da-f]+)\s+"
            r"size (0x[\da-f]+)\s+offset (\d+)", output
        ):
            section, segment, _, size, offset = match.groups()
            if section not in {"__text", "__cstring", "__objc_methlist", "__objc_methname",
                               "__objc_classname", "__objc_methtype", "__swift5_fieldmd",
                               "__swift5_reflstr", "__swift5_typeref"}:
                continue
            size, offset = int(size, 16), int(offset)
            overlap = cryptid and offset < cryptoff + cryptsize and cryptoff < offset + size
            sections.append({"segment": segment, "section": section, "size": size,
                             "file_offset_in_slice": offset, "overlaps_encryption": bool(overlap)})
        layouts[architecture] = {
            "encryption": {"cryptoff": cryptoff, "cryptsize": cryptsize, "cryptid": cryptid},
            "sections": sections,
        }
    description = {"architectures": layouts}
    if len(architectures) == 1:
        with path.open("rb") as stream, mmap.mmap(stream.fileno(), 0, access=mmap.ACCESS_READ) as binary:
            if binary[:4] == b"\xcf\xfa\xed\xfe":
                region = layouts[architectures[0]]["encryption"]
                start, end = region["cryptoff"], region["cryptoff"] + region["cryptsize"]
                readable = [(0, start), (end, len(binary))] if region["cryptid"] else [(0, len(binary))]
                description["readable_literal_matches"] = [
                    literal for literal in ROUTING_LITERALS
                    if any(binary.find(literal.encode(), begin, stop) != -1 for begin, stop in readable)
                ]
    return description


def symbols(bundle, binaries):
    records = []
    for name, description in binaries.items():
        output = run("xcrun", "dyld_info", "-exports", "-imports", str(bundle / name)).decode()
        for line in output.splitlines():
            architecture_match = SYMBOL_HEADING.search(line)
            if architecture_match:
                architecture = architecture_match.group(1)
            elif line.strip() in {"-exports:", "-imports:"}:
                kind = line.strip()[1:-2]
            else:
                row = SYMBOL_ROW.match(line)
                if row is None:
                    continue
                symbol, annotation = row.groups()
                counts = description["architectures"][architecture]
                counts[kind + "_count"] = counts.get(kind + "_count", 0) + 1
                if kind == "export" or IMPORT_RELEVANCE.search(symbol):
                    annotation = annotation.strip() if kind == "import" else ""
                    records.append((name, architecture, kind, symbol, annotation))
    names = "\n".join(record[3] for record in records) + "\n"
    demangled = run("/usr/bin/swift", "demangle", "--compact", input=names.encode())
    return [(*record, signature) for record, signature in zip(
        records, demangled.decode().splitlines(), strict=True
    )]


def bridge_methods(path, object_name):
    source = path.read_text(encoding="utf-8")
    table, = re.findall(r"^  const methods = \{\n(.*?)^  \};", source, re.M | re.S)
    inline = list(re.finditer(r"^    (\w+):[ \t]*(.*)", table, re.M))
    entries = [
        (match.group(1), table[match.start():inline[index + 1].start()] if index + 1 < len(inline)
         else table[match.start():], False)
        for index, match in enumerate(inline)
    ]
    entries.extend((name, body, True) for name, body in re.findall(
        r"^    methods\.(\w+)\s*=\s*\{(.*?)^    \};", source, re.M | re.S
    ))
    methods = {}
    for name, code, conditional in entries:
        params = re.search(r"params:\s*\[([^\]]*)\]", code.splitlines()[0])
        handler = re.search(r"handler:\s*function\s*\(([^)]*)\)", code)
        args = params.group(1) if params else handler.group(1) if handler else ""
        methods[name] = {
            "parameters": [p.strip(" '\"") for p in args.split(",") if p.strip()],
            "return": "Promise" if "async: true" in code.splitlines()[0] else "fire-and-forget",
        }
        if conditional:
            methods[name]["conditional"] = True
    for name in ("getBridgeVersion", "getCapabilities"):
        if not re.search(rf"^    {name}:\s*function \(\)", source, re.M):
            raise ValueError(f"Missing bridge introspection method {name} in {path}")
        methods[name] = {"parameters": [], "return": "synchronous"}
    return {"object": f"window.{object_name}", "methods": methods}


def universal_links(app_id, associated_domains):
    def fetch(host):
        source = f"https://{host}/.well-known/apple-app-site-association"
        try:
            with urlopen(source, timeout=8) as response:
                data = json.load(response)
                final_url = response.geturl()
        except (URLError, ValueError, TimeoutError) as error:
            return host, {"source": source, "error": str(error)}
        rules = data.get("applinks", {}).get("details", [])
        return host, {
            "source": source,
            "final_url": final_url,
            "rules_for_signed_app": [
                rule for rule in rules
                if rule.get("appID") == app_id or app_id in rule.get("appIDs", [])
            ],
        }

    hosts = [value.removeprefix("applinks:") for value in associated_domains
             if value.startswith("applinks:")]
    with ThreadPoolExecutor(max_workers=8) as pool:
        return {"application_identifier": app_id, "domains": dict(pool.map(fetch, hosts))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, default=DEFAULT_BUNDLE)
    parser.add_argument("--ipa", type=Path, help="Compare relevant bundle files to this IPA")
    parser.add_argument("--output", type=Path, default=ROOT / "map")
    parser.add_argument("--fetch-universal-links", action="store_true",
                        help="Read the current HTTPS association files for declared applinks domains")
    args = parser.parse_args()
    bundle = args.bundle.expanduser().resolve()
    output = args.output.expanduser()

    bundles = inventory_bundles(bundle)
    binaries = {
        (Path(relative) / entry["CFBundleExecutable"]).as_posix():
            describe_binary(bundle / relative / entry["CFBundleExecutable"])
        for relative, entry in bundles.items()
    }
    symbol_rows = symbols(bundle, binaries)
    routes = load_plist(bundle / "fallback.urimap")
    strings = {
        Path(name).stem: json.loads(run("/usr/bin/plutil", "-convert", "json", "-o", "-", str(bundle / name)))
        for name in RESOURCE_FILES if name.endswith(".strings")
    }
    manifest = {
        "bundles": bundles,
        "source_files": fingerprint(bundle, bundles, args.ipa),
        "fallback_routes": dict(sorted(routes.items())),
        "modern_intents": json.loads((bundle / "Metadata.appintents/extract.actionsdata").read_bytes()),
        "modern_intent_metadata_version": json.loads((bundle / "Metadata.appintents/version.json").read_bytes()),
        "legacy_intents": load_plist(bundle / "Intents.intentdefinition"),
        "english_localizations": strings,
        "english_sirikit_vocabulary": load_plist(bundle / "en.lproj/AppIntentVocabulary.plist"),
        "services": load_plist(bundle / "Services.plist"),
        "webview_bridges": {
            name: bridge_methods(bundle / name, object_name)
            for name, object_name in (("minno-bridge.js.template", "minnoNative"),
                                      ("genui-bridge.js.template", "genUiNative"))
        },
        "binaries": binaries,
    }
    output.mkdir(parents=True, exist_ok=True)
    write_json(output / "inventory.json", manifest)
    write_tsv(output / "fallback-routes.tsv", ("input", "destination"), sorted(routes.items()))
    write_tsv(output / "readable-symbols.tsv",
              ("binary", "architecture", "kind", "symbol", "annotation", "signature"), symbol_rows)

    if args.fetch_universal_links:
        entitlements = bundles["."]["entitlements"]
        snapshot = universal_links(entitlements["application-identifier"],
                                   entitlements["com.apple.developer.associated-domains"])
        write_json(output / "universal-links.json", snapshot)


if __name__ == "__main__":
    main()
