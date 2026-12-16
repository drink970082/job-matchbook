# CLAUDE.md

@AGENTS.md

## Claude Code only

- **Delegate rarely.** Subagents are for large, genuinely independent tracks (a wide
  multi-file sweep) and for the pre-merge review a code change owes
  (`docs/DEVELOPMENT.md` section 7). Never
  as a substitute for the verify gate, never for something finishable in a handful of tool
  calls. A skill invoking another skill is not delegation. One agent beats several.
- No Claude Code hook guards privacy: the git pre-commit hook does, once `make install` has
  run in the clone.
