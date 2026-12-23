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
// The workbook always uses the Camunda 8 names (one convention for both platforms). For Camunda 7
// the generated DMN gets the Camunda 7 names instead: the references are rewritten on the FEEL
// tree (`SEASON` → `o`, `PAIR.o1` → `o1`). The workbook itself is never changed.
import { feelRefs, spliceText } from './feel-validate.js';
import { toNcNameId } from './ids.js';

/** Who provides a name: a decision by its id, a table by an output, a literal by its variable. */
function providers(decisions) {
  const byName = new Map();
  const add = (name, entry) => byName.set(name, [...(byName.get(name) || []), entry]);
  for (const d of decisions) {
    add(d.id, { decision: d, via: 'id' });
    if (d.literalExpression) add(d.literalExpression.variable, { decision: d, via: 'variable' });
    else for (const o of d.outputs) add(o.name, { decision: d, via: 'output', output: o.name });
  }
  return byName;
}

/** The expressions of a decision that can refer to other decisions, with their cells. */
function references(model) {
  const d = model.decisions[0];
  const loc = model.__locations || {};
  if (d.literalExpression)
    return [
      { text: d.literalExpression.text, location: loc.literal, what: 'expression', at: 'literal' },
    ];
  return d.inputs.map((i, k) => ({
    text: i.expression,
    location: loc.inputs?.[k],
    what: `input '${i.expression}'`,
    at: k,
  }));
}

/**
 * Resolve one reference to decision `d` (C8 convention, §3.7).
 * @returns {{error?: string, c7?: {text: string, to: number}}} the error, or the Camunda 7
 *   replacement of the span from the reference's start to `to`.
 */
function resolve(ref, entries, platform) {
  const d = entries[0].decision;
  const lit = d.literalExpression;
  if (lit) {
    // Verified on Camunda 7.22: the function arrives, but invoking it gives null.
    if (ref.call && ref.name === lit.variable && platform !== 'camunda8')
      return {
        error: `calls '${lit.variable}', the function that decision '${d.id}' returns, which Camunda 7 cannot do (the call gives null) — compute the value in '${d.id}' instead`,
      };
    if (ref.name === lit.variable) return { c7: { text: lit.variable, to: ref.to } };
    return {
      error: `refers to the literal decision '${d.id}' by its id — its result is the variable '${lit.variable}': write '${lit.variable}'`,
    };
  }
  const outs = d.outputs.map((o) => o.name);
  const byId = entries.some((e) => e.via === 'id');
  if (outs.length === 1) {
    if (!byId)
      return {
        error: `refers to the output '${ref.name}' of decision '${d.id}' — a decision with one output is referred to by its id: write '${d.id}'`,
      };
    if (ref.member?.name === outs[0])
      return {
        error: `refers to '${d.id}.${outs[0]}', but decision '${d.id}' has one output, so its result is '${d.id}' itself: write '${d.id}'`,
      };
    return { c7: { text: outs[0], to: ref.to } };
  }
  const paths = outs.map((o) => `'${d.id}.${o}'`).join(', ');
  if (!byId)
    return {
      error: `refers to the output '${ref.name}' of decision '${d.id}' — an output of a decision with several outputs is referred to as '${d.id}.<output>': write '${d.id}.${ref.name}'`,
    };
  if (ref.member && outs.includes(ref.member.name))
    return { c7: { text: ref.member.name, to: ref.member.to } };
  if (ref.member)
    return {
      error: `decision '${d.id}' has no output '${ref.member.name}' — write one of ${paths}`,
    };
  if (platform === 'camunda8') return {}; // the whole result context; C8 only
  return {
    error: `refers to all outputs of decision '${d.id}' at once, which Camunda 7 cannot provide — write one of ${paths}`,
  };
}

/**
 * Link per-sheet models into DRDs.
 * @param {Array<object>} models one parsed model per sheet (sheet order)
 * @returns {{groups: Array<{models: Array<object>, root: object, requires: Map, problems: Array, rewrites: Map}>}}
 *   one group per connected set of decisions (a lone decision is a group of one). `requires`
 *   maps a decision id to the ids it requires, in sheet order; `problems` are per sheet;
 *   `rewrites` maps a decision id to its Camunda 7 texts (`{inputs: {k: text}, literal}`).
 */
