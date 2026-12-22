// Decision requirements (DRD) by variable name — spec §3.7.
//
// A decision that refers, in an input expression (or in its literal expression), to the result
// of another decision of the same workbook requires that decision. The engines expose a required
// decision's result under different names (verified on Camunda 7.22 and dmn-scala 1.10, which
// Camunda 8 runs):
//
//   required decision                      Camunda 7              Camunda 8
//   decision table, one output `o`         `o`                    the decision id `ID`
//   decision table, outputs `o1`, `o2`     `o1`, `o2`             `ID.o1`, `ID.o2`
//   literal expression, variable `v`       `v`                    `v`
//
// So a single-output table whose output is named like its decision id (id `SEASON`, output
// `SEASON`) can be referred to by one name on both platforms. Nothing is rewritten: a reference
// that the target platform would not resolve is reported with the name to use instead.
import { toNcNameId } from './ids.js';
import { feelNames } from './feel-validate.js';

/** How a name refers to a decision: through an output, its id, or its literal variable. */
function providers(decisions) {
  const byName = new Map();
  const add = (name, entry) => byName.set(name, [...(byName.get(name) || []), entry]);
  for (const d of decisions) {
    if (d.literalExpression) add(d.literalExpression.variable, { decision: d, via: 'variable' });
    else for (const o of d.outputs) add(o.name, { decision: d, via: 'output', output: o.name });
    add(d.id, { decision: d, via: 'id' });
  }
  return byName;
}

/** The expressions of a decision that can refer to other decisions, with their cells. */
function references(model) {
  const d = model.decisions[0];
  const loc = model.__locations || {};
  if (d.literalExpression)
    return [{ text: d.literalExpression.text, location: loc.literal, what: 'expression' }];
  return d.inputs.map((i, k) => ({
    text: i.expression,
    location: loc.inputs?.[k],
    what: `input '${i.expression}'`,
  }));
}

/** Why `name` does not resolve to `p.decision`'s result on `platform`, or null when it does. */
function unresolved(name, p, platform) {
  const d = p.decision;
  const lit = d.literalExpression;
  if (lit) {
    if (name === lit.variable) return null;
    return `refers to decision '${d.id}' by its id, but its result is the variable '${lit.variable}' — write '${lit.variable}'`;
  }
  const outs = d.outputs.map((o) => o.name);
  const single = outs.length === 1;
  if (platform === 'camunda8') {
    if (name === d.id) return null;
    return single
      ? `refers to the output '${name}' of decision '${d.id}', but Camunda 8 provides a required decision's result under its id — write '${d.id}', and name the output '${d.id}' too to use one name on both Camunda 7 and 8`
      : `refers to the output '${name}' of decision '${d.id}', but Camunda 8 provides the results of a table with several outputs as '${d.id}.<output>' — write '${d.id}.${name}' (there is no name that works on both Camunda 7 and 8 for a table with several outputs)`;
  }
  if (outs.includes(name)) return null;
  return single
    ? `refers to decision '${d.id}' by its id, but Camunda 7 provides a required decision's result under its output name — write '${outs[0]}', or name the output '${d.id}' to use one name on both Camunda 7 and 8`
    : `refers to decision '${d.id}' by its id, but Camunda 7 provides the results of a table with several outputs under the output names — write one of ${outs.map((o) => `'${o}'`).join(', ')}`;
}

/**
 * Link per-sheet models into DRDs.
 * @param {Array<object>} models one parsed model per sheet (sheet order)
 * @returns {{groups: Array<{models: Array<object>, root: object, requires: Map, problems: Array}>}}
 *   one group per connected set of decisions (a lone decision is a group of one). `requires`
 *   maps a decision id to the ids it requires, in sheet order; `problems` are per sheet.
 */
