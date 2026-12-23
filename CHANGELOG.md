# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/), and this
project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.1.0] — 2026-12-23

### Added

- Decision description: a `description` marker column (value in the name row) becomes the decision's `<description>` — Camunda Modeler's "Documentation" — on Camunda 7 and Camunda 8; `import` brings it back into Excel. Rule annotations are unchanged.
- `camunda:inputVariable` (Camunda 7): an optional header row, enabled with `header.inputVariableOffset` (e.g. `4` with `rules.startOffset: 5`), sets the input variable per input column. For Camunda 8 the attribute is not emitted (with a warning), and an entry that refers to it is an error. `import` adds the row automatically and prints the layout to convert back with.
- Linked decisions (DRD): when an input expression of one sheet uses the result of another sheet's decision, the two are linked by an information requirement and written into one `.dmn` named after the top decision, with a laid-out diagram. Unlinked sheets stay separate files, as before. One naming convention for both platforms: the workbook refers to a result the Camunda 8 way (a single-output table by its id, `ID.output` for several outputs, a literal by its variable), and for Camunda 7 the generated DMN gets the Camunda 7 names (`SEASON` → `season`, `PAIR.a` → `a`); the workbook is never changed. A Camunda 7 name in the workbook, an unknown output, a bare multi-output id on Camunda 7, colliding Camunda 7 names, a name two decisions provide and a cycle are errors with the name to write. `import` writes a Camunda 7 source's references back the Camunda 8 way, using the ids the sheets will get. Calling a function that a literal decision returns (`discountFn(amount)`) links them on Camunda 8; on Camunda 7, whose engine evaluates that call to `null`, it is an error. A Camunda 7 name that a local FEEL name would capture (`for net in [1, 2] return PRICE` → `net`) is an error rather than a silent change of meaning. Importing a literal expression keeps a `typeRef` declared on `<literalExpression>` when the variable has none. Set `drd.autoLink: true` to opt in. The default keeps sheets independent.
- Literal-expression decisions: an `expression` marker column (variable name, typeRef, FEEL text in the first rule row) makes a sheet a literal expression instead of a table.
- `import` reads literal-expression decisions and DRDs: one sheet per decision, and it warns when a requirement of the source cannot be derived again from names, when re-conversion would reject a reference, and for each DRD element it leaves out (input data, BKMs, knowledge sources, other decision logic). Before, they were dropped silently.
- README: a "Supported DMN features" matrix for Camunda 7 and Camunda 8, and the list of what is out of scope.
- Config files may declare `configVersion` (an integer, currently `1`). A missing value means `1`, so every existing config keeps working. A config that declares a newer version than the installed excel2dmn understands is refused with a clear message, so rolling the tool back never silently misreads a config written by a newer release. Older versions will be migrated in memory with a warning once a format change needs it.
- `RELEASING.md` documents how to roll a release back (move the `latest` dist-tag, deprecate the bad version, pin the previous Docker image).
- `excel2dmn convert --diagnostics <file>` writes a local JSON bundle for bug reports: tool, Node and OS versions, the options used, the non-default config, and per sheet the hit policy, column types, rule count and every warning or error with its `Sheet!Cell` location. The CLI creates a new file exclusively, redacts known paths and includes analysis findings. A write failure leaves the conversion's exit code unchanged. Review the local bundle before sharing because messages can quote cells.
- CI measures test coverage (`npm run test:coverage`, v8) and fails when it drops below the thresholds in `vitest.config.js`; the lcov report is uploaded as a build artifact.
- `npm run test:engine` (and an `Engine check` workflow): converted decision tables are evaluated by the real Camunda 7 and Camunda 8 decision engines — hit policies, aggregators, ranges, lists, negation, booleans, decimals and multiple outputs — not only re-parsed.
- A `Nightly` workflow that builds and tests against the newest dependencies (within `package.json` ranges nightly, newest majors weekly), runs the licence and audit gates on them, and opens a tracking issue when they break.

### Fixed

