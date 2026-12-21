import sys
import threading
import time

import numpy as np


class BridgeError(Exception):
    def __init__(self, code, reason):
        self.code = code
        super().__init__(reason)


class WindowCapture:
    def __init__(self, hwnd):
        if sys.platform != "win32":
            raise BridgeError(
                "PREVIEW_UNAVAILABLE",
                "Live WGC window capture is Windows-only; use Web Studio preview or media.frames on macOS.",
            )
        import win32gui as gui
        from windows_capture import WindowsCapture

        self._gui = gui
        self.hwnd = hwnd
        self.condition = threading.Condition()
        self.seq = 0
        self.closed = False
        self.timestamp = 0
        self.engine = WindowsCapture(
            cursor_capture=False, window_hwnd=hwnd, minimum_update_interval=32
        )

        @self.engine.event
        def on_frame_arrived(frame, capture_control):
            with self.condition:
                self.image = np.ascontiguousarray(frame.frame_buffer[:, :, :3])
                self.timestamp = time.monotonic()
                self.seq += 1
                self.condition.notify_all()

        @self.engine.event
        def on_closed():
            with self.condition:
                self.closed = True
                self.condition.notify_all()

        self.control = self.engine.start_free_threaded()

    def read(self, after=0, timeout=1.5):
        gui = self._gui
        if (
            not gui.IsWindow(self.hwnd)
            or gui.IsIconic(self.hwnd)
            or not gui.IsWindowVisible(self.hwnd)
        ):
            raise BridgeError("PREVIEW_STALE", "Window unavailable")
        with self.condition:
            ok = self.condition.wait_for(
                lambda: self.closed or self.timestamp > after, timeout
            )
            if not ok or self.closed or time.monotonic() - self.timestamp > 0.4:
                raise BridgeError("PREVIEW_STALE", "WGC frame timeout")
            return self.image

    def close(self):
        if not self.control.is_finished():
            self.control.stop()

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.close()
