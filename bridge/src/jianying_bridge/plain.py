"""Local file adapter for verified 5.9.0 plaintext and 12.0.0 encrypted drafts."""

import json
import re
import shutil
import uuid
from copy import deepcopy
from pathlib import Path

from . import crypto
from .blueprint import ms, number, string
from .state import HOME, stable
from .vision import digest, require

PROFILE = "5.9.0"
PROFILE_V12 = "12.0.0.15020"
PROFILE_MACOS = "macos-draft"
SUPPORTED_PROFILES = {
    PROFILE: dict(schema=360000, new_version="110.0.0", app_version="5.9.0"),
    PROFILE_V12: dict(schema=360000, new_version="197.0.0", app_version="12.0.0"),
    PROFILE_MACOS: dict(schema=360000, os="mac"),
}
BENIGN_EXTRA_TYPES = {
    "speed",
    "placeholder_info",
    "canvas_color",
    "vocal_separation",
    "",
    "none",
    None,
}
AUDIO_KINDS = {
    "audio",
    "video",
    "extract_music",
    "sound",
    "text_to_audio",
    "video_original_sound",
}
MEDIA_KINDS = AUDIO_KINDS | {"photo"}
FIELDS = {
    "editor.patch": {"changes"},
    "text.update": {"expected_text", "text"},
    "subtitle.update_cues": {"expected_text", "text"},
    "text.create": {"text", "start_us", "duration_us", "size", "x", "y"},
    "subtitle.import_srt": {"srt"},
    "text.place_style": {"text", "start_us", "duration_us"},
    "timeline.trim": {"offset_us", "duration_us"},
    "timeline.split": {"offset_us"},
    "timeline.replace": {"material_id", "source_start_us"},
    "audio.volume": {"volume"},
    "keyframe.set": {"property", "offset_us", "value"},
    "effect.reuse": {"source_id"},
    "transition.reuse": {"source_id", "duration_us"},
}


def decode_json_bytes(raw):
    try:
        plain_bytes, encrypted = crypto.decode(raw)
        return json.loads(plain_bytes.decode("utf-8-sig")), encrypted
    except ValueError:
        return json.loads(raw.decode("utf-8-sig")), False


def detect_profile(doc):
    if not isinstance(doc, dict) or doc.get("version") != 360000:
        return None
    new_ver = doc.get("new_version")
    plat = (doc.get("platform") or {}).get("app_version")
    last = (doc.get("last_modified_platform") or {}).get("app_version")
    os_name = str(
        (doc.get("last_modified_platform") or doc.get("platform") or {}).get("os") or ""
    ).lower()
    if new_ver == "110.0.0" and plat == "5.9.0" and last == "5.9.0":
        return PROFILE
    if new_ver == "197.0.0" and last == "12.0.0":
        return PROFILE_V12
    if os_name in ("mac", "macos", "darwin") and isinstance(doc.get("materials"), dict):
        return PROFILE_MACOS
    return None


def primary_draft_file(folder):
    tl_id = active_timeline_id(folder) if (folder / "Timelines").exists() else None
    if tl_id:
        for name in ("draft_content.json", "draft_info.json"):
            cand = folder / "Timelines" / tl_id / name
            if cand.is_file():
                return cand
    for name in ("draft_content.json", "draft_info.json"):
        cand = folder / name
        if cand.is_file():
            return cand
    return folder / "draft_content.json"


def parse_with_meta(raw, *, allow_unverified_read=False):
    d, encrypted = decode_json_bytes(raw)
    profile = detect_profile(d)
    if allow_unverified_read:
        require(
            isinstance(d, dict) and isinstance(d.get("materials", {}), dict),
            "INVALID_PROJECT",
            "Unrecognized draft JSON structure",
        )
        return d, encrypted, profile
    require(
        profile is not None,
        "UNSUPPORTED_VERSION",
        "Requires a verified 5.9.0 or 12.0.0 draft schema",
    )
    return d, encrypted, profile


def parse(raw):
    d, _, _ = parse_with_meta(raw)
    return d


def unique(items):
    result = {}
    for i in items:
        require(
            i["id"] and i["id"] not in result,
            "OBJECT_AMBIGUOUS",
            "Missing or duplicate ID",
        )
        result[i["id"]] = i
    return result


