"""Bounded edits to Jianying Blueprint XML. No executable Selection language."""

import re
import xml.etree.ElementTree as ET
from copy import deepcopy
from decimal import Decimal

from defusedxml.ElementTree import DefusedXMLParser

from .vision import require


def parse(data):
    require(0 < len(data) <= 16_000_000, "INVALID_PROJECT", "Invalid XML size")
    parser = DefusedXMLParser(
        target=ET.TreeBuilder(insert_comments=True, insert_pis=True), forbid_dtd=True
    )
    parser.feed(data)
    root = parser.close()
    require(
        root.tag == "draft"
        and len(root.findall("main")) == len(root.findall("multi")) == 1,
        "INVALID_PROJECT",
        "Expected draft/main and draft/multi",
    )
    return root


def us(value):
    d = Decimal(value) * 1000
    require(
        d.is_finite() and 0 <= d < 10**14 and int(d) == d,
        "INVALID_ARGUMENT",
        "Invalid time",
    )
    return int(d)


def ms(v):
    require(
        type(v) is int and 0 <= v < 10**14,
        "INVALID_ARGUMENT",
        "Use integer microseconds",
    )
    return format(Decimal(v) / 1000, "f")


def string(value):
    require(
        isinstance(value, str)
        and 0 < len(value) <= 2000
        and not re.search(r"[\x00-\x08\x0b-\x1f]", value),
        "INVALID_ARGUMENT",
        "Invalid text",
    )
    return value


def number(v, lo, hi):
    require(
        type(v) in [float, int] and lo <= v <= hi,
        "INVALID_ARGUMENT",
        "Value out of bounds",
    )
    return format(Decimal(str(v)), "f")


def field(node):
    subs = node.findall("content/sub")
    require(
        len(subs) == 1 and "text" in subs[0].attrib and not list(subs[0]),
        "COMPONENT_UNAVAILABLE",
        "Only a single plain text span can be edited",
    )
    return subs[0]


def index(root):
    rows = {}
    pos = 0
    for parent in ("main", "multi"):
        for node in root.find(parent):
            if not isinstance(node.tag, str):
                continue
            time = node.find("time")
            if time is None:
                require(
                    parent != "main", "INVALID_PROJECT", "Main segment missing time"
                )
                continue
            tid = node.get("id")
            require(
                tid and tid not in rows, "OBJECT_AMBIGUOUS", "Duplicate or missing ID"
            )
            start = pos if parent == "main" else us(time.attrib["start"])
            duration = us(time.attrib["duration"])
            require(duration > 0, "INVALID_ARGUMENT", "Zero duration")
            if parent == "main":
                pos += duration
            entry = dict(
                id=tid,
                kind=node.tag,
                track_id=node.get("track_id", parent),
                container=parent,
                timeline_start_us=start,
                timeline_duration_us=duration,
                asset_id=node.get("ref"),
                source="blueprint_xml",
            )
            if node.tag in ("text", "subtitle"):
                entry["text"] = "".join(
                    s.get("text", "") for s in node.findall("content/sub")
                )
                entry["template"] = node.find("template") is not None
            rows[tid] = (entry, node)
    return rows


def summary(raw):
    root = parse(raw)
    rows = [row for row, _ in index(root).values()]
    return dict(
        segments=rows,
        tracks=sorted({r["track_id"] for r in rows}),
        canvas={k: root.get(k) for k in ("width", "height")},
        snapshot_status="partial",
        source="blueprint_xml",
        native_sync="unverified",
    )


FIELDS = {
    "text.update": {"expected_text", "text"},
    "subtitle.update_cues": {"expected_text", "text"},
    "text.create": {"text", "start_us", "duration_us", "size", "x", "y"},
    "template.place": {"template_id", "text", "start_us", "duration_us"},
    "timeline.trim": {"offset_us", "duration_us"},
    "timeline.split": {"offset_us", "new_id"},
    "timeline.replace": {"ref", "source_duration_us"},
    "audio.volume": {"volume"},
    "audio.fade": {"in_us", "out_us"},
    "keyframe.volume": {"offset_us", "volume"},
    "effect.reuse": {"source_id"},
    "transition.reuse": {"source_id", "duration_us"},
}


def fresh_id(root, name):
    require(
        isinstance(name, str)
        and re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]{0,49}", name)
        and not any(n.get("id") == name for n in root.iter()),
        "OBJECT_AMBIGUOUS",
        "Invalid or duplicate ID",
    )
    return name


