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

## What this has found

Facts about the engines worth knowing, pinned by the cases above:

- Camunda 8 returns `null` (not `[]`) when no rule matches, even for `COLLECT`.
- Camunda 7 rejects a value that does not fit the input's `typeRef` (e.g. `2.5` for `integer`).

## Pinned versions

`camunda7/pom.xml` and `camunda8/pom.xml` pin the engine versions; Dependabot proposes updates
(grouped). Camunda 8's engine needs a matching Jackson (its Scala module refuses another minor).
