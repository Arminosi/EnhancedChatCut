"""Read-only saved-state and opt-in player event stream. No AI task submission."""

import json
import time
from pathlib import Path
from xml.etree.ElementTree import ParseError

from .capture import BridgeError
from .service import current
from .state import HOME, config
from .transaction import observe
from .vision import digest, image_hash, require


def guard(c):
    require(
        config() == c and not (HOME / "PAUSE").exists(),
        "USER_OVERRIDE",
        "Binding changed or session paused",
    )
    root = Path(c["project"])
    require(
        root.resolve() == root and root.is_dir(),
        "NO_ACTIVE_PROJECT",
        "Bound directory moved",
    )


def signatures(c, timelines):
    root = Path(c["project"])
    names = {
        "native": [
            "draft_content.json",
            "draft_info.json",
            "draft_meta_info.json",
            "Timelines/project.json",
            "timeline_layout.json",
        ],
        "plain": ["draft_content.json", "draft_info.json", "draft_meta_info.json"],
        "blueprint": [
            "current_draft.xml",
            "target_draft.xml",
            "resource_map.json",
            "id_map.json",
        ],
        "snapshot": ["current_draft.xml"],
    }[c["format"]].copy()
    names.extend(f"Timelines/{row['id']}/draft_content.json" for row in timelines)
    names.extend(f"Timelines/{row['id']}/draft_info.json" for row in timelines)
    out = []
    for name in names:
        path = root / name
        require(
            path.resolve().is_relative_to(root) and not path.is_symlink(),
            "PERMISSION_DENIED",
            "Unexpected link",
        )
        try:
            s = path.stat()
            out.append((s.st_mtime_ns, s.st_size, s.st_ino))
        except FileNotFoundError:
            out.append(None)
    return out


class Monitor:
    def __init__(self, c, preview=False):
        self.c = c
        self.preview = preview
        self.state = None
        self.stamp = None
        self.timelines = []
        self.identity = c.get("project_id")

    def refresh(self):
        stamp = signatures(self.c, self.timelines)
        if self.state and stamp == self.stamp:
            return
        data = observe(self.c)
        require(
            not self.identity or self.identity == data.get("project_id"),
            "STALE_REVISION",
            "Project identity changed",
        )
        timelines = data.get("timelines", [])
        if timelines != self.timelines:
            self.timelines = timelines
            stamp = signatures(self.c, timelines)
            data = observe(self.c)
            require(
                data.get("timelines", []) == timelines,
                "DRAFT_BUSY",
                "Timeline list changed",
            )
        require(
            stamp == signatures(self.c, timelines), "DRAFT_BUSY", "Saving in progress"
        )
        self.identity = self.identity or data.get("project_id")
        require(
            not self.identity or self.identity == data.get("project_id"),
            "STALE_REVISION",
            "Project identity changed",
        )
        self.stamp = stamp
        rows = data.pop("segments", None)
        if rows is not None:
            data["segment_count"] = len(rows)
        self.state = data

    def wait(self, cursor="", timeout_ms=10000):
        require(
            0 <= timeout_ms <= 30000 and len(cursor) <= 64,
            "INVALID_ARGUMENT",
            "Timeout must be 0–30000 ms",
        )
        deadline = time.monotonic() + timeout_ms / 1000
        while True:
            guard(self.c)
            try:
                self.refresh()
            except (OSError, ValueError, BridgeError, ParseError) as e:
                if isinstance(e, BridgeError) and e.code != "DRAFT_BUSY":
                    raise
                if time.monotonic() >= deadline:
                    raise BridgeError("DRAFT_BUSY", "No stable snapshot") from e
                time.sleep(0.08)
                continue
            frame = None
            preview = None
            if self.preview:
                preview, frame = current(self.c)
                preview["pixel_hash"] = image_hash(frame)
            guard(self.c)
            token = digest(
                json.dumps(
                    [
                        self.c["session_id"],
                        self.state["revision"],
                        preview and preview["pixel_hash"],
                        preview and preview["frame_30fps"],
                    ]
                ).encode()
            )
            if token != cursor:
                return dict(
                    event="change" if cursor else "snapshot",
                    cursor=token,
                    session_id=self.c["session_id"],
                    observed_at=time.time(),
                    project=self.state,
                    project_name=Path(self.c["project"]).name,
                    preview=preview,
                ), frame
            remain = deadline - time.monotonic()
            if remain <= 0:
                return dict(
                    event="timeout",
                    cursor=cursor,
                    session_id=self.c["session_id"],
                    observed_at=time.time(),
                ), None
            time.sleep(min(0.14, remain))


def watch(c, preview=False, count=0):
    import base64

    import cv2

    require(count >= 0, "INVALID_ARGUMENT", "Invalid count")
    monitor = Monitor(c, preview)
    cursor = ""
    sent = 0
    while not count or sent < count:
        data, frame = monitor.wait(cursor)
        cursor = data["cursor"]
        if frame is not None:
            data["jpeg_base64"] = base64.b64encode(
                cv2.imencode(".jpg", frame)[1]
            ).decode("ascii")
        print(json.dumps(data, ensure_ascii=True, separators=(",", ":")), flush=True)
        sent += 1