def edit(root, a):
    op = a.get("op")
    require(
        op in FIELDS and set(a) == FIELDS[op] | {"op", "id"},
        "INVALID_ARGUMENT",
        "Action does not match contract",
    )
    rows = index(root)
    ident = a["id"]

    def get(key, kinds):
        require(
            key in rows and rows[key][1].tag in kinds,
            "OBJECT_AMBIGUOUS",
            "Check object ID and semantic type",
        )
        return rows[key][1]

    if op in ("text.create", "template.place"):
        fresh_id(root, ident)
        if op == "text.create":
            n = ET.SubElement(
                root.find("multi"), "text", id=ident, text_alignment="center"
            )
            ET.SubElement(
                ET.SubElement(n, "content"),
                "sub",
                text=string(a["text"]),
                size=number(a["size"], 1, 100),
                color="#FFFFFF",
            )
            ET.SubElement(n, "time")
            ET.SubElement(
                n,
                "transform",
                layout="absolute",
                x=number(a["x"], -1, 1),
                y=number(a["y"], -1, 1),
                scale="1",
                rotation="0",
                max_width="-1",
                max_height="-1",
            )
        else:
            n = deepcopy(get(a["template_id"], ["text"]))
            require(
                n.find("template") is not None
                and all("id" not in t.attrib for t in list(n.iter())[1:])
            )
            n.set("id", ident)
            n.attrib.pop("track_id", None)
            field(n).set("text", string(a["text"]))
            root.find("multi").append(n)
        n.find("time").attrib.update(
            start=ms(a["start_us"]), duration=ms(a["duration_us"])
        )
        return
    n = get(ident, ["audio", "video", "text", "subtitle", "image"])
    t = n.find("time")
    d = us(t.attrib["duration"])
    if op in ("text.update", "subtitle.update_cues"):
        require(
            n.tag == ("text" if op == "text.update" else "subtitle")
            and n.find("template") is None
        )
        s = field(n)
        require(
            s.get("text") == a["expected_text"],
            "STALE_REVISION",
            "Original text mismatch",
        )
        s.set("text", string(a["text"]))
    elif op.startswith("timeline."):
        require(
            n.tag in ["video", "audio"]
            and t.get("speed", "1") in ("1", "1.0")
            and not any(
                n.find(k) is not None
                for k in (
                    "speed_curve",
                    "keyframes",
                    "transition",
                    "animation",
                    "fade",
                    "reverse",
                )
            ),
            "COMPONENT_UNAVAILABLE",
            "Complex time mapping or boundary effect",
        )
        base = us(t.get("material_start", "0"))
        if op == "timeline.replace":
            ref = get(a["ref"], [n.tag]).get("ref")
            require(
                ref and base + d <= a["source_duration_us"],
                "INVALID_ARGUMENT",
                "Replacement too short",
            )
            n.set("ref", ref)
            return
        off = a["offset_us"]
        ms(off)
        require(off < d, "INVALID_ARGUMENT", "Invalid offset")
        if op == "timeline.trim":
            require(
                off + a["duration_us"] <= d, "INVALID_ARGUMENT", "Trim exceeds source"
            )
            t.attrib.update(
                material_start=ms(base + off), duration=ms(a["duration_us"])
            )
            if "start" in t.attrib:
                t.set("start", ms(us(t.attrib["start"]) + off))
        else:
            require(off and not any(k.get("id") for k in list(n.iter())[1:]))
            clone = deepcopy(n)
            clone.set("id", fresh_id(root, a["new_id"]))
            ct = clone.find("time")
            ct.attrib.update(material_start=ms(base + off), duration=ms(d - off))
            if "start" in ct.attrib:
                ct.set("start", ms(us(ct.attrib["start"]) + off))
            t.set("duration", ms(off))
            parent = root.find(rows[ident][0]["container"])
            parent.insert(list(parent).index(n) + 1, clone)
    elif op in ("audio.volume", "audio.fade", "keyframe.volume"):
        require(n.tag in ("audio", "video"))
        if op == "audio.volume":
            require(n.find("keyframes/keyframe[@volume]") is None)
            n.set("volume", number(a["volume"], 0, 1000))
        elif op == "audio.fade":
            require(a["in_us"] + a["out_us"] <= d and n.find("fade") is None)
            ET.SubElement(n, "fade", {"in": ms(a["in_us"]), "out": ms(a["out_us"])})
        else:
            off = a["offset_us"]
            k = n.find("keyframes")
            if k is None:
                k = ET.SubElement(n, "keyframes")
            require(off <= d and all(us(i.attrib["time"]) < off for i in k))
            ET.SubElement(
                k, "keyframe", time=ms(off), volume=number(a["volume"], 0, 1000)
            )
    else:
        tag = op.split(".")[0]
        ref = get(a["source_id"], ["video"]).find(tag)
        require(
            n.tag == "video"
            and ref is not None
            and ref.get("ref")
            and n.find(tag) is None
            and not any(k.get("id") for k in ref.iter())
        )
        item = deepcopy(ref)
        if tag == "transition":
            main = list(root.find("main"))
            require(
                n in main
                and n is not main[-1]
                and 0
                < a["duration_us"]
                <= min(d, us(main[main.index(n) + 1].find("time").attrib["duration"]))
            )
            item.set("duration", ms(a["duration_us"]))
        n.append(item)


def patch(data, actions):
    require(1 <= len(actions) <= 32, "INVALID_ARGUMENT", "1–32 actions")
    root = parse(data)
    before = index(root)
    baseline = ET.tostring(root)
    for action in actions:
        edit(root, action)
    require(ET.tostring(root) != baseline, "NO_CHANGE", "No semantic change")
    raw = ET.tostring(root, encoding="utf-8", xml_declaration=True)
    after = index(parse(raw))
    changed = [
        i
        for i in after
        if i not in before
        or before[i][0] != after[i][0]
        or i in [a["id"] for a in actions]
    ]
    ranges = []
    for i in changed:
        for table in (before, after):
            if i in table:
                r = table[i][0]
                start = r["timeline_start_us"]
                ranges.append([start, start + r["timeline_duration_us"]])
    return raw, dict(
        ids=changed,
        affected_us=[min(x[0] for x in ranges), max(x[1] for x in ranges)],
        ripple=any(
            a["op"] == "timeline.trim"
            and before.get(a["id"], [{}])[0].get("container") == "main"
            for a in actions
        ),
    )
