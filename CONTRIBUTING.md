# Contributing

Thanks for your interest! This project favours small, well-tested changes.

## Setup

```bash
npm ci
npm test
npm run lint
npm run test:coverage   # what CI runs: also enforces the coverage thresholds
```

## Guidelines

- **ESM.** Use Node 24 for development. CI also runs the complete suite on Node 20, 22 and 26.
  Keep fast-check on 4.x while testing on Node 20. Version 5 requires Node 22.12 or later.
  Keep modules small and pure where possible.
- **Every behaviour change ships with a test.** Golden fixtures live in `test/fixtures/`.
- Regenerate golden files intentionally (never hand-edit `*.expected.dmn`); ids are
  deterministic, so a legitimate change is a reviewable diff.
- Coverage thresholds live in `vitest.config.js` and are a ratchet: CI fails if coverage drops below them.
  Raise them when coverage rises; do not lower them to get a change through.
- `npm run test:engine` converts decision tables and has the real Camunda 7 and 8 engines evaluate
  them (Java 21 + Maven; see `test/engine/README.md`). Add a case there when a change affects what
  the emitted DMN _decides_, not only how it looks.
- A nightly workflow installs the newest dependencies allowed by `package.json` (a fresh resolution, not the committed lockfile) and a
  weekly one tries the newest majors; on failure it opens a tracking issue. A red nightly means a
  dependency moved in a way CI's lockfile hides — fix it (pin, override or adapt), do not mute it.
- Run `npm run format` (Prettier) and `npm run lint` (ESLint) before opening a PR.
- Verify any dmn-moddle structural change by re-parsing the output with zero warnings.

## Reporting issues

Include the smallest workbook that reproduces the problem (or its header layout)
and the exact command + output.
