# excel2dmn

[![CI](https://github.com/illia-loshchinin/excel2dmn/actions/workflows/ci.yml/badge.svg)](https://github.com/illia-loshchinin/excel2dmn/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/excel2dmn.svg)](https://www.npmjs.com/package/excel2dmn)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node.js](https://img.shields.io/node/v/excel2dmn.svg)](https://nodejs.org)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/illia-loshchinin/excel2dmn/badge)](https://securityscorecards.dev/viewer/?uri=github.com/illia-loshchinin/excel2dmn)
[![Provenance](https://img.shields.io/badge/npm-provenance-brightgreen)](https://docs.npmjs.com/generating-provenance-statements)

**The business rules are already in Excel. Now the DMN can be too.**

`excel2dmn` converts pre-formatted Excel workbooks into production-ready **DMN 1.3** decision
tables, and turns existing `.dmn` files back into editable Excel. Works with **Camunda 7**,
**Camunda 8**, and any DMN 1.3-compatible engine.

---

## The Problem

Large decision tables — pricing tiers, eligibility matrices, routing logic — are owned and
maintained by business analysts, and they live in Excel. Getting those rules into a BPM engine has
traditionally required a handoff: the analyst writes the logic in Excel, a developer re-enters it
into a modeler, and both sides try to stay in sync. The larger the table, the worse this gets — a
200-row decision table becomes a recurring, error-prone, multi-day exercise. The Excel and the
deployed DMN drift apart.

`excel2dmn` removes the handoff. The **workbook is the source**. Analysts write rules in Excel
using a simple header convention; one command produces a deployment-ready `.dmn`. No copy-paste,
no re-typing, no drift. A 300-row table takes the same command as a 10-row one.

---

## Features

- Marker-driven, position-independent parsing — no fixed rows or columns
- One workbook → **one `.dmn` per `DMN` sheet**
- **Camunda 7** (default) and **Camunda 8** output (`--platform camunda8`); compatible with any
  **DMN 1.3** engine
- Type-aware **FEEL validation** with precise `Sheet!Cell` error reporting — FEEL expressions
  in input expressions (`amount * 1.2`, `customer.age`) and in rule cells (`starts with(?, "A")`,
  `upper case(name)`) and literal decisions are syntax-checked and emitted verbatim. Errors
  identify the workbook, sheet, cell and parser character position; syntax validation does not
  execute expressions or guarantee business semantics.
- **Allowed values**, **hit policies**, **annotations**
- **Readable, deterministic IDs** — clean diffs and byte-stable output
- Static **analysis**: overlap, duplicate, shadowed, and gap detection
- `excel2dmn init` scaffolds a ready-to-fill template
- **Reverse import** (`excel2dmn import`): existing `.dmn` → `.xlsx`
- Covers every decision-table element Camunda Modeler edits — see
  [Supported DMN features](#supported-dmn-features)

---

## Supported DMN features

`excel2dmn` covers **every DMN 1.3 decision-table element that Camunda Modeler edits and the
Camunda 7 / Camunda 8 engines execute**, in both directions (Excel → DMN and `import` DMN → Excel). Each row below is covered by the e2e QA
scenarios in [`test/e2e/scenarios/`](./test/e2e/scenarios/).

| DMN element                                                                                            | Where it lives in Excel                                    |                         Camunda 7                         |                                   Camunda 8                                   |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | :-------------------------------------------------------: | :---------------------------------------------------------------------------: |
| Decision `id`, `name`                                                                                  | `ID` / `name` marker columns                               |                            ✅                             |                                      ✅                                       |
| Decision `description` (Modeler "Documentation")                                                       | `description` marker column                                |                            ✅                             |                                      ✅                                       |
| Hit policies `UNIQUE` `FIRST` `ANY` `RULE ORDER` `COLLECT`                                             | `policy` marker column                                     |                            ✅                             |                                      ✅                                       |
| `COLLECT` aggregators `SUM` `MIN` `MAX` `COUNT`                                                        | `policy` column, type row                                  |                            ✅                             |                                      ✅                                       |
| Hit policies `PRIORITY` `OUTPUT ORDER`                                                                 | `policy` marker column                                     |                            ✅                             |                   ❌ not supported by Camunda 8 — rejected                    |
| Input expression — any FEEL (`amount`, `customer.age`, `amount * 1.2`)                                 | name row of an `input` column, FEEL-validated              |                            ✅                             |                                      ✅                                       |
| Input / output `label`                                                                                 | label row                                                  |                            ✅                             |                                      ✅                                       |
| `typeRef`                                                                                              | type row                                                   | `string` `boolean` `integer` `long` `double` `date` `Any` |                   also `number` `time` `dateTime` durations                   |
| Allowed values (`inputValues` / `outputValues`)                                                        | optional allowed-values row (`header.allowedValuesOffset`) |                            ✅                             |                                      ✅                                       |
| `camunda:inputVariable`                                                                                | optional input-variable row (`header.inputVariableOffset`) |                            ✅                             | ⚠️ Camunda 7 only — dropped with a warning; an entry that uses it is an error |
| Input entries — FEEL unary tests (`> 5`, `[1..10]`, `not("A")`, `starts with(?, "A")`, `? = otherVar`) | rule cells, type-aware FEEL validation                     |                            ✅                             |                                      ✅                                       |
| Output entries — FEEL expressions (`"GOLD"`, `base * 1.2`, `upper case(name)`, `if … then … else …`)   | rule cells, type-aware FEEL validation                     |                            ✅                             |                                      ✅                                       |
| Rule annotations (rule `description`)                                                                  | `annotations` marker column(s)                             |                            ✅                             |                                      ✅                                       |
| `historyTimeToLive`, `versionTag`                                                                      | config (`camunda.*`)                                       |                            ✅                             |                           — (not part of Camunda 8)                           |
| Execution-platform metadata                                                                            | config (`camunda8.*`)                                      |                             —                             |                                      ✅                                       |
| Literal-expression decision (variable, typeRef, FEEL text)                                             | an `expression` marker column instead of the table columns |                            ✅                             |                                      ✅                                       |
| DRD — decisions linked by information requirements, found from names (§ below)                         | one sheet per decision; linked sheets → one `.dmn`         |                            ✅                             |                                      ✅                                       |
| Diagram (DMNDI shape)                                                                                  | generated                                                  |                            ✅                             |                                      ✅                                       |

**Outside the scope of a decision-table workbook** (not converted):

- The other DRD elements — input data, business knowledge models (BKMs), knowledge sources and
  knowledge/authority requirements. `import` keeps the decisions and the requirements between
  them and warns about the rest.
- Decision logic other than a decision table or a literal expression (context, invocation,
  relation, list, function) — `import` skips such decisions.
- Expression languages other than FEEL (JUEL, JavaScript, Groovy in Camunda 7).
- `defaultOutputEntry`, and descriptions on individual input/output columns (DMN 1.3 allows
  them, but Camunda Modeler does not edit them and the Camunda 7 engine ignores the default).
- DMN 1.1 / 1.2 / 1.4 / 1.5 files on `import` — open and save them in a current Camunda Modeler
  to upgrade to DMN 1.3 first.

---

## Install

Requires Node.js 20.12 or newer.

```bash
npm install -g excel2dmn
# or run without installing:
npx excel2dmn rules.xlsx
```

---

## Quickstart

On Windows, macOS or Linux without host Node.js, see the [Docker Sandbox guide](./docs/DOCKER-SANDBOX.md).

```bash
# 1. Scaffold a template, open it in Excel and fill in your rules
excel2dmn init --name "Shipping Rate" -o shipping_DMN.xlsx

# 2. Convert to DMN (Camunda 7 is the default)
excel2dmn shipping_DMN.xlsx --out-dir out/

# 3. For Camunda 8, add --platform camunda8
excel2dmn shipping_DMN.xlsx --platform camunda8 --out-dir out/

# 4. Validate and run static analysis before deploying
excel2dmn shipping_DMN.xlsx --validate-only
excel2dmn shipping_DMN.xlsx --analyze
```

**Camunda 7** output includes `camunda:historyTimeToLive` / `camunda:versionTag` metadata. Deploy
via the REST API, Maven plugin, or Camunda Modeler.

**Camunda 8** output includes `modeler:executionPlatform="Camunda Cloud"` metadata, accepts the
full FEEL type set (`number`, `time`, `dateTime`, durations), and rejects `PRIORITY` /
`OUTPUT ORDER` hit policies (not supported by Camunda 8). Deploy via Zeebe or the Web Modeler.

**Other DMN 1.3 engines** — the decision table content (rules, inputs, outputs, FEEL expressions)
is standard DMN 1.3; the platform metadata above is additive and ignored by other engines. For
maximum portability, use `number` or untyped columns instead of the Camunda 7 numeric types
(`integer`, `long`, `double`).

---

## Docker Sandbox

### 1. Build the image locally

With Docker and Compose available, clone `main` for the latest development version
(not necessarily released):

```bash
git clone --branch main https://github.com/illia-loshchinin/excel2dmn.git
cd excel2dmn
```

**Optional: stable release.** Before building, switch to a published tag that includes
Docker Sandbox. Replace `RELEASE_TAG` with that tag. Skip this step to stay on `main`:

```bash
git switch --detach RELEASE_TAG
```

Then run the setup wizard (use Git Bash on Windows):

```bash
bash ./excel2dmn-sandbox.sh init
```

Press Enter to build the local image and Enter again to keep the default converter config.
Init runs Docker build, names the image `excel2dmn-sandbox:local`, prepares `input/` and
`output/`, and pins the image ID in `.env`. You do not need to edit `compose.yaml` or
`sandbox.config.json`. The first build usually downloads the base image and npm dependencies;
nothing is published. For automation, use `bash ./excel2dmn-sandbox.sh init --build`.

### 2. Run the converter

Put `Rules.xlsx` in `input/`, then run:

```sh
docker compose run --rm convert "Rules.xlsx"
docker compose run --rm convert "Rules.xlsx" --out-dir "reports"
docker compose run --rm convert --input-dir "monthly" --out-dir "reports"
```

Results go to `output/Rules.dmn/run.*` by default, or `output/reports/run.*` in the second
example. Batch mode processes all `.xlsx` files directly inside `input/monthly/`.
The container runs offline, with the input and config mounted read-only. See the
[Docker guide](./docs/DOCKER-SANDBOX.md) for Linux UID/GID settings, optional registry or TAR
installation, and arbitrary host paths. For import, templates, configuration, or any npm CLI
flag, use [`docker compose run --rm cli`](./docs/DOCKER-SANDBOX.md#full-cli-same-commands-as-npm).

---

## Import an Existing DMN

Already have `.dmn` files? `excel2dmn import` brings them into the Excel workflow:

```bash
# Turn an existing DMN into an editable Excel template
excel2dmn import existing.dmn -o existing_DMN.xlsx

# Edit in Excel, then convert back
excel2dmn existing_DMN.xlsx --out-dir out/

# Camunda 8 source: pass the platform flag on the way back
excel2dmn existing_DMN.xlsx --platform camunda8 --out-dir out/
```

`import` accepts DMN 1.3 only — open older files in Camunda Modeler first to upgrade them. When
the source DMN uses allowed values, `import` prints the config snippet needed to convert the
template back cleanly.

---

## Configuration

All markers, offsets, and output options are configurable via `excel2dmn.config.json` (or
`--config`). Precedence: CLI flags → `--config` → `./excel2dmn.config.json` → built-in defaults.

```bash
excel2dmn config              # interactive wizard → excel2dmn.config.json
excel2dmn config --defaults   # write the full default config without prompts
```

Key things you can configure:

| Area             | What you can change                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------- |
| Sheet selection  | Which sheet name pattern triggers conversion (`sheet.match`, `sheet.value`)                   |
| Header offsets   | Row positions for name, type, allowed values, label (`header.*Offset`)                        |
| Allowed values   | Enable the 5-row layout for dropdown constraints                                              |
| Input variables  | Add a `camunda:inputVariable` row (`header.inputVariableOffset`, Camunda 7)                   |
| Rule IDs         | Template for generated rule IDs (`rules.idTemplate`)                                          |
| Output filenames | File naming template (`output.fileNameTemplate`)                                              |
| Types            | Aliases for `Any`, numeric type normalisation (`types.*`)                                     |
| FEEL validation  | Strictness mode (`validation.feel.mode`), expressions per type (`types.<t>.allowExpressions`) |
| Platform         | `camunda7` (default) or `camunda8`                                                            |

The complete reference is
[`excel2dmn.config.example.json`](./excel2dmn.config.example.json); every field is documented in
[`SOLUTION_SPEC.md` §7.1](./SOLUTION_SPEC.md).

### Reporting a problem

Add `--diagnostics <file>` to a `convert` run to create a local JSON bundle for a bug report.
Choose a new filename each time. The CLI uses exclusive creation with owner-only permissions
(`0600` on POSIX). If the target exists, including a symlink, the CLI prints a warning and
preserves the conversion's exit code. Nothing is uploaded.

```bash
excel2dmn rules.xlsx --diagnostics diagnostics.json
```

The bundle records versions, options, non-default configuration, table shape, warnings,
errors and analysis findings. It replaces known local paths with labels and omits rule rows.
Review it before sharing. Messages can quote cell values and configuration can contain
sensitive information.

---

## The Sheet Template

Only sheets whose **name contains `DMN`** are processed. Each sheet uses a **4-row header**:

| Row    | Purpose                                                                                                                                                                                      |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Marker | `input` · `output` · `policy` · `ID` · `name` · `description` · `Annotations` · `expression` (anything else = ignored)                                                                       |
| Name   | Input: the input expression — a name (`orderTotal`), a path (`customer.age`) or any FEEL (`amount * 1.2`). Output: its name. For `ID`/`name`/`description`/`policy` this row holds the value |
| Type   | `string` · `boolean` · `integer` · `long` · `double` · `date` · `Any`; Camunda 8 also accepts `number`, `time`, `dateTime`, durations                                                        |
| Label  | Human column header, directly above the rules                                                                                                                                                |

Rules follow beneath the header; reading stops at the first fully-empty row. An `Annotations` cell
becomes that rule's `<description>`; the `description` column's value becomes the description of
the whole decision.

Two optional header rows are switched on in the config:

- **Allowed values** — `"header": { "allowedValuesOffset": 3, "labelOffset": 4 }, "rules": { "startOffset": 5 }`
  (the row sits above the label row).
- **Input variable** (Camunda 7 `camunda:inputVariable`) — `"header": { "inputVariableOffset": 4 }, "rules": { "startOffset": 5 }`
  (the row sits below the label row; with allowed values too, use `inputVariableOffset: 5` and
  `startOffset: 6`). A blank cell means no input variable for that column. See [`SOLUTION_SPEC.md`](./SOLUTION_SPEC.md) for the full
  format contract and `definitions/shipping_rates_DMN.xlsx` for a worked example.

### Several linked decisions (DRD) and literal expressions

A sheet can hold a **literal-expression decision** instead of a table: an `expression` marker
column whose name row is the result variable, whose type row is its `typeRef` and whose first rule
row is the FEEL text (`amount * 1.2`). `ID`, `name` and `description` work as for a table.

Existing workbooks keep one file per sheet by default. To link decisions, set
`"drd": { "autoLink": true }` in the configuration used for import and conversion.
With linking enabled, every selected sheet must parse successfully before any file is written.
When an input expression (or a literal expression) of one sheet uses the **result of another
sheet's decision**, the two are linked by an information requirement and written into **one
`.dmn`** (a DRD), named after the decision at the top. Sheets that nobody links stay separate
files.

**One naming convention for both platforms — the Camunda 8 one.** In the workbook you refer to
another decision's result the way Camunda 8 provides it. For Camunda 7 the converter rewrites the
references in the generated `.dmn` to the names Camunda 7 provides; your workbook is never
changed:

| Required decision                      | Write in Excel   | Generated for Camunda 7 |
| -------------------------------------- | ---------------- | ----------------------- |
| decision table with one output `o`     | the id: `SEASON` | `o`                     |
| decision table with outputs `o1`, `o2` | `PAIR.o1`        | `o1`                    |
| literal expression, variable `v`       | `v`              | `v`                     |

So `Dish`'s input `SEASON = "summer"` stays as written for Camunda 8 and becomes
`season = "summer"` for Camunda 7 (when `SEASON`'s output is `season`). Errors, each with the name
to write instead: a Camunda 7 name in the workbook (`season` for a single-output table, `a`
instead of `PAIR.a`), an output the table does not have, a bare `PAIR` for a table with several
outputs on Camunda 7 (it cannot provide all outputs at once), two required decisions whose
Camunda 7 names collide (`A + B`, both with output `score`), a name two decisions provide and a
cycle. A literal decision may return a function (`function(x) x * 0.9`); calling it
(`discountFn(amount)`) links the two on Camunda 8, and is an error on Camunda 7, whose engine
passes the function on but evaluates its call to `null`. `import` of a Camunda 7 DMN writes the references back the Camunda 8 way.
Import rejects a name rewrite that would capture a local or existing free reference, or whose
required decision provider is ambiguous, before writing the workbook. Matching unqualified names
inside filter predicates can refer to an implicit item field; linking or import rejects that
ambiguity. Use `item.field` for the local field. For Camunda 7, all exports from direct and transitive required
decisions must have distinct names, including exports that the consumer never references.

---

## Programmatic API

```js
import { convert, loadConfig } from 'excel2dmn';

const { results, problems } = await convert('rules.xlsx', { config: loadConfig({}) });
```

```js
import { readFileSync } from 'node:fs';
import { dmnToModels, buildDmn, loadConfig } from 'excel2dmn';

const [model] = await dmnToModels(readFileSync('c8.dmn', 'utf8'), loadConfig({}));
const cfg = loadConfig({ overrides: { platform: model.__platform } });
const xml = await buildDmn(model, cfg);
```

`dmnToModels` exposes the detected platform as `model.__platform` (`'camunda7'` or `'camunda8'`).
`buildDmn` always builds for the platform in the config you pass.

---

## Development

```bash
npm install
npm test          # vitest (golden-file, multi-sheet, validation, analysis, init)
npm run test:coverage   # same, plus the coverage thresholds CI enforces
npm run lint
npm run test:engine   # evaluate the output with the real Camunda 7 and 8 engines (needs Java + Maven)
npm run convert -- definitions/shipping_rates_DMN.xlsx --out-dir out
```

---

## Security

`excel2dmn` is a local CLI: it makes **no network calls** and **never executes spreadsheet
content** (FEEL expressions are parsed, not evaluated). See [`SECURITY.md`](./SECURITY.md).

---

## Contributing

Issues and PRs welcome — see [`CONTRIBUTING.md`](./CONTRIBUTING.md) and
[`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

---

## License

MIT © excel2dmn contributors. Third-party dependency licenses are listed in
`THIRD-PARTY-NOTICES.txt` (generate locally with `npm run licenses:notices`).