export function linkModels(models, cfg) {
  const decisions = models.map((m) => m.decisions[0]);
  const byId = new Map(models.map((m) => [m.decisions[0].id, m]));
  const requires = new Map(decisions.map((d) => [d.id, new Set()]));
  const issues = new Map(models.map((m) => [m, []]));
  const rewrites = new Map();
  if (cfg.drd?.autoLink === true && models.length > 1) {
    const names = providers(decisions);
    for (const model of models) {
      const self = model.decisions[0];
      const texts = { inputs: {} };
      for (const ref of references(model)) {
        const edits = [];
        for (const r of feelRefs(ref.text, 'expression')) {
          let found = (names.get(r.name) || []).filter((p) => p.decision !== self);
          // `f(x)` uses another decision only when a literal decision's result is the function
          // `f`; built-in functions and table outputs are not linked.
          if (r.call) found = found.filter((p) => p.via === 'variable');
          let targets = [...new Set(found.map((p) => p.decision))];
          // In the workbook convention an output name is never a valid reference, so when an id
          // or a literal variable also matches, that one is meant (the rest is no rival).
          const valid = found.filter((p) => p.via !== 'output');
          const validTargets = [...new Set(valid.map((p) => p.decision))];
          if (targets.length > 1 && validTargets.length === 1) {
            found = valid;
            targets = validTargets;
          }
          if (!targets.length) continue;
          if (r.inFilter || (r.inForReturn && r.name === 'partial')) {
            issues.get(model).push({
              message: `${ref.what}: '${r.name}' may be an implicit local name rather than a decision reference — qualify a filter field with item or avoid this ambiguous name`,
              location: ref.location,
            });
            continue;
          }
          if (targets.length > 1) {
            issues.get(model).push({
              message: `${ref.what} refers to '${r.name}', which names more than one decision (${targets.map((t) => `'${t.id}'`).join(', ')}) — rename one of them`,
              location: ref.location,
            });
            continue;
          }
          requires.get(self.id).add(targets[0].id);
          const { error, c7 } = resolve(r, found, cfg.platform);
          if (error) {
            issues.get(model).push({ message: `${ref.what} ${error}`, location: ref.location });
            continue;
          }
          if (!c7) continue;
          // `bound`: the local names (iterators, parameters, context keys) in scope here.
          if (
            c7.text !== r.name &&
            (r.bound?.has(c7.text) || (r.inForReturn && c7.text === 'partial')) &&
            cfg.platform !== 'camunda8'
          ) {
            issues.get(model).push({
              message: `${ref.what}: on Camunda 7 the result of decision '${targets[0].id}' is named '${c7.text}', which the local name '${c7.text}' here would hide — rename the local name`,
              location: ref.location,
            });
            continue;
          }
          edits.push({ from: r.from, to: c7.to, text: c7.text });
        }
        if (edits.length) {
          const text = spliceText(ref.text, edits);
          if (ref.at === 'literal') texts.literal = text;
          else texts.inputs[ref.at] = text;
        }
      }
      rewrites.set(self.id, texts);
    }
    if (cfg.platform !== 'camunda8') {
      // C7 evaluates the entire required decision tree into one accumulating variable map.
      // Even unused and transitive exports can shadow an earlier dependency's result.
      for (const model of models) {
        const d = model.decisions[0];
        for (const { name, first, second } of camunda7ExportConflicts(
          d.id,
          (id) => byId.get(id)?.decisions[0],
          (id) => requires.get(id),
        ))
          issues.get(model).push({
            message: `on Camunda 7 the results of decisions '${first}' and '${second}' would both be named '${name}' — rename one of the outputs`,
            location: references(model)[0]?.location,
          });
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
      rewrites,
    };
  });
  return { groups };
}

/** Camunda 7 accumulates all ancestors' exports in one variable map during evaluation. */
function camunda7ExportConflicts(rootId, getDecision, getRequires) {
  const visited = new Set([rootId]);
  const names = new Map();
  const conflicts = [];
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    const dep = getDecision(id);
    if (!dep) return;
    for (const parent of getRequires(id) || []) visit(parent);
    const exported = dep.literalExpression
      ? [dep.literalExpression.variable]
      : dep.outputs.map((o) => o.name);
    for (const name of exported) {
      const first = names.get(name);
      if (first && first !== id) conflicts.push({ name, first, second: id });
      else names.set(name, id);
    }
  };
  for (const id of getRequires(rootId) || []) visit(id);
  return conflicts;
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

/** A decision with its references in the Camunda 7 names (§3.7), when it has any to rewrite. */
function forPlatform(d, texts, platform) {
  if (platform === 'camunda8' || !texts) return d;
  if (d.literalExpression)
    return texts.literal == null
      ? d
      : { ...d, literalExpression: { ...d.literalExpression, text: texts.literal } };
  if (!Object.keys(texts.inputs).length) return d;
  return {
    ...d,
    inputs: d.inputs.map((i, k) => (k in texts.inputs ? { ...i, expression: texts.inputs[k] } : i)),
  };
}

/**
 * One model holding every decision of a group, for buildDmn: decisions in sheet order, each
 * with its `requires` and, for Camunda 7, its references rewritten; named after the root.
 */
