import importlib
import sys

import pytest


@pytest.mark.skipif(sys.version_info < (3, 11), reason="typing-extensions is a dependency there")
def test_imports_without_typing_extensions(monkeypatch):
    # pyproject installs typing-extensions only on Python < 3.11.
    monkeypatch.setitem(sys.modules, "typing_extensions", None)
    for name in [m for m in sys.modules if m == "weaveos" or m.startswith("weaveos.")]:
        monkeypatch.delitem(sys.modules, name)
    weaveos = importlib.import_module("weaveos")
    assert weaveos.WeaveOS
