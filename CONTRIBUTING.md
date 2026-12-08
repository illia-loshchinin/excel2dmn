# Contributing

Thanks for your interest! This project favours small, well-tested changes.

## Setup

```bash
npm install
npm test
npm run lint
```

## Guidelines

- **ESM, Node ≥ 18.** Keep modules small and pure where possible.
- **Every behaviour change ships with a test.** Golden fixtures live in `test/fixtures/`.
- Regenerate golden files intentionally (never hand-edit `*.expected.dmn`); ids are
  deterministic, so a legitimate change is a reviewable diff.
- A nightly workflow installs the newest dependencies allowed by `package.json` (lockfile ignored) and a
  weekly one tries the newest majors; on failure it opens a tracking issue. A red nightly means a
  dependency moved in a way CI's lockfile hides — fix it (pin, override or adapt), do not mute it.
- Run `npm run format` (Prettier) and `npm run lint` (ESLint) before opening a PR.
- Verify any dmn-moddle structural change by re-parsing the output with zero warnings.

## Reporting issues

Include the smallest workbook that reproduces the problem (or its header layout)
and the exact command + output.
