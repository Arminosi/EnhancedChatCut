"""Media is confined to explicitly bound, local files. No network protocols."""

import json
import sqlite3
import subprocess
import time
from contextlib import closing
from pathlib import Path

import cv2
import numpy as np

from .state import HOME
from .vision import digest, require

EXT = {".mov", ".mp4", ".mkv", ".webm", ".wav", ".mp3", ".m4a", ".jpg", ".png"}


def local(root, name):
    require(
        isinstance(name, str)
        and 0 < len(name) <= 255
        and name not in (".", "..")
        and not any(c in name for c in ("/", "\\", ":", "\0")),
        "INVALID_ARGUMENT",
        "Use a direct child filename",
    )
    require(root.resolve() == root, "PERMISSION_DENIED", "Media root changed")
    p = (root / name).resolve(strict=True)
    require(
        p.is_file()
        and p.stat().st_nlink == 1
        and p.parent == root
        and not str(p).startswith(chr(92) * 2),
        "PERMISSION_DENIED",
        "Outside allowed media root",
    )
    return p


def run(cmd):
    proc = subprocess.run(
        cmd,
        capture_output=True,
        stdin=subprocess.DEVNULL,
        timeout=30,
        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    require(proc.returncode == 0, "MEDIA_ERROR", "FFmpeg failed to read source")
    return proc.stdout, proc.stderr


def identity(path):
    s = path.stat()
    with path.open("rb") as f:
        header = f.read(65536)
        f.seek(max(0, s.st_size - 65536))
        return digest(
            str((str(path), s.st_size, s.st_mtime_ns)).encode() + header + f.read(65536)
        )


def query(root, name):
    path = local(root, name)
    require(path.suffix.lower() in EXT, "INVALID_ARGUMENT", "Unsupported media")
    key = identity(path)
    with closing(sqlite3.connect(HOME / "index.db")) as db, db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS media(id TEXT PRIMARY KEY,data TEXT,created REAL)"
        )
        row = db.execute("SELECT data FROM media WHERE id=?", (key,)).fetchone()
        if row:
            return dict(**json.loads(row[0]), cache_hit=True)
        data, _ = run(
            [
                "ffprobe",
                "-v",
                "error",
                "-protocol_whitelist",
                "file",
                "-format_whitelist",
                "mov,matroska,webm,mp3,wav,image2,png_pipe,jpeg_pipe",
                "-show_entries",
                "format=duration:stream=codec_type,codec_name,width,height,duration,avg_frame_rate,r_frame_rate,sample_rate,channels:stream_side_data=rotation",
                "-of",
                "json",
                str(path),
            ]
        )
        info = dict(
            json.loads(data), asset_id=key, filename=name, source="original_media"
        )
        if any(t["codec_type"] == "audio" for t in info["streams"]):
            audio, _ = run(
                [
                    "ffmpeg",
                    "-v",
                    "error",
                    "-protocol_whitelist",
                    "file",
                    "-format_whitelist",
                    "mov,matroska,webm,mp3,wav,image2,png_pipe,jpeg_pipe",
                    "-i",
                    str(path),
                    "-t",
                    "60",
                    "-ac",
                    "1",
                    "-ar",
                    "8000",
                    "-f",
                    "s16le",
                    "-",
                ]
            )
            y = np.frombuffer(audio, dtype="<i2").astype(float) / 32768
            info["rms_per_second"] = [
                round(float(np.sqrt(np.mean(y[i : i + 8000] ** 2))), 5)
                for i in range(0, len(y), 8000)
            ]
        db.execute(
            "INSERT OR REPLACE INTO media VALUES(?,?,?)",
            (key, json.dumps(info), time.time()),
        )
    return dict(**info, cache_hit=False)


def extract(root, name, pts_us, size=640):
    import re

    require(
        0 <= pts_us <= 86400_000_000 and 160 <= size <= 960,
        "INVALID_ARGUMENT",
        "Invalid time or size",
    )
    info = query(root, name)
    require(
        any(t["codec_type"] == "video" for t in info["streams"]),
        "MEDIA_ERROR",
        "No video",
    )
    key = f"{info['asset_id']}-{pts_us}-{size}"
    path = HOME / (key + ".jpg")
    meta = HOME / (key + ".json")
    if meta.exists() and path.exists():
        return json.loads(meta.read_text()), cv2.imread(str(path))
    raw, err = run(
        [
            "ffmpeg",
            "-hide_banner",
            "-protocol_whitelist",
            "file",
            "-format_whitelist",
            "mov,matroska,webm,mp3,wav,image2,png_pipe,jpeg_pipe",
            "-ss",
            f"{pts_us / 1e6:.6f}",
            "-copyts",
            "-i",
            str(local(root, name)),
            "-vf",
            f"scale={size}:{size}:force_original_aspect_ratio=decrease,showinfo",
            "-frames:v",
            "1",
            "-f",
            "image2pipe",
            "-c:v",
            "mjpeg",
            "-",
        ]
    )
    pts = re.search(rb"pts_time:\s*([\d.e+-]+)", err)
    require(pts and raw, "TIME_UNVERIFIED", "Missing media frame")
    report = dict(
        asset_id=info["asset_id"],
        requested_us=pts_us,
        pts_us=round(float(pts[1]) * 1e6),
        source="original_media",
    )
    path.write_bytes(raw)
    meta.write_text(json.dumps(report))
    return report, cv2.imdecode(np.frombuffer(raw, np.uint8), 1)
