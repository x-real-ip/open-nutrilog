import { useState } from 'react';
import type { DiaryEntry, Suggestion } from '@shared/types.ts';
import { logItems } from '../api.ts';
import { amountLabel } from '../food.ts';
import { t } from '../i18n.ts';
import { IconClose, IconPlus } from './Icons.tsx';
import { toast } from './ui.tsx';

const WEEKDAY = (): string[] => [
  t('Mondays', 'maandag'),
  t('Tuesdays', 'dinsdag'),
  t('Wednesdays', 'woensdag'),
  t('Thursdays', 'donderdag'),
  t('Fridays', 'vrijdag'),
  t('Saturdays', 'zaterdag'),
  t('Sundays', 'zondag'),
];

/** The same food as a suggestion's key: a product, or a quick add by its name. */
export function entryKey(e: Pick<DiaryEntry, 'productId' | 'name' | 'unit'>): string | null {
  if (e.productId) return `p:${e.productId}`;
  if (e.unit === 'kcal' && e.name.trim()) return `q:${e.name.trim().toLowerCase()}`;
  return null;
}

/** Why a food is suggested, e.g. "5 of your last 8 breakfasts" or "often on Fridays". */
function reason(s: Suggestion, meal: string): string {
  if (s.weekday) return t(`Often on ${WEEKDAY()[s.weekday - 1]}`, `Vaak op ${WEEKDAY()[s.weekday - 1]}`);
  return t(`${s.days} of your last ${s.of} times (${meal.toLowerCase()})`, `${s.days} van je laatste ${s.of} keer (${meal.toLowerCase()})`);
}

// Hiding the suggestions of a meal holds for that day, on this device.
const hideKey = (day: string, mealId: number) => `nutrilog-suggest-hidden:${day}:${mealId}`;
function isHidden(day: string, mealId: number): boolean {
  try {
    return localStorage.getItem(hideKey(day, mealId)) === '1';
  } catch {
    return false;
  }
}

/**
 * What you usually eat in this meal and haven't logged yet on this day: tap one to log it with its usual amount, or
 * log them all. Found by counting your own diary (no AI).
 */
export function MealSuggestionsStrip({ day, mealId, mealName, items, entries }: { day: string; mealId: number; mealName: string; items: Suggestion[]; entries: DiaryEntry[] }) {
  const [hidden, setHidden] = useState(() => isHidden(day, mealId));
  const [busy, setBusy] = useState(false);
  const logged = new Set(entries.filter((e) => e.mealId === mealId).map(entryKey));
  const open = items.filter((s) => !logged.has(s.key));
  if (hidden || open.length === 0) return null;

  const log = async (list: Suggestion[]) => {
    setBusy(true);
    try {
      await logItems(list, day, mealId);
      toast(list.length === 1 ? t(`Added: ${list[0].name}`, `Toegevoegd: ${list[0].name}`) : t(`${list.length} foods added`, `${list.length} producten toegevoegd`));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const hide = () => {
    try {
      localStorage.setItem(hideKey(day, mealId), '1');
    } catch {
      // Without storage it is hidden until the page reloads.
    }
    setHidden(true);
  };

  return (
    <div className="suggest" role="group" aria-label={t(`Suggestions for ${mealName}`, `Suggesties voor ${mealName.toLowerCase()}`)}>
      <div className="suggest-head">
        <span className="faint small">{t('You often have', 'Vaak bij deze maaltijd')}</span>
        {open.length > 1 && (
          <button type="button" className="link-btn small" disabled={busy} onClick={() => void log(open)}>
            {t(`Add all ${open.length}`, `Alle ${open.length} toevoegen`)}
          </button>
        )}
        <button type="button" className="icon-btn tiny" onClick={hide} aria-label={t('Hide suggestions for today', 'Suggesties vandaag verbergen')}>
          <IconClose size={14} />
        </button>
      </div>
      <div className="suggest-chips">
        {open.map((s) => (
          <button
            key={s.key}
            type="button"
            className="suggest-chip"
            disabled={busy}
            title={reason(s, mealName)}
            aria-label={t(`Add ${s.name}, ${amountLabel(s) || `${Math.round(s.nutrients.kcal)} kcal`}. ${reason(s, mealName)}`, `${s.name} toevoegen, ${amountLabel(s) || `${Math.round(s.nutrients.kcal)} kcal`}. ${reason(s, mealName)}`)}
            onClick={() => void log([s])}
          >
            <IconPlus size={14} />
            <span className="name">{s.name}</span>
            <span className="faint">{amountLabel(s) || `${Math.round(s.nutrients.kcal)} kcal`}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
