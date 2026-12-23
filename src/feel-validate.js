// Type-aware FEEL validation of cell entries (spec §3b). Static — no evaluation.
import { parseUnaryTests, parseExpression } from 'feelin';
import { isAnyType } from './config.js';

/** Parse a FEEL string, returning literal leaf kinds + whether it has a syntax error. */
export function analyzeFeel(text, unit /* 'unary' | 'expression' */) {
  const tree = unit === 'unary' ? parseUnaryTests(text) : parseExpression(text);
  const kinds = new Set();
  let hasError = false;
  let errorOffset = null;
  const cursor = tree.cursor();
  do {
    if (cursor.type.isError) {
      hasError = true;
      if (errorOffset === null) errorOffset = cursor.from;
    }
    if (/Literal$|^Wildcard$|^VariableName$/.test(cursor.type.name)) kinds.add(cursor.type.name);
  } while (cursor.next());
  return { kinds, hasError, tree, errorOffset };
}

/** Position of the first parse error, relative to the trimmed FEEL cell text. */
function syntaxErrorAt(text, offset) {
  const pos = [...text.slice(0, offset)].length + 1;
  return `invalid FEEL syntax at character ${pos}${offset === text.length ? ' (end of expression)' : ''}`;
}

/** Syntax-only validation; does not execute FEEL. */
export function feelSyntaxError(text, unit) {
  const { hasError, errorOffset } = analyzeFeel(text, unit);
  return hasError ? syntaxErrorAt(text, errorOffset) : null;
}

/** Literal node kinds, keyed to the value family they denote. */
const LITERAL_KIND = {
  StringLiteral: 'string',
  NumericLiteral: 'number',
  BooleanLiteral: 'boolean',
  null: 'null',
  DateTimeLiteral: 'temporal',
};
/** Punctuation inside a simple unary test (`> 5`, `[1..10]`) that is not an operand. */
const PUNCTUATION = new Set(['CompareOp', '[', ']', '(', ')', '..']);

function children(node) {
  const out = [];
  for (let c = node.firstChild; c; c = c.nextSibling)
    if (c.name !== 'BlockComment' && c.name !== 'LineComment') out.push(c);
  return out;
}

/** The operands of a simple unary test: `> 5` → [5]; `[1..x]` → [1, x]. */
function operands(node) {
  return children(node).flatMap((c) =>
    c.name === 'Interval' ? operands(c) : PUNCTUATION.has(c.name) ? [] : [c],
  );
}

/**
 * Classify one test / expression node:
 * - `{ kind: 'name' }` — a bare variable reference (`EU`, `flag`): usually a missing quote;
 * - `{ kind: 'literal', literals }` — literals only, directly or as the operands of a
 *   comparison/interval (`"EU"`, `> 5`, `[1..10]`);
 * - `{ kind: 'expression' }` — anything else: `?`, function calls, arithmetic, paths,
 *   comparisons against a variable (`> limit`), `if`/`some`/`for`, ….
 */
function literalKind(node, text) {
  if (LITERAL_KIND[node.name]) return LITERAL_KIND[node.name];
  // Parser versions may represent a signed numeric constant as unary arithmetic.
  // Distinguish it from calculations (even those with entirely literal operands).
  if (node.name === 'ArithmeticExpression') {
    const parts = children(node);
    if (
      parts.length === 2 &&
      parts[0].name === 'ArithOp' &&
      ['+', '-'].includes(text.slice(parts[0].from, parts[0].to)) &&
      parts[1].name === 'NumericLiteral'
    )
      return 'number';
  }
  return null;
}

function classify(node, text) {
  if (node.name === 'VariableName') return { kind: 'name' };
  const kind = literalKind(node, text);
  if (kind) return { kind: 'literal', literals: [kind] };
  if (node.name === 'SimplePositiveUnaryTest') {
    const literals = operands(node).map((o) => literalKind(o, text));
    if (literals.length && literals.every(Boolean)) return { kind: 'literal', literals };
  }
  return { kind: 'expression' };
}

/** The top-level items of a parsed entry: each test of a unary-test list, or the expression. */
function topItems(tree, unit) {
  const root = tree.topNode;
  if (unit === 'expression') return children(root).slice(0, 1);
  const tests = children(root).find((c) => c.name === 'PositiveUnaryTests'); // also inside not(…)
  if (!tests) return children(root).filter((c) => c.name !== 'Wildcard');
  return children(tests)
    .filter((c) => c.name === 'PositiveUnaryTest')
    .map((c) => children(c)[0])
    .filter(Boolean);
}

