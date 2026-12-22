# Contributing

Bug reports are most useful with the smallest caption file that shows the problem. Remove anything private first.

For a code change:

1. `npm ci`, then `npm run dev`.
2. Add a test that fails without your change.
3. Run `npm run format:check && npm run lint && npm run typecheck && npm test && npm run test:e2e`.

Two rules hold the project together:

- A limit needs a published source, linked in `docs/rules.md`. Anything else is labelled a heuristic.
- An automatic fix must be idempotent, keep every word and in time, and create no overlap. If a person has to judge the result, make it a suggestion.
