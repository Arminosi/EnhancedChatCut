import hashlib
import json
from pathlib import Path

import cv2
import numpy as np

from .capture import BridgeError, WindowCapture


def require(ok, code="OBJECT_AMBIGUOUS", reason="Unverified target or panel"):
    if not ok:
        raise BridgeError(code, reason)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def cut(im, rect):
    x, y, r, b = rect
    return im[y:b, x:r]


def image_hash(im):
    return digest(im.tobytes())


def snapshot(hwnd):
    with WindowCapture(hwnd) as cap:
        return cap.read()


def package(version, dpi=120):
    import re

    if not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2,3}", version):
        return None
    root = Path(__file__).parent / "capabilities" / version
    if (root / "layout.json").exists():
        return Layout(root, dpi)
    return None


class Layout:
    def __init__(self, root, dpi=120):
        self.root = root
        self.cfg = json.loads((root / "layout.json").read_text())
        if dpi != 120 and (root / f"layout-{dpi}.json").is_file():
            self.cfg = json.loads((root / f"layout-{dpi}.json").read_text())
        self.templates = {
            k: cv2.imread(str(root / (self.cfg.get("files", {}).get(k, k) + ".png")))
            for k in self.cfg["regions"]
        }

        def glyphs(k):
            return (
                cv2.imread(str(root / (k + ".png")), 0).reshape(-1, 11, 8).astype(float)
            )

        self.digits = glyphs("digits")
        self.units = glyphs("units")
        self.prefix = cv2.imread(str(root / "prefix.png"), 0)
        self.tens = glyphs("tens")

    def match(self, im, name, tol=3):
        if name not in self.cfg["regions"]:
            return False
        a = cut(im, self.cfg["regions"][name])
        b = self.templates[name]
        return a.shape == b.shape and cv2.absdiff(a, b).mean() < tol

    def panel(self, im):
        return next(
            (
                k
                for k in ["plain", "caption", "caption_properties"]
                if self.match(im, k)
            ),
            None,
        )

    def validate(self, im, title=None):
        require(
            list(im.shape[1::-1]) == self.cfg["size"],
            "LAYOUT_CHANGED",
            "Recalibrate window",
        )
        require(self.match(im, "player"), "PREVIEW_STALE", "Timeline player not active")
        if title is not None:
            require(title == self.title(im), "STALE_REVISION", "Project title changed")

    def title(self, im):
        a = cut(im, self.cfg.get("title", [800, 7, 1630, 38]))
        require(a.max() > 130, "NO_ACTIVE_PROJECT", "Missing title")
        return image_hash(a)

    def clock_crop(self, im):
        x, y = self.cfg["clock"]
        return im[y : y + 22, x : x + 90]

    def decode(self, clock, fps=30):
        require(
            clock.shape == (22, 90, 3)
            and clock[:, :, 1].max() > 165
            and clock[:, :, 2].max() < 100,
            "TIME_UNVERIFIED",
            "Clock not found",
        )

        def read(start, templates):
            glyph = clock[6:17, start : start + 8, 1].astype(float)
            scores = np.mean(abs(glyph - templates), axis=(1, 2))
            a, b = np.argsort(scores)[:2]
            require(
                scores[a] < 12 and scores[b] - scores[a] > 4,
                "TIME_UNVERIFIED",
                "Clock glyph mismatch",
            )
            return int(a)

        require(
            cv2.absdiff(clock[6:17, 6:44, 1], self.prefix).mean() < 3,
            "TIME_UNVERIFIED",
            "Only first minute calibrated",
        )
        h = m = 0
        s = 10 * read(44, self.units) + read(53, self.digits)
        f = 10 * read(64, self.tens) + read(73, self.units)
        require(m < 60 and s < 60 and f < fps, "TIME_UNVERIFIED", "Invalid SMPTE")
        return ((h * 60 + m) * 60 + s) * fps + f

    def frame(self, im):
        if self.cfg.get("clock"):
            return self.decode(self.clock_crop(im))
        return None

    def roi(self, im, rect=None):
        result = cut(im, rect or self.cfg["roi"])
        require(
            result.size and result.std() > 2 and result.max() > 18,
            "PREVIEW_STALE",
            "Black or blank preview",
        )
        return result.copy()


def contact(frames):
    cols = min(3, len(frames))
    w = 480
    h = int(w * frames[0][1].shape[0] / frames[0][1].shape[1])
    sheet = np.full(
        (((len(frames) + cols - 1) // cols) * (h + 34), cols * w, 3), 22, np.uint8
    )
    for i, (n, frame) in enumerate(frames):
        y = i // cols * (h + 34)
        x = i % cols * w
        sheet[y : y + h, x : x + w] = cv2.resize(
            frame, (w, h), interpolation=cv2.INTER_AREA
        )
        cv2.putText(
            sheet,
            f"{n // 108000:02}:{n // 1800 % 60:02}:{n // 30 % 60:02}:{n % 30:02}",
            (x + 12, y + h + 23),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.56,
            (217, 237, 235),
            1,
            cv2.LINE_AA,
        )
    return sheet
