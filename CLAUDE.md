# CLAUDE.md

@AGENTS.md

## Claude Code only

- **Delegate rarely.** Subagents are for large, genuinely independent tracks (a wide
  multi-file sweep) and for the pre-merge review of `docs/DEVELOPMENT.md` section 7. Never
  as a substitute for the verify gate, never for something finishable in a handful of tool
  calls. A skill invoking another skill is not delegation. One agent beats several.
- The `session-boot` skill walks the read order.
- Privacy is also enforced by a PreToolUse hook (`.claude/settings.json`).