export function linkModels(models, cfg) {
  const decisions = models.map((m) => m.decisions[0]);
  const byId = new Map(models.map((m) => [m.decisions[0].id, m]));
  const requires = new Map(decisions.map((d) => [d.id, new Set()]));
  const issues = new Map(models.map((m) => [m, []]));
  if (cfg.drd?.autoLink === true && models.length > 1) {
    const names = providers(decisions);
    for (const model of models) {
      const self = model.decisions[0];
      for (const ref of references(model)) {
        const unit = 'expression';
        for (const name of feelNames(ref.text, unit)) {
          const found = (names.get(name) || []).filter((p) => p.decision !== self);
          const targets = [...new Set(found.map((p) => p.decision))];
          if (!targets.length) continue;
          if (targets.length > 1) {
            issues.get(model).push({
              message: `${ref.what} refers to '${name}', which is the result of more than one decision (${targets.map((t) => `'${t.id}'`).join(', ')}) — rename one of them`,
              location: ref.location,
            });
            continue;
          }
          requires.get(self.id).add(targets[0].id);
          const why = unresolved(name, found[0], cfg.platform);
          if (why)
            issues.get(model).push({ message: `${ref.what} ${why}`, location: ref.location });
        }
      }
    }
    // A cycle cannot be evaluated: report it on each decision on it.
    for (const cycle of findCycles(requires))
      for (const id of cycle)
        issues.get(byId.get(id)).push({
          message: `decision '${id}' is part of a requirement cycle (${[...cycle, cycle[0]].join(' → ')})`,
        });
  }

  // Connected components, in sheet order.
  const order = new Map(decisions.map((d, i) => [d.id, i]));
  const parent = new Map(decisions.map((d) => [d.id, d.id]));
  const find = (x) => (parent.get(x) === x ? x : find(parent.get(x)));
  for (const [id, deps] of requires) for (const dep of deps) parent.set(find(id), find(dep));
  const byRoot = new Map();
  for (const d of decisions) byRoot.set(find(d.id), [...(byRoot.get(find(d.id)) || []), d.id]);

  const groups = [...byRoot.values()].map((ids) => {
    const members = ids.map((id) => byId.get(id));
    const required = new Set(ids.flatMap((id) => [...requires.get(id)]));
    // The file is named after the first decision nobody in the group requires (the "top").
    const root = members.find((m) => !required.has(m.decisions[0].id)) || members[0];
    const sorted = (set) => [...set].sort((a, b) => order.get(a) - order.get(b));
    return {
      models: members,
      root,
      requires: new Map(ids.map((id) => [id, sorted(requires.get(id))])),
      problems: members.flatMap((m) => issues.get(m).map((p) => ({ model: m, ...p }))),
    };
  });
  return { groups };
}

/** Every cycle of the requirement graph, each as a list of decision ids (deterministic). */
export function findCycles(requires) {
  const cycles = [];
  const state = new Map(); // 1 = on stack, 2 = done
  const stack = [];
  const visit = (id) => {
    state.set(id, 1);
    stack.push(id);
    for (const dep of requires.get(id) || []) {
      if (state.get(dep) === 1) cycles.push(stack.slice(stack.indexOf(dep)));
      else if (!state.has(dep)) visit(dep);
    }
    stack.pop();
    state.set(id, 2);
  };
  for (const id of requires.keys()) if (!state.has(id)) visit(id);
  return cycles;
}

/**
 * One model holding every decision of a group, for buildDmn: decisions in sheet order, each
 * with its `requires`, named after the group's root decision.
 */
export function mergeGroup(group) {
  const root = group.root;
  return {
    definitions: { ...root.definitions },
    decisions: group.models.map((m) => ({
      ...m.decisions[0],
      requires: group.requires.get(m.decisions[0].id),
    })),
    __fileId: root.decisions[0].id,
    __sheet: root.__sheet,
  };
}

/**
 * Import check (spec §3.7): the workbook carries no explicit requirements — they are derived
 * again from names on conversion. Compare the DMN's own requirements (`__requires`) with the
 * ones the exported template would yield, so a link that would be lost, added or rejected is
 * reported up front.
 * @returns {string[]} warning messages
 */
export function requirementWarnings(models, cfg) {
  if (models.length < 2 && !models.some((m) => m.__requires?.length)) return [];
  const derived = new Map();
  const problems = [];
  for (const g of linkModels(models, cfg).groups) {
    for (const [id, deps] of g.requires) derived.set(id, deps);
    problems.push(...g.problems);
  }
  const out = [];
  for (const m of models) {
    const id = m.decisions[0].id;
    const source = m.__requires || [];
    for (const dep of source) {
      if (!derived.has(dep)) {
        out.push(
          `decision '${id}' requires '${dep}', which is missing or external — the link is lost on import`,
        );
        continue;
      }
      if (
        cfg.platform === 'camunda8' &&
        cfg.identity.sanitizeId &&
        cfg.drd?.autoLink &&
        toNcNameId(dep, { upper: cfg.identity.idCase === 'upper' }) !== dep
      ) {
        out.push(
          `the id '${dep}' changes on conversion and may break references in '${id}' — set identity.sanitizeId to false to preserve valid DMN ids`,
        );
      }
    }
    const now = derived.get(id) || [];
    for (const dep of source.filter((x) => derived.has(x) && !now.includes(x)))
      out.push(
        cfg.drd?.autoLink === false
          ? `decision '${id}' requires '${dep}' in the DMN, but drd.autoLink is off — the link is lost unless you enable drd.autoLink before conversion`
          : `decision '${id}' requires '${dep}' in the DMN, but none of its inputs refers to the result of '${dep}' by name — the link is lost when the template is converted`,
      );
    for (const dep of now.filter((x) => !source.includes(x)))
      out.push(
        `decision '${id}' does not require '${dep}' in the DMN, but refers to its result by name — converting the template links them`,
      );
  }
  for (const p of problems)
    out.push(
      `decision '${p.model.decisions[0].id}': ${p.message} — converting the template fails until this is fixed`,
    );
  return out;
}
