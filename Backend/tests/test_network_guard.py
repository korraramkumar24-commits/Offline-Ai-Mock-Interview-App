"""Static checks that keep network clients out of the runtime package."""

import pytest

from app.services.network_guard import assert_no_outbound_network_code


@pytest.mark.parametrize(
    "source",
    [
        "import http.client",
        "from urllib3 import PoolManager",
        "import websockets",
        "import openai",
    ],
)
def test_guard_rejects_network_client_imports(tmp_path, source):
    (tmp_path / "offline.py").write_text(source, encoding="utf-8")

    with pytest.raises(RuntimeError, match="Outbound network client import is prohibited"):
        assert_no_outbound_network_code(tmp_path)


def test_guard_allows_loopback_urls(tmp_path):
    (tmp_path / "offline.py").write_text(
        'LOCAL_URL = "http://127.0.0.1:8788"\n',
        encoding="utf-8",
    )

    assert_no_outbound_network_code(tmp_path)
