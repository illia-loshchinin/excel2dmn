# Engine check

`npm test` proves the DMN we write is well-formed and matches golden files. It cannot prove that a
**Camunda engine decides correctly** with it. This check does: it converts decision tables with
this checkout, then lets the real engines evaluate them and compares the result with what the
table is supposed to decide.

| Platform  | Engine                                            | Artifact                                 |
| --------- | ------------------------------------------------- | ---------------------------------------- |
| Camunda 7 | the DMN engine embedded in the Camunda 7 platform | `org.camunda.bpm.dmn:camunda-engine-dmn` |
| Camunda 8 | Zeebe's decision engine (DMN-Scala + FEEL-Scala)  | `io.camunda:zeebe-dmn`                   |

```bash
npm run test:engine                 # both engines
node test/engine/run.mjs camunda8   # one engine
KEEP_ENGINE_FILES=1 npm run test:engine   # keep the generated .dmn files to inspect them
```

Needs Java (17+; 21 for Camunda 8) and Maven. The first run downloads the engines from Maven
Central. It is **not** part of `npm test`; CI runs it in the `Engine check` workflow.

Each Java process prints one completion summary with the evaluated case count and failures.
The runner checks that count against the nonempty manifest and fails on process errors,
missing or inconsistent summaries, or any failed evaluation.

## Adding a case

Edit `scenarios.mjs`. A scenario is a workbook described as data (`inputs`, `outputs`, `rules`,
optional `policy` / `aggregator`) plus `cases`: an input and the `rows` the engine must return
(`[]` when no rule matches). `run.mjs` builds the workbook, converts it for each platform, and
translates `rows` into each engine's output shape (Camunda 8 returns `null`, one value or object,
or a list, depending on the hit policy). Use `platforms` for a scenario only one engine supports.

## Round-trip cases

`roundtrip.mjs` generates four workbooks for each platform. The engine evaluates both the initial
DMN and a separate DMN produced by importing it into Excel and converting it again.

- `SHIPPING` opts into `drd.autoLink` and consumes a decision table and a literal expression.
  Cases supply only the country and net amount, so the engine must resolve both dependencies.
- `CHECK` refers to two outputs of `LIMITS` as `LIMITS.min` / `LIMITS.max` (the workbook uses
  Camunda 8 names). The Camunda 7 file gets `min` / `max`, and the C7 import writes them back.
- `PAY` (Camunda 8 only) calls `discountFn(amount)`, the function that the literal decision
  `DISCOUNT` returns. Camunda 7 passes the function on but its call gives `null`, so the converter
  refuses that on Camunda 7.
- `LABEL` computes a numeric input, checks a string prefix and evaluates a string output.
  The numeric test uses a named `camunda:inputVariable` on Camunda 7 and `?` on Camunda 8.

## What this has found

Facts about the engines worth knowing, pinned by the cases above:

- Camunda 8 returns `null` (not `[]`) when no rule matches, even for `COLLECT`.
- Camunda 7 rejects a value that does not fit the input's `typeRef` (e.g. `2.5` for `integer`).

## Pinned versions

`camunda7/pom.xml` and `camunda8/pom.xml` pin the engine versions; Dependabot proposes updates
in groups. The Camunda 8 harness imports the Jackson BOM separately so Zeebe's transitive
Scala module, databind and core stay on compatible versions. Update the BOM as a unit.
Check the resolved tree in CI and run both engines before accepting a new Jackson minor.
