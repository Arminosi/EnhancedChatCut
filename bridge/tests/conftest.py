import os
import tempfile
from pathlib import Path

import pytest

scratch = tempfile.TemporaryDirectory()
os.environ["JYBRIDGE_HOME"] = scratch.name
from jianying_bridge import plain, service, state  # noqa: E402

GOLD = Path("artifacts/golden/landscape")


@pytest.fixture
def project(tmp_path):
    dst = plain.safe_copy(GOLD, tmp_path / "work")
    c = service.bind(dst, tmp_path, True)
    yield c
    (state.HOME / "PAUSE").unlink(missing_ok=True)
