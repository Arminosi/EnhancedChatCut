import time
import uuid
from pathlib import Path

from . import plain
from .blueprint import FIELDS, summary
from .desktop import discover
from .native import inspect_native, versions
from .state import HOME, config, save_config
from .transaction import revision, version
from .vision import package, require
from .vision import snapshot as capture_frame


def bind(project, media, edit=False, profile="12.0.0.15020", hwnd=None, snapshot=False):
    project = Path(project).resolve(strict=True)
    media = Path(media).resolve(strict=True)
    require(
        project.is_dir()
        and media.is_dir()
        and not any(str(p).startswith(chr(92) * 2) for p in [project, media]),
        "PERMISSION_DENIED",
        "Local directories required",
    )
    native = (project / "draft_content.json").is_file() or (
        project / "draft_info.json"
    ).is_file()
    c = dict(
        project=str(project),
        media=str(media),
        version=profile,
        session_id=uuid.uuid4().hex,
        access="edit" if edit else "read",
        format="native" if native else "blueprint",
    )
    if snapshot:
        from .transaction import observe

        require(not edit, "READ_ONLY", "Current Blueprint snapshot is read-only")
        c["format"] = "snapshot"
        observe(c)
    elif native:
        info = inspect_native(project)
        if info.get("project_id"):
            c["project_id"] = info["project_id"]
        if (
            info["timeline_content"] == "plain"
            and not (project / "Timelines").exists()
            and info.get("profile") == plain.PROFILE
        ):
            c.update(format="plain", version=plain.PROFILE)
        elif info.get("profile") in (plain.PROFILE_V12, plain.PROFILE_MACOS):
            c.update(format="native", version=info["profile"])
        elif info["timeline_content"] == "plain" and not (project / "Timelines").exists():
            try:
                plain.summary(plain.primary_draft_file(project).read_bytes())
                c.update(format="plain", version=plain.PROFILE)
            except Exception:
                if edit:
                    raise
        if edit:
            require(
                c["format"] == "plain"
                or (
                    c["format"] == "native"
                    and info["timeline_content"] in ("encrypted_json", "plain")
                    and info.get("profile") in (plain.PROFILE_V12, plain.PROFILE_MACOS)
                ),
                "READ_ONLY",
                "Opaque or unverified project",
            )
            plain.check_copy(project, allow_timelines=(c["format"] == "native"))
            require(version(c), "UNSUPPORTED_VERSION", "No tested profile")
    else:
        require(
            (project / "target_draft.xml").is_file(),
            "INVALID_PROJECT",
            "Missing target_draft.xml",
        )
        summary(revision(c)[1])
        if edit:
            require(
                version(c), "UNSUPPORTED_VERSION", "Profile unknown or version mismatch"
            )
    if hwnd:
        wins = [w for w in discover() if w["hwnd"] == hwnd and w["version"] == profile]
        layout = package(profile, wins[0]["dpi"]) if wins else None
        require(
            len(wins) == 1 and layout and wins[0]["dpi"] == layout.cfg["dpi"],
            "UNSUPPORTED_VERSION",
            "No calibrated profile",
        )
        im = capture_frame(hwnd)
        layout.validate(im)
        layout.roi(im)
        c["preview"] = dict(
            hwnd=hwnd,
            dpi=wins[0]["dpi"],
            version=profile,
            pid=wins[0]["pid"],
            started=wins[0]["started"],
            title=layout.title(im),
        )
    save_config(c)
    return c


def capabilities(c):
    native_editable = c["format"] == "native" and c["version"] in (
        plain.PROFILE_V12,
        plain.PROFILE_MACOS,
    )
    edit = (
        (c["format"] in ("plain", "blueprint") or native_editable)
        and c["access"] == "edit"
        and not (HOME / "PAUSE").exists()
        and version(c)
    )
    if edit and c["format"] in ("plain", "native"):
        try:
            plain.check_copy(
                Path(c["project"]), allow_timelines=(c["format"] == "native")
            )
        except Exception:
            edit = False
    return dict(
        format=c["format"],
        profile=c["version"],
        access=c["access"],
        file_edit=edit,
        actions=fields_as_lists(c) if edit else {},
        draft_codec="aes-256-gcm-v1" if c["format"] == "native" else "plain",
        native_write=False,
        native_apply="HOST_AUTH_REQUIRED",
        keyboard_mouse=False,
        preview_current="preview" in c and not (HOME / "PAUSE").exists(),
        preview_seek=False,
        watch=True,
        ai_task_submission=False,
        version_profiles=versions(),
    )


def fields_as_lists(c):
    return {
        k: sorted(v | {"id", "op"})
        for k, v in (
            plain.FIELDS if c["format"] in ("plain", "native") else FIELDS
        ).items()
    }


def current(c):
    require(
        c == config() and not (HOME / "PAUSE").exists(),
        "USER_OVERRIDE",
        "Capture paused or binding changed",
    )
    p = c.get("preview")
    require(p, "PERMISSION_DENIED", "No local capture permission")
    match = [
        w
        for w in discover()
        if all(w[k] == p[k] for k in ("hwnd", "pid", "started"))
        and w["version"] == p["version"]
    ]
    require(
        len(match) == 1 and not match[0]["minimized"], "PREVIEW_STALE", "Window changed"
    )
    layout = package(p["version"], p["dpi"])
    require(match[0]["dpi"] == layout.cfg["dpi"], "LAYOUT_CHANGED", "DPI differs")
    im = capture_frame(p["hwnd"])
    layout.validate(im, p["title"])
    require(
        c == config() and not (HOME / "PAUSE").exists(),
        "USER_OVERRIDE",
        "Capture paused or binding changed",
    )
    return dict(
        source="WGC",
        observed_at=time.time(),
        frame_30fps=layout.frame(im),
        sync="unverified",
    ), layout.roi(im)