- An input's technical name may be any FEEL expression (`amount * 1.2`, `date(orderDate)`), and it is now FEEL syntax-checked, with the error reported at its cell. Before, it was not checked, and a valid expression became the clause `id` verbatim, which is not a valid XML id: Camunda 7 and Camunda 8 both refused to parse the file. Clause ids are now derived separately (`amount_1_2`); plain names such as `region` or `customer.age` keep their ids, so existing output is unchanged.
- FEEL expressions in `string` and `boolean` cells are no longer rejected: inputs such as `starts with(?, "A")`, `matches(?, "^A")`, `string length(?) > 3`, `? = otherVar`, `? = flag`, and outputs such as `"A" + suffix`, `upper case(name)`, `if a then "x" else "y"`, `a > b`. A bare word (`EU`, `flag`) is still reported as a missing quote, and literals are still checked against the column type. `types.string.allowExpressions` and `types.boolean.allowExpressions` now take effect (they were ignored); `types.boolean.allowExpressions` defaults to `true`. `outputEntries.autoQuote` no longer wraps an expression in quotes.
- `toNcNameId` trimmed leading and trailing `_` with a regular expression that is polynomial on long `_` runs (CodeQL `js/polynomial-redos`). Runs are collapsed first, so a linear trim gives the same ids.

- Invalid FEEL syntax now reports the workbook name, sheet/cell, expression context and parser position where available. Invalid sheets are not converted; the CLI exits nonzero. Docker Sandbox discards staged outputs for a failed workbook and can continue processing other workbooks in a batch.

### Changed

- Updated the locked `feelin` version to 8.7.0, ESLint to 10.17.0, and Prettier to 3.10.3. Kept fast-check 4.11.0 and the existing Node 20/22/24 CI matrix.
- Engine validation covers linked decisions and round-trip semantics on both Camunda versions. The Maven dependency-tree goal uses an explicit plugin version.

### Security

- Updated linked CodeQL actions together to 4.39.7 and kept the action SHAs pinned consistently.
- Updated Camunda test-harness dependencies, resolving previously reported Jackson and MessagePack advisory matches. The Java test harness is not part of the npm package or runtime image.
- Documented security review evidence and threat-model boundaries. Diagnostic logs can contain workbook text; review them locally before sharing. FEEL syntax validation does not establish business-rule correctness.

## [1.0.2] — 2026-12-08

> Version 1.0.1 was prepared but never tagged or published to npm; its changes (below) ship in this release.

### Added

- Docker Sandbox: one-command Docker Compose workflow (`docker compose run --rm convert Rules.xlsx`), interactive `excel2dmn-sandbox.sh init` setup (local build, offline TAR or registry digest), batch conversion, and the full npm CLI through `docker compose run --rm cli`. See [docs/DOCKER-SANDBOX.md](./docs/DOCKER-SANDBOX.md).

### Changed

- Dependencies updated: `feelin` 8.3.1, `dmn-moddle` 12.3.0, `commander` 15.1.0, `ajv` 8.20.0; dev tooling `eslint` 10.16, `vitest` 5.1, `prettier` 3.10, `fast-check` 4.11. CI uses `ossf/scorecard-action` 2.6.0.

### Security

- `unzipper` (via `exceljs`) pinned to 0.12.5 with an npm `overrides` entry to fix the high-severity Zip Slip advisory GHSA-2756-j7rr-9464. The remaining moderate `glob` advisory in `exceljs`'s zip-writing dependencies (`archiver`) is not reachable: this package never calls `archiver.glob()`. `exceljs` 4.4.0 is the latest release and no fixed version exists upstream.

## [1.0.1] — 2026-12-06

### Added

