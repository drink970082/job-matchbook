"""The optional playwright-stealth extra, looked for in one way by the browser executor and
by `doctor`. Standard library only at load time: doctor runs where the deps are missing."""
from __future__ import annotations


def stealth_class():
    """playwright-stealth's `Stealth`, or None when the extra cannot patch a context: not
    installed, too old to have the class (1.x), or failing to load."""
    try:
        from playwright_stealth import Stealth
    except Exception:  # noqa: BLE001 - a broken extra is a missing one, and both callers say so
        return None
    return Stealth