def objects(doc, *, strict=True):
    tracks = unique(doc.get("tracks") or [])
    mats = unique(
        m
        for group in (doc.get("materials") or {}).values()
        if isinstance(group, list)
        for m in group
        if isinstance(m, dict) and "id" in m
    )
    by_id = unique(s for t in tracks.values() for s in t.get("segments") or [])
    total_dur = doc.get("duration", 0)
    for t in tracks.values():
        end = 0
        for s in t.get("segments") or []:
            r = s["target_timerange"]
            start = r.get("start", 0)
            dur = r["duration"]
            ms(start)
            ms(dur)
            require(
                end <= start and dur > 0,
                "INVALID_ARGUMENT",
                "Overlapping or empty segment",
            )
            end = start + dur
            extra_refs = s.get("extra_material_refs") or []
            require(
                end <= total_dur
                and s["material_id"] in mats
                and all(k in mats for k in extra_refs),
                "INVALID_PROJECT",
                "Invalid reference or time span",
            )
            source = s.get("source_timerange")
            if source:
                s_start = source.get("start", 0)
                s_dur = source["duration"]
                mat_dur = mats[s["material_id"]].get("duration")
                if strict:
                    require(
                        s_start >= 0
                        and s_dur > 0
                        and (not mat_dur or s_start + s_dur <= mat_dur),
                        "INVALID_PROJECT",
                        "Source bounds",
                    )
                else:
                    require(s_start >= 0 and s_dur > 0, "INVALID_PROJECT", "Source bounds")
    return tracks, by_id, mats


def subtitle_origin(m):
    if m.get("type") != "subtitle":
        return "unknown"
    if m.get("recognize_task_id") or m.get("add_type") == 1:
        return "recognized"
    gid = str(m.get("group_id") or "")
    if m.get("add_type") == 2 and gid.startswith("import_"):
        return "imported"
    if m.get("add_type") == 2 and gid.startswith("aiwrite_"):
        return "aiwrite"
    return "unknown"


def summary(raw, *, allow_unverified_read=False):
    d, encrypted, profile = parse_with_meta(
        raw, allow_unverified_read=allow_unverified_read
    )
    tracks, by_id, mats = objects(d, strict=not allow_unverified_read)
    result = dict(
        duration_us=d.get("duration", 0),
        canvas=d.get("canvas_config", {}),
        fps=d.get("fps", 30),
        source="saved_draft",
        snapshot_status="saved_draft" if encrypted else "partial",
        encrypted=encrypted,
        profile=profile,
        schema_version=d.get("version"),
        new_version=d.get("new_version"),
        app_version=(d.get("last_modified_platform") or {}).get("app_version"),
        tracks=[],
        segments=[],
    )
    for tid, t in tracks.items():
        result["tracks"].append(dict(id=tid, name=t.get("name"), kind=t["type"]))
        for s in t.get("segments") or []:
            r = s["target_timerange"]
            sr = s.get("source_timerange")
            m = mats[s["material_id"]]
            extra_refs = s.get("extra_material_refs") or []
            item = dict(
                id=s["id"],
                track_id=tid,
                asset_id=m["id"],
                kind=m.get("type"),
                timeline_start_us=r.get("start", 0),
                timeline_duration_us=r["duration"],
                source_range=(
                    dict(start=sr.get("start", 0), duration=sr["duration"])
                    if sr
                    else None
                ),
                source="saved_draft",
                volume=s.get("volume", 1.0),
                keyframes=s.get("common_keyframes") or [],
                components=[mats[i].get("type") for i in extra_refs],
            )
            if m.get("type") in ("text", "subtitle"):
                item["text"] = json.loads(m["content"])["text"]
                item["origin"] = subtitle_origin(m)
            result["segments"].append(item)
    return result


def active_timeline_id(folder):
    layout = folder / "timeline_layout.json"
    if layout.is_file():
        try:
            value = json.loads(stable(layout).decode("utf-8-sig"))
            if value.get("activeTimeline"):
                return value["activeTimeline"]
        except (ValueError, UnicodeError):
            pass
    project = folder / "Timelines/project.json"
    if project.is_file():
        try:
            doc = json.loads(stable(project).decode("utf-8-sig"))
            if doc.get("main_timeline_id"):
                return doc["main_timeline_id"]
        except (ValueError, UnicodeError):
            pass
    return None


