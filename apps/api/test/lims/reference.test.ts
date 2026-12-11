import { Decimal } from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { evaluate, FormulaError } from '../../src/lims/formula.js';
import { ageInDays, numericFlag, pickRange, type RangeRow, rangeText } from '../../src/lims/reference.js';

const r = (o: Partial<RangeRow>): RangeRow => ({
  id: Math.random().toString(), unit: 'mg/dL', sex: null, ageMinDays: null, ageMaxDays: null,
  low: null, high: null, criticalLow: null, criticalHigh: null, textNormal: null, displayText: null, ...o,
});

describe('reference ranges and flags', () => {
  it('picks the range for the sex and age, preferring a sex-specific one', () => {
    const both = r({ ageMinDays: 6570 });
    const female = r({ sex: 'FEMALE', ageMinDays: 6570 });
    const child = r({ ageMaxDays: 6570 });
    expect(pickRange([both, female, child], 'FEMALE', 12000)).toBe(female);
    expect(pickRange([both, female, child], 'MALE', 12000)).toBe(both);
    expect(pickRange([both, female, child], 'MALE', 6569)).toBe(child);
    expect(pickRange([both, female, child], 'MALE', 6570)).toBe(both); // from inclusive, to exclusive
    expect(pickRange([both, female], null, null)).toBeNull(); // unknown age: only ranges without an age band
    expect(pickRange([r({}), female], null, 12000)?.sex).toBeNull();
  });

  it('flags critical limits before normal ones and never guesses without limits', () => {
    const range = r({ low: '70', high: '100', criticalLow: '40', criticalHigh: '400' });
    expect(numericFlag(new Decimal('39.9'), range)).toBe('CRITICAL_LOW');
    expect(numericFlag(new Decimal('69'), range)).toBe('LOW');
    expect(numericFlag(new Decimal('70'), range)).toBe('NORMAL');
    expect(numericFlag(new Decimal('100'), range)).toBe('NORMAL');
    expect(numericFlag(new Decimal('101'), range)).toBe('HIGH');
    expect(numericFlag(new Decimal('401'), range)).toBe('CRITICAL_HIGH');
    expect(numericFlag(new Decimal('5'), null)).toBeNull();
    expect(numericFlag(new Decimal('5'), r({ textNormal: 'سلبي' }))).toBeNull();
    expect(rangeText(range)).toBe('70 - 100');
    expect(rangeText(r({ high: '200' }))).toBe('<= 200');
    expect(rangeText(r({ low: '1', displayText: '< 5.7' }))).toBe('< 5.7');
  });

  it('counts age in whole days at the moment of collection', () => {
    expect(ageInDays(new Date('2000-03-01'), new Date('2001-03-01T23:00:00Z'))).toBe(365);
    expect(ageInDays(null, new Date())).toBeNull();
  });
});

describe('calculated tests', () => {
  const v = new Map([['TCHOL', new Decimal('200')], ['HDL', new Decimal('50')], ['TG', new Decimal('150')]]);
  it('follows precedence and parentheses exactly', () => {
    expect(evaluate('{TCHOL} - {HDL} - {TG} / 5', v)!.toString()).toBe('120');
    expect(evaluate('({TCHOL} - {HDL}) * 2', v)!.toString()).toBe('300');
    expect(evaluate('-{HDL} + 1.5', v)!.toString()).toBe('-48.5');
    expect(evaluate('{TCHOL} / 3', v)!.toDecimalPlaces(2).toString()).toBe('66.67');
  });
  it('waits for missing inputs and refuses anything that is not arithmetic', () => {
    expect(evaluate('{TCHOL} - {LDL}', v)).toBeNull();
    expect(evaluate('{TCHOL} / ({HDL} - 50)', v)).toBeNull();
    expect(() => evaluate('{TCHOL} ** 2', v)).toThrow(FormulaError);
    expect(() => evaluate('process.exit()', v)).toThrow(FormulaError);
    expect(() => evaluate('({TCHOL}', v)).toThrow(FormulaError);
  });
});
