# E2E scenarios — linked decisions (DRD) and literal expressions

Area: workbooks whose sheets refer to each other's results (information requirements found
from names, §3.7), literal-expression sheets (`expression` marker), and `import` of DMN files
holding several decisions or literal expressions — on Camunda 7 and Camunda 8.

Sources of truth, in order: `SOLUTION_SPEC.md` §3.7 (cited as `§x.y`), `README.md`
("Several linked decisions (DRD) and literal expressions"). The engine behavior the naming
rules follow was checked on Camunda 7.22 and dmn-scala 1.10 (Camunda 8):

| Required decision         | Camunda 7  | Camunda 8        |
| ------------------------- | ---------- | ---------------- |
| table, one output `o`     | `o`        | decision id `ID` |
| table, outputs `o1`, `o2` | `o1`, `o2` | `ID.o1`, `ID.o2` |
| literal, variable `v`     | `v`        | `v`              |

The workbook always uses the Camunda 8 names (one convention for both platforms). For Camunda 7
the converter rewrites the references in the generated DMN to the Camunda 7 names; the workbook
is never changed. `import` rewrites a Camunda 7 source back to the Camunda 8 names.

Test-writer notes: build workbooks with `writeWorkbook` + `decisionSheet`; run the CLI with
`runCli`; "re-parses cleanly" means `parseDmn(xml)` resolves with 0 warnings.

---

## Shared fixtures

Enable `drd.autoLink` explicitly except when testing independent sheets.

### W-DRD — portable DRD (`menu_DMN.xlsx`)

- Sheet `Season DMN`: `policy` `FIRST`, `ID` `SEASON`, input `month` (`integer`), output
  `SEASON` (`string`). Rules: `[6..8]` → `"summer"`; `-` → `"winter"`.
- Sheet `Gross DMN`: `ID` `GROSS`, `name` `Gross amount`, `expression` with name `gross`, type
  `double`, first rule row `amount * 1.2`.
- Sheet `Dish DMN`: `policy` `FIRST`, `ID` `DISH`, `description` `Picks the dish`, inputs
  `SEASON` (`string`) and `gross` (`double`), output `dish` (`string`). Rules:
  `"summer"`, `-` → `"Salad"`; `-`, `> 100` → `"Steak"`; `-`, `-` → `"Stew"`.
- Sheet `Other DMN`: `ID` `OTHER`, input `x` (`integer`), output `y` (`integer`); rule `-` → `1`.

`Dish` uses `SEASON` (the decision id of a single-output table) and `gross` (a literal
variable), the Camunda 8 names, so the same workbook links on both platforms.

---

## A. Linking

### DRD-001 — linked sheets become one DRD file named after the top decision (C7)

- **Given** W-DRD.
- **When** convert with `--out-dir out`.
- **Then** exit `0`; `out` holds exactly `DISH.dmn` and `OTHER.dmn`. `DISH.dmn` re-parses cleanly
  and has three decisions in sheet order `SEASON`, `GROSS`, `DISH`; `DISH` has information
  requirements `#SEASON` and `#GROSS`; three `DMNShape`s and two `DMNEdge`s; every id in the file
  is unique. stdout names each of the three sheets with `DISH.dmn`.
- **Spec:** §3.7, §6.2.

### DRD-002 — the same workbook links on C8

- **Given** W-DRD.
- **When** convert with `--platform camunda8 --out-dir out`.
- **Then** exit `0`; same files and requirements as DRD-001; the file carries
  `modeler:executionPlatform="Camunda Cloud"` and no `camunda:` attributes.
- **Spec:** §3.7, §6.6.

### DRD-003 — a literal-expression sheet becomes a `<literalExpression>` decision

- **Given** W-DRD.
- **When** convert.
- **Then** `GROSS` has `name="Gross amount"`, `<variable name="gross" typeRef="double">` and
  `<literalExpression><text>amount * 1.2</text></literalExpression>`; no decision table.
- **Spec:** §3.7.

### DRD-004 — a lone literal sheet converts to its own file

- **Given** only the `Gross DMN` sheet.
- **When** convert with `-o gross.dmn`.
- **Then** exit `0`; `gross.dmn` re-parses cleanly with one decision `GROSS` (literal) and no
  information requirement.
- **Spec:** §3.7.

### DRD-005 — referring to a single-output table by its output name fails on both platforms

- **Given** W-DRD where `Season DMN`'s output is renamed `season` and `Dish DMN`'s first input
  is `season`.
- **When** convert for C7; then for C8.
- **Then** both: exit `1`; stderr names cell `Dish DMN!D2`, `season` and `referred to by its id:
write 'SEASON'`; no `.dmn` for the linked sheets (`Gross DMN` and `Season DMN` say "linked …
  which failed"). `OTHER.dmn` is still written.
- **Spec:** §3.7.

### DRD-006 — a single-output table's id is rewritten to its output name for C7

- **Given** W-DRD where `Season DMN`'s output is renamed `season` (the id stays `SEASON`, and
  `Dish` keeps input `SEASON`).
- **When** convert for C7; then for C8.
- **Then** both exit `0`. The `DISH` input expressions are `season`, `gross` in the C7 file and
  `SEASON`, `gross` in the C8 file.
- **Spec:** §3.7.

### DRD-007 — a table with several outputs: `ID.out` in the workbook, the output name on C7

- **Given** a sheet `Pair DMN` (`ID` `PAIR`, outputs `a`, `b`) and a sheet `Use DMN` with
  input `PAIR.a + 1`.