def safe_copy(src, dst, *, library_target=None):
    src = Path(src).resolve(strict=True)
    dst = Path(dst).resolve()
    require(
        not dst.exists() and not dst.is_relative_to(src),
        "INVALID_ARGUMENT",
        "Choose a new separate output directory",
    )
    require(
        not any(str(p).startswith(chr(92) * 2) for p in (src, dst)),
        "PERMISSION_DENIED",
        "Local paths only",
    )

    def inventory(root):
        result = {}
        for p in root.rglob("*"):
            require(
                not p.is_symlink()
                and not getattr(p, "is_junction", lambda: False)()
                and p.resolve().is_relative_to(root),
                "PERMISSION_DENIED",
                "Links unsupported",
            )
            if p.is_file():
                require(
                    p.stat().st_size < 128 * 1024**2,
                    "INVALID_PROJECT",
                    "External media only",
                )
                result[str(p.relative_to(root))] = digest(p.read_bytes())
        return result

    require(
        not (src / ".locked").exists(),
        "DRAFT_BUSY",
        "Only closed projects can be copied",
    )
    hashes = inventory(src)
    content_path = primary_draft_file(src)
    info = summary(stable(content_path))
    if info["profile"] == PROFILE:
        require(
            not (src / "Timelines").exists(),
            "DRAFT_BUSY",
            "Only closed single-timeline 5.9 projects can be copied",
        )
    meta_raw = stable(src / "draft_meta_info.json")
    meta, meta_encrypted = decode_json_bytes(meta_raw)
    shutil.copytree(src, dst, symlinks=True)
    require(
        hashes == inventory(dst) == inventory(src),
        "DRAFT_BUSY",
        "Source changed during copy",
    )
    location = library_target or dst
    if library_target:
        # A library copy is a new local draft, not a second link to the original cloud entry.
        import time
        now = time.time_ns() // 1000
        for key in list(meta):
            if key.startswith("tm_draft_cloud_"):
                meta[key] = "" if isinstance(meta[key], str) else 0
        meta.update(draft_is_invisible=False, draft_cloud_sync=False, draft_cloud_last_action_download=False,
                    cloud_package_completed_time="", tm_draft_removed=0, tm_draft_create=now, tm_draft_modified=now,
                    tm_duration=info["duration_us"])
    ident = str(uuid.uuid4()).upper()
    meta.update(
        draft_id=ident,
        draft_name=location.name,
        draft_fold_path=str(location).replace("\\", "/") if meta_encrypted else str(location),
        draft_root_path=str(location.parent),
    )
    meta_plain = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode(
        "utf-8"
    )
    meta_out = (
        crypto.encode(meta_plain, seed=meta_raw + meta_plain)
        if meta_encrypted
        else json.dumps(meta, ensure_ascii=False).encode("utf-8")
    )
    (dst / "draft_meta_info.json").write_bytes(meta_out)
    HOME.mkdir(exist_ok=True, parents=True)
    ticket(location).write_text(ident, encoding="ascii")
    return dst


def ticket(path):
    return HOME / (digest(str(path).encode()) + ".copy")


def check_copy(path, *, allow_timelines=False):
    require(
        not (path / ".locked").exists()
        and (allow_timelines or not (path / "Timelines").exists()),
        "DRAFT_BUSY",
        "Copy locked or migrated",
    )
    p = path / "draft_meta_info.json"
    require(
        ticket(path).is_file() and p.resolve().parent == path,
        "READ_ONLY",
        "Use jybridge fork to create a working copy",
    )
    meta, _ = decode_json_bytes(stable(p))
    require(
        ticket(path).read_text() == meta["draft_id"],
        "READ_ONLY",
        "Use jybridge fork to create a working copy",
    )


