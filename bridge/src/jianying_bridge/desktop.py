import plistlib
import sys
from pathlib import Path

import psutil

if sys.platform == "win32":
    import ctypes as c

    import win32api as api
    import win32gui as gui
    import win32process

    u = c.windll.user32


def physical():
    if sys.platform == "win32":
        u.SetThreadDpiAwarenessContext(c.c_void_p(-4))


def process(hwnd):
    if sys.platform != "win32":
        return None
    return win32process.GetWindowThreadProcessId(hwnd)[1]


def _macos_app_version(exe_path: Path) -> str:
    # Typical path: /Applications/VideoFusion-macOS.app/Contents/MacOS/VideoFusion-macOS
    for parent in exe_path.parents:
        plist = parent / "Info.plist"
        if parent.name == "Contents" and plist.is_file():
            try:
                with plist.open("rb") as f:
                    info = plistlib.load(f)
                return str(
                    info.get("CFBundleShortVersionString")
                    or info.get("CFBundleVersion")
                    or "unknown"
                )
            except Exception:
                return "unknown"
    return "unknown"


def _discover_macos():
    rows = []
    targets = {"videofusion-macos", "jianyingpro", "capcut"}
    for p in psutil.process_iter(["pid", "name", "exe", "create_time"]):
        try:
            name = (p.info.get("name") or "").lower()
            if name not in targets:
                continue
            exe = Path(p.info["exe"]) if p.info.get("exe") else None
            ver = _macos_app_version(exe) if exe else "unknown"
            rows.append(
                dict(
                    hwnd=p.info["pid"],
                    pid=p.info["pid"],
                    version=ver,
                    dpi=144,
                    size=[0, 0],
                    started=p.info.get("create_time") or 0.0,
                    foreground=False,
                    minimized=False,
                    platform="darwin",
                )
            )
        except (psutil.Error, OSError):
            continue
    return rows


def discover():
    if sys.platform == "darwin":
        return _discover_macos()
    if sys.platform != "win32":
        return []
    physical()
    rows = []

    def visit(h, _):
        if not gui.IsWindowVisible(h) or gui.GetWindowText(h) != "剪映专业版":
            return
        try:
            p = psutil.Process(process(h))
            if p.name().lower() != "jianyingpro.exe":
                return
            v = api.GetFileVersionInfo(p.exe(), "\\")
            ver = ".".join(
                str(i)
                for k in ["FileVersionMS", "FileVersionLS"]
                for i in (v[k] >> 16, v[k] & 65535)
            )
            rows.append(
                dict(
                    hwnd=h,
                    pid=p.pid,
                    version=ver,
                    dpi=u.GetDpiForWindow(h),
                    size=list(gui.GetClientRect(h)[2:]),
                    started=p.create_time(),
                    foreground=h == gui.GetForegroundWindow(),
                    minimized=bool(gui.IsIconic(h)),
                )
            )
        except (psutil.Error, api.error):
            return

    gui.EnumWindows(visit, None)
    return rows
