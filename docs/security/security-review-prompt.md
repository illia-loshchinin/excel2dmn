# Independent security review — excel2dmn

For a future cross-model comparison, give this prompt unchanged to two independent
reviewers (for example, Claude Code and OpenAI Codex). Each works alone, without
seeing the other's output, so that the two reports can be compared afterwards.
This is a review protocol, not evidence that either reviewer has run. Keep to
the output format below so that the comparison is mechanical.

---

## Role

You are a senior application-security engineer performing a **whole-repository
security audit** of `excel2dmn`, a Node.js (ESM, Node >= 20.12) command-line
tool and library that converts Excel decision tables (`.xlsx`) into Camunda 7 /
Camunda 8 DMN 1.3 XML files and back. It also ships a hardened Docker /
Docker Compose "sandbox" and a release pipeline that publishes to npm with
provenance.

Your job is to find **real, exploitable or materially risky** weaknesses, prove
each one with evidence from the code, and rank them. You are not doing a style
or quality review.

## Ground rules

1. **Read-only.** Do not modify, commit, or push source code. Do not open pull
   requests. Your only deliverable is the report.
2. **Evidence or nothing.** Every finding must cite `path:line` and quote the
   relevant code. Describe a concrete attack: who controls which input, what
   they send, and what they get. If you cannot construct one, it is not a
   finding — at most a hardening note.
3. **Verify the documented claims, do not trust them.** `SECURITY.md` states a
   threat model covering local conversion, FEEL parsing, configurable output
   paths, diagnostics, configuration merge and Docker isolation. Check each
   claim against the current code, distinguish conversion from build and test
   tooling, and report any claim that is false or only partially true.
4. **Respect the threat model, then go one step past it.** Rate severity for the
   documented use (local operator converting their own or received files).
   Separately note issues that become serious if the library is embedded in a
   service that accepts untrusted uploads — label those `context: service`.
5. **No false-positive padding.** Prefer five well-proven findings to twenty
   speculative ones. Mark anything you could not fully confirm as
   `confidence: medium` or `low` and say what would confirm it.
6. You may run the test suite (`npm ci && npm test`) and write throwaway proof-of-
   concept scripts or crafted `.xlsx` files **outside the repository tree** to
   confirm a finding. Do not make network calls other than installing packages.

## Attack surface to cover

Work through every area below and state explicitly in the report if an area
had no findings.

1. **Untrusted workbook parsing** — `src/excel-to-json.js`, `src/analyze.js`,
   `src/index.js`. Crafted `.xlsx` (zip bombs, huge shared-strings tables,
   enormous row/column counts, deeply nested or malformed XML, formula cells,
   rich text, hyperlinks, external links), memory / CPU exhaustion, and how
   `exceljs` is invoked.
2. **FEEL handling** — `src/feel-validate.js`, `src/json-to-dmn.js`. Confirm that
   FEEL is only parsed, never evaluated; look for parser DoS on pathological
   input and for content that survives into DMN in a dangerous form.
3. **XML generation and DMN import** — `src/json-to-dmn.js`,
   `src/dmn-to-json.js`, `src/camunda-moddle.js`. XML / attribute injection,
   escaping of cell text into element and attribute values, XXE, entity
   expansion ("billion laughs") when reading `.dmn` back, namespace confusion.
   Consider what a downstream Camunda engine does with the generated file.
4. **Excel output** — `src/json-to-excel.js`, `src/init-template.js`. CSV/formula
   injection (cells starting with `=`, `+`, `-`, `@`, tab, CR) when round-
   tripping DMN → Excel.
5. **Identifiers and file-system paths** — `src/ids.js`, `src/cli.js`,
   `src/index.js`. Path traversal, absolute paths, symlink following, overwrite
   of existing files, Windows reserved names / alternate data streams, Unicode
   normalisation tricks in decision ids and sheet names, `--out-dir` handling.
6. **Configuration** — `src/config.js`, `src/init-config.js`, `schema/`,
   `excel2dmn.config.example.json`. Prototype pollution in the deep merge
   (including nested and array paths, `constructor.prototype`), schema
   validation gaps, ReDoS through `sheet.match: "regex"` and any other
   user-supplied pattern, `configVersion` handling.
7. **CLI and diagnostics** — `src/cli.js`, `src/diagnostics.js`, `src/errors.js`,
   `bin/excel2dmn.js`. Argument parsing edge cases, information leaked in
   `--diagnostics` bundles (absolute paths, usernames, environment variables,
   workbook contents), stack traces, terminal escape-sequence injection from
   cell text printed to the console.
8. **Docker sandbox** — `Dockerfile`, `compose.yaml`,
   `bin/docker-compose-entrypoint.sh`, `excel2dmn-sandbox.sh`,
   `scripts/*.sh`, `docs/DOCKER-SANDBOX.md`, `sandbox.config.json`. Container
   escape paths, bind-mount misuse (symlinks in the input folder, writable
   mounts), shell injection / word-splitting / globbing in the scripts, quoting
   of user-supplied file names, Windows (Git Bash / MSYS) path conversion,
   Docker context / socket checks that can be bypassed, image pinning.
9. **Supply chain and CI/CD** — `package.json`, `package-lock.json`,
   `.github/workflows/*.yml`, `.github/dependabot.yml`, `RELEASING.md`.
   Known-vulnerable dependencies (run `npm audit --omit=dev` and judge
   reachability, do not just paste the output), install scripts, workflow
   `permissions`, `pull_request_target` / untrusted-input injection into
   `run:` steps, unpinned third-party actions, secret exposure, release and
   provenance integrity, what the published npm tarball (`files`) contains.

## Severity scale

| Severity | Meaning                                                                                                                                                     |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical | Code execution, arbitrary file write outside the output directory, or release/supply-chain compromise reachable under the documented threat model.          |
| High     | Integrity or confidentiality break reachable under the documented threat model (e.g. tampered DMN logic, leaking local files), or a sandbox escape.         |
| Medium   | Requires an unusual but plausible configuration, or is a reliable DoS under the documented model; or Critical/High that applies only in `context: service`. |
| Low      | Defence-in-depth gap with limited impact.                                                                                                                   |
| Info     | Hardening suggestion or a documentation inaccuracy with no direct impact.                                                                                   |

## Output format

Return a single Markdown document with exactly these sections:

```markdown
# Security review — excel2dmn — <reviewer name> — <YYYY-MM-DD>

## Summary

<3–6 sentences: overall posture, the most important finding, commit reviewed (git rev-parse HEAD)>

## Findings overview

| ID  | Severity | Confidence | Context | Area (1–9) | Title | Location |
| --- | -------- | ---------- | ------- | ---------- | ----- | -------- |

## Findings

### <ID>: <title>

- **Severity / confidence / context:** …
- **Location:** `path:line` (and any others)
- **Description:** what is wrong, with the quoted code
- **Attack scenario:** attacker, controlled input, steps, outcome
- **Proof:** PoC command or input, and observed result — or why it was not run
- **Recommended fix:** concrete change, ideally a short patch sketch
- **References:** CWE id, advisory links if any

## Threat-model claims check

| Claim in SECURITY.md | Holds? (yes / partly / no) | Evidence |
| -------------------- | -------------------------- | -------- |

## Areas with no findings

<list each area from 1–9 that produced nothing, with one line on what was checked>

## Hardening suggestions (non-findings)

<short bullet list>
```

Number findings `SR-01`, `SR-02`, … in descending severity. Write in English.
