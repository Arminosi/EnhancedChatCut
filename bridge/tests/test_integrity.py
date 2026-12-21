from pathlib import Path

import pytest

from jianying_bridge import service, vision
from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError


def test_rebind_has_history_but_not_old_authority(project):
    def new_plan(c):
        data = tx.observe(c)
        return tx.plan(
            c,
            data["revision"],
            [
                dict(
                    id=data["segments"][10]["id"],
                    op="text.update",
                    expected_text="SONA",
                    text="safe",
                )
            ],
        )["plan_id"]

    key = new_plan(project)
    k2 = new_plan(project)
    tx.apply(project, key)
    c = service.bind(project["project"], project["media"], True)
    assert len(tx.history(c)) == 2
    tx.apply(c, key, True)
    with pytest.raises(BridgeError, match="expired or"):
        tx.apply(c, k2)


def test_unknown_layout():
    assert vision.package("99.0.0") is None
    from numpy import zeros

    for dpi in (96, 120, 144):
        profile = vision.package("12.0.0.15020", dpi)
        assert profile.cfg["dpi"] == dpi
        with pytest.raises(BridgeError):
            profile.validate(zeros((100, 100, 3)))
        with pytest.raises(BridgeError):
            profile.roi(zeros((1808, 3008, 3)))


def test_stale_backup(project):
    d = tx.observe(project)
    plan = tx.plan(
        project,
        d["revision"],
        [dict(id=d["segments"][8]["id"], op="audio.volume", volume=0.28)],
    )
    key = plan["plan_id"]
    tx.apply(project, key)
    target = Path(project["project"]) / "draft_content.json"
    good = target.read_bytes()
    tx.backup(key).write_bytes(b"invalid")
    with pytest.raises(BridgeError):
        tx.apply(project, key, True)
    assert target.read_bytes() == good
