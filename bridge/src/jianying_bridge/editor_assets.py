"""Local reuse of brush rasters and ordinary playable draft derivatives."""
import base64
import json
import re
from pathlib import Path


def local(root, hint):
    if not root or not hint:
        return
    root = Path(root).resolve()
    rel = re.sub(r"^##_draftpath_placeholder_[^/]+_##/", "", hint)
    path = root / rel
    if path.is_relative_to(root) and path.resolve() == path and ".." not in path.parts:
        return path


def brush_frames(root, brush, budget):
    import cv2
    import numpy as np

    folder = local(root, brush.get("path"))
    if not folder or not re.fullmatch("[a-zA-Z0-9_-]+", brush.get("custom_matting_id", "")):
        return []
    base = folder / brush["custom_matting_id"] / "5"
    if not (base / "mask").is_dir() or (base / "mask").resolve() != base / "mask":
        return []
    frames = []
    expand = max(-50, min(50, round(brush.get("expansion", 0))))
    blur = max(0, min(50, brush.get("feather", 0)))
    for path in sorted((base / "mask").iterdir(), key=lambda p: int(p.name) if p.name.isdecimal() else -1):
        info = base / "maskinfo" / path.name
        if not path.name.isdecimal() or path.is_symlink() or not path.is_file():
            continue
        if not info.is_file() or info.resolve() != info or info.stat().st_size > 4096:
            continue
        box = json.loads(info.read_text())["boundingBox"]
        w, h = box["width"], box["height"]
        if not (0 < w <= 4096 and 0 < h <= 4096 and path.stat().st_size == w*h):
            continue
        if budget[0] < w*h:
            return []
        budget[0] -= w*h
        a = np.frombuffer(path.read_bytes(), dtype=np.uint8).reshape(h, w)
        if expand:
            r = max(1, round(abs(expand)*h/1080))
            kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2*r+1, 2*r+1))
            a = (cv2.erode if expand < 0 else cv2.dilate)(a, kernel)
        if blur:
            a = cv2.GaussianBlur(a, (0, 0), max(.1, blur*h/2160))
        rgb = np.zeros((h, w, 4), dtype=np.uint8)
        rgb[:, :, 3] = a
        png = cv2.imencode(".png", rgb, [cv2.IMWRITE_PNG_COMPRESSION, 6])[1]
        encoded = base64.b64encode(png).decode("ascii")
        budget[1] -= len(encoded)
        if budget[1] < 0:
            return []
        frames.append([int(path.name), encoded])
    return frames


def derivatives(root, item, material, segment, budget):
    brush = material.get("matting") or {}
    if brush.get("flag"):
        # A source can also have a brush cache on its uncut base layer.
        item["brush"] = {k: brush.get(k, 0) for k in ("flag", "feather", "expansion")}
        if root and brush["flag"] == 5:
            try:
                item["brush"]["frames"] = brush_frames(root, brush, budget)
            except (OSError, KeyError, ValueError, TypeError):
                item["brush"]["frames"] = []
    algo = material.get("video_algorithm") or {}
    if algo.get("motion_blur_config"):
        item["motionBlur"] = algo["motion_blur_config"].get("blur", 0)
    reverse = segment.get("reverse")
    if not reverse and "QualityEnhance" not in str(algo.get("algorithms")):
        return
    item["processed"] = "reverse" if reverse else "enhanced"
    path = local(root, material.get("reverse_path") if reverse else algo.get("path"))
    if not path or not path.is_file():
        return
    with path.open("rb") as f:
        header = f.read(12)
    if header[4:8] == b"ftyp" or header.startswith((b"\x89PNG", b"\xff\xd8\xff")):
        item["processed_path"] = str(path)
