import json
import os
import sys
import time
from pathlib import Path

from .vision import digest, require


def default_home() -> Path:
    if os.environ.get("JYBRIDGE_HOME"):
        return Path(os.environ["JYBRIDGE_HOME"])
    if sys.platform == "win32":
        return Path(os.environ["LOCALAPPDATA"]) / "JianyingAgentBridge"
    if sys.platform == "darwin":
        return (
            Path.home()
            / "Library"
            / "Application Support"
            / "JianyingAgentBridge"
        )
    return Path.home() / ".local" / "share" / "JianyingAgentBridge"


HOME = default_home()


def stable(path):
    require(path.stat().st_size < 128 * 1024**2, "DRAFT_BUSY", "Draft too large")
    s = path.stat()
    data = path.read_bytes()
    time.sleep(0.035)
    require(
        s.st_mtime_ns == path.stat().st_mtime_ns
        and digest(data) == digest(path.read_bytes()),
        "DRAFT_BUSY",
        "File is changing",
    )
    return data


def save_config(cfg):
    HOME.mkdir(exist_ok=True, parents=True)
    tmp = HOME / "session.tmp"
    tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf8")
    tmp.replace(HOME / "session.json")


def config():
    path = HOME / "session.json"
    require(path.is_file(), "NO_ACTIVE_PROJECT", "Run jybridge bind locally")
    return json.loads(path.read_text(encoding="utf8"))


def page(items, start_us, end_us, tracks=None, cursor=0, limit=50):
    require(
        0 <= start_us < end_us and 0 <= cursor and 1 <= limit <= 100,
        "INVALID_ARGUMENT",
        "Invalid query bounds",
    )
    rows = [
        s
        for s in items
        if (not tracks or s["track_id"] in tracks)
        and s["timeline_start_us"] < end_us
        and s["timeline_start_us"] + s["timeline_duration_us"] > start_us
    ]
    return dict(
        items=rows[cursor : cursor + limit],
        cursor=cursor + limit if len(rows) > cursor + limit else None,
    )
