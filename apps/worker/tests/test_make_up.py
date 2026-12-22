"""`make up` on a new checkout and on an existing one, with a stand-in for `docker`."""
import os
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]

pytestmark = pytest.mark.skipif(shutil.which("make") is None, reason="needs make")

# Records its arguments and the uid it was given; `docker inspect` answers healthy, no restart.
DOCKER = """#!/bin/sh
echo "$HOST_UID $*" >> calls
case "$*" in *RestartCount*) echo 0 ;; *Health*) echo healthy ;; esac
"""


@pytest.fixture
def checkout(tmp_path):
    for name in ("Makefile", ".env.example"):
        shutil.copy(ROOT / name, tmp_path / name)
    stub = tmp_path / "bin" / "docker"
    stub.parent.mkdir()
    stub.write_text(DOCKER)
    stub.chmod(0o755)
    return tmp_path


def _up(checkout):
    env = {**os.environ, "PATH": f"{checkout / 'bin'}:{os.environ['PATH']}"}
    run = subprocess.run(["make", "up"], cwd=checkout, env=env, capture_output=True, text=True, timeout=60)
    assert run.returncode == 0, run.stdout + run.stderr
    return run.stdout


def test_a_new_checkout_gets_an_env_file_with_the_worker_on(checkout):
    out = _up(checkout)
    lines = (checkout / ".env").read_text().splitlines()
    assert "COMPOSE_PROFILES=worker" in lines
    assert f"HOST_UID={os.getuid()}" in lines and f"HOST_GID={os.getgid()}" in lines
    assert (checkout / "db").is_dir()
    assert f"{os.getuid()} compose up --build -d" in (checkout / "calls").read_text().splitlines()
    assert "http://127.0.0.1:3000 " in out


def test_an_existing_env_file_is_kept_and_its_port_shown(checkout):
    (checkout / ".env").write_text("WEB_PUBLISH_PORT=3300\n")
    assert "http://127.0.0.1:3300 " in _up(checkout)
    assert (checkout / ".env").read_text() == "WEB_PUBLISH_PORT=3300\n"


def test_a_database_without_an_env_file_gets_none(checkout):
    """A native-worker install: the template would start a second worker on its database."""
    (checkout / "db").mkdir()
    (checkout / "db" / "applications.db").touch()
    _up(checkout)
    assert not (checkout / ".env").exists()
