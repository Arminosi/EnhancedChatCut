import json
import uuid
from pathlib import Path
from threading import Timer

import pytest

from jianying_bridge import crypto, live, plain, service
from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError
from jianying_bridge.vision import digest


def make_v12_draft(
    folder: Path,
    *,
    app_version: str = "12.0.0",
    new_version: str = "197.0.0",
    with_recognized: bool = False,
):
    folder.mkdir(parents=True, exist_ok=True)
    tl_id = "C4A5384F-FE43-48df-B0B5-0661EEE1B2A1"
    proj_id = "412ADFD0-06FB-46d8-8EE7-372D4300B0FF"
    draft_id = str(uuid.uuid4()).upper()

    texts = [
        {
            "id": "MAT-SUB-1",
            "type": "subtitle",
            "add_type": 2,
            "group_id": "import_1797771777421",
            "words": {},
            "content": json.dumps(
                {
                    "text": "桌面蓝牙音箱",
                    "styles": [{"size": 5, "range": [0, 6]}],
                },
                ensure_ascii=False,
            ),
        },
        {
            "id": "MAT-TXT-1",
            "type": "text",
            "words": {},
            "content": json.dumps(
                {
                    "text": "SONA",
                    "styles": [{"size": 7, "range": [0, 4]}],
                },
                ensure_ascii=False,
            ),
        },
    ]
    sub_segs = [
        {
            "id": "SEG-SUB-1",
            "material_id": "MAT-SUB-1",
            "target_timerange": {"start": 500000, "duration": 3500000},
            "extra_material_refs": ["MAT-ANIM-1"],
            "render_index": 14000,
        }
    ]
    anims = [{"id": "MAT-ANIM-1", "type": "sticker_animation"}, {"id": "MAT-ANIM-2", "type": "sticker_animation"}]
    if with_recognized:
        texts.append(
            {
                "id": "MAT-SUB-REC",
                "type": "subtitle",
                "add_type": 1,
                "recognize_task_id": "task-abc",
                "words": {"text": ["识别"], "start_time": [0], "end_time": [1000]},
                "content": json.dumps(
                    {
                        "text": "识别字幕",
                        "styles": [{"size": 5, "range": [0, 4]}],
                    },
                    ensure_ascii=False,
                ),
            }
        )
        anims.append({"id": "MAT-ANIM-3", "type": "sticker_animation"})
        sub_segs.append(
            {
                "id": "SEG-SUB-REC",
                "material_id": "MAT-SUB-REC",
                "target_timerange": {"start": 5000000, "duration": 3000000},
                "extra_material_refs": ["MAT-ANIM-3"],
                "render_index": 14001,
            }
        )

    doc = {
        "id": tl_id,
        "version": 360000,
        "new_version": new_version,
        "duration": 30000000,
        "canvas_config": {"width": 1920, "height": 1080},
        "platform": {"os": "windows", "app_version": app_version},
        "last_modified_platform": {"os": "windows", "app_version": app_version},
        "materials": {
            "videos": [
                {
                    "id": "MAT-VID-1",
                    "type": "video",
                    "duration": 30000000,
                    "path": "C:/fixtures/.local/media/AURA.mp4",
                }
            ],
            "texts": texts,
            "speeds": [{"id": "MAT-SPD-1", "type": "speed", "speed": 1.0}],
            "placeholder_infos": [{"id": "MAT-PH-1", "type": "placeholder_info"}],
            "canvases": [{"id": "MAT-CAN-1", "type": "canvas_color"}],
            "sound_channel_mappings": [{"id": "MAT-SCM-1", "type": ""}],
            "material_colors": [{"id": "MAT-MC-1"}],
            "vocal_separations": [{"id": "MAT-VS-1", "type": "vocal_separation"}],
            "material_animations": anims,
        },
        "tracks": [
            {
                "id": "TRK-VID",
                "type": "mixed",
                "segments": [
                    {
                        "id": "SEG-VID-1",
                        "material_id": "MAT-VID-1",
                        "source_timerange": {"duration": 30000000},
                        "target_timerange": {"duration": 30000000},
                        "uniform_scale": {},
                        "extra_material_refs": [
                            "MAT-SPD-1",
                            "MAT-PH-1",
                            "MAT-CAN-1",
                            "MAT-SCM-1",
                            "MAT-MC-1",
                            "MAT-VS-1",
                        ],
                    }
                ],
            },
            {"id": "TRK-SUB", "type": "mixed", "flag": 2, "segments": sub_segs},
            {
                "id": "TRK-TXT",
                "type": "mixed",
                "segments": [
                    {
                        "id": "SEG-TXT-1",
                        "material_id": "MAT-TXT-1",
                        "target_timerange": {"duration": 3000000},
                        "extra_material_refs": ["MAT-ANIM-2"],
                        "render_index": 14003,
                    }
                ],
            },
        ],
    }
    meta = {
        "draft_id": draft_id,
        "draft_name": folder.name,
        "draft_fold_path": str(folder).replace("\\", "/"),
        "draft_root_path": str(folder.parent),
    }

    enc_content = crypto.encode(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        seed=b"test-v12-content-" + folder.name.encode(),
    )
    enc_meta = crypto.encode(
        json.dumps(meta, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        seed=b"test-v12-meta-" + folder.name.encode(),
    )

    tl_dir = folder / "Timelines" / tl_id
    tl_dir.mkdir(parents=True, exist_ok=True)
    (folder / "draft_content.json").write_bytes(enc_content)
    (folder / "template-2.tmp").write_bytes(enc_content)
    (tl_dir / "draft_content.json").write_bytes(enc_content)
    (tl_dir / "template-2.tmp").write_bytes(enc_content)
    (folder / "draft_meta_info.json").write_bytes(enc_meta)
    (folder / "timeline_layout.json").write_text(
        json.dumps({"activeTimeline": tl_id}), encoding="utf-8"
    )
    (folder / "Timelines" / "project.json").write_text(
        json.dumps(
            {
                "id": proj_id,
                "main_timeline_id": tl_id,
                "timelines": [{"id": tl_id, "name": "时间线01"}],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return folder, tl_id


def test_crypto_roundtrip_and_determinism():
    plain_bytes = json.dumps(
        {"title": "海康微影测试🎬", "duration": 30000000, "pad": "x" * 60},
        ensure_ascii=False,
    ).encode("utf-8")
    ct1 = crypto.encode(plain_bytes, seed=b"fixed-seed")
    ct2 = crypto.encode(plain_bytes, seed=b"fixed-seed")
    assert ct1 == ct2
    assert crypto.looks_encrypted(ct1)
    dec, was_enc = crypto.decode(ct1)
    assert was_enc and dec == plain_bytes

    # Plaintext passthrough
    dec_plain, was_enc_plain = crypto.decode(plain_bytes)
    assert not was_enc_plain and dec_plain == plain_bytes

    # Tampered tag rejected
    tampered = ct1[:-4] + (b"AAAA" if not ct1.endswith(b"AAAA") else b"BBBB")
    with pytest.raises(ValueError):
        crypto.decode(tampered)
    with pytest.raises(ValueError):
        crypto.decode(b"opaque")


def test_v12_read_only_inspect_and_semantic_origins(tmp_path):
    src, tl_id = make_v12_draft(tmp_path / "orig", with_recognized=True)
    c = service.bind(src, tmp_path, edit=False)
    assert c["format"] == "native" and c["version"] == "12.0.0.15020"
    obs = tx.observe(c)
    assert obs["timeline_content"] == "encrypted_json"
    assert obs["snapshot_status"] == "saved_draft"
    assert obs["draft_name"] == "orig"
    assert obs["active"] == tl_id
    by_id = {s["id"]: s for s in obs["segments"]}
    assert by_id["SEG-VID-1"]["timeline_start_us"] == 0
    assert by_id["SEG-VID-1"]["timeline_duration_us"] == 30000000
    assert by_id["SEG-TXT-1"]["kind"] == "text" and by_id["SEG-TXT-1"]["text"] == "SONA"
    assert by_id["SEG-SUB-1"]["kind"] == "subtitle"
    assert by_id["SEG-SUB-1"]["origin"] == "imported"
    assert by_id["SEG-SUB-1"]["timeline_start_us"] == 500000
    assert by_id["SEG-SUB-REC"]["kind"] == "subtitle"
    assert by_id["SEG-SUB-REC"]["origin"] == "recognized"

    # Read-only guard on un-forked original
    assert not service.capabilities(c)["file_edit"]
    with pytest.raises(BridgeError, match="Bind a writable copy"):
        tx.plan(c, obs["revision"], [])
    with pytest.raises(BridgeError):
        service.bind(src, tmp_path, edit=True)


def test_v12_fork_edit_mirrors_and_rollback(tmp_path):
    src, tl_id = make_v12_draft(tmp_path / "orig", with_recognized=True)
    orig_hash = digest((src / "draft_content.json").read_bytes())

    # .locked refuses fork
    (src / ".locked").touch()
    with pytest.raises(BridgeError):
        plain.safe_copy(src, tmp_path / "blocked")
    (src / ".locked").unlink()

    work = plain.safe_copy(src, tmp_path / "work12")
    assert crypto.looks_encrypted((work / "draft_meta_info.json").read_bytes())

    c = service.bind(work, tmp_path, edit=True)
    caps = service.capabilities(c)
    assert caps["file_edit"] and caps["draft_codec"] == "aes-256-gcm-v1"

    obs = tx.observe(c)
    # Semantic boundary: text != subtitle, recognized words rejected
    with pytest.raises(BridgeError):
        tx.plan(
            c,
            obs["revision"],
            [dict(op="subtitle.update_cues", id="SEG-TXT-1", expected_text="SONA", text="X")],
        )
    with pytest.raises(BridgeError):
        tx.plan(
            c,
            obs["revision"],
            [dict(op="text.update", id="SEG-SUB-1", expected_text="桌面蓝牙音箱", text="X")],
        )
    with pytest.raises(BridgeError):
        tx.plan(
            c,
            obs["revision"],
            [dict(op="subtitle.update_cues", id="SEG-SUB-REC", expected_text="识别字幕", text="X")],
        )

    actions = [
        dict(op="text.update", id="SEG-TXT-1", expected_text="SONA", text="SONA v12"),
        dict(
            op="subtitle.update_cues",
            id="SEG-SUB-1",
            expected_text="桌面蓝牙音箱",
            text="桌面无线音箱",
        ),
        dict(
            op="text.place_style",
            id="SEG-TXT-1",
            text="USB-C",
            start_us=12000000,
            duration_us=2000000,
        ),
        dict(op="timeline.split", id="SEG-VID-1", offset_us=10000000),
        dict(op="audio.volume", id="SEG-VID-1", volume=0.5),
        dict(op="keyframe.set", id="SEG-VID-1", property="scale", offset_us=1000000, value=1.15),
        dict(
            op="text.create",
            id="new",
            text="HIKMICRO",
            start_us=20000000,
            duration_us=3000000,
            size=6,
            x=0,
            y=0.5,
        ),
        dict(
            op="subtitle.import_srt",
            id="new",
            srt="1\n00:00:15,000 --> 00:00:18,000\n导入字幕测试",
        ),
    ]

    mirrors = [
        work / "draft_content.json",
        work / "template-2.tmp",
        work / "Timelines" / tl_id / "draft_content.json",
        work / "Timelines" / tl_id / "template-2.tmp",
    ]
    before_bytes = {m: m.read_bytes() for m in mirrors}

    planned = tx.plan(c, obs["revision"], actions)
    applied = tx.apply(c, planned["plan_id"])
    assert applied["status"] == "applied" and applied["synced_files"] == 4

    # All 4 mirror files must stay encrypted & byte-for-byte identical
    after_set = {m.read_bytes() for m in mirrors}
    assert len(after_set) == 1
    assert crypto.looks_encrypted(next(iter(after_set)))

    after_obs = tx.observe(c)
    after_by_id = {s["id"]: s for s in after_obs["segments"]}
    assert after_by_id["SEG-TXT-1"]["text"] == "SONA v12"
    assert after_by_id["SEG-SUB-1"]["text"] == "桌面无线音箱"
    assert after_by_id["SEG-VID-1"]["timeline_duration_us"] == 10000000
    assert after_by_id["SEG-VID-1"]["volume"] == 0.5
    assert any(
        s.get("text") == "导入字幕测试" and s.get("origin") == "imported"
        for s in after_obs["segments"]
    )
    assert any(s.get("text") == "USB-C" and s["kind"] == "text" for s in after_obs["segments"])

    # Rollback restores ALL 4 mirror files bit-for-bit
    reverted = tx.apply(c, planned["plan_id"], rollback=True)
    assert reverted["status"] == "reverted" and reverted["synced_files"] == 4
    for m in mirrors:
        assert m.read_bytes() == before_bytes[m]

    # Original source untouched
    assert digest((src / "draft_content.json").read_bytes()) == orig_hash


def test_v12_unverified_version_is_read_only(tmp_path):
    src, _ = make_v12_draft(
        tmp_path / "v118", app_version="11.8.0", new_version="193.0.0"
    )
    c = service.bind(src, tmp_path, edit=False)
    obs = tx.observe(c)
    assert obs["timeline_content"] == "encrypted_json"
    assert len(obs["segments"]) == 3
    assert not service.capabilities(c)["file_edit"]
    with pytest.raises(BridgeError):
        service.bind(src, tmp_path, edit=True)
    with pytest.raises(BridgeError):
        plain.safe_copy(src, tmp_path / "copy118")


def test_v12_live_monitor_detects_encrypted_save(tmp_path):
    src, tl_id = make_v12_draft(tmp_path / "live12")
    c = service.bind(src, tmp_path, edit=False)
    m = live.Monitor(c)
    first, _ = m.wait()
    assert first["event"] == "snapshot"
    assert first["project"]["timeline_content"] == "encrypted_json"
    assert first["project"]["segment_count"] == 3

    target = src / "Timelines" / tl_id / "draft_content.json"
    dec, _ = crypto.decode(target.read_bytes())
    doc = json.loads(dec)
    doc["materials"]["texts"][1]["content"] = json.dumps(
        {"text": "SONA LIVE", "styles": [{"size": 7, "range": [0, 9]}]},
        ensure_ascii=False,
    )
    new_enc = crypto.encode(
        json.dumps(doc, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
        seed=b"live-update",
    )

    t = Timer(0.11, lambda: target.write_bytes(new_enc))
    t.start()
    try:
        second, _ = m.wait(first["cursor"], 2000)
    finally:
        t.join()
    assert second["event"] == "change"
    assert second["project"]["revision"] != first["project"]["revision"]
