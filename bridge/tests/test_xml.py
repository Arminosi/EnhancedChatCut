import pytest
from defusedxml.common import DefusedXmlException

from jianying_bridge import blueprint as b
from jianying_bridge import service
from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError

SAMPLE = b"""<draft width="1920" height="1080"><main><video id="a" ref="v"><time duration="5000" material_start="0"/><transition ref="tr" duration="200"/><effect ref="fx"/></video><video id="b" ref="v"><time duration="5000" material_start="5000"/></video><video id="c" ref="v"><time duration="5000" material_start="10000"/></video></main><multi><text id="p"><template ref="tpl"/><content><sub text="abc"/></content><time start="0" duration="1000"/></text><subtitle id="cue"><content><sub text="line"/></content><time start="0" duration="500"/></subtitle><audio id="song" ref="m"><time start="0" duration="15000"/></audio></multi><unrecognized retain="1"/></draft>"""


def test_xml():
    raw, detail = b.patch(
        SAMPLE,
        [
            dict(
                op="template.place",
                id="new",
                template_id="p",
                text="New & <tag>",
                start_us=1000000,
                duration_us=1000000,
            ),
            dict(op="effect.reuse", id="b", source_id="a"),
            dict(op="transition.reuse", id="b", source_id="a", duration_us=200000),
            dict(op="audio.fade", id="song", in_us=200000, out_us=200000),
            dict(op="keyframe.volume", id="song", offset_us=200000, volume=36),
            dict(
                op="subtitle.update_cues", id="cue", expected_text="line", text="cue2"
            ),
            dict(op="timeline.trim", id="c", offset_us=100000, duration_us=4000000),
        ],
    )
    assert detail["ripple"]
    assert b.parse(raw).find("unrecognized").get("retain") == "1"
    assert b.summary(raw)["segments"][-1]["text"] == "New & <tag>"
    assert b.parse(raw).find("main/video[@id='b']/transition").get("ref") == "tr"


def test_entities():
    with pytest.raises(DefusedXmlException):
        b.parse(b'<!DOCTYPE x [<!ENTITY xx "boom">]><draft><main/><multi/></draft>')


def test_host_change(tmp_path, monkeypatch):
    monkeypatch.setattr("jianying_bridge.desktop.discover", list)
    for n in ["current", "target"]:
        (tmp_path / f"{n}_draft.xml").write_bytes(SAMPLE)
    c = service.bind(tmp_path, tmp_path, True)
    k = tx.plan(
        c, tx.observe(c)["revision"], [dict(op="audio.volume", id="song", volume=42)]
    )["plan_id"]
    (tmp_path / "id_map.json").write_text("{}")
    with pytest.raises(BridgeError):
        tx.apply(c, k)
    assert (tmp_path / "target_draft.xml").read_bytes() == SAMPLE


def test_upgrade(tmp_path, monkeypatch):
    monkeypatch.setattr(
        "jianying_bridge.desktop.discover", lambda: [dict(version="13")]
    )
    (tmp_path / "target_draft.xml").write_bytes(SAMPLE)
    with pytest.raises(BridgeError):
        service.bind(tmp_path, tmp_path, True)
