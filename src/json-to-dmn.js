// Stage B: build DMN 1.3 XML from one intermediate model. Spec §6.
import { DmnModdle } from 'dmn-moddle';
import { camundaModdleDescriptor, modelerModdleDescriptor } from './camunda-moddle.js';
import { isAnyType, C8_UNSUPPORTED_HIT_POLICIES } from './config.js';
import { findCycles } from './drd.js';
import { ConversionError } from './errors.js';
import { toNcNameId, dedupe } from './ids.js';

const MODEL_NS = 'https://www.omg.org/spec/DMN/20191111/MODEL/';

function createModdle() {
  return new DmnModdle({ camunda: camundaModdleDescriptor, modeler: modelerModdleDescriptor });
}

/**
 * The `typeRef` attribute(s) to emit for a column, keyed off its typeRef.
 * Untyped ("any") columns emit the configured `types.anyDmnPlaceholder` when set,
 * otherwise no typeRef at all (Camunda renders that as "Any"). Typed columns pass through.
 */
function typeRefAttr(typeRef, cfg) {
  if (isAnyType(typeRef, cfg)) {
    const placeholder = cfg.types.anyDmnPlaceholder;
    return placeholder ? { typeRef: placeholder } : {};
  }
  // Camunda 8's FEEL engine accepts the full type set on input, but its decision-table
  // editor's only numeric type is `number` — so C7-only integer/long/double are rewritten
  // to it on C8 output (opt out with types.camunda8NumericAlias: null). C7 is untouched.
  const alias = cfg.types.camunda8NumericAlias;
  if (
    cfg.platform === 'camunda8' &&
    alias &&
    cfg.types.numeric.includes(typeRef) &&
    typeRef !== alias
  )
    return { typeRef: alias };
  return { typeRef };
}

// XML NCName (the `id` attribute type): a letter or `_`, then letters, digits, `_`, `-`, `.`.
const NCNAME = /^[\p{L}_][\p{L}\p{N}_.\-]*$/u;

/**
 * Element ids for the input and output clauses (§6.4). A plain name (`amount`,
 * `customer.age`) is its own id, so ordinary tables keep their readable, byte-stable ids;
 * an input FEEL expression (`amount * 1.2`, `date(orderDate)`) or an output name with
 * spaces is not a valid XML id, so it is sanitized (`amount_1_2`). Clashes get a suffix.
 */
function clauseIds(d, prefix, allocate) {
  const make = (text, fallback) =>
    allocate(prefix + (NCNAME.test(text) ? text : toNcNameId(text, { upper: false }) || fallback));
  return {
    inputs: d.inputs.map((i, k) => make(String(i.expression ?? ''), `input_${k + 1}`)),
    outputs: d.outputs.map((o, k) => make(String(o.name ?? ''), `output_${k + 1}`)),
  };
}

/** Rewrite the dmn: prefix to the default (unprefixed) MODEL namespace. */
function toDefaultNamespace(xml) {
  return xml
    .replace(/<dmn:/g, '<')
    .replace(/<\/dmn:/g, '</')
    .replace(`xmlns:dmn="${MODEL_NS}"`, `xmlns="${MODEL_NS}"`);
}

