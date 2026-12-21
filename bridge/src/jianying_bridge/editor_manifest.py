"""Local desktop interchange for an already authorized working copy.

This projection never opens referenced media. Paths are hints for the desktop
file picker and must not be forwarded to the renderer or remote agents.
"""
import json

from . import plain
from . import transaction as tx
from .vision import require


def _pick(row, *keys):
    return {k: row[k] for k in keys if k in row}


def _index(doc):
    return {
        row["id"]: row
        for group in doc.get("materials", {}).values()
        if isinstance(group, list)
        for row in group
        if isinstance(row, dict) and row.get("id")
    }


def _segment(s, material, refs):
    target = s["target_timerange"]
    src = s.get("source_timerange") or {}
    kind = material.get("type")
    item = dict(
        id=s["id"],
        asset_id=s["material_id"],
        kind=kind,
        timeline_start_us=target.get("start", 0),
        timeline_duration_us=target["duration"],
        source_range=dict(start=src.get("start", 0), duration=src["duration"]) if src else None,
        volume=s.get("volume", 1),
        speed=s.get("speed", 1),
        visible=s.get("visible", True),
        render_index=s.get("render_index", 0),
        keyframes=s.get("common_keyframes") or [],
        placement=_pick(s.get("clip") or {}, "scale", "transform", "rotation", "alpha", "flip"),
    )
    child = next((r for r in refs if r.get("type") == "combination" and r.get("draft")), None)
    if child:
        item["child"] = child["id"]
    elif kind in plain.MEDIA_KINDS or kind == "sticker":
        item["media_path"] = material.get("path", "")
    if kind in ("text", "subtitle"):
        content = json.loads(material["content"])
        item.update(text=content["text"], origin=plain.subtitle_origin(material))
        style = (content.get("styles") or [{}])[0]
        colors = (style.get("fill") or {}).get("content", {})
        item["style"] = dict(
            size=style.get("size", material.get("font_size")),
            alpha=material.get("global_alpha", 1),
            color=(colors.get("solid") or {}).get("color"),
            gradient=(colors.get("gradient") or {}).get("color"),
            bold=style.get("bold", False),
        )
    if kind == "video_effect":
        item["effect"] = dict(
            name=material.get("name"),
            params={p["name"]: p.get("value", 0) for p in material.get("adjust_params", []) if p.get("name")},
        )
    for r in refs:
        if r.get("type") == "audio_fade":
            item["audio_fade"] = _pick(r, "fade_in_duration", "fade_out_duration")
        if r.get("type") == "mask":
            item["mask"] = dict(name=r.get("name"), **_pick(r.get("config") or {}, "width", "height", "centerX", "centerY", "rotation"))
            path = r.get("contour_path") or {}
            if path.get("closure"):
                item["mask"]["points"] = [
                    dict(x=p["anchor"].get("x", 0), y=p["anchor"].get("y", 0))
                    for p in path.get("coutour_path", []) if p.get("anchor")
                ]
        if r.get("type") == "sticker_animation":
            item["animations"] = [_pick(a, "name", "type", "start", "duration") for a in r.get("animations", [])]
    return item


def project_view(doc):
    # Subdrafts can reference siblings in the outer material table.
    library = _index(doc)
    timelines = {}
    visiting = set()

    def visit(d, key, depth):
        require(depth <= 16 and key not in visiting, "INVALID_PROJECT", "Invalid timeline graph")
        if key in timelines:
            return
        visiting.add(key)
        local = _index(d)
        tracks, items = [], []
        for track in d.get("tracks", []):
            tracks.append(dict(id=track["id"], kind=track["type"], name=track.get("name"),
                               muted=bool((track.get("attribute") or 0) & 1)))
            for segment in track.get("segments", []):
                refs = [local.get(k) or library.get(k) or {} for k in segment.get("extra_material_refs", [])]
                row = _segment(segment, local[segment["material_id"]], refs)
                row["track_id"] = track["id"]
                if row.get("child"):
                    child = next(r for r in refs if r.get("id") == row["child"])
                    visit(child["draft"], row["child"], depth + 1)
                items.append(row)
        timelines[key] = dict(
            name=d.get("name") or "剪映序列", fps=d.get("fps") or doc.get("fps", 30),
            canvas=d.get("canvas_config") or doc.get("canvas_config"),
            duration_us=d.get("duration"), tracks=tracks, segments=items,
        )
        visiting.remove(key)

    visit(doc, "main", 0)
    main = timelines.pop("main")
    return dict(main=main, children=timelines)


def editor_manifest(c):
    require(c["format"] in ("plain", "native"), "UNSUPPORTED_VERSION")
    tx.writable(c)
    revision, raw, _ = tx.revision(c)
    return dict(revision=revision, **project_view(plain.parse(raw)))
