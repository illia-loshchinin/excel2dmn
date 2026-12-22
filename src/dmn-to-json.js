// Reverse Stage B: parse a DMN 1.3 file into intermediate model(s). Spec §16 (interop).
import { DmnModdle } from 'dmn-moddle';
import { camundaModdleDescriptor, modelerModdleDescriptor } from './camunda-moddle.js';
import { isAnyType } from './config.js';

function moddle() {
  return new DmnModdle({ camunda: camundaModdleDescriptor, modeler: modelerModdleDescriptor });
}

const text = (el) => (el && el.text != null ? String(el.text) : '');

/** Parse DMN XML into an array of intermediate models (one per decision table). */
export async function dmnToModels(xml, cfg) {
  const { rootElement: defs, warnings } = await moddle().fromXML(xml);
  if (warnings && warnings.length) {
    // non-fatal, but surface via thrown message on hard structural issues only
  }
  const LOGIC = ['dmn:DecisionTable', 'dmn:LiteralExpression'];
  const decisions = (defs.drgElement || []).filter(
    (e) => e.$type === 'dmn:Decision' && e.decisionLogic && LOGIC.includes(e.decisionLogic.$type),
  );
  if (!decisions.length)
    throw new Error(
      'No <decision> with a <decisionTable> or <literalExpression> found in the DMN file',
    );

  // The source's requirements are kept (non-enumerable) only to check that they can be
  // derived again from the variable names on re-conversion (§3.7).
  const models = decisions.map((dec) =>
    Object.defineProperty(tableOrLiteral(dec, defs, cfg), '__requires', {
      value: requiredIds(dec),
      enumerable: false,
    }),
  );
  // The other DRG elements have no place in the workbook; name them so import can warn.
  Object.defineProperty(models, '__dropped', {
    value: (defs.drgElement || []).filter((e) => !decisions.includes(e)).map(describe),
    enumerable: false,
  });
  return models;
}

const KINDS = {
  'dmn:InputData': 'input data',
  'dmn:BusinessKnowledgeModel': 'business knowledge model',
  'dmn:KnowledgeSource': 'knowledge source',
  'dmn:DecisionService': 'decision service',
};

/** "input data 'Amount'" / "decision 'X' (a context)" for a DRG element import leaves out. */
function describe(e) {
  const name = e.name && e.name !== e.id ? `'${e.id}' (${e.name})` : `'${e.id}'`;
  if (e.$type !== 'dmn:Decision')
    return `${KINDS[e.$type] || e.$type.replace(/^dmn:/, '')} ${name}`;
  const logic = e.decisionLogic
    ? e.decisionLogic.$type
        .replace(/^dmn:/, '')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .toLowerCase()
    : 'no decision logic';
  return `decision ${name} (${logic})`;
}

/** One decision (table or literal expression) as an intermediate model. */
function tableOrLiteral(dec, defs, cfg) {
  if (dec.decisionLogic.$type === 'dmn:LiteralExpression') return literalModel(dec, defs, cfg);
  const table = dec.decisionLogic;
  const anyKw = cfg.types.anyKeyword;
  const inputs = (table.input || []).map((inp) => {
    const expr = inp.inputExpression || {};
    return {
      label: inp.label || undefined,
      expression: text(expr) || inp.id,
      ...(inp.inputVariable ? { inputVariable: String(inp.inputVariable) } : {}),
      typeRef: !expr.typeRef || isAnyType(expr.typeRef, cfg) ? anyKw : expr.typeRef,
      allowedValues: inp.inputValues ? text(inp.inputValues) || null : null,
    };
  });
  const outputs = (table.output || []).map((out) => ({
    name: out.name || out.id,
    label: out.label || undefined,
    typeRef: !out.typeRef || isAnyType(out.typeRef, cfg) ? anyKw : out.typeRef,
    allowedValues: out.outputValues ? text(out.outputValues) || null : null,
  }));
  const rules = (table.rule || []).map((rule, i) => {
    const row = (cfg.rules.startOffset || 5) + 1 + i;
    const r = {
      seq: i + 1,
      id: (cfg.rules.idTemplate || 'rule_<n>')
        .replace('<n>', String(i + 1))
        .replace('<row>', String(row)),
      row,
      inputEntries: (rule.inputEntry || []).map(text),
      outputEntries: (rule.outputEntry || []).map(text),
    };
    if (rule.description) r.description = String(rule.description);
    return r;
  });

  const id = dec.id;
  const name = dec.name || id;
  return {
    definitions: {
      id: defs.id || `definitions_${id}`,
      name: defs.name || name,
      namespace: defs.namespace || cfg.output.namespace,
    },
    decisions: [
      {
        id,
        name,
        ...(dec.description ? { description: String(dec.description) } : {}),
        hitPolicy: (table.hitPolicy || 'UNIQUE').toUpperCase(),
        aggregation: table.aggregation || null,
        inputs,
        outputs,
        rules,
      },
    ],
    __camunda: {
      historyTimeToLive: dec.historyTimeToLive || null,
      versionTag: dec.versionTag || null,
    },
    // Detected target platform: Camunda 8 files carry modeler:executionPlatform="Camunda Cloud"
    // (C7 modeler files carry "Camunda Platform"), so match on "Cloud" rather than presence.
    __platform: /cloud/i.test(defs.executionPlatform || '') ? 'camunda8' : 'camunda7',
    __camunda8: {
      executionPlatform: defs.executionPlatform || null,
      executionPlatformVersion: defs.executionPlatformVersion || null,
    },
  };
}

/** The ids of the decisions a decision requires (its informationRequirement hrefs). */
function requiredIds(dec) {
  return (dec.informationRequirement || [])
    .map((r) => String(r.requiredDecision?.href || '').replace(/^#/, ''))
    .filter(Boolean);
}

/** A literal-expression decision (§3.7) as an intermediate model. */
function literalModel(dec, defs, cfg) {
  const v = dec.variable || {};
  // The variable's typeRef wins; a typeRef on <literalExpression> itself is the fallback.
  const declared = v.typeRef || dec.decisionLogic?.typeRef;
  const typeRef = !declared || isAnyType(declared, cfg) ? cfg.types.anyKeyword : declared;
  const name = dec.name || dec.id;
  return {
    definitions: {
      id: defs.id || `definitions_${dec.id}`,
      name: defs.name || name,
      namespace: defs.namespace || cfg.output.namespace,
    },
    decisions: [
      {
        id: dec.id,
        name,
        ...(dec.description ? { description: String(dec.description) } : {}),
        literalExpression: { variable: v.name || dec.id, typeRef, text: text(dec.decisionLogic) },
      },
    ],
    __camunda: {
      historyTimeToLive: dec.historyTimeToLive || null,
      versionTag: dec.versionTag || null,
    },
    __platform: /cloud/i.test(defs.executionPlatform || '') ? 'camunda8' : 'camunda7',
    __camunda8: {
      executionPlatform: defs.executionPlatform || null,
      executionPlatformVersion: defs.executionPlatformVersion || null,
    },
  };
}
