"""The optional browser extra (Playwright and playwright-stealth): how the browser executor and
`doctor` look for playwright-stealth, and how every message says to install the extra. Standard
library only at load time: doctor runs where the deps are missing."""
from __future__ import annotations

import os


def in_container() -> bool:
    """Whether this worker runs in a container."""
    return os.path.exists("/.dockerenv")


def install_hint() -> str:
    """How this worker gets the browser extra: the `worker-browser` image in its container
    (#553), else the pip install."""
    if in_container():
        return ("set WORKER_TARGET=worker-browser in the .env beside docker-compose.yml, then run "
                "docker compose up -d --build worker")
    return "pip install -r requirements-browser.txt && playwright install chromium"


def stealth_class():
    """playwright-stealth's `Stealth`, or None when the extra cannot patch a context: not
    installed, too old to have the class (1.x), or failing to load."""
    try:
        from playwright_stealth import Stealth
    except Exception:  # noqa: BLE001 - a broken extra is a missing one, and both callers say so
        return None
    return Stealth
