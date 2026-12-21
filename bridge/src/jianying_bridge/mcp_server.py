from functools import wraps
from pathlib import Path

import cv2
from mcp.server.fastmcp import FastMCP, Image

from . import media
from . import transaction as tx
from .capture import BridgeError
from .service import capabilities, current
from .state import HOME, config, page
from .vision import require

server = FastMCP("jianying_bridge")


def tool(name):
    def wrap(f):
        @wraps(f)
        def run(*args, **kwargs):
            try:
                return f(*args, **kwargs)
            except BridgeError as e:
                return {"error": e.code, "reason": str(e)}
            except Exception as e:
                return {
                    "error": "INVALID_INPUT_OR_IO",
                    "reason": type(e).__name__,
                    "recovery": "Inspect local status/history before retrying",
                }

        if name == "project.wait_change":
            import asyncio

            @wraps(f)
            async def poll(*args, **kwargs):
                return await asyncio.to_thread(run, *args, **kwargs)

            return server.tool(name=name, structured_output=False)(poll)
        return server.tool(name=name, structured_output=False)(run)

    return wrap


@tool("session.connect")
def connect():
    """Return only the local operator's bound workspace."""
    c = config()
    result = tx.observe(c)
    return dict(
        session_id=c["session_id"],
        project=Path(c["project"]).name,
        revision=result["revision"],
        capabilities=capabilities(c),
    )


@tool("session.capabilities")
def caps():
    return capabilities(config())


@tool("project.wait_change")
def wait_change(cursor: str = "", timeout_ms: int = 10000, preview: bool = False):
    """Get an initial snapshot or wait for a saved revision or optional preview change. Pass back cursor with the same preview flag. A timeout contains no frame."""
    from .live import Monitor

    data, img = Monitor(config(), preview).wait(cursor, timeout_ms)
    return [data, image(img)] if img is not None else data


@tool("project.summary")
def summary():
    data = tx.observe(config())
    if "segments" in data:
        data["segment_count"] = len(data.pop("segments"))
    return data


@tool("timeline.query")
def timeline(
    start_us: int,
    end_us: int,
    track_ids: list[str] | None = None,
    cursor: int = 0,
    limit: int = 50,
):
    data = tx.observe(config())
    require("segments" in data, "HOST_AUTH_REQUIRED", "Saved timeline unavailable")
    return dict(
        revision=data["revision"],
        **page(data["segments"], start_us, end_us, track_ids, cursor, limit),
    )


@tool("object.inspect")
def inspect_objects(ids: list[str]):
    rows = tx.observe(config()).get("segments", [])
    found = [r for r in rows if r["id"] in ids]
    require(0 < len(ids) <= 50 and len(found) == len(ids))
    return {"items": found}


@tool("subtitle.list_cues")
def cues():
    data = tx.observe(config())
    require("segments" in data, "HOST_AUTH_REQUIRED", "Subtitle list unavailable")
    items = [r for r in data["segments"] if r["kind"] == "subtitle"][:100]
    origins = {r.get("origin", "unknown") for r in items}
    origin = (
        next(iter(origins))
        if len(origins) == 1
        else ("mixed" if origins else "unknown")
    )
    return {
        "items": items,
        "origin": origin,
    }


@tool("transaction.plan")
def plan(expected_revision: str, actions: list[dict]):
    """Validate changes to the bound working file. Consult session.capabilities for fields."""
    return tx.plan(config(), expected_revision, actions)


@tool("transaction.apply")
def apply(plan_id: str):
    """Commit one file plan. Does not apply to the native editor."""
    return tx.apply(config(), plan_id)


@tool("transaction.rollback")
def rollback(transaction_id: str):
    return tx.apply(config(), transaction_id, True)


@tool("transaction.history")
def history():
    return {"transactions": tx.history(config())}


@tool("session.pause")
def pause():
    HOME.mkdir(parents=True, exist_ok=True)
    (HOME / "PAUSE").touch()
    return {"paused": True}


@tool("media.list")
def list_media(cursor: int = 0, limit: int = 50):
    """List names in the locally allowed media directory. No recursion."""
    root = Path(config()["media"])
    require(
        root.resolve() == root and 0 <= cursor and 1 <= limit <= 100,
        "INVALID_ARGUMENT",
        "Invalid media query",
    )
    rows = sorted(
        p.name
        for p in root.iterdir()
        if not p.is_symlink()
        and p.suffix.lower() in media.EXT
        and p.is_file()
        and p.stat().st_nlink == 1
    )
    return {
        "filenames": rows[cursor : cursor + limit],
        "cursor": cursor + limit if len(rows) > cursor + limit else None,
    }


@tool("media.query")
def query(filename: str):
    return media.query(Path(config()["media"]), filename)


def image(frame):
    return Image(data=cv2.imencode(".jpg", frame)[1].tobytes(), format="jpeg")


@tool("media.frames")
def frames(filename: str, pts_us: list[int], size: int = 640):
    """Source frames only, independent of native timeline composition."""
    require(1 <= len(pts_us) <= 9, "INVALID_ARGUMENT", "1-9 timestamps required")
    root = Path(config()["media"])
    imgs = [media.extract(root, filename, t, size) for t in pts_us]
    return [{"frames": [m for m, _ in imgs]}, *[image(img) for _, img in imgs]]


@tool("preview.current")
def preview():
    meta, img = current(config())
    return [meta, image(img)]


def main():
    server.run(transport="stdio")


if __name__ == "__main__":
    main()
