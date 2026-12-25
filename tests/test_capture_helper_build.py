"""The capture helper script finds its binaries wherever cargo writes them."""

import json
import os
from pathlib import Path
import subprocess
import sys
import time

import pytest

from scripts import build_capture_helpers as helpers


@pytest.fixture(autouse=True)
def fresh_lookup():
    helpers.cargo_target_dir.cache_clear()
    yield
    helpers.cargo_target_dir.cache_clear()


def test_the_target_dir_comes_from_cargo(monkeypatch):
    calls = []

    def run(command, *, cwd):
        calls.append((command, cwd))
        return subprocess.CompletedProcess(command, 0, json.dumps({"target_directory": "/shared/target"}))

    monkeypatch.setattr(helpers, "run", run)
    assert helpers.cargo_target_dir() == Path("/shared/target")
    assert helpers.cargo_target_dir() == Path("/shared/target")
    (command, cwd), = calls
    assert command[:2] == ["cargo", "metadata"]
    # Cargo looks for config files from the directory it runs in.
    assert cwd == helpers.TAURI_ROOT


def test_a_second_build_in_the_same_target_dir_waits(tmp_path, monkeypatch):
    monkeypatch.setattr(helpers, "cargo_target_dir", lambda: tmp_path)
    entered = tmp_path / "entered"
    child = (
        "from pathlib import Path\n"
        "from scripts import build_capture_helpers as helpers\n"
        f"helpers.cargo_target_dir = lambda: Path({str(tmp_path)!r})\n"
        "print('ready', flush=True)\n"
        "with helpers.exclusive_target_dir():\n"
        f"    Path({str(entered)!r}).touch()\n"
    )
    with helpers.exclusive_target_dir():
        other = subprocess.Popen(
            [sys.executable, "-c", child], cwd=helpers.ROOT, env=os.environ, stdout=subprocess.PIPE, text=True
        )
        assert other.stdout.readline() == "ready\n"
        time.sleep(0.2)
        assert not entered.exists()
    assert other.wait(timeout=10) == 0
    assert entered.exists()