/** Error messages per value family; `name` gets the offending text. */
const MESSAGES = {
  string: {
    name: (t) => `expected a quoted string (add quotes: "${t}")`,
    literal: () => 'expected a quoted string',
    expression: () =>
      'expected a quoted string (FEEL expressions are off: types.string.allowExpressions)',
  },
  boolean: {
    name: () => 'expected true or false',
    literal: () => 'expected true or false',
    expression: () => 'expected true or false',
  },
  number: {
    name: (_t, typeRef) => `expected a valid ${typeRef} (bare identifier not allowed)`,
    literal: (_t, typeRef) => `expected a valid ${typeRef}`,
    expression: (_t, typeRef) =>
      `expected a valid ${typeRef} (FEEL expressions are off: types.number.allowExpressions)`,
  },
};

/**
 * Validate one entry against a column's typeRef.
 *
 * Literals are checked against the column type (`"5"` in a number column is an error);
 * a bare name is flagged as a likely missing quote for `string`/`boolean` columns;
 * genuine FEEL expressions (`starts with(?, "A")`, `? = otherVar`, `upper case(name)`, …)
 * are accepted when the column type's `allowExpressions` is on — their result type is
 * only known at run time, so they are checked for syntax only.
 * @returns {string|null} an error message, or null when valid.
 */
export function validateEntry(text, typeRef, unit, cfg, { literalDecision = false } = {}) {
  if (text === '' || (unit === 'unary' && text === '-')) return null; // wildcard / irrelevant
  const syntaxOnly = new Set(cfg.types.syntaxOnly);
  const isAny = isAnyType(typeRef, cfg);
  const { hasError, tree, errorOffset } = analyzeFeel(text, unit);
  if (hasError) return syntaxErrorAt(text, errorOffset);
  if (isAny || syntaxOnly.has(typeRef)) return null; // syntax-only types
  const numeric = new Set(cfg.types.numeric || ['number']);
  const family = numeric.has(typeRef) ? 'number' : typeRef;
  const msg = MESSAGES[family];
  if (!msg) return null;
  const allowExpressions = cfg.types[family]?.allowExpressions !== false;
  for (const node of topItems(tree, unit)) {
    const item = classify(node, text);
    const itemText = text.slice(node.from, node.to);
    if (item.kind === 'name') {
      if (!allowExpressions || (family !== 'number' && !literalDecision))
        return msg.name(itemText, typeRef);
    } else if (item.kind === 'literal') {
      if (item.literals.some((k) => k !== family && k !== 'null'))
        return msg.literal(itemText, typeRef);
    } else if (!allowExpressions) return msg.expression(itemText, typeRef);
  }
  return null;
}

/** Whether `text` is a single FEEL name (`cellInput`, `order total`) — for camunda:inputVariable. */
export function isFeelName(text) {
  const { hasError, tree } = analyzeFeel(text, 'expression');
  if (hasError) return false;
  const [node] = topItems(tree, 'expression');
  return (
    Boolean(node) && node.name === 'VariableName' && node.from === 0 && node.to === text.length
  );
}

/** The variable names an entry refers to (`amt > 10` → {'amt'}). Empty on a syntax error. */
export function feelNames(text, unit) {
  return new Set(
    freeVariables(text, unit)
      .filter((n) => !n.call)
      .map((n) => text.slice(n.node.from, n.node.to)),
  );
}

/**
 * The free `VariableName` nodes of a FEEL text, each as `{node, call}` where `call` marks the
 * name of an invoked function (empty when the text does not parse). Scope is
 * lexical: a local iterator, function parameter or context field must never create a
 * dependency on an unrelated decision with the same name.
 */
