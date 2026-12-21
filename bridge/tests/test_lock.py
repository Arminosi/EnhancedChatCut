import threading

import pytest

from jianying_bridge import transaction as tx
from jianying_bridge.capture import BridgeError


def test_same_target_busy(project, monkeypatch):
    entered = threading.Event()
    release = threading.Event()

    def hold(*args):
        entered.set()
        release.wait(4)

    monkeypatch.setattr(tx, "commit", hold)
    worker = threading.Thread(target=tx.apply, args=(project, "first"))
    worker.start()
    try:
        assert entered.wait(2)
        with pytest.raises(BridgeError) as status:
            tx.apply(project, "second")
        assert status.value.code == "DRAFT_BUSY"
    finally:
        release.set()
        worker.join()