/** Build one decision-table `<decisionLogic>`; ids get `prefix` in a multi-decision file. */
function buildTable(moddle, d, cfg, prefix, allocate) {
  const isC8 = cfg.platform === 'camunda8';
  const ids = clauseIds(d, prefix, allocate);
  const input = d.inputs.map((i, k) =>
    moddle.create('dmn:InputClause', {
      id: ids.inputs[k],
      ...(i.label ? { label: i.label } : {}),
      // Camunda 7 extension; Camunda 8 has no input variable (entries use `?`).
      ...(!isC8 && i.inputVariable ? { inputVariable: i.inputVariable } : {}),
      inputExpression: moddle.create('dmn:LiteralExpression', {
        id: allocate(`${ids.inputs[k]}_expression`),
        ...typeRefAttr(i.typeRef, cfg),
        text: i.expression,
      }),
      ...(i.allowedValues
        ? { inputValues: moddle.create('dmn:UnaryTests', { text: i.allowedValues }) }
        : {}),
    }),
  );

  const output = d.outputs.map((o, k) =>
    moddle.create('dmn:OutputClause', {
      id: ids.outputs[k],
      name: o.name,
      ...(o.label ? { label: o.label } : {}),
      ...typeRefAttr(o.typeRef, cfg),
      ...(o.allowedValues
        ? { outputValues: moddle.create('dmn:UnaryTests', { text: o.allowedValues }) }
        : {}),
    }),
  );

  const rule = d.rules.map((r) =>
    moddle.create('dmn:DecisionRule', {
      id: allocate(prefix + r.id),
      ...(r.description ? { description: r.description } : {}),
      inputEntry: r.inputEntries.map((text, i) =>
        moddle.create('dmn:UnaryTests', {
          id: allocate(`${ids.inputs[i]}_${r.seq ?? r.row}`),
          text,
        }),
      ),
      outputEntry: r.outputEntries.map((text, i) =>
        moddle.create('dmn:LiteralExpression', {
          id: allocate(`${ids.outputs[i]}_${r.seq ?? r.row}`),
          text,
        }),
      ),
    }),
  );

  return moddle.create('dmn:DecisionTable', {
    id: allocate(`${d.id}_decisionTable`),
    preferredOrientation: 'Rule-as-Row',
    ...(d.hitPolicy && d.hitPolicy !== 'UNIQUE' ? { hitPolicy: d.hitPolicy } : {}),
    ...(d.aggregation ? { aggregation: d.aggregation } : {}),
    input,
    output,
    rule,
  });
}

/**
 * Diagram positions: the decisions nobody requires on the top row, each required decision
 * one row below the lowest decision that requires it; left to right in model order.
 */
function layout(decisions, cfg) {
  const { x, y, width, height } = cfg.output.shape;
  const level = new Map(decisions.map((d) => [d.id, 0]));
  for (let pass = 0; pass < decisions.length; pass++)
    for (const d of decisions)
      for (const dep of d.requires || [])
        if (level.has(dep) && level.get(dep) < level.get(d.id) + 1)
          level.set(dep, level.get(d.id) + 1);
  const used = new Map();
  const pos = new Map();
  for (const d of decisions) {
    const row = level.get(d.id);
    const col = used.get(row) || 0;
    used.set(row, col + 1);
    pos.set(d.id, { x: x + col * (width + 80), y: y + row * (height + 100), width, height });
  }
  return pos;
}

/**
 * Build a complete, standalone DMN 1.3 document string from one model. A model with several
 * decisions (a DRD, §3.7) gets each decision, its information requirements and a diagram edge
 * per requirement; clause and rule ids are then prefixed with the decision id to stay unique.
 */
