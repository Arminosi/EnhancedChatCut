import json
from pathlib import Path

import pyJianYingDraft as jy
import pytest

from jianying_bridge import media, plain, service, state
from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError
from jianying_bridge.vision import digest


def change(c):
    d = tx.observe(c)
    return tx.plan(
        c,
        d["revision"],
        [
            dict(
                op="text.update",
                id=d["segments"][10]["id"],
                expected_text="SONA",
                text="File test",
            )
        ],
    )["plan_id"]


def test_roundtrip(project):
    src = tx.paths(project)[0]
    start = src.read_bytes()
    key = change(project)
    assert start == src.read_bytes()
    result = tx.apply(project, key)
    assert not result["native_applied"]
    assert tx.observe(project)["segments"][10]["text"] == "File test"
    assert (
        len(
            jy.DraftFolder(str(src.parent.parent))
            .load_template(src.parent.name)
            .list_imported_tracks()
        )
        == 7
    )
    with pytest.raises(BridgeError):
        tx.apply(project, key)
    tx.apply(project, key, True)
    assert src.read_bytes() == start


def test_race(project):
    a, b = change(project), change(project)
    tx.apply(project, a)
    with pytest.raises(BridgeError, match="expired or"):
        tx.apply(project, b)
    src = tx.paths(project)[0]
    src.write_bytes(src.read_bytes() + b" ")
    with pytest.raises(BridgeError):
        tx.apply(project, a, True)


def test_pause(project):
    key = change(project)
    (state.HOME / "PAUSE").touch()
    with pytest.raises(BridgeError):
        tx.apply(project, key)
    assert not service.capabilities(project)["file_edit"]


def test_wrong_session(project):
    k = change(project)
    service.bind(project["project"], project["media"])
    with pytest.raises(BridgeError):
        tx.apply(project, k)


def test_lock(project):
    k = change(project)
    (Path(project["project"]) / ".locked").touch()
    with pytest.raises(BridgeError):
        tx.apply(project, k)


def test_read_only(tmp_path):
    c = service.bind("artifacts/golden/landscape", tmp_path)
    with pytest.raises(BridgeError):
        change(c)
    with pytest.raises(BridgeError):
        service.bind("artifacts/golden/landscape", tmp_path, True)


def test_opaque(tmp_path):
    (tmp_path / "draft_content.json").write_bytes(b"opaque")
    c = service.bind(tmp_path, tmp_path)
    assert tx.observe(c)["snapshot_status"] == "partial"
    with pytest.raises(BridgeError):
        service.bind(tmp_path, tmp_path, True)
    with pytest.raises(json.JSONDecodeError):
        plain.safe_copy(tmp_path, tmp_path.parent / "bad")


def test_schema(project):
    path = tx.paths(project)[0]
    d = json.loads(path.read_bytes())
    d["new_version"] = "future"
    path.write_text(json.dumps(d))
    with pytest.raises(BridgeError):
        tx.observe(project)


@pytest.mark.parametrize("mode", ["before", "after", "conflict"])
def test_recovery(project, monkeypatch, mode):
    key = change(project)
    orig = tx.persist

    def crash(path, data, expected=None):
        if expected is None:
            return orig(path, data)
        if mode == "after":
            orig(path, data, expected)
        if mode == "conflict":
            path.write_bytes(b"external")
        raise OSError("power loss")

    monkeypatch.setattr(tx, "persist", crash)
    with pytest.raises(OSError):
        tx.apply(project, key)
    with tx.journal() as db:
        db.execute("UPDATE edits SET created=0 WHERE id=?", (key,))
    if mode == "conflict":
        with pytest.raises(BridgeError):
            tx.recover(project, key)
        assert tx.paths(project)[0].read_bytes() == b"external"
    else:
        assert tx.recover(project, key)["status"] == (
            "applied" if mode == "after" else "aborted"
        )


@pytest.mark.parametrize("op,i", [("subtitle.update_cues", 10), ("text.update", 12)])
def test_semantic_boundary(project, op, i):
    rev, raw, _ = tx.revision(project)
    row = plain.summary(raw)["segments"][i]
    with pytest.raises(BridgeError):
        plain.patch(
            raw, [dict(op=op, id=row["id"], expected_text=row["text"], text="x")]
        )


def test_integrity(project):
    _, raw, _ = tx.revision(project)
    d = json.loads(raw)
    d["future"] = {"keep": 123}
    i = d["tracks"][0]["segments"][2]["id"]
    new, _ = plain.patch(
        json.dumps(d).encode(), [dict(op="timeline.split", id=i, offset_us=1000000)]
    )
    after = json.loads(new)
    assert d["future"] == after["future"]
    assert after["tracks"][1:] == d["tracks"][1:]
    one, two = after["tracks"][0]["segments"][2:4]
    for k in ("target_timerange", "source_timerange"):
        assert one[k]["start"] + one[k]["duration"] == two[k]["start"]
        assert two[k]["start"] + two[k]["duration"] == 15000000


def test_srt():
    with pytest.raises(BridgeError):
        list(plain.srt("1\n00:00:03,000 --> 00:00:01,000\nX"))
    assert list(plain.srt("1\n00:00:00,100 --> 00:00:00,600\na\nb")) == [
        (100000, 500000, "a\nb")
    ]


def test_media_fence(tmp_path):
    for name in ["../x.mp4", "C:/X.mp4", "\\\\server\\share\\x.wav", "x.mp4:secret"]:
        with pytest.raises(BridgeError):
            media.local(tmp_path, name)


def test_atomic_late_write(tmp_path):
    p = tmp_path / "a"
    p.write_bytes(b"human")
    with pytest.raises(BridgeError):
        tx.persist(p, b"bridge", digest(b"old"))
    assert p.read_bytes() == b"human"


def test_no_input_injection():
    for path in Path("src/jianying_bridge").glob("*.py"):
        for keyword in (
            "SendInput",
            "mouse_event",
            "keybd_event",
            "SetCursorPos",
            "SetForegroundWindow",
            "JianyingController",
        ):
            assert keyword not in path.read_text(encoding="utf8")
