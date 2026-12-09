#!/usr/bin/env python3
"""Fail the build when the merged manifest exports a component nobody justified.

Libraries merge their own components into the release manifest - Firebase, Play Services and
LiveKit all do - so the source manifest is not the answer to "what can another app start?".
This reads the merged file and compares it with an explicit allowlist, so a new dependency that
starts exporting something has to be justified in a diff instead of being discovered later.

Usage: manifest-exported-guard.py <merged-AndroidManifest.xml> <allowlist.txt>
Exit 0 when every exported component is listed, 1 otherwise (and 2 on a usage/parse error).
"""
import sys
import xml.etree.ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"
COMPONENTS = ("activity", "activity-alias", "service", "receiver", "provider")


def load_allowlist(path):
    allowed = {}
    with open(path, encoding="utf-8") as handle:
        for line in handle:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            name, _, reason = line.partition("|")
            name = name.strip()
            if not name:
                continue
            allowed[name] = reason.strip()
    return allowed


def exported_components(tree):
    root = tree.getroot()
    app = root.find("application")
    if app is None:
        return []
    found = []
    for kind in COMPONENTS:
        for node in app.findall(kind):
            if node.get(ANDROID + "exported") != "true":
                continue
            found.append(
                (
                    kind,
                    node.get(ANDROID + "name") or "<unnamed>",
                    node.get(ANDROID + "permission") or "",
                )
            )
    return sorted(found)


def main(argv):
    if len(argv) != 3:
        print("usage: manifest-exported-guard.py <merged manifest> <allowlist>", file=sys.stderr)
        return 2
    manifest_path, allowlist_path = argv[1], argv[2]
    try:
        tree = ET.parse(manifest_path)
    except (ET.ParseError, OSError) as error:
        print(f"manifest-exported-guard: cannot read {manifest_path}: {error}", file=sys.stderr)
        return 2
    allowed = load_allowlist(allowlist_path)
    exported = exported_components(tree)
    print(f"Exported components in {manifest_path}: {len(exported)}")
    for kind, name, permission in exported:
        reason = allowed.get(name)
        mark = "ok  " if reason else "NEW "
        guard = f"  [permission={permission}]" if permission else "  [no permission guard]"
        print(f"  {mark} {kind:14s} {name}{guard}" + (f"  # {reason}" if reason else ""))
    unexpected = [f"{kind} {name}" for kind, name, _ in exported if name not in allowed]
    if unexpected:
        print("\nExported but not in the allowlist:", file=sys.stderr)
        for item in unexpected:
            print(f"  {item}", file=sys.stderr)
        print(
            "\nAdd each one to the allowlist with a one-line reason, or stop exporting it.",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