def srt(text):
    require(
        isinstance(text, str) and 0 < len(text) < 64000,
        "INVALID_ARGUMENT",
        "Invalid SRT length",
    )

    def clock(t):
        require(
            re.fullmatch(r"\d\d:[0-5]\d:[0-5]\d,\d{3}", t),
            "INVALID_ARGUMENT",
            "Invalid SRT timestamp",
        )
        h, m, s, f = map(int, re.split("[:,]", t))
        return ((h * 60 + m) * 60 + s) * 1000000 + f * 1000

    end = 0
    for i, block in enumerate(
        re.split(r"\n[ \t]*\n", text.lstrip("\ufeff").strip().replace("\r\n", "\n")), 1
    ):
        ordinal, times, content = block.split("\n", 2)
        start, stop = map(clock, times.split(" --> "))
        require(
            i <= 100 and int(ordinal) == i and end <= start < stop,
            "INVALID_ARGUMENT",
            "Overlapping or unordered SRT",
        )
        yield start, stop - start, string(content)
        end = stop


def update(m, old, new):
    content = json.loads(m["content"])
    require(content["text"] == old, "STALE_REVISION", "Original text changed")
    words = m.get("words")
    has_words = bool(words and (not isinstance(words, dict) or words.get("text")))
    require(
        len(content["styles"]) == 1
        and content["styles"][0]["range"] == [0, len(old)]
        and not has_words
        and not m.get("recognize_task_id"),
        "COMPONENT_UNAVAILABLE",
        "Complex spans or recognized words",
    )
    content["text"] = string(new)
    content["styles"][0]["range"] = [0, len(new)]
    m["content"] = json.dumps(content, ensure_ascii=False)


def _material_bucket(doc, mat_id):
    for key, group in (doc.get("materials") or {}).items():
        if isinstance(group, list) and any(
            isinstance(item, dict) and item.get("id") == mat_id for item in group
        ):
            return key
    return None


