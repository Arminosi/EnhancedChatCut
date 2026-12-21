"""Typed changes on the existing working-copy transaction journal.
Never accept draft files, paths, script bodies or raw material dictionaries.
"""
import json
import re
from collections import Counter
from copy import deepcopy

from .blueprint import ms, number, string
from .editor_manifest import _index
from .vision import require


def num(x, low=-10000, high=10000):
    number(x, low, high)
    return x


def numeric(target, fields):
    """Overlay only existing numeric properties, including curve control points."""
    if isinstance(target, list):
        require(isinstance(fields, list) and len(target) == len(fields))
        for index, value in enumerate(fields):
            target[index] = numeric(target[index], value)
    elif isinstance(target, dict):
        require(isinstance(fields, dict) and fields.keys() <= target.keys())
        for k, v in fields.items():
            target[k] = numeric(target[k], v)
    elif type(target) in (int, float):
        return num(fields, -1e12, 1e12)
    else:
        require(target == fields)
    return target


def rgb(value):
    require(isinstance(value, list) and len(value) == 3)
    return [num(v, 0, 1) for v in value]


def update_fill(style, run):
    content = style.get("fill", {}).get("content", {})
    grad = run.get("gradient")
    if grad is not None:
        if grad == content.get("gradient"):
            return
        require(isinstance(grad, dict) and grad.keys() <= {"mode", "angle", "percent", "alpha", "color"})
        colors = grad.get("color")
        require(isinstance(colors, list) and len(colors) >= 2)
        require(grad.get("mode") in ("all", "single"))
        value = dict(mode=grad["mode"], angle=num(grad.get("angle"), -360, 360),
                     color=[rgb(c) for c in colors])
        for key in ("alpha", "percent"):
            values = grad.get(key)
            require(isinstance(values, list) and len(values) == len(colors))
            value[key] = [num(v, 0, 1) for v in values]
        require(value["percent"] == sorted(value["percent"]))
        style.setdefault("fill", {})["content"] = dict(render_type="gradient", gradient=value)
    elif run.get("color") is not None:
        color = rgb(run["color"])
        if content.get("render_type") == "solid" and "solid" in content:
            content["solid"]["color"] = color
        else:
            style.setdefault("fill", {})["content"] = dict(render_type="solid", solid=dict(color=color))


def text_changes(m, fields):
    content = json.loads(m["content"])
    styles = content["styles"]
    old = content["text"]
    if "runs" in fields:
        runs = fields["runs"]
        require(len(runs) == len(styles))
        for style, run in zip(styles, runs, strict=True):
            if "size" in run:
                style["size"] = num(run["size"], .01, 2000)
            update_fill(style, run)
            for sh, values in zip(style.get("shadows", []), run.get("shadows", []), strict=True):
                numeric(sh, {k: v for k, v in values.items() if k in ("distance", "angle", "diffuse", "alpha")})
                if values.get("color"):
                    numeric(sh["content"]["solid"]["color"], values["color"])
    if "style" in fields:
        style = fields["style"]
        size = num(style["size"], .01, 2000)
        scale = size / (styles[0].get("size") or size)
        for run in styles:
            run.update(size=(run.get("size") or size)*scale, italic=bool(style["italic"]), bold=bool(style["bold"]))
        if style.get("color") and not (fields.get("runs") and fields["runs"][0].get("gradient")):
            c = style["color"]
            require(re.fullmatch("#[0-9A-Fa-f]{6}", c))
            update_fill(styles[0], dict(color=[int(c[i:i+2], 16)/255 for i in (1, 3, 5)]))
        m["font_size"] = size
    if "words" in fields:
        w = fields["words"]
        require(w["text"] == m["words"]["text"])
        for a, b in zip(w["start_time"], w["end_time"], strict=True):
            require(0 <= num(a, 0, 1e9) < num(b, 0, 1e9))
        numeric(m["words"], w)
    if "text" in fields and fields["text"] != old:
        text = string(fields["text"])
        content["text"] = text
        last = 0
        kept = []
        for i, st in enumerate(styles):
            end = len(text) if i == len(styles)-1 else min(len(text), st["range"][1])
            if end > last:
                st["range"] = [last, end]
                kept.append(st)
            last = end
        require(kept)
        content["styles"] = kept
        if (m.get("words") or {}).get("text"):
            # The old transcript is no longer an alignment for the new text.
            m.update(words={}, current_words={})
    m["content"] = json.dumps(content, ensure_ascii=False)