- **When** convert for C8; then for C7.
- **Then** C8: exit `0`, `USE` requires `#PAIR`, input text `PAIR.a + 1`. C7: exit `0`, input
  text `a + 1`. A `Use DMN` with input `a` fails on both with `write 'PAIR.a'`; with `PAIR.c`, on
  both with `has no output 'c' — write one of 'PAIR.a', 'PAIR.b'`. With bare `PAIR`: C8 exit `0`;
  C7 exit `1` (all outputs at once, which Camunda 7 cannot provide).
- **Spec:** §3.7.

### DRD-008 — a name provided by two decisions is an error

- **Given** two sheets with output `score` (ids `S1`, `S2`) and a third sheet with input `score`.
- **When** convert for C7.
- **Then** exit `1`; stderr says `more than one decision ('S1', 'S2')`.
- **Spec:** §3.7.

### DRD-013 — two required results with the same Camunda 7 name are an error on C7

- **Given** sheets `A DMN` and `B DMN` (ids `A`, `B`, each one output `score`) and `Sum DMN`
  with input `A + B`.
- **When** convert for C7; then for C8.
- **Then** C7: exit `1`; stderr says `results of decisions 'A' and 'B' would both be named
'score'`. C8: exit `0`.
- **Spec:** §3.7.

### DRD-009 — a requirement cycle is an error

- **Given** sheet `A DMN` (`ID` `A`, input `B`, output `A`) and sheet `B DMN` (`ID` `B`,
  input `A`, output `B`).
- **When** convert.
- **Then** exit `1`; stderr says `requirement cycle` with `A → B → A`.
- **Spec:** §3.7.

### DRD-010 — `drd.autoLink: false` keeps one file per sheet

- **Given** W-DRD and a config `{ "drd": { "autoLink": false } }`.
- **When** convert.
- **Then** exit `0`; `out` holds `SEASON.dmn`, `GROSS.dmn`, `DISH.dmn`, `OTHER.dmn`, none with an
  information requirement.
- **Spec:** §3.7, §7.1.

### DRD-011 — `-o` is refused when the workbook yields several files, accepted for one DRD

- **Given** W-DRD.
- **When** convert with `-o x.dmn`.
- **Then** exit `1`; stderr says `one set of linked sheets` and `--out-dir`; nothing written. With `Other DMN` removed, `-o x.dmn` writes
  one file holding the three linked decisions.
- **Spec:** §3.7, §7.

### DRD-012 — the generated DRD evaluates the same as its parts (`.model.json`)

- **Given** W-DRD.
- **When** convert with `--json`.
- **Then** `DISH.model.json` lists the three decisions, `DISH` with `requires: ["SEASON","GROSS"]`
  and `GROSS` with `literalExpression`; it validates against `schema/model.schema.json`.
- **Spec:** §4.2, §3.7.

## B. Literal-sheet errors

### DRD-020 — literal sheet errors are reported per cell

- **Given** literal sheets with: no variable name; a variable name `1abc`; no typeRef; no FEEL
  text; invalid FEEL `amount *`; a second `expression` column; an `input` column next to the
  `expression`.
- **When** convert.
- **Then** each fails with exit `1` and stderr naming the cell and, respectively:
  `missing variable name`, `not a FEEL name`, `missing typeRef`, `has no FEEL text`, the FEEL
  syntax error, `more than one expression column`, `either a decision table`.
- **Spec:** §3.7.

## C. Import

### DRD-030 — import of a DRD gives one sheet per decision and round-trips

- **Given** `DISH.dmn` from DRD-001.
- **When** `import DISH.dmn -o back.xlsx`, then convert `back.xlsx --out-dir again`.
- **Then** import exit `0`, no warning; `back.xlsx` has three sheets, the `Gross amount` sheet
  holds `expression` / `gross` / `double` / `amount * 1.2`; `again/DISH.dmn` has the same three
  decisions and requirements as the source.
- **Spec:** §3.7, §7.3.

### DRD-031 — import warns when a requirement cannot be derived again from names

- **Given** a DMN with decisions `A` (table, output `a`) and `B` (table, input `x`) where `B`
  has `<informationRequirement><requiredDecision href="#A"/>` but no input uses `a`.
- **When** `import`.
- **Then** exit `0`; stderr says `requires 'A' in the DMN` and `the link is lost`.
- **Spec:** §3.7.

### DRD-032 — import warns about DRD elements it leaves out

- **Given** a DMN with an `<inputData id="amount">`, a `<businessKnowledgeModel>` and a decision
  table.
- **When** `import`.
- **Then** exit `0`; stderr names `input data 'amount'` and `business knowledge model` with
  `is not imported`.
- **Spec:** §3.7.

### DRD-033 — import warns when re-conversion would reject a reference

- **Given** a Camunda 8 DMN where `B`'s input is `a` (the output of single-output `A`), with a
  requirement `B → A`.
- **When** `import`.
- **Then** exit `0`; stderr says `write 'A'` and `converting the template fails`.
- **Spec:** §3.7.

### DRD-034 — import of a Camunda 7 DRD writes Camunda 8 names into Excel

- **Given** a Camunda 7 DMN with `Pair` (outputs `a`, `b`) and `Use` with input `a + 1` and a
  requirement `Use → Pair`.
- **When** `import c7.dmn -o c7.xlsx`, then convert `c7.xlsx --out-dir back` (C7).
- **Then** import exit `0`, no `⚠`; the `Use` sheet's input is `PAIR.a + 1` (ids upper-cased by
  `identity.idCase`). `back/USE.dmn` has input text `a + 1` and requires `#PAIR`.
- **Spec:** §3.7, §7.3.
