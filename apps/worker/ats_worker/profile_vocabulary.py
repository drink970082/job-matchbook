"""The candidate profile's fixed words, for the profile that validates them and the
requirements stage that compares them.

Imports nothing from the package, and must not: `profile` loads `db`, which loads the
requirements stage, so a requirements module that imported `profile` would close a cycle.
"""
from __future__ import annotations

# The education degrees, ranked: the requirements stage compares by rank.
DEGREE_RANK = {0: "none", 1: "high school", 2: "associate", 3: "bachelor's",
               4: "master's", 5: "phd"}

# The `work_authorization` values. A CLOSED set because the requirements stage checks
# sponsorship for NEEDS_SPONSORSHIP alone: an off-vocabulary string like "F-1 OPT" would
# silently disable the whole authorization check. Blank stays legal: "don't check this".
NEEDS_SPONSORSHIP = "needs visa sponsorship"
VALID_WORK_AUTHORIZATION = ("citizen", "permanent resident",
                            "authorized-no-sponsorship", NEEDS_SPONSORSHIP)

# The `security_clearance` values. CLOSED because NO_CLEARANCE alone turns the check on: a
# typo of it would read as "holds one" and silently cut nothing. Every other value counts as
# enough for any posting. Blank is "don't check this".
NO_CLEARANCE = "none"
VALID_SECURITY_CLEARANCE = (NO_CLEARANCE, "confidential", "secret", "top secret", "ts/sci")

# About a year of full-time work at the US federal minimum wage. The profile refuses a
# `min_base_salary` below it ("100" for 100,000 would check nothing), and the requirements
# stage reads no stated figure below it as a year's pay.
LOWEST_ANNUAL_SALARY = 15_000
