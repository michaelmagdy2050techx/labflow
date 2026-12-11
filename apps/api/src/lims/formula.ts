import { Decimal } from 'decimal.js';

/**
 * Evaluates a calculated test's formula, e.g. "{TCHOL} - {HDL} - {TG} / 5". Only numbers, test codes in
 * braces, + - * /, unary minus and parentheses; anything else is refused (no eval). Returns null when an
 * input is missing or the result is undefined (division by zero).
 */
export function evaluate(formula: string, values: Map<string, Decimal>): Decimal | null {
  const tokens = formula.match(/\{[A-Z0-9_-]+\}|\d+(?:\.\d+)?|[-+*/()]|\S/g) ?? [];
  let i = 0;
  let missing = false;
  const peek = () => tokens[i];
  const next = () => tokens[i++];
  const fail = (): never => {
    throw new FormulaError(formula);
  };

  function primary(): Decimal {
    const t = next();
    if (t === undefined) return fail();
    if (t === '(') {
      const v = sum();
      if (next() !== ')') fail();
      return v;
    }
    if (t === '-') return primary().neg();
    if (/^\d/.test(t)) return new Decimal(t);
    if (t.startsWith('{')) {
      const v = values.get(t.slice(1, -1));
      if (!v) {
        missing = true;
        return new Decimal(0);
      }
      return v;
    }
    return fail();
  }
  function product(): Decimal {
    let v = primary();
    while (peek() === '*' || peek() === '/') {
      const op = next();
      const r = primary();
      if (op === '*') v = v.mul(r);
      else {
        if (r.isZero()) {
          missing = true;
          return new Decimal(0);
        }
        v = v.div(r);
      }
    }
    return v;
  }
  function sum(): Decimal {
    let v = product();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const r = product();
      v = op === '+' ? v.plus(r) : v.minus(r);
    }
    return v;
  }

  const v = sum();
  if (i !== tokens.length) fail();
  return missing ? null : v;
}

export class FormulaError extends Error {
  constructor(formula: string) {
    super(`invalid formula: ${formula}`);
  }
}

/** Test codes a formula reads. */
export const formulaInputs = (formula: string) => [...formula.matchAll(/\{([A-Z0-9_-]+)\}/g)].map((m) => m[1]!);
