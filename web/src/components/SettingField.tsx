import { useEffect, useId, useState, type ReactNode } from 'react';
import type { Range } from '@shared/types.ts';
import { parseNumber } from '../food.ts';
import { num } from '../format.ts';
import { t } from '../i18n.ts';

/** A value outside its range, or empty where a number is needed. */
export function outOfRange(value: number | null, range: Range, required = true): boolean {
  // A cleared field is kept as NaN in the form, so it can't pass for a number.
  if (value === null || Number.isNaN(value)) return required;
  return value < range.min || value > range.max;
}

/** A short explanation that is always shown, and an optional longer one behind "More about this". */
export function Help({ hint, more }: { hint?: ReactNode; more?: ReactNode }) {
  if (!hint && !more) return null;
  return (
    <div className="setting-help">
      {hint && <p className="faint small">{hint}</p>}
      {more && (
        <details className="why small">
          <summary>{t('More about this', 'Meer uitleg')}</summary>
          <div className="setting-more">{more}</div>
        </details>
      )}
    </div>
  );
}

/**
 * A number you type yourself (a comma or a point), with its unit and range, what it does, and what your value
 * means right now (`effect`). Out of range it says so right away; saving checks it again.
 */
export function SettingNumber({
  label,
  unit,
  value: raw,
  onChange,
  range,
  digits = 0,
  hint,
  more,
  effect,
  required = true,
  unitInRange = true,
}: {
  label: string;
  unit?: string;
  value: number | null;
  onChange: (v: number | null) => void;
  range: Range;
  digits?: number;
  hint?: ReactNode;
  more?: ReactNode;
  effect?: ReactNode;
  required?: boolean;
  /** Say the unit after the range ("between 50 and 1000 kcal"); off for a unit that reads oddly there. */
  unitInRange?: boolean;
}) {
  const id = useId();
  const value = raw !== null && Number.isNaN(raw) ? null : raw;
  const [text, setText] = useState(value === null ? '' : num(value, digits));
  useEffect(() => {
    if (parseNumber(text) !== value) setText(value === null ? '' : num(value, digits));
    // Only follow outside changes; typing keeps its own text (e.g. "0," on the way to "0,75").
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  const bad = outOfRange(value, range, required);
  const rangeText = `${num(range.min, digits)} ${t('and', 'en')} ${num(range.max, digits)}${unit && unitInRange ? ` ${unit}` : ''}`;
  return (
    <div className="field setting">
      <label htmlFor={id}>
        {label}
        {unit ? ` (${unit})` : ''}
      </label>
      <input
        id={id}
        className={`input num${bad ? ' invalid' : ''}`}
        inputMode="decimal"
        value={text}
        aria-invalid={bad}
        aria-describedby={`${id}-range`}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseNumber(e.target.value));
        }}
      />
      <p id={`${id}-range`} className={`small ${bad ? 'error' : 'faint'}`} style={{ margin: 0 }}>
        {bad
          ? value === null
            ? t(`Fill in a number between ${rangeText}.`, `Vul een getal in tussen ${rangeText}.`)
            : t(`Has to be between ${rangeText}.`, `Moet tussen ${rangeText} liggen.`)
          : t(`Between ${rangeText}.`, `Tussen ${rangeText}.`)}
      </p>
      {effect && !bad && <p className="small setting-effect">{effect}</p>}
      <Help hint={hint} more={more} />
    </div>
  );
}
