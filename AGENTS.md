# TypeHass

## Agent skills

### Issue tracker

Issues live in GitHub Issues on JaykeOps/TypeHass, managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label names (needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Code style

Code explains itself through names, types and small functions, and carries no comments, JSDoc included. The reason behind a choice belongs in the commit message, the PR or an ADR. Comment text the code emits as output, such as in generated files, is not a code comment.