export async function buildDmn(model, cfg) {
  const moddle = createModdle();
  const isC8 = cfg.platform === 'camunda8';
  const decisions = model.decisions;
  // Also guarded in parseSheet; repeated here for models built or imported programmatically.
  for (const d of decisions)
    if (
      !d.literalExpression &&
      isC8 &&
      C8_UNSUPPORTED_HIT_POLICIES.includes(String(d.hitPolicy).toUpperCase())
    )
      throw new ConversionError([
        {
          message: `hit policy '${d.hitPolicy}' is not supported by Camunda 8 (use COLLECT or RULE ORDER)`,
        },
      ]);
  const multi = decisions.length > 1;
  // Decision ids are referenced by FEEL and must stay stable. All derived XML ids share
  // a document-wide namespace, including rule entries, diagram elements and expressions.
  const seen = new Set(decisions.map((d) => d.id));
  if (seen.size !== decisions.length || seen.has(model.definitions.id))
    throw new ConversionError([{ message: 'duplicate decision or definitions id' }]);
  const graph = new Map();
  for (const { id, requires = [] } of decisions) {
    const deps = new Set(requires);
    if (deps.size !== requires.length)
      throw new ConversionError([{ message: `duplicate requirement for '${id}'` }]);
    for (const dep of deps)
      if (!seen.has(dep))
        throw new ConversionError([
          { message: `decision '${id}' requires missing decision '${dep}'` },
        ]);
    graph.set(id, deps);
  }
  if (findCycles(graph).length)
    throw new ConversionError([{ message: 'decision requirement cycle' }]);
  seen.add(model.definitions.id);
  const allocate = (id) => dedupe(id, seen, cfg.identity.collisionSuffix);

  const elements = new Map();
  const requirements = [];
  for (const d of decisions) {
    const prefix = multi ? `${d.id}_` : '';
    const lit = d.literalExpression;
    const informationRequirement = (d.requires || []).map((dep) => {
      const req = moddle.create('dmn:InformationRequirement', {
        id: allocate(`${d.id}_requires_${dep}`),
        requiredDecision: moddle.create('dmn:DMNElementReference', { href: `#${dep}` }),
      });
      requirements.push({ req, from: dep, to: d.id });
      return req;
    });
    elements.set(
      d.id,
      moddle.create('dmn:Decision', {
        id: d.id,
        name: d.name,
        ...(d.description ? { description: d.description } : {}),
        // Camunda 7 extension attributes; omitted for Camunda 8 (unsupported there).
        ...(!isC8 && cfg.camunda.historyTimeToLive
          ? { historyTimeToLive: String(cfg.camunda.historyTimeToLive) }
          : {}),
        ...(!isC8 && cfg.camunda.versionTag ? { versionTag: String(cfg.camunda.versionTag) } : {}),
        ...(lit
          ? {
              variable: moddle.create('dmn:InformationItem', {
                id: allocate(`${d.id}_variable`),
                name: lit.variable,
                ...typeRefAttr(lit.typeRef, cfg),
              }),
            }
          : {}),
        ...(informationRequirement.length ? { informationRequirement } : {}),
        decisionLogic: lit
          ? moddle.create('dmn:LiteralExpression', {
              id: allocate(`${d.id}_literalExpression`),
              text: lit.text,
            })
          : buildTable(moddle, d, cfg, prefix, allocate),
      }),
    );
  }

  const pos = layout(decisions, cfg);
  const shapes = decisions.map((d) => {
    const { x, y, width, height } = pos.get(d.id);
    return moddle.create('dmndi:DMNShape', {
      id: allocate(`DMNShape_${d.id}`),
      dmnElementRef: elements.get(d.id),
      isCollapsed: false,
      bounds: moddle.create('dc:Bounds', { x, y, width, height }),
    });
  });
  const edges = requirements.map(({ req, from, to }) => {
    const a = pos.get(from);
    const b = pos.get(to);
    return moddle.create('dmndi:DMNEdge', {
      id: allocate(`DMNEdge_${req.id}`),
      dmnElementRef: req,
      waypoint: [
        moddle.create('dc:Point', { x: a.x + a.width / 2, y: a.y }),
        moddle.create('dc:Point', { x: b.x + b.width / 2, y: b.y + b.height }),
      ],
    });
  });
  const diagramId = model.__fileId || decisions[0].id;
  const dmnDI = moddle.create('dmndi:DMNDI', {
    diagrams: [
      moddle.create('dmndi:DMNDiagram', {
        id: allocate(`DMNDiagram_${diagramId}`),
        diagramElements: [...shapes, ...edges],
      }),
    ],
  });

  const definitions = moddle.create('dmn:Definitions', {
    id: model.definitions.id,
    name: model.definitions.name,
    namespace: model.definitions.namespace || cfg.output.namespace,
    expressionLanguage: cfg.output.expressionLanguage,
    typeLanguage: cfg.output.typeLanguage,
    // Camunda 8 modeler metadata; declares xmlns:modeler only when emitted.
    ...(isC8
      ? {
          executionPlatform: cfg.camunda8.executionPlatform,
          executionPlatformVersion: cfg.camunda8.executionPlatformVersion,
        }
      : {}),
    drgElement: decisions.map((d) => elements.get(d.id)),
    dmnDI,
  });

  let { xml } = await moddle.toXML(definitions, { format: cfg.output.format });
  if (cfg.output.namespaceStyle === 'default') xml = toDefaultNamespace(xml);
  return xml;
}

/** Re-parse produced XML to assert dmn-moddle accepts it (used in tests). */
export async function reparse(xml) {
  const moddle = createModdle();
  return moddle.fromXML(xml);
}
