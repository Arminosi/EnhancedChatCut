import json
from pathlib import Path
from threading import Timer

import numpy as np
import pytest

from jianying_bridge import live, service, transaction
from jianying_bridge.capture import BridgeError


def test_saved_change(project):
    m = live.Monitor(project)
    start, _ = m.wait()
    assert start["event"] == "snapshot" and start["project"]["segment_count"] == 15
    target = Path(project["project"]) / "draft_content.json"
    content = target.read_bytes()
    t = Timer(0.11, lambda: target.write_bytes(content + b" "))
    t.start()
    try:
        result, _ = m.wait(start["cursor"], 2000)
    finally:
        t.join()
    assert result["event"] == "change"
    assert result["project"]["revision"] != start["project"]["revision"]
    assert m.wait(result["cursor"], 0)[0]["event"] == "timeout"


def test_preview_only(project, monkeypatch):
    value = [1]

    def capture(c):
        return {"frame_30fps": None}, np.full((4, 4, 3), value[0], np.uint8)

    monkeypatch.setattr(live, "current", capture)
    m = live.Monitor(project, True)
    first, _ = m.wait()
    assert m.wait(first["cursor"], 0)[1] is None
    value[0] += 1
    result, im = m.wait(first["cursor"], 0)
    assert result["event"] == "change" and im[0, 0, 0] == 2
    assert result["project"]["revision"] == first["project"]["revision"]


def test_no_preview_permit(project):
    with pytest.raises(BridgeError, match="capture permission"):
        live.Monitor(project, True).wait()


def test_changed_binding(project):
    m = live.Monitor(project)
    service.bind(project["project"], project["media"])
    with pytest.raises(BridgeError, match="Binding"):
        m.wait()


def test_native_guard(tmp_path):
    (tmp_path / "draft_content.json").write_text("opaque")
    folder = tmp_path / "Timelines"
    folder.mkdir()
    p = folder / "project.json"
    p.write_text(json.dumps(dict(id="a", main_timeline_id=None, timelines=[])))
    c = service.bind(tmp_path, tmp_path)
    m = live.Monitor(c)
    first, _ = m.wait()
    assert first["project"]["timeline_content"] == "unknown"
    p.write_text(json.dumps(dict(id="b", main_timeline_id=None, timelines=[])))
    with pytest.raises(BridgeError, match="identity"):
        m.wait(first["cursor"], 100)


def test_snapshot_isolated(tmp_path):
    xml = '<draft><main><video id="v" ref="r"><time duration="2000"/></video></main><multi/></draft>'
    p = tmp_path / "current_draft.xml"
    p.write_text(xml)
    (tmp_path / "target_draft.xml").write_text("unsubmitted")
    c = service.bind(tmp_path, tmp_path, snapshot=True)
    data = transaction.observe(c)
    assert data["segments"][0]["timeline_duration_us"] == 2000000
    assert data["native_sync"] == "unverified"
    with pytest.raises(BridgeError):
        service.bind(tmp_path, tmp_path, edit=True, snapshot=True)
    with pytest.raises(BridgeError):
        transaction.plan(c, data["revision"], [])
    p.write_text("<draft>")
    with pytest.raises(BridgeError, match="No stable snapshot"):
        live.Monitor(c).wait(timeout_ms=0)