- Run Excel-to-DMN conversion from the source checkout in an isolated Docker container without Docker Compose. The wrapper mounts one workbook read-only, writes to a fresh sibling directory, and runs without networking. CI verifies both Camunda targets with a synthetic workbook.
- Releases now create the GitHub Release automatically, with the package tarball and signed [SLSA](https://slsa.dev/) Build L3 provenance (`.intoto.jsonl`) attached. The npm package is published from that same tarball. The Release workflow can also be run by hand for an existing tag to attach provenance to an older release without republishing.
- Property-based round-trip tests (fast-check): arbitrary rule descriptions, labels and FEEL string literals survive DMN → model → DMN unchanged, and rebuilding is byte-stable.

### Security

- `fast-uri` (via `ajv`) updated to 3.1.9 for four moderate advisories.
- The release job runs on Node 24, whose bundled npm supports trusted publishing, instead of upgrading npm with an unpinned `npm install -g npm@latest`.

## [1.0.0] — 2026-10-29

### Added

- README rewritten to introduce the **Excel-as-source-of-truth** paradigm: analysts author decision logic directly in Excel, alongside business data, and convert to deployment-ready DMN in a single command — eliminating the analyst→developer handoff for large rule sets.
- Quickstart sections for **Camunda 7** and **Camunda 8** in README.
- **Migrate from DMN** section in README documenting `excel2dmn import` for bringing existing `.dmn` files into the Excel workflow.

### Changed

- Package version 0.1.5 → **1.0.0** (stable public release).
- README restructured to lead with the workflow paradigm and feature `excel2dmn import` as a first-class migration path.

### Added

- Camunda 8 output target. Select it with `--platform camunda8` (or `"platform": "camunda8"` in the config). Camunda 8 files carry `modeler:executionPlatform="Camunda Cloud"` / `modeler:executionPlatformVersion` on `<definitions>` and omit the Camunda 7 `historyTimeToLive` / `versionTag` extension attributes. The execution-platform version is configurable via `camunda8.executionPlatformVersion` (default `8.6.0`).
- Camunda 8 relaxes the Camunda 7 decision-table type restriction, so the full DMN/FEEL type set (`number`, `time`, `dateTime`, durations, …) is accepted. Camunda 7-only numeric types (`integer`/`long`/`double`) are normalized to `number` in Camunda 8 output (configurable via `types.camunda8NumericAlias`), since Camunda 8's type set has no integer/long/double.
- Camunda 8 output rejects the `PRIORITY` and `OUTPUT ORDER` hit policies, which Camunda 8 does not support (only `UNIQUE`, `ANY`, `FIRST`, `RULE ORDER`, `COLLECT`).
- `excel2dmn import` detects the source platform from `modeler:executionPlatform`, exposes it on the `importDmn` return, and prints a hint to re-convert Camunda 8 templates with `--platform camunda8` (the `.xlsx` template does not itself carry the platform).
- `excel2dmn config` interactive config generator (step-by-step wizard with defaults; `--defaults` writes the full default config non-interactively, `--full` writes every key).
- `excel2dmn.config.example.json` — a complete, ready-to-copy reference config.
- Untyped columns may be written `any`, `none` or `object` (any casing); configurable via `types.anyAliases`.
- `types.anyDmnPlaceholder` controls the `typeRef` emitted for untyped columns (omitted by default).
- The npm package ships `THIRD-PARTY-NOTICES.txt` with the licenses of its production dependencies.

### Changed

- **Breaking:** requires Node.js 20.12 or newer (Node 18 is end-of-life).
- **Breaking:** two sheets with the same decision id (compared after sanitising, ignoring case) are now an error naming the id and both sheets, and neither is written. They used to be renamed `<ID>_2`, `<ID>_3`, … `identity.collisionSuffix` now only de-duplicates rule ids inside one decision (e.g. an `idTemplate` without `<n>`/`<row>`).
- **Breaking:** `excel2dmn init` refuses to overwrite an existing file; pass the new `--force` flag to replace it.
- Unknown config keys (e.g. a typo such as `platfrom`) print a `warning:` on stderr naming the key path. They are still ignored, not an error.
- `excel2dmn init --sheet <name>` warns when the converter would not select that sheet name (e.g. no `DMN` in it).
- `excel2dmn import` prints which config keys to set (`header.allowedValuesOffset`, `header.labelOffset`, `rules.startOffset`) when it switches to the 5-row allowed-values layout.
- The `--sheet` "no sheet" error explains that `--sheet` only narrows the sheets selected by `sheet.match`/`sheet.value`.
- Standardised the wildcard/untyped column keyword to canonical **`Any`** (aligned with Camunda 8's documented type name). `any`/`none`/`object` are still accepted case-insensitively on input; reverse `import` now writes `Any` into the Excel type cell. Emitted DMN is unchanged (untyped columns still omit `typeRef`, matching the Camunda Modeler).
- `commander` 12 → 15, `dmn-moddle` 12.0 → 12.2, `feelin` 7 → 8 (FEEL parsing is unchanged; `luxon` is no longer a dependency).
- Patched vulnerable transitive dependencies (`fast-uri`, `brace-expansion`).

### Fixed

- `validation.enforceAllowedValues` now rejects out-of-domain input values whatever `validation.feel.mode` is (they were skipped with `"off"`, and with `"any-inputs"` for typed columns).
- Every error printed by the CLI now carries the `error: ` prefix (read and config errors were bare).
- Two sheets whose output file is the same (e.g. a fixed `output.fileNameTemplate`) are reported as an error and not written, instead of silently overwriting each other; `output.fileNameTemplate` must be non-empty. An output path that would leave the output directory (e.g. an id of `../x` with `identity.sanitizeId: false`) is rejected for that sheet.
- `excel2dmn init --sheet` rejects names Excel does not allow (longer than 31 characters or containing `: \ / ? * [ ]`).
- An invalid regular expression in `sheet.value` (with `sheet.match: "regex"`) is reported as a config error.
- `output.fileNameTemplate` placeholders are substituted literally (an id containing `$&` is no longer expanded).
- `excel2dmn import` no longer mistakes an old-version `<definitions>` inside an XML comment for the root.
- The `excel2dmn config` wizard consumes answers that arrive together (pasted or piped into a terminal) instead of dropping all but the first.
- `excel2dmn import -o` into a directory that does not exist failed; missing parent directories are now created, as for convert.
- Read errors for the input of convert and import name the path (`Cannot read <path>: it is a directory, not a file` instead of a bare `EISDIR` or "not a valid .xlsx workbook").
- `excel2dmn config` answers to the overwrite question and the wizard no longer lose each other's lines when they arrive together (one shared input reader).
- `--validate-only` now reports output-path collisions and out-of-directory paths, as a real run would.
- convert refuses to overwrite its input workbook (`-o x.xlsx`, or a template resolving to it; also through a symlink, hard link or case-variant path, and under `--validate-only`), and `import -o` refuses to overwrite the input DMN (also through a link).
- `excel2dmn import` of a DMN 1.1/1.2 (or 1.4/1.5) file is rejected with a message naming the DMN version, instead of a confusing "no decision table" error.
- An `excel2dmn import` write error names the output path.
- `excel2dmn --version` reported `0.1.0` regardless of the installed version.
- `-o/--out` was ignored: the single-sheet result is now written to the named file, and the multi-sheet error is raised before any file is written.
- One invalid DMN sheet no longer blocks its valid siblings: each sheet is written independently and every failing sheet is reported (exit code stays non-zero).
- Conversion warnings (`types.nonCamundaTypeAction: "warn"`, a table with zero input columns) are now printed on stderr; zero input columns now produces a warning, as documented.
- `outputEntries.autoQuote` and `outputEntries.requireQuotes: false` had no effect, since unquoted string outputs were rejected before either option was applied.
- `validation.enforceAllowedValues` is now implemented: literal entries and numeric ranges outside a column's allowed values are reported with a cell coordinate.
- An unknown `COLLECT` aggregator (anything but `SUM`/`MIN`/`MAX`/`COUNT`) is rejected, and lower-case aggregators are upper-cased, instead of producing invalid DMN.
- Duplicate technical names among input/output columns are rejected with a header error instead of producing a DMN with duplicate element ids.
- `excel2dmn import` lost the `COLLECT` aggregator (`SUM`/`MIN`/`MAX`/`COUNT`), so re-converting the template dropped `aggregation`; it is now written into the `policy` column at `hitPolicy.aggregatorOffset`.
- `excel2dmn import` copied the first input's entries into every input that shares its expression (same for outputs sharing a name); entries are now placed by position.
- `excel2dmn import` crashed on two decisions with the same name or a name with characters Excel forbids in sheet names (`: \ / ? * [ ]`), and cut long names to 31 characters after adding ` DMN`, so the sheet was no longer converted. Sheet names are now sanitised, de-duplicated and keep `DMN`.
- `excel2dmn import` of a file without a `.dmn` extension overwrote the source with the workbook; the default output is now `<input>.xlsx` for such files.
- The config is now validated against `schema/config.schema.json` (spec §7.1), so a wrong type such as `"header": { "labelOffset": "x" }` fails with an error naming the file and key instead of being used.
- The config schema now checks the enumerated keys (`platform`, `sheet.match`, `identity.idCase`, `types.nonCamundaTypeAction`, `validation.feel.mode`, `output.namespaceStyle`, `analysis.failOn`, `analysis.format`); every violation is reported at once with the allowed values. An empty config file now means "all defaults" instead of a JSON parse error.
- `analysis.failOn: "error"` / `"any"` had no effect; matching findings now make the run exit 1 (the DMN is still written).
- `excel2dmn --help` now lists the options of the default `convert` command.
- A file that is not an `.xlsx` workbook, `import` of malformed XML, and `--sheet` naming a missing sheet now produce errors naming the file or sheet; an unknown hit policy lists the allowed ones.
- `excel2dmn init` folded `ß`/`Ł`/`ø`/`đ` in `--name` differently from the converter (`Straße` → `STRA_E`); it now uses the same id rules. The template gains the instructions helper cell from spec §7.2.
- `excel2dmn config` on a non-TTY stdin now says on stderr that it wrote the full defaults instead of running the wizard.
- README described a 5-row header and listed `number` as a type; the default
  header is 4 rows (allowed values are an opt-in fifth row) and `number` is
  rejected by default in favour of Camunda types.

## [0.1.5] - 2026-07-14 — not published

Tagged, but the release workflow failed and the version never reached npm. Its
changes are listed under [Unreleased].

## [0.1.4] - 2026-07-08

### Changed

- Example workbook uses the Camunda `integer` type instead of `number`.

## [0.1.3] - 2026-07-08

### Changed

- Example workbook uses the Camunda `integer` type instead of `number`.
- Added `RELEASING.md`.

## [0.1.2] - 2026-07-08 — not published

Tagged, but the release workflow failed and the version never reached npm.

## [0.1.1] - 2026-07-08

### Changed

- Releases are published from GitHub Actions over npm OIDC Trusted Publishing, with provenance.
- Added the OpenSSF Scorecard workflow.
- Pinned `uuid` to a non-vulnerable version via `overrides`.

## [0.1.0] - 2026-07-08

### Added

- Excel → DMN 1.3 conversion, one `.dmn` per `DMN` sheet.
- Marker-driven, position-independent parsing (`input`/`output`/`policy`/`ID`/`name`/`Annotations`).
- Type-aware FEEL validation with `Sheet!Cell` diagnostics (via `feelin`).
- Allowed values (`inputValues`/`outputValues`); hit policies incl. `COLLECT` aggregator.
- Annotations mapped to rule `<description>`.
- Camunda 7 `historyTimeToLive` / `versionTag`.
- Readable, deterministic element ids.
- Static analysis: overlap / duplicate / shadowed / gaps.
- `excel2dmn init` template generator.
- `excel2dmn import` reverse converter (DMN → xlsx), byte-identical round-trip.
- Config file + CLI, JSON Schema for the intermediate model.

[Unreleased]: https://github.com/illia-loshchinin/excel2dmn/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/illia-loshchinin/excel2dmn/compare/v1.0.2...v1.1.0
[1.0.2]: https://github.com/illia-loshchinin/excel2dmn/compare/v1.0.0...v1.0.2
[1.0.1]: https://github.com/illia-loshchinin/excel2dmn/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/illia-loshchinin/excel2dmn/compare/v0.1.5...v1.0.0
[0.1.5]: https://github.com/illia-loshchinin/excel2dmn/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/illia-loshchinin/excel2dmn/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/illia-loshchinin/excel2dmn/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/illia-loshchinin/excel2dmn/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/illia-loshchinin/excel2dmn/compare/3c3a1c9...v0.1.1
[0.1.0]: https://www.npmjs.com/package/excel2dmn/v/0.1.0