def effects(m, refs, f):
    by = {r.get("type"): r for r in refs}
    for name, typ, key in [("corners","round_radius","radius"),("shadow","video_shadow",None),
                           ("tracking","video_tracking","config"),("animations","sticker_animation","animations")]:
        if name in f:
            numeric(by[typ][key] if key else by[typ], f[name])
    if "mask" in f:
        numeric(by["mask"]["config"], {k:v for k,v in f["mask"].items() if k not in ("name","points")})
    if "motionBlur" in f:
        m["video_algorithm"]["motion_blur_config"]["blur"] = num(f["motionBlur"],0,1)
    if "stroke" in f:
        for p in by["video_stroke"]["adjust_params"]:
            p["value"] = num(f["stroke"][p["name"]])
        numeric(by["video_stroke"]["color"], f["stroke"]["color"])
    if "effect" in f:
        for p in m["adjust_params"]:
            p["value"] = num(f["effect"]["params"][p["name"]])
        for a,b in zip(m.get("effect_mask", []),f["effect"].get("masks",[]),strict=True):
            numeric(a["config"], b)
    for k, v in f.get("grade", {}).items():
        if k in ("temperature","tone","saturation","natural_saturation"):
            by[k]["value"] = num(v,-1,1)
        elif k in ("curves","wheels"):
            numeric(by[{"curves":"color_curves","wheels":"primary_color_wheels"}[k]], v)
        elif k == "hsl":
            for row in v:
                ref = next(r for r in refs if r.get("type")=="hsl" and r["hsl_color_type"]==row["hsl_color_type"])
                numeric(ref, row)
        else:
            require(False)


CHANNELS = {"x":("KFTypePositionX",50),"y":("KFTypePositionY",-50),"scale":("KFTypeScaleX",1),
            "opacity":("KFTypeAlpha",1),"rotation":("KFTypeRotation",1),"volume":("KFTypeVolume",1)}


def keyframes(s, channels, fps, uid):
    kfs = s.setdefault("common_keyframes", [])
    for name, points in channels.items():
        require(name in CHANNELS and len(points) < 20000)
        prop, factor = CHANNELS[name]
        kfs[:] = [x for x in kfs if x["property_type"] != prop]
        if not points:
            continue
        frames = []
        for p in points:
            off = round(num(p["frame"],0,1e8)*1e6/fps)
            require(not frames or frames[-1]["time_offset"] < off)
            frames.append(dict(id=uid(), time_offset=off, values=[num(p["value"])/factor]))
        for j, p in enumerate(points[:-1]):
            e = p.get("easing")
            if not e or e == "linear":
                continue
            if isinstance(e, str):
                e = {"easeIn":[.42,0,1,1],"easeOut":[0,0,.58,1],"easeInOut":[.42,0,.58,1]}[e]
            a,b=frames[j:j+2]
            dt=b["time_offset"]-a["time_offset"]
            dv=b["values"][0]-a["values"][0]
            a.update(curveType="FreeCurveIn",right_control={"x":dt*num(e[0],0,1),"y":dv*num(e[1])})
            b.update(curveType="FreeCurveOut",left_control={"x":dt*(num(e[2],0,1)-1),"y":dv*(num(e[3])-1)})
        kfs.append(dict(id=uid(),material_id="",property_type=prop,keyframe_list=frames))


ALLOWED = {"start","length","srcIn","rate","volume","visible","text","style","words","track","asset","placement",
           "keyframes","grade","mask","animations","tracking","shadow","effect","corners","stroke","motionBlur","runs"}


