// The advice to lose weight more slowly when your strength drops (Open Strength). The rule itself is in targets.ts; this
// file gathers its inputs and remembers that you answered, so it doesn't come back before there is new data.
import type { PaceAdvice } from '../../shared/types.ts';
import { getSetting, run } from '../db.ts';
import { langOf, pick } from '../i18n.ts';
import { lastTwoWeeks } from './dayTargets.ts';
import { addDays, today } from './days.ts';
import { getProfile, timeZoneOf } from './profile.ts';
import { strengthTrend } from './strength.ts';
import { paceAdvice, strengthFalling } from './targets.ts';

const KEY = 'pace_advice_answered';
/** The strength trend looks at the last three weeks, so it takes that long to see what a change did. */
const QUIET_DAYS = 21;

export async function currentPaceAdvice(): Promise<PaceAdvice | null> {
  const p = await getProfile();
  if (p?.phase !== 'cut') return null;
  const now = today(timeZoneOf(p));
  const answered = await getSetting(KEY);
  if (answered && addDays(answered, QUIET_DAYS) > now) return null;
  const trend = await strengthTrend();
  if (!strengthFalling(trend)) return null;
  const advice = paceAdvice(p, trend, (await lastTwoWeeks(now)).proteinGPerKg);
  return advice && { text: pick(advice.text, langOf(p)), suggestion: advice.suggestion };
}

/** You applied it or said not now: quiet for three weeks. */
export async function answerPaceAdvice(): Promise<void> {
  await run('INSERT INTO settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [KEY, today(timeZoneOf(await getProfile()))]);
}
