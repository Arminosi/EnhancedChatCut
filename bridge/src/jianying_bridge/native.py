"""Diagnostics, native encrypted draft inspection, and authorized Lyra Blueprint calls."""

import json
import subprocess
import tempfile
import uuid
from pathlib import Path

from . import crypto, plain
from .desktop import discover, psutil
from .state import stable
from .vision import digest, require


def versions():
    root = Path(__file__).parent / "capabilities"
    return {
        p.parent.name: json.loads(p.read_text(encoding="utf8"))
        for p in root.glob("*/components.json")
    }


def _decode_file_kind(raw):
    try:
        plain_bytes, encrypted = crypto.decode(raw)
        value = json.loads(plain_bytes.decode("utf-8-sig"))
        return ("encrypted_json" if encrypted else "json"), value
    except (ValueError, UnicodeError, AttributeError):
        return "opaque", None


def _content_file(folder):
    for name in ("draft_content.json", "draft_info.json"):
        p = folder / name
        if p.is_file():
            return p
    return folder / "draft_content.json"


def inspect_native(folder):
    data = {
        "format": "native",
        "snapshot_status": "partial",
        "timeline_content": "unknown",
        "timelines": [],
    }
    parts = []
    timeline_raws = {}
    project = folder / "Timelines/project.json"
    if project.exists():
        require(
            project.resolve().is_relative_to(folder.resolve()),
            "PERMISSION_DENIED",
            "Unexpected project link",
        )
        src = stable(project)
        parts.append(digest(src))
        doc = json.loads(src)
        data.update(project_id=doc["id"], main=doc["main_timeline_id"])
        for t in doc["timelines"]:
            tid = t["id"]
            require(
                str(uuid.UUID(tid)).upper() == tid.upper(),
                "INVALID_PROJECT",
                "Invalid timeline ID",
            )
            path = _content_file(folder / "Timelines" / tid)
            require(
                path.resolve().is_relative_to(folder.resolve()),
                "PERMISSION_DENIED",
                "Invalid timeline path",
            )
            if path.is_file():
                raw_tl = stable(path)
                fp = digest(raw_tl)
                timeline_raws[tid] = raw_tl
            else:
                fp = None
            data["timelines"].append(dict(id=tid, name=t["name"], fingerprint=fp))
            parts.append(str(fp))

    root_content_raw = None
    for name in [
        "draft_content.json",
        "draft_info.json",
        "draft_meta_info.json",
        "timeline_layout.json",
    ]:
        p = folder / name
        if not p.is_file():
            continue
        require(
            p.resolve().parent == folder.resolve(),
            "PERMISSION_DENIED",
            "Unexpected link",
        )
        raw = stable(p)
        parts.append(digest(raw))
        kind, value = _decode_file_kind(raw)
        data[name] = kind
        if name == "timeline_layout.json" and isinstance(value, dict):
            data["active"] = value.get("activeTimeline")
        elif name == "draft_meta_info.json" and isinstance(value, dict):
            if value.get("draft_id"):
                data["draft_id"] = value["draft_id"]
            if value.get("draft_name"):
                data["draft_name"] = value["draft_name"]
        elif name in ("draft_content.json", "draft_info.json") and root_content_raw is None:
            root_content_raw = raw

    require(
        "draft_content.json" in data or "draft_info.json" in data,
        "INVALID_PROJECT",
        "Missing draft content",
    )

    active_id = data.get("active") or data.get("main")
    target_raw = timeline_raws.get(active_id) or root_content_raw
    if target_raw is not None:
        kind, value = _decode_file_kind(target_raw)
        if kind in ("json", "encrypted_json") and isinstance(value, dict):
            parsed = plain.summary(target_raw, allow_unverified_read=True)
            data.update(parsed)
            data["timeline_content"] = "plain" if kind == "json" else "encrypted_json"
            data["snapshot_status"] = "saved_draft"

    data["revision"] = digest("|".join(parts).encode())
    return data


def lyra():
    import sys

    wins = discover()
    require(
        len(wins) == 1,
        "NO_ACTIVE_PROJECT",
        "One Jianying window required for native CLI",
    )
    version = wins[0]["version"]
    config = versions().get(version, {})
    exe_name = "lyra-cli.exe" if sys.platform == "win32" else "lyra-cli"
    cli = Path(psutil.Process(wins[0]["pid"]).exe()).parent / exe_name
    require(
        cli.is_file() and digest(cli.read_bytes()) == config.get("lyra_sha256"),
        "UNSUPPORTED_VERSION",
        "Unverified vendor executable",
    )
    return cli


def command(args, cwd):
    run = subprocess.run(
        [str(lyra()), *args],
        cwd=cwd,
        capture_output=True,
        timeout=90,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        stdin=subprocess.DEVNULL,
    )
    try:
        reply = json.loads(run.stdout or run.stderr)
    except (ValueError, UnicodeError):
        reply = {}
    if reply.get("err_code") == -100015:
        require(
            False,
            "HOST_AUTH_REQUIRED",
            "Jianying denied external process. Run in the vendor-authorized host.",
        )
    require(
        run.returncode == 0 and reply.get("err_code") == 0,
        "NATIVE_ERROR",
        "Missing or unsuccessful Lyra receipt. Do not replay writes.",
    )
    return reply


def host_check():
    with tempfile.TemporaryDirectory() as tmp:
        return command(
            ["draft", "blueprint", "schema", "query", "all", "--output", "rules"], tmp
        ).get("err_code")


def native_plan(workspace):
    # Validation only. Host must own the workspace and supply normal authorization.
    with tempfile.TemporaryDirectory() as tmp:
        receipt = Path(tmp) / "plan.json"
        return command(
            [
                "draft",
                "blueprint",
                "plan",
                "--workspace",
                str(workspace),
                "--output",
                str(receipt),
            ],
            workspace.parent,
        )