def apply_changes(root, changes, uid, touch):
    from .plain import _material_bucket
    require(isinstance(changes,list) and 1 <= len(changes) <= 512)
    library = _index(root)
    docs = {"main":root, **{k:m["draft"] for k,m in library.items() if m.get("type")=="combination" and m.get("draft")}}
    dirty = set()
    for change in sorted(changes, key=lambda x: not x.get("clone")):
        key = change["sequence"]
        doc = docs[key]
        dirty.add(key)
        fps = num(doc.get("fps") or root.get("fps",30),1,240)
        tracks = {t["id"]:t for t in doc["tracks"]}
        pairs = [(s,t) for t in tracks.values() for s in t.get("segments",[])]
        lookup = {s["id"]:(s,t) for s,t in pairs}
        local = _index(doc)
        ident = change["id"]
        f = change["fields"]
        if ident == "tracks" and isinstance(f, dict) and set(f) == {"trackOrder"}:
            order = f["trackOrder"]
            require(not change.get("clone") and not change.get("remove"))
            require(isinstance(order, list) and order and all(isinstance(k, str) and k in tracks for k in order))
            selected = set(order)
            require(len(selected) == len(order) and len(tracks) == len(doc["tracks"]))
            # Keep unrepresented tracks in their original slots.
            positions = iter(order)
            doc["tracks"] = [tracks[next(positions)] if t["id"] in selected else t for t in doc["tracks"]]
            doc["render_index_track_mode_on"] = True
            for index, track in enumerate(doc["tracks"]):
                for segment in track.get("segments", []):
                    if segment.get("track_render_index", 0) != index:
                        segment["track_render_index"] = index
                        touch(segment)
            continue
        require(isinstance(f,dict) and f.keys() <= ALLOWED)
        clone = change.get("clone")
        s,t = lookup[clone or ident]
        if clone:
            require(re.fullmatch("[a-zA-Z0-9_-]{1,100}",ident) and ident not in lookup)
            s = deepcopy(s)
            s["id"] = ident
            t["segments"].append(s)
        touch(s)
        if change.get("remove"):
            require(not clone and not f)
            t["segments"].remove(s)
            continue
        if "track" in f and f["track"] != t["id"]:
            dest = tracks[f["track"]]
            require(dest["type"] == t["type"])
            # Jianying uses "text" or "mixed" for both titles and subtitles.
            # Classify by material, including tracks emptied earlier in this edit.
            source_kind = local[s["material_id"]]["type"]
            if source_kind in ("subtitle", "text"):
                kinds = {local[row["material_id"]]["type"] for row in dest.get("segments", [])}
                if not kinds:
                    kinds = {"subtitle" if dest.get("flag") in (1, 2) else "text"}
                require(kinds == {source_kind}, "INVALID_ARGUMENT", "字幕和普通文字不能跨类型换轨")
            t["segments"].remove(s)
            dest.setdefault("segments", []).append(s)
            s["track_render_index"] = list(tracks).index(f["track"])
        if "asset" in f:
            require(local[f["asset"]]["type"] == local[s["material_id"]]["type"])
            s["material_id"] = f["asset"]
        m=local[s["material_id"]]
        if clone or (any(other is not s and other["material_id"] == m["id"] for other,_ in pairs)
                     and f.keys() & {"text","style","words","motionBlur","effect","runs"}):
            bucket = _material_bucket(doc,m["id"])
            m = deepcopy(m)
            m["id"] = s["material_id"] = uid()
            doc["materials"][bucket].append(m)
        refs = []
        counts = Counter(k for other,_ in pairs for k in other.get("extra_material_refs",[]))
        for index, rid in enumerate(s.get("extra_material_refs",[])):
            r = local.get(rid) or library.get(rid)
            if not r:
                continue
            if r.get("type") != "combination" and (clone or counts[rid]>1 and
                    f.keys() & {"rate","grade","mask","animations","tracking","shadow","corners","stroke"}):
                bucket = _material_bucket(doc,rid)
                require(bucket)
                r = deepcopy(r)
                s["extra_material_refs"][index] = r["id"] = uid()
                doc["materials"][bucket].append(r)
            refs.append(r)
        for field, name in [("start","start"),("length","duration")]:
            if field in f:
                ms(f[field])
                s["target_timerange"][name]=f[field]
        if "rate" in f:
            s["speed"]=num(f["rate"],.01,100)
            for r in refs:
                if r.get("type")=="speed":
                    require(not r.get("curve_speed"))
                    r["speed"]=s["speed"]
        src=s.get("source_timerange")
        if src:
            if "srcIn" in f:
                ms(f["srcIn"])
                src["start"]=f["srcIn"]
            if "length" in f or "rate" in f:
                src["duration"]=round(s["target_timerange"]["duration"]*s.get("speed",1))
            require(src["duration"]>0 and (not m.get("duration") or src.get("start",0)+src["duration"]<=m["duration"]))
        if "visible" in f:
            require(isinstance(f["visible"],bool))
            s["visible"]=f["visible"]
        if "volume" in f:
            s["volume"]=num(f["volume"],0,16)
            if s["volume"]:
                s["last_nonzero_volume"]=s["volume"]
        if f.keys() & {"text","words","style","runs"}:
            text_changes(m,f)
        if "placement" in f:
            p=f["placement"]
            s.setdefault("clip",{}).update(transform=dict(x=num(p["x"])/50,y=-num(p["y"])/50),
                scale=dict(x=num(p["sx"]),y=num(p["sy"])),rotation=num(p["rotation"]),alpha=num(p["opacity"],0,1))
        if "keyframes" in f:
            keyframes(s,f["keyframes"],fps,uid)
        effects(m,refs,f)
        touch(s)
    for key in dirty:
        doc=docs[key]
        for t in doc["tracks"]:
            end=0
            t.setdefault("segments",[]).sort(key=lambda s:s["target_timerange"].get("start",0))
            for s in t["segments"]:
                span=s["target_timerange"]
                start=span.get("start",0)
                require(start>=end and span["duration"]>0,"INVALID_ARGUMENT","Overlapping edits or empty clip")
                end=start+span["duration"]
            doc["duration"]=max(doc["duration"],end)