def patch(data, actions):
    require(1 <= len(actions) <= 32, "INVALID_ARGUMENT", "1–32 actions")
    doc, was_encrypted, profile = parse_with_meta(data)
    orig_doc = deepcopy(doc)
    seed = digest(data + json.dumps(actions, sort_keys=True).encode())
    seq = 0
    changed = set()
    spans = []

    def uid():
        nonlocal seq
        seq += 1
        return uuid.uuid5(uuid.NAMESPACE_OID, seed + str(seq)).hex

    def touch(s):
        changed.add(s["id"])
        r = s["target_timerange"]
        st = r.get("start", 0)
        spans.append([st, st + r["duration"]])

    for a in actions:
        op = a["op"]
        require(
            op in FIELDS and set(a) == FIELDS[op] | {"id", "op"},
            "INVALID_ARGUMENT",
            "Invalid action fields",
        )
        tracks, segments, mats = objects(doc)
        ident = a["id"]
        if op == "editor.patch":
            from .editor_patch import apply_changes
            require(ident == "timeline" and len(actions) == 1)
            try:
                apply_changes(doc, a["changes"], uid, touch)
            except (KeyError, IndexError, ValueError, TypeError, StopIteration) as exc:
                require(False, "INVALID_ARGUMENT", f"Invalid editor change ({type(exc).__name__})")
            continue
        if op in ("text.create", "subtitle.import_srt"):
            import pyJianYingDraft as jy

            cue = op.startswith("subtitle")
            require(ident == "new", "INVALID_ARGUMENT", "Use id=new for a new track")
            items = (
                list(srt(a["srt"]))
                if cue
                else [(a["start_us"], a["duration_us"], string(a["text"]))]
            )
            layer = (
                max((s.get("render_index", 0) for s in segments.values()), default=0)
                + 1
            )
            track = dict(
                attribute=0,
                flag=2 if (cue and profile == PROFILE_V12) else 0,
                id=uid(),
                is_default_name=False,
                name="SRT" if cue else "Title",
                segments=[],
                type="mixed" if profile == PROFILE_V12 else "text",
            )
            group_id = f"import_{uid()[:12]}" if (cue and profile == PROFILE_V12) else None
            doc.setdefault("tracks", [])
            doc.setdefault("materials", {})
            doc["materials"].setdefault("texts", [])
            doc["materials"].setdefault("speeds", [])
            for start, dur, text in items:
                ms(start)
                ms(dur)
                style = jy.TextStyle(
                    size=5 if cue else float(number(a["size"], 1, 100)),
                    align=1,
                    auto_wrapping=cue,
                )
                clip = jy.ClipSettings(
                    transform_x=0 if cue else float(number(a["x"], -1, 1)),
                    transform_y=-0.8 if cue else float(number(a["y"], -1, 1)),
                )
                obj = jy.TextSegment(
                    text, jy.Timerange(start, dur), style=style, clip_settings=clip
                )
                material = obj.export_material()
                material["id"] = uid()
                material["type"] = "subtitle" if cue else "text"
                if cue and profile == PROFILE_V12:
                    material["add_type"] = 2
                    material["group_id"] = group_id
                doc["materials"]["texts"].append(material)
                speed = dict(
                    curve_speed=None, id=uid(), mode=0, speed=1.0, type="speed"
                )
                doc["materials"]["speeds"].append(speed)
                s = obj.export_json()
                s.update(
                    id=uid(),
                    material_id=material["id"],
                    render_index=layer,
                    extra_material_refs=[speed["id"]],
                )
                track["segments"].append(s)
                touch(s)
            doc["tracks"].append(track)
            continue
        require(ident in segments)
        s = segments[ident]
        track = next(t for t in tracks.values() if s in (t.get("segments") or []))
        m = mats[s["material_id"]]
        kind = m.get("type")
        r = s["target_timerange"]
        r_start = r.get("start", 0)
        dur = r["duration"]
        extra_refs = s.get("extra_material_refs") or []
        extra = [mats[k] for k in extra_refs]
        kfs = s.get("common_keyframes") or []
        touch(s)
        if op in ("text.update", "subtitle.update_cues", "text.place_style"):
            require(kind == op.split(".")[0] and track["type"] in ("text", "mixed"))
            if op == "text.place_style":
                require(
                    not kfs
                    and all(
                        i.get("type") in ("speed", "sticker_animation") for i in extra
                    )
                )
                clone = deepcopy(s)
                mat = deepcopy(m)
                mat["id"] = uid()
                update(mat, json.loads(m["content"])["text"], a["text"])
                doc["materials"]["texts"].append(mat)
                if profile == PROFILE_V12:
                    new_extra_refs = []
                    for ref_id in extra_refs:
                        bucket = _material_bucket(doc, ref_id)
                        if bucket:
                            extra_copy = deepcopy(mats[ref_id])
                            extra_copy["id"] = uid()
                            doc["materials"][bucket].append(extra_copy)
                            new_extra_refs.append(extra_copy["id"])
                        else:
                            new_extra_refs.append(ref_id)
                    clone["extra_material_refs"] = new_extra_refs
                clone.update(
                    id=uid(),
                    material_id=mat["id"],
                    target_timerange=dict(
                        start=a["start_us"], duration=a["duration_us"]
                    ),
                )
                track["segments"].append(clone)
                track["segments"].sort(
                    key=lambda x: x["target_timerange"].get("start", 0)
                )
                touch(clone)
            else:
                require(
                    sum(v["material_id"] == m["id"] for v in segments.values()) == 1,
                    "OBJECT_AMBIGUOUS",
                    "Shared material",
                )
                update(m, a["expected_text"], a["text"])
        elif op.startswith("timeline."):
            src = s.get("source_timerange")
            require(
                track["type"] in ("video", "audio", "mixed")
                and kind in MEDIA_KINDS
                and src
                and src["duration"] == dur
                and s.get("speed", 1) == 1
                and not s.get("reverse")
                and not kfs
                and not s.get("keyframe_refs")
                and all(
                    (
                        e.get("type") == "speed"
                        and not e.get("curve_speed")
                        and e.get("speed", 1) == 1
                    )
                    or (
                        profile == PROFILE_V12
                        and e.get("type") in BENIGN_EXTRA_TYPES
                        and e.get("type") != "speed"
                    )
                    for e in extra
                ),
                "COMPONENT_UNAVAILABLE",
                "Complex trim or time mapping",
            )
            src_start = src.get("start", 0)
            if op == "timeline.replace":
                require(
                    a["material_id"] in mats and mats[a["material_id"]]["type"] == kind
                )
                ms(a["source_start_us"])
                s["material_id"] = a["material_id"]
                src["start"] = a["source_start_us"]
                continue
            off = a["offset_us"]
            ms(off)
            require(off < dur, "INVALID_ARGUMENT", "Invalid trim offset")
            if op == "timeline.split":
                require(off > 0)
                other = deepcopy(s)
                other["id"] = uid()
                other["target_timerange"] = dict(start=r_start + off, duration=dur - off)
                other["source_timerange"] = dict(
                    start=src_start + off, duration=dur - off
                )
                src["duration"] = r["duration"] = off
                track["segments"].insert(track["segments"].index(s) + 1, other)
                touch(other)
            else:
                ms(a["duration_us"])
                require(0 < a["duration_us"] <= dur - off)
                r.update(start=r_start + off, duration=a["duration_us"])
                src.update(start=src_start + off, duration=a["duration_us"])
        elif op == "audio.volume":
            require(
                track["type"] in ("audio", "video", "mixed")
                and kind in AUDIO_KINDS
                and not any(k["property_type"] == "KFTypeVolume" for k in kfs)
            )
            s["volume"] = float(number(a["volume"], 0, 2))
            if s["volume"]:
                s["last_nonzero_volume"] = s["volume"]
        elif op == "keyframe.set":
            from pyJianYingDraft.keyframe import Keyframe

            prop = a["property"]
            off = a["offset_us"]
            ms(off)
            require(
                prop in ("scale", "volume")
                and off < dur
                and track["type"] in ("audio", "video", "mixed")
            )
            if prop == "scale":
                require(
                    track["type"] in ("video", "mixed")
                    and kind in ("video", "photo")
                    and (s.get("uniform_scale") or {}).get("on", True)
                )
            else:
                require(kind in AUDIO_KINDS)
            tag = "KFTypeScaleX" if prop == "scale" else "KFTypeVolume"
            value = float(number(a["value"], 0.01 if prop == "scale" else 0, 2))
            curves = s.setdefault("common_keyframes", [])
            found = [k for k in curves if k["property_type"] == tag]
            require(len(found) <= 1)
            if not found:
                curves.append(
                    dict(id=uid(), keyframe_list=[], material_id="", property_type=tag)
                )
                found = [curves[-1]]
            points = found[0]["keyframe_list"]
            matches = [k for k in points if k["time_offset"] == off]
            require(len(matches) <= 1)
            if matches:
                matches[0]["values"] = [value]
            else:
                pt = Keyframe(off, value).export_json()
                pt["id"] = uid()
                points.append(pt)
                points.sort(key=lambda p: p["time_offset"])
        else:
            tag = "transition" if op == "transition.reuse" else "video_effect"
            require(
                track["type"] in ("video", "mixed")
                and kind in ("video", "photo")
                and a["source_id"] in segments
                and all(e.get("type") != tag for e in extra)
            )
            choices = [
                mats[k]
                for k in (segments[a["source_id"]].get("extra_material_refs") or [])
                if mats[k].get("type") == tag
            ]
            require(len(choices) == 1 and not choices[0].get("common_keyframes"))
            item = deepcopy(choices[0])
            item["id"] = uid()
            if tag == "transition":
                i = track["segments"].index(s)
                require(i + 1 < len(track["segments"]))
                nxt = track["segments"][i + 1]
                ms(a["duration_us"])
                require(
                    nxt["target_timerange"].get("start", 0) == r_start + dur
                    and 0
                    < a["duration_us"]
                    <= min(dur, nxt["target_timerange"]["duration"])
                )
                item["duration"] = a["duration_us"]
                touch(nxt)
            doc["materials"].setdefault(tag + "s", []).append(item)
            s.setdefault("extra_material_refs", []).append(item["id"])
    objects(doc)
    require(doc != orig_doc, "NO_CHANGE", "No semantic change")
    plain_raw = json.dumps(
        doc, ensure_ascii=False, allow_nan=False, separators=(",", ":")
    ).encode("utf-8")
    out_raw = (
        crypto.encode(plain_raw, seed=data + plain_raw) if was_encrypted else plain_raw
    )
    return out_raw, dict(
        ids=sorted(changed),
        affected_us=[min(x[0] for x in spans), max(x[1] for x in spans)],
        ripple=False,
    )