export function mergeGroup(group, platform) {
  const root = group.root;
  return {
    definitions: { ...root.definitions },
    decisions: group.models.map((m) => {
      const d = m.decisions[0];
      return {
        ...forPlatform(d, group.rewrites?.get(d.id), platform),
        requires: group.requires.get(d.id),
      };
    }),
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
export function requirementWarnings(sourceModels, cfg) {
  if (sourceModels.length < 2 && !sourceModels.some((m) => m.__requires?.length)) return [];
  // Compare as the template will convert: with the ids the sheets will get.
  const models = sourceModels.map((m) => ({
    decisions: [{ ...m.decisions[0], id: sheetId(m.decisions[0].id, cfg) }],
    __requires: (m.__requires || []).map((id) => sheetId(id, cfg)),
  }));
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

/** The id a decision gets when its sheet is converted (identity.sanitizeId / idCase, §6.4). */
function sheetId(id, cfg) {
  return cfg.identity?.sanitizeId ? toNcNameId(id, { upper: cfg.identity.idCase === 'upper' }) : id;
}

/**
 * Import (§3.7): write the references of imported decisions in the workbook's convention — the
 * Camunda 8 names, with the ids the sheets will get on conversion. A Camunda 7 source names a
 * required table's result by its output (`o` → `ID`, or `ID.o` for several outputs); a Camunda 8
 * source by the source id. Only references to decisions the source requires are touched.
 * Changes `models` in place.
 */
export function toWorkbookNames(models, cfg, platform) {
  const requiredById = new Map(models.map((m) => [m.decisions[0].id, m.__requires]));
  const byId = new Map(models.map((m) => [m.decisions[0].id, m.decisions[0]]));
  for (const m of models) {
    const d = m.decisions[0];
    const names = new Map();
    const add = (name, base, text, provider) =>
      names.set(name, [...(names.get(name) || []), { base, text, provider }]);
    for (const id of m.__requires || []) {
      const required = byId.get(id);
      if (!required) continue;
      const target = sheetId(required.id, cfg);
      if (required.literalExpression) {
        const name = required.literalExpression.variable;
        add(name, name, name, required.id);
      } else if (platform === 'camunda8') {
        add(required.id, target, target, required.id);
      } else {
        const outs = required.outputs.map((o) => o.name);
        for (const o of outs)
          add(o, target, outs.length === 1 ? target : `${target}.${o}`, required.id);
      }
    }
    if (!names.size) continue;
    if (platform !== 'camunda8') {
      const [conflict] = camunda7ExportConflicts(
        d.id,
        (id) => byId.get(id),
        (id) => requiredById.get(id),
      );
      if (conflict)
        throw new Error(
          `Cannot import decision '${d.id}': reference '${conflict.name}' has ambiguous required decision providers ('${conflict.first}', '${conflict.second}')`,
        );
    }
    const expressions = d.literalExpression
      ? [d.literalExpression.text]
      : d.inputs.map((i) => i.expression);
    const refs = expressions.map((text) => feelRefs(text, 'expression'));
    const external = new Set(
      refs
        .flat()
        .filter((r) => !names.has(r.name))
        .map((r) => r.name),
    );
    const targets = new Map();
    const fail = (message) => {
      throw new Error(`Cannot import decision '${d.id}': ${message}`);
    };
    const fixes = expressions.map((text, i) => {
      const edits = [];
      for (const r of refs[i]) {
        const providers = names.get(r.name);
        if (!providers) continue;
        if (providers.length !== 1)
          fail(`reference '${r.name}' has ambiguous required decision providers`);
        const { base, text: replacement, provider } = providers[0];
        if (r.inFilter || (r.inForReturn && (r.name === 'partial' || base === 'partial')))
          fail(
            `reference '${r.name}' may be an implicit local name — qualify a filter field with item or avoid this ambiguous name`,
          );
        const other = targets.get(base);
        if (other && other !== provider)
          fail(`required decisions '${other}' and '${provider}' both map to '${base}'`);
        targets.set(base, provider);
        if (replacement === r.name) continue;
        if (base !== r.name && r.bound?.has(base))
          fail(
            `rewriting '${r.name}' as '${replacement}' would be captured by local name '${base}'`,
          );
        if (base !== r.name && external.has(base))
          fail(
            `rewriting '${r.name}' as '${replacement}' would conflict with existing reference '${base}'`,
          );
        edits.push({ from: r.from, to: r.to, text: replacement });
      }
      return spliceText(text, edits);
    });
    m.decisions[0] = d.literalExpression
      ? { ...d, literalExpression: { ...d.literalExpression, text: fixes[0] } }
      : { ...d, inputs: d.inputs.map((i, k) => ({ ...i, expression: fixes[k] })) };
  }
  return models;
}