function freeVariables(text, unit) {
  const { hasError, tree } = analyzeFeel(text, unit);
  const found = [];
  if (hasError) return found;
  const value = (node) => text.slice(node.from, node.to);
  function visit(node, scope) {
    if (node.name === 'VariableName') {
      if (!scope.has(value(node))) found.push({ node, call: false, bound: new Set(scope) });
      return;
    }
    const local = [
      'ForExpression',
      'QuantifiedExpression',
      'FunctionDefinition',
      'Context',
      'FilterExpression',
    ].includes(node.name)
      ? new Set(scope)
      : scope;
    for (const child of children(node)) {
      // A function name is not a scalar decision result (it is marked, see feelRefs). Its
      // arguments can still be dependencies.
      if (node.name === 'FunctionInvocation' && child.name === 'VariableName') {
        if (!local.has(value(child)))
          found.push({ node: child, call: true, bound: new Set(local) });
        continue;
      }
      if (child.name === 'InExpressions') {
        for (const binding of child.getChildren('InExpression')) {
          visit(binding, local);
          local.add(value(binding.getChild('Name')));
        }
      } else if (child.name === 'FormalParameters') {
        for (const param of child.getChildren('FormalParameter'))
          local.add(value(param.getChild('ParameterName')));
      } else if (child.name === 'ContextEntry') {
        visit(child, local);
        local.add(value(child.getChild('Key')).replace(/^"|"$/g, ''));
      } else if (node.name === 'FilterExpression' && child.name === '[') {
        local.add('item');
      } else visit(child, local);
    }
  }
  visit(tree.topNode, new Set());
  return found;
}

/**
 * The variable references of a FEEL text, with positions, for linking and rewriting (§3.7):
 * each free path head (`SEASON` in `SEASON.season > 3`) with the member that follows it, if
 * any. An invoked function's name (`f` in `f(x)`) is marked `call`: it refers to a decision only
 * when a literal decision's result is that function. Local names are not references. Empty when
 * the text does not parse.
 * @returns {Array<{name:string, from:number, to:number, call:boolean, bound:Set<string>,
 *   inFilter:boolean, inForReturn:boolean, member: null | {name:string, to:number}}>}
 */
export function feelRefs(text, unit) {
  const refs = [];
  for (const { node, call, bound } of freeVariables(text, unit)) {
    const parent = node.parent;
    let member = null;
    if (parent?.name === 'PathExpression' && parent.firstChild?.from === node.from) {
      const pn = parent.getChild('PathName');
      if (pn) member = { name: text.slice(pn.from, pn.to), to: pn.to };
    }
    // Filter predicates have an implicit scope: a context item's keys may shadow globals.
    // The returned partial results are also implicitly scoped inside a for expression.
    let inFilter = false;
    let inForReturn = false;
    for (let ancestor = node.parent; ancestor; ancestor = ancestor.parent) {
      if (ancestor.name === 'FilterExpression') {
        const open = ancestor.getChild('[');
        if (open && node.from >= open.to) inFilter = true;
      }
      if (ancestor.name === 'ForExpression') {
        const body = ancestor.getChild('return');
        if (body && node.from >= body.to) inForReturn = true;
      }
    }
    refs.push({
      inFilter,
      inForReturn,
      name: text.slice(node.from, node.to),
      from: node.from,
      to: node.to,
      member,
      call,
      bound,
    });
  }
  return refs;
}

/** Replace spans of `text` ({from, to, text}, non-overlapping). */
export function spliceText(text, edits) {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.from - a.from))
    out = out.slice(0, e.from) + e.text + out.slice(e.to);
  return out;
}

/** Memoizing validator keyed by (typeRef, unit, text) — decision tables repeat values heavily. */
export function createEntryValidator(cfg) {
  const cache = new Map();
  return function check(text, typeRef, unit) {
    const key = `${typeRef} ${unit} ${text}`;
    if (cache.has(key)) return cache.get(key);
    const result = validateEntry(text, typeRef, unit, cfg);
    cache.set(key, result);
    return result;
  };
}

/** Whether an output entry parses as a single quoted string literal (for requireQuotes). */
export function isStringLiteral(text) {
  const { kinds, hasError } = analyzeFeel(text, 'expression');
  return !hasError && kinds.has('StringLiteral') && !kinds.has('VariableName');
}

/**
 * The shape of a `string` output entry, for the requireQuotes / autoQuote rules:
 * - `'literal'` — a quoted string (or `null`);
 * - `'raw'` — text a user meant as a plain value but did not quote: a bare word
 *   (`EXPRESS`), a number/boolean literal (`5`), or text that is not FEEL at all;
 * - `'expression'` — a FEEL expression (`"A" + suffix`, `upper case(name)`, `if …`).
 */
export function stringOutputShape(text) {
  const { hasError, tree } = analyzeFeel(text, 'expression');
  if (hasError) return 'raw';
  const [node] = topItems(tree, 'expression');
  if (!node) return 'raw';
  const item = classify(node, text);
  if (item.kind === 'name') return 'raw';
  if (item.kind === 'literal')
    return item.literals.every((k) => k === 'string' || k === 'null') ? 'literal' : 'raw';
  return 'expression';
}
