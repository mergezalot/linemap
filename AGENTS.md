# Agents

See [DEVELOPMENT.md](DEVELOPMENT.md) for setup, tests and releasing.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`.

- Types: `feat`, `fix`, `perf`, `refactor`, `test`, `docs`, `build`, `ci`, `chore`.
- Scope is the part touched: `core`, `studio`, `cli`, or a stage such as `route`, `bundle`,
  `render`; `examples`, `release`. Leave it out when a change spans everything.
- The summary is lower case, says what changes for the user, and has no trailing period.
- A breaking change gets `!` after the scope and a `BREAKING CHANGE:` footer.

Examples: `feat(studio): download menu with SVG, embedded page and DOT`,
`fix(route): no staircase out of a container`, `docs: europe in the README`.
