import json
import plistlib
from pathlib import Path

import pytest

from jianying_bridge import capture, crypto, desktop, plain, service, state
from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError


def _make_macos_draft(folder: Path, *, encrypted: bool = False):
    folder.mkdir(parents=True, exist_ok=True)
    tl_id = "A1B2C3D4-E5F6-4789-ABCD-0123456789AB"
    doc = {
        "id": tl_id,
        "version": 360000,
        "new_version": "195.0.0",
        "duration": 10000000,
        "canvas_config": {"width": 1920, "height": 1080},
        "platform": {"os": "mac", "app_version": "11.9.0"},
        "last_modified_platform": {"os": "mac", "app_version": "11.9.0"},
        "materials": {
            "texts": [
                {
                    "id": "MAC-SUB-1",
                    "type": "subtitle",
                    "add_type": 2,
                    "group_id": "import_mac001",
                    "words": {},
                    "content": json.dumps(
                        {"text": "Mac 字幕测试", "styles": [{"size": 5, "range": [0, 8]}]},
                        ensure_ascii=False,
                    ),
                },
                {
                    "id": "MAC-TXT-1",
                    "type": "text",
                    "words": {},
                    "content": json.dumps(
                        {"text": "MAC TITLE", "styles": [{"size": 7, "range": [0, 9]}]},
                        ensure_ascii=False,
                    ),
                },
            ],
            "material_animations": [
                {"id": "MAC-AN-1", "type": "sticker_animation"},
                {"id": "MAC-AN-2", "type": "sticker_animation"},
            ],
        },
        "tracks": [
            {
                "id": "MAC-TRK-1",
                "type": "mixed",
                "flag": 2,
                "segments": [
                    {
                        "id": "MAC-SEG-SUB",
                        "material_id": "MAC-SUB-1",
                        "target_timerange": {"start": 500000, "duration": 2500000},
                        "extra_material_refs": ["MAC-AN-1"],
                    }
                ],
            },
            {
                "id": "MAC-TRK-2",
                "type": "mixed",
                "segments": [
                    {
                        "id": "MAC-SEG-TXT",
                        "material_id": "MAC-TXT-1",
                        "target_timerange": {"duration": 2000000},
                        "extra_material_refs": ["MAC-AN-2"],
                    }
                ],
            },
        ],
    }
    meta = {
        "draft_id": "MAC-DRAFT-001",
        "draft_name": folder.name,
        "draft_fold_path": str(folder).replace("\\", "/"),
        "draft_root_path": str(folder.parent),
    }
    raw_doc = json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    raw_meta = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if encrypted:
        raw_doc = crypto.encode(raw_doc, seed=b"mac-doc")
        raw_meta = crypto.encode(raw_meta, seed=b"mac-meta")

    tl_dir = folder / "Timelines" / tl_id
    tl_dir.mkdir(parents=True, exist_ok=True)
    # macOS Jianying uses draft_info.json
    (folder / "draft_info.json").write_bytes(raw_doc)
    (tl_dir / "draft_info.json").write_bytes(raw_doc)
    (folder / "draft_meta_info.json").write_bytes(raw_meta)
    (folder / "timeline_layout.json").write_text(
        json.dumps({"activeTimeline": tl_id}), encoding="utf-8"
    )
    (folder / "Timelines" / "project.json").write_text(
        json.dumps(
            {
                "id": "MAC-PROJ-001",
                "main_timeline_id": tl_id,
                "timelines": [{"id": tl_id, "name": "时间线01"}],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return folder, tl_id


@pytest.mark.parametrize("encrypted", [False, True])
def test_macos_draft_info_fork_edit_and_rollback(tmp_path, encrypted):
    src, tl_id = _make_macos_draft(tmp_path / f"mac_draft_{encrypted}", encrypted=encrypted)
    work = plain.safe_copy(src, tmp_path / f"mac_work_{encrypted}")
    c = service.bind(work, tmp_path, edit=True)
    assert c["version"] == "macos-draft"
    obs = tx.observe(c)
    assert obs["draft_name"] == work.name
    by_id = {s["id"]: s for s in obs["segments"]}
    assert by_id["MAC-SEG-SUB"]["text"] == "Mac 字幕测试"
    assert by_id["MAC-SEG-SUB"]["origin"] == "imported"

    mirrors = [
        work / "draft_info.json",
        work / "Timelines" / tl_id / "draft_info.json",
    ]
    before = [m.read_bytes() for m in mirrors]

    planned = tx.plan(
        c,
        obs["revision"],
        [
            dict(
                op="subtitle.update_cues",
                id="MAC-SEG-SUB",
                expected_text="Mac 字幕测试",
                text="Mac 字幕已更新",
            )
        ],
    )
    applied = tx.apply(c, planned["plan_id"])
    assert applied["status"] == "applied" and applied["synced_files"] == 2
    assert len({m.read_bytes() for m in mirrors}) == 1
    assert crypto.looks_encrypted(mirrors[0].read_bytes()) is encrypted
    assert tx.observe(c)["segments"][0]["text"] == "Mac 字幕已更新"

    reverted = tx.apply(c, planned["plan_id"], rollback=True)
    assert reverted["status"] == "reverted"
    assert [m.read_bytes() for m in mirrors] == before


def test_macos_home_plist_and_capture_guard(tmp_path, monkeypatch):
    monkeypatch.delenv("JYBRIDGE_HOME", raising=False)
    monkeypatch.setattr(state.sys, "platform", "darwin")
    h = state.default_home()
    assert h.parts[-3:] == ("Library", "Application Support", "JianyingAgentBridge")

    app_contents = tmp_path / "VideoFusion-macOS.app" / "Contents"
    exe = app_contents / "MacOS" / "VideoFusion-macOS"
    exe.parent.mkdir(parents=True)
    exe.write_bytes(b"")
    with (app_contents / "Info.plist").open("wb") as f:
        plistlib.dump({"CFBundleShortVersionString": "12.0.0"}, f)
    assert desktop._macos_app_version(exe) == "12.0.0"

    monkeypatch.setattr(capture.sys, "platform", "darwin")
    with pytest.raises(BridgeError) as err:
        capture.WindowCapture(12345)
    assert err.value.code == "PREVIEW_UNAVAILABLE"
