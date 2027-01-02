// The target engine. Calorie and macro targets come from here only: deterministic, pure functions (no database),
// fully unit-tested. The AI never sets targets; it may explain them. Every step carries its own explanation in
// both languages, which "How your target is built" shows as is.
//
// Spec example (kept green in server/tests/targets.test.ts): a man of 80 kg, 180 cm, 40 years, NEAT 1.4, cutting
// 0.5 %/week → BMR 1730, base 2422, cut −440, rest day 1982 kcal; a 45-minute workout at MET 5.0 adds 240 → 2222;
// protein 2.0 g/kg = 160 g.
import { macroGrams } from '../../shared/nutrition.ts';
import type { MacroSplit, WeightPeriod } from '../../shared/types.ts';
import { formatNumber, loc, type Localized } from '../i18n.ts';
import { addDays } from './days.ts';

export type Sex = 'male' | 'female';
export type Phase = 'cut' | 'maintain' | 'bulk';

/** Activity outside training. Training is never in this factor, so it is never counted twice. */
export const NEAT_LEVELS = [1.2, 1.4, 1.55, 1.7] as const;
export const DEFAULT_NEAT = 1.4;
/** Net MET for strength training (Compendium: vigorous resistance training). */
export const DEFAULT_MET = 5;
export const MAX_WORKOUT_MINUTES = 120;
/** The most minutes of one other activity (a long bike ride) that count. */
export const MAX_ACTIVITY_MINUTES = 300;
/** Fastest change the engine allows, in % body weight per week. */
export const MAX_RATE: Record<Phase, number> = { cut: 1, maintain: 0, bulk: 0.5 };
export const KCAL_PER_KG = 7700;
export const FAT_MIN_SHARE = 0.25;
/** The adaptive maintenance estimate moves at most this much per week. */
export const MAX_TDEE_STEP = 150;
/** How far the trend weight moves towards a weigh-in per day since the one before (0.1: 10 % a day). */
export const EWMA_ALPHA = 0.1;
/** Most extra energy a higher day can get. */
export const MAX_SHIFT_KCAL = 600;
/** Most that making up for a day moves another day's target, up or down: your choice, within this range. */
export const CARRY_KCAL_RANGE = { min: 50, max: 1000 };
export const DEFAULT_CARRY_KCAL = 200;
/** The range of an own target. */
export const OWN_TARGET_RANGE = { min: 1000, max: 6000 };
/** How far below the resting energy (BMR) a day's target may go, before training: your choice, 0 by default. */
export const BELOW_BMR_RANGE = { min: 0, max: 1000 };
export const DEFAULT_BELOW_BMR_KCAL = 0;

export interface Body {
  sex: Sex;
  age: number;
  heightCm: number;
  weightKg: number;
}

export interface TargetSettings {
  neat: number;
  phase: Phase;
  ratePctPerWeek: number;
  /** null: 2.0 g/kg on a cut, 1.8 otherwise. */
  proteinGPerKg: number | null;
  /** Your own split in % of the day's energy (training included), instead of protein per kg; null: worked out. */
  macroSplit?: MacroSplit | null;
  /** Training-day energy goes to carbs (on) or is shared out like the rest of the day (off). */
  carbCycling: boolean;
  metStrength: number;
  /** How much of the workout energy counts: 0, 50 or 100 %. */
  workoutEnergyShare: number;
  /** Higher days (ISO weekdays, 1 = Monday) that get `shiftKcal` more; the other days give it back. */
  shiftDays?: number[];
  shiftKcal?: number;
  /** Your own rest-day target, instead of maintenance plus the phase; null: worked out. */
  kcalOverride?: number | null;
  /** How far below the BMR the target may go (0: never below it). */
  maxBelowBmrKcal?: number;
}

/**
 * Making up for eating more or less: what earlier days ate over (+) or under (−) their targets, and what that does to
 * this day. `week`: the days of this week before it, spread over the days left. `day`: only the day before.
 */
export interface Carry {
  mode: 'week' | 'day';
  /** Eaten minus target: added up over the complete days so far this week, or the day before. */
  balance: number;
  /** The days it is spread over: from the day (or today) through Sunday; 1 for the next day. */
  daysLeft: number;
  /** What this day's target moves: −balance / daysLeft, at most `max` either way. */
  perDay: number;
  capped: boolean;
  /** Your limit (kcal), the most it moves a day either way. */
  max: number;
}

export interface CarryDay {
  baseKcal: number;
  /** null: nothing logged, or not ticked as complete; such a day counts as on target. */
  eatenKcal: number | null;
}

const clampCarry = (raw: number, max: number) => {
  const v = Math.round(Math.max(-max, Math.min(max, raw)));
  return v === 0 ? 0 : v;
};

/**
 * The weekly average: eating more on one day takes it off the days left in the week, eating less adds it, so the
 * week's average stays on target. A new week starts fresh. At most `max` kcal a day either way; the rest is let go.
 */
export function carryOver(past: CarryDay[], daysLeft: number, max = DEFAULT_CARRY_KCAL): Carry {
  const balance = Math.round(past.reduce((sum, d) => sum + (d.eatenKcal === null ? 0 : d.eatenKcal - d.baseKcal), 0));
  const left = Math.max(1, daysLeft);
  const raw = -balance / left;
  return { mode: 'week', balance, daysLeft: left, perDay: clampCarry(raw, max), capped: Math.abs(raw) > max, max };
}

/**
 * The next day: what a complete day ate over its target (the one it was shown, so with its own carry) comes off the
 * next day, what it ate under is added, at most `max` kcal either way; the rest is let go. Target 1800 and eating
 * 2400 with a limit of 200 makes the next day 1600.
 */
export function carryNextDay(targetKcal: number, eatenKcal: number, max = DEFAULT_CARRY_KCAL): Carry {
  const balance = Math.round(eatenKcal - targetKcal);
  return { mode: 'day', balance, daysLeft: 1, perDay: clampCarry(-balance, max), capped: Math.abs(balance) > max, max };
}

export interface Workout {
  minutes: number;
  /** A finished workout from Open Strength, one in progress, or a day you marked as "training today". */
  source: 'finished' | 'in_progress' | 'planned';
}

/** Another activity than strength training (cycling, running), logged in Open Strength with its own MET. */
export interface Activity {
  name: string;
  minutes: number;
  met: number;
}

export interface Step {
  id: 'bmr' | 'base' | 'adaptive' | 'phase' | 'own' | 'shift' | 'carry' | 'floor' | 'workout' | 'activity' | 'protein' | 'fat' | 'carbs';
  kcal: number | null;
  text: Localized;
}

export interface Target {
  kcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  bmr: number;
  /** Maintenance without training: the formula, or the adaptive estimate once there is enough data. */
  base: number;
  baseSource: 'formula' | 'adaptive';
  phaseAdjust: number;
  /** The target without training: what a rest day gets. */
  restKcal: number;
  workoutKcal: number;
  /** Energy of the other activities that day (cycling, running), also on top of `restKcal`. */
  activityKcal: number;
  /**
   * What the day burns: resting energy, daily activity (maintenance above the BMR), training and other activities. Eaten minus this is
   * the day's energy balance; unlike the target it has no phase, higher day or making up for other days in it.
   */
  burnKcal: number;
  isTrainingDay: boolean;
  floorHit: boolean;
  /** Making up for earlier days (the weekly average or the next day), when it is on. */
  carry: Carry | null;
  /** What that really moved this day: less than `carry.perDay` when the floor holds it back. */
  carryKcal: number;
  steps: Step[];
}

const n = (v: number, d = 0) => ({ en: formatNumber(v, 'en', d), nl: formatNumber(v, 'nl', d) });
const kcalText = (v: number) => n(Math.round(v));

export function bmr(b: Body): number {
  return 10 * b.weightKg + 6.25 * b.heightCm - 5 * b.age + (b.sex === 'male' ? 5 : -161);
}

/** The rate the engine uses: 0 when maintaining, otherwise capped at 1 %/week for a cut and 0.5 %/week for a bulk. */
export function effectiveRate(phase: Phase, rate: number): number {
  return Math.min(Math.max(rate, 0), MAX_RATE[phase]);
}

/** kcal per day for the phase: negative on a cut, positive on a bulk. 1 kg of body weight ≈ 7700 kcal. */
export function phaseAdjustment(phase: Phase, rate: number, weightKg: number): number {
  const sign = phase === 'cut' ? -1 : phase === 'bulk' ? 1 : 0;
  return (sign * (effectiveRate(phase, rate) / 100) * weightKg * KCAL_PER_KG) / 7;
}

/** Net workout energy: (MET − 1) × kg × hours, so the resting part isn't counted twice. Capped at 120 minutes. */
export function workoutEnergy(met: number, weightKg: number, minutes: number, sharePct: number, maxMinutes = MAX_WORKOUT_MINUTES): number {
  return Math.max(0, met - 1) * weightKg * (Math.min(Math.max(minutes, 0), maxMinutes) / 60) * (sharePct / 100);
}

/** The same for a day's other activities together, each with its own MET. */
export function activityEnergy(activities: Activity[], weightKg: number, sharePct: number): number {
  return activities.reduce((sum, a) => sum + workoutEnergy(a.met, weightKg, a.minutes, sharePct, MAX_ACTIVITY_MINUTES), 0);
}

/** ISO weekday of a YYYY-MM-DD date: 1 = Monday … 7 = Sunday. */
export function isoWeekday(day: string): number {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

const WEEKDAYS: Record<'en' | 'nl', string[]> = { en: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'], nl: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'] };

function shiftSetup(s: Pick<TargetSettings, 'shiftDays' | 'shiftKcal'>): { days: number[]; extra: number; less: number } | null {
  const days = [...new Set((s.shiftDays ?? []).filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort();
  const extra = Math.round(Math.min(Math.max(s.shiftKcal ?? 0, 0), MAX_SHIFT_KCAL));
  if (!days.length || days.length === 7 || !extra) return null;
  return { days, extra, less: Math.round((extra * days.length) / (7 - days.length)) };
}

/**
 * Calorie shifting: the higher days get `shiftKcal` more and the other days share that out as less, so the week adds
 * up to the same (within a few kcal of rounding) and the pace doesn't change.
 */
export function dayShift(s: Pick<TargetSettings, 'shiftDays' | 'shiftKcal'>, weekday: number): number {
  const setup = shiftSetup(s);
  if (!setup) return 0;
  return setup.days.includes(weekday) ? setup.extra : -setup.less;
}

export interface MealShare {
  mealId: number;
  /** Share of the day's target in %. */
  pct: number;
}

export interface MealTarget {
  mealId: number;
  kcal: number;
  proteinG: number;
}

/**
 * The day's target split over the meals by your shares. Only meals that are there count, and their shares are scaled
 * to 100 %, so hiding a meal spreads its share over the others.
 */
export function mealTargets(t: Pick<Target, 'kcal' | 'proteinG'>, shares: MealShare[], mealIds: number[]): MealTarget[] {
  const used = shares.filter((x) => x.pct > 0 && mealIds.includes(x.mealId));
  const total = used.reduce((sum, x) => sum + x.pct, 0);
  if (!total) return [];
  return used.map((x) => ({ mealId: x.mealId, kcal: Math.round((t.kcal * x.pct) / total), proteinG: Math.round((t.proteinG * x.pct) / total) }));
}

export function proteinPerKg(s: Pick<TargetSettings, 'phase' | 'proteinGPerKg'>): number {
  return s.proteinGPerKg ?? (s.phase === 'cut' ? 2.0 : 1.8);
}

/**
 * The target for one day. `base` overrides the formula's maintenance (the adaptive estimate); `workout` makes it a
 * training day; `activities` add their energy without making it one.
 */
export function dailyTarget(
  body: Body,
  s: TargetSettings,
  opts: { base?: { kcal: number; source: 'formula' | 'adaptive' } | null; workout?: Workout | null; activities?: Activity[]; day?: string; carry?: Carry | null } = {},
): Target {
  const steps: Step[] = [];
  const kg = body.weightKg;
  const b = Math.round(bmr(body));
  steps.push({
    id: 'bmr',
    kcal: b,
    text: loc(
      `Resting energy (BMR, Mifflin-St Jeor) for a ${body.sex === 'male' ? 'man' : 'woman'} of ${n(kg, 1).en} kg, ${n(body.heightCm).en} cm and ${body.age} years: ${kcalText(b).en} kcal.`,
      `Ruststofwisseling (BMR, Mifflin-St Jeor) voor een ${body.sex === 'male' ? 'man' : 'vrouw'} van ${n(kg, 1).nl} kg, ${n(body.heightCm).nl} cm en ${body.age} jaar: ${kcalText(b).nl} kcal.`,
    ),
  });

  const formulaBase = Math.round(bmr(body) * s.neat);
  const useAdaptive = opts.base?.source === 'adaptive';
  const base = Math.round(opts.base?.kcal ?? formulaBase);
  steps.push({
    id: 'base',
    kcal: formulaBase,
    text: loc(
      `Times ${n(s.neat, 2).en} for your activity outside training: ${kcalText(formulaBase).en} kcal. Training is not in this number; it is added on training days.`,
      `Keer ${n(s.neat, 2).nl} voor je activiteit buiten training: ${kcalText(formulaBase).nl} kcal. Training zit hier niet in; die komt erbij op trainingsdagen.`,
    ),
  });
  if (useAdaptive) {
    steps.push({
      id: 'adaptive',
      kcal: base,
      text: loc(
        `From what you ate and how your weight moved, your maintenance without training is about ${kcalText(base).en} kcal. That replaces the estimate above.`,
        `Uit wat je at en hoe je gewicht veranderde, is je onderhoud zonder training ongeveer ${kcalText(base).nl} kcal. Dat vervangt de schatting hierboven.`,
      ),
    });
  }

  const rate = effectiveRate(s.phase, s.ratePctPerWeek);
  const adjust = Math.round(phaseAdjustment(s.phase, s.ratePctPerWeek, kg));
  const capped = s.phase !== 'maintain' && s.ratePctPerWeek > MAX_RATE[s.phase];
  steps.push({
    id: 'phase',
    kcal: adjust,
    text:
      s.phase === 'maintain'
        ? loc('You are maintaining, so nothing is added or taken off.', 'Je houdt je gewicht vast, dus er gaat niets af of bij.')
        : loc(
            `${s.phase === 'cut' ? 'Losing' : 'Gaining'} ${n(rate, 2).en} % of your weight a week (${n((rate / 100) * kg, 2).en} kg) is ${n(Math.abs(adjust)).en} kcal a day ${s.phase === 'cut' ? 'less' : 'more'} (1 kg ≈ 7700 kcal).${capped ? ` That is the maximum for a ${s.phase}.` : ''}`,
            `${s.phase === 'cut' ? 'Afvallen' : 'Aankomen'} met ${n(rate, 2).nl} % van je gewicht per week (${n((rate / 100) * kg, 2).nl} kg) is ${n(Math.abs(adjust)).nl} kcal per dag ${s.phase === 'cut' ? 'minder' : 'meer'} (1 kg ≈ 7700 kcal).${capped ? ` Dat is het maximum bij ${s.phase === 'cut' ? 'afvallen' : 'aankomen'}.` : ''}`,
          ),
  });

  // Your own target replaces maintenance plus the phase; higher days, making up for other days and training still apply.
  const own = s.kcalOverride ?? null;
  if (own !== null) {
    const worked = base + adjust;
    steps.push({
      id: 'own',
      kcal: own,
      text: loc(
        `Your own target: ${kcalText(own).en} kcal a day (worked out it would be ${kcalText(worked).en} kcal). Training days, higher days and making up for other days still apply.${own < b ? ` It is below your resting energy (${kcalText(b).en} kcal): your choice, but going that low for long isn't good for you or your training.` : ''}`,
        `Je eigen doel: ${kcalText(own).nl} kcal per dag (berekend zou het ${kcalText(worked).nl} kcal zijn). Trainingsdagen, hogere dagen en het verrekenen met andere dagen blijven gelden.${own < b ? ` Het ligt onder je ruststofwisseling (${kcalText(b).nl} kcal): jouw keuze, maar langere tijd zo laag is niet goed voor je of je training.` : ''}`,
      ),
    });
  }

  const setup = shiftSetup(s);
  const shift = setup && opts.day ? dayShift(s, isoWeekday(opts.day)) : 0;
  if (setup && shift !== 0) {
    const names = (lang: 'en' | 'nl') => setup.days.map((d) => WEEKDAYS[lang][d - 1]).join(', ');
    steps.push({
      id: 'shift',
      kcal: shift,
      text:
        shift > 0
          ? loc(
              `A higher day (${names('en')}): ${setup.extra} kcal more. The other days get ${setup.less} kcal less each, so your week adds up to the same.`,
              `Een hogere dag (${names('nl')}): ${setup.extra} kcal meer. De andere dagen krijgen elk ${setup.less} kcal minder, zodat je week hetzelfde uitkomt.`,
            )
          : loc(
              `Your higher days (${names('en')}) get ${setup.extra} kcal more; to keep the week the same, this day gets ${setup.less} kcal less.`,
              `Je hogere dagen (${names('nl')}) krijgen ${setup.extra} kcal meer; om de week gelijk te houden krijgt deze dag ${setup.less} kcal minder.`,
            ),
    });
  }

  // The floor is the resting energy minus what you allow below it. An own target below that is your choice, so then that
  // is the floor (higher days and making up for other days can't push below it either).
  const below = Math.min(Math.max(Math.round(s.maxBelowBmrKcal ?? DEFAULT_BELOW_BMR_KCAL), BELOW_BMR_RANGE.min), BELOW_BMR_RANGE.max);
  const bmrFloor = b - below;
  const floor = own !== null ? Math.min(bmrFloor, own) : bmrFloor;
  const pushFloor = () =>
    steps.push({
      id: 'floor',
      kcal: floor,
      text:
        floor !== bmrFloor
          ? loc(
              `That would be below your own target, so it stays at ${kcalText(floor).en} kcal.`,
              `Dat zou onder je eigen doel komen, dus het blijft op ${kcalText(floor).nl} kcal.`,
            )
          : below === 0
            ? loc(
                `That would be below your resting energy, so the target stays at ${kcalText(b).en} kcal. You can allow a target below it in your profile.`,
                `Dat zou onder je ruststofwisseling komen, dus het doel blijft op ${kcalText(b).nl} kcal. In je profiel kun je een doel daaronder toestaan.`,
              )
            : loc(
                `That would be more than ${kcalText(below).en} kcal below your resting energy (${kcalText(b).en} kcal), the most you allow, so the target stays at ${kcalText(floor).en} kcal.`,
                `Dat zou meer dan ${kcalText(below).nl} kcal onder je ruststofwisseling (${kcalText(b).nl} kcal) komen, het maximum dat je toestaat, dus het doel blijft op ${kcalText(floor).nl} kcal.`,
              ),
    });

  // The day's own target, held at the floor. Making up starts from there: it is the target the day would show.
  const wanted = (own ?? base + adjust) + shift;
  const ownRest = Math.max(floor, wanted);
  if (wanted < floor) pushFloor();

  const carry = opts.carry ?? null;
  const rest = Math.max(floor, ownRest + (carry?.perDay ?? 0));
  // What making up really moved: less than asked when the floor holds (part of) it back.
  const carryKcal = rest - ownRest;
  const floorHit = rest === floor && (wanted < floor || carryKcal !== (carry?.perDay ?? 0));
  if (carry && carry.perDay !== 0) {
    const over = carry.balance > 0;
    const amount = kcalText(Math.abs(carry.balance));
    const moved = kcalText(Math.abs(carry.perDay));
    const max = kcalText(carry.max);
    const held =
      carryKcal === carry.perDay
        ? loc('', '')
        : carryKcal === 0
          ? loc(' Your target is already at its floor, so nothing comes off.', ' Je doel zit al op de ondergrens, dus er gaat niets af.')
          : loc(` Your floor holds part of it back: ${kcalText(-carryKcal).en} kcal comes off.`, ` Je ondergrens houdt een deel tegen: er gaat ${kcalText(-carryKcal).nl} kcal af.`);
    if (carry.mode === 'day') {
      const cap = carry.capped
        ? loc(` At most ${max.en} kcal moves to the next day; the rest is let go.`, ` Er gaat hoogstens ${max.nl} kcal mee naar de volgende dag; de rest laten we gaan.`)
        : loc('', '');
      steps.push({
        id: 'carry',
        kcal: carryKcal,
        text: loc(
          `Next day: the day before you ate ${amount.en} kcal ${over ? 'more' : 'less'} than its target, so this day ${held.en ? 'would get' : 'gets'} ${moved.en} kcal ${over ? 'less' : 'more'}.${cap.en}${held.en}`,
          `Volgende dag: de dag ervoor at je ${amount.nl} kcal ${over ? 'meer' : 'minder'} dan je doel, dus deze dag ${held.nl ? 'zou' : 'krijgt'} ${moved.nl} kcal ${over ? 'minder' : 'meer'}${held.nl ? ' krijgen' : ''}.${cap.nl}${held.nl}`,
        ),
      });
    } else {
      const days = (lang: 'en' | 'nl') => (carry.daysLeft === 1 ? (lang === 'en' ? 'the last day' : 'de laatste dag') : lang === 'en' ? `the ${carry.daysLeft} days left` : `de ${carry.daysLeft} resterende dagen`);
      const cap = carry.capped
        ? loc(` That is the most a day moves (${max.en} kcal); the rest is let go.`, ` Meer dan ${max.nl} kcal per dag gaat het niet omhoog of omlaag; de rest laten we gaan.`)
        : loc('', '');
      steps.push({
        id: 'carry',
        kcal: carryKcal,
        text: loc(
          `Weekly average: this week you ate ${amount.en} kcal ${over ? 'more' : 'less'} than your targets so far. Spread over ${days('en')}, that is ${moved.en} kcal ${over ? 'less' : 'more'} a day.${cap.en}${held.en}`,
          `Weekgemiddelde: deze week at je tot nu toe ${amount.nl} kcal ${over ? 'meer' : 'minder'} dan je doelen. Verdeeld over ${days('nl')} is dat ${moved.nl} kcal per dag ${over ? 'minder' : 'meer'}.${cap.nl}${held.nl}`,
        ),
      });
    }
  }

  if (wanted >= floor && floorHit) pushFloor();

  const w = opts.workout ?? null;
  const workoutKcal = w ? Math.round(workoutEnergy(s.metStrength, kg, w.minutes, s.workoutEnergyShare)) : 0;
  if (w) {
    const minutes = Math.min(w.minutes, MAX_WORKOUT_MINUTES);
    const what =
      w.source === 'planned'
        ? loc(`your planned training of ${minutes} minutes`, `je geplande training van ${minutes} minuten`)
        : w.source === 'in_progress'
          ? loc(`the workout in progress (${minutes} minutes so far)`, `de training die loopt (tot nu toe ${minutes} minuten)`)
          : loc(`your workout of ${minutes} minutes`, `je training van ${minutes} minuten`);
    steps.push({
      id: 'workout',
      kcal: workoutKcal,
      text: loc(
        `Training day: ${what.en} at MET ${n(s.metStrength, 1).en} adds (${n(s.metStrength, 1).en} − 1) × ${n(kg, 1).en} kg × ${n(minutes / 60, 2).en} h${s.workoutEnergyShare !== 100 ? `, of which ${s.workoutEnergyShare} % counts,` : ''} = ${kcalText(workoutKcal).en} kcal.`,
        `Trainingsdag: ${what.nl} met MET ${n(s.metStrength, 1).nl} voegt (${n(s.metStrength, 1).nl} − 1) × ${n(kg, 1).nl} kg × ${n(minutes / 60, 2).nl} u toe${s.workoutEnergyShare !== 100 ? `, waarvan ${s.workoutEnergyShare} % meetelt,` : ''} = ${kcalText(workoutKcal).nl} kcal.`,
      ),
    });
  }

  let activityKcal = 0;
  for (const a of opts.activities ?? []) {
    const added = Math.round(activityEnergy([a], kg, s.workoutEnergyShare));
    activityKcal += added;
    const minutes = Math.min(a.minutes, MAX_ACTIVITY_MINUTES);
    steps.push({
      id: 'activity',
      kcal: added,
      text: loc(
        `${a.name} (Open Strength): ${minutes} minutes at MET ${n(a.met, 1).en} adds (${n(a.met, 1).en} − 1) × ${n(kg, 1).en} kg × ${n(minutes / 60, 2).en} h${s.workoutEnergyShare !== 100 ? `, of which ${s.workoutEnergyShare} % counts,` : ''} = ${kcalText(added).en} kcal.`,
        `${a.name} (Open Strength): ${minutes} minuten met MET ${n(a.met, 1).nl} voegt (${n(a.met, 1).nl} − 1) × ${n(kg, 1).nl} kg × ${n(minutes / 60, 2).nl} u toe${s.workoutEnergyShare !== 100 ? `, waarvan ${s.workoutEnergyShare} % meetelt,` : ''} = ${kcalText(added).nl} kcal.`,
      ),
    });
  }

  const moveKcal = workoutKcal + activityKcal;
  const macros = s.macroSplit ? splitMacros(rest + moveKcal, s.macroSplit, kg) : weightMacros(s, kg, rest, moveKcal);
  steps.push(...macros.steps);

  return {
    kcal: rest + moveKcal,
    proteinG: macros.proteinG,
    carbsG: macros.carbsG,
    fatG: macros.fatG,
    bmr: b,
    base,
    baseSource: useAdaptive ? 'adaptive' : 'formula',
    phaseAdjust: adjust,
    restKcal: rest,
    workoutKcal,
    activityKcal,
    burnKcal: base + moveKcal,
    isTrainingDay: Boolean(w),
    floorHit,
    carry,
    carryKcal,
    steps,
  };
}

type Macros = Pick<Target, 'proteinG' | 'carbsG' | 'fatG'> & { steps: Step[] };

/** Your own split: every macro its share of the whole day's energy, so it is the same on rest and training days. */
function splitMacros(kcal: number, split: MacroSplit, kg: number): Macros {
  const g = macroGrams(kcal, split);
  const total = kcalText(kcal);
  const perKg = n(g.protein / kg, 1);
  return {
    proteinG: g.protein,
    carbsG: g.carbs,
    fatG: g.fat,
    steps: [
      {
        id: 'protein',
        kcal: g.protein * 4,
        text: loc(
          `Protein: ${split.protein} % of ${total.en} kcal (your own split) = ${g.protein} g, ${perKg.en} g per kg.`,
          `Eiwit: ${split.protein} % van ${total.nl} kcal (je eigen verhouding) = ${g.protein} g, ${perKg.nl} g per kg.`,
        ),
      },
      { id: 'fat', kcal: g.fat * 9, text: loc(`Fat: ${split.fat} % = ${g.fat} g.`, `Vet: ${split.fat} % = ${g.fat} g.`) },
      { id: 'carbs', kcal: g.carbs * 4, text: loc(`Carbohydrates: ${split.carbs} % = ${g.carbs} g.`, `Koolhydraten: ${split.carbs} % = ${g.carbs} g.`) },
    ],
  };
}

/** Protein from the body weight, fat at least 25 %, carbs the rest, on the rest-day target; training energy goes on top. */
function weightMacros(s: TargetSettings, kg: number, rest: number, workoutKcal: number): Macros {
  const ppk = proteinPerKg(s);
  const proteinG = Math.round(ppk * kg);
  const fatRest = Math.round((FAT_MIN_SHARE * rest) / 9);
  const carbsRest = Math.max(0, Math.round((rest - proteinG * 4 - fatRest * 9) / 4));
  let carbsG = carbsRest;
  let fatG = fatRest;
  if (workoutKcal > 0) {
    if (s.carbCycling) carbsG += Math.round(workoutKcal / 4);
    else {
      fatG += Math.round((workoutKcal * FAT_MIN_SHARE) / 9);
      carbsG += Math.round((workoutKcal * (1 - FAT_MIN_SHARE)) / 4);
    }
  }
  const steps: Step[] = [];
  steps.push({
    id: 'protein',
    kcal: proteinG * 4,
    text: loc(
      `Protein: ${n(ppk, 1).en} g per kg${s.proteinGPerKg === null ? (s.phase === 'cut' ? ' (more on a cut, to keep muscle)' : '') : ' (your setting)'} = ${proteinG} g.`,
      `Eiwit: ${n(ppk, 1).nl} g per kg${s.proteinGPerKg === null ? (s.phase === 'cut' ? ' (meer bij afvallen, om spier te behouden)' : '') : ' (jouw instelling)'} = ${proteinG} g.`,
    ),
  });
  steps.push({
    id: 'fat',
    kcal: fatG * 9,
    text: loc(`Fat: at least 25 % of the energy = ${fatG} g.`, `Vet: minstens 25 % van de energie = ${fatG} g.`),
  });
  steps.push({
    id: 'carbs',
    kcal: carbsG * 4,
    text:
      workoutKcal > 0 && s.carbCycling
        ? loc(`Carbohydrates: the rest, plus the training energy = ${carbsG} g.`, `Koolhydraten: de rest, plus de trainingsenergie = ${carbsG} g.`)
        : loc(`Carbohydrates: the rest = ${carbsG} g.`, `Koolhydraten: de rest = ${carbsG} g.`),
  });
  return { proteinG, carbsG, fatG, steps };
}

// ---------- Adaptive TDEE ----------

export interface DayIntake {
  date: string;
  /** null: nothing logged. */
  kcal: number | null;
  /** Ticked as complete in the diary; only complete days count. */
  complete: boolean;
  /** Workout energy credited that day (0 on rest days). */
  workoutKcal: number;
  /** Energy of the other activities that day. */
  activityKcal?: number;
}

export interface WeighIn {
  date: string;
  kg: number;
}

export interface AdaptiveResult {
  status: 'ok' | 'not_enough';
  /** The maintenance (without training) to use: the formula until there is enough data. */
  base: number;
  formulaBase: number;
  /** From intake and weight change, before blending and clamping. */
  adaptiveBase: number | null;
  loggedDays: number;
  weighIns: number;
  spanDays: number;
  trendChangeKg: number | null;
  /** How much the adaptive estimate counts (0..1); grows with logged days. */
  weight: number;
  clamped: boolean;
  text: Localized;
}

export const ADAPTIVE_MIN = { spanDays: 14, loggedDays: 10, weighIns: 8 };

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/**
 * Trend weight: an exponentially weighted moving average that smooths out water and food in the gut. It moves by
 * day, not by weigh-in: after d days without weighing it moves 1 − (1 − α)^d of the way to the new weigh-in. Weighing
 * daily gives the usual α 0.1 per weigh-in; weighing weekly doesn't make the trend lag weeks behind, and after a
 * long gap the trend starts again close to the new weight. Weigh-ins must be sorted by date.
 */
export function ewma(weights: WeighIn[], alpha = EWMA_ALPHA): number[] {
  const out: number[] = [];
  weights.forEach((w, i) => {
    if (i === 0) return out.push(w.kg);
    const days = Math.max(1, daysBetween(weights[i - 1].date, w.date));
    const prev = out[i - 1];
    out.push(prev + (1 - (1 - alpha) ** days) * (w.kg - prev));
  });
  return out;
}

/**
 * Maintenance from your own data: average intake minus the energy in the change of your trend weight. Needs at
 * least 14 days, 10 complete logged days and 8 weigh-ins. Training energy credited on those days is taken off, so
 * the result is maintenance without training, like the formula. It is blended with the formula as data grows and
 * moves at most ±150 kcal a week from the previous week's value.
 *
 * `countActivities`: other activities (cycling) are added to the days they happen on, so their energy is taken off here
 * like training; otherwise it stays part of the maintenance. When that differs from the previous week, that week's value
 * is first made comparable, so the limit doesn't hold back what only moved from one place to the other.
 */
export function adaptiveTdee(input: { days: DayIntake[]; weights: WeighIn[]; formulaBase: number; previous: { base: number; weeksAgo: number; countActivities?: boolean } | null; countActivities?: boolean }): AdaptiveResult {
  const { days, formulaBase } = input;
  const weights = [...input.weights].sort((a, b) => a.date.localeCompare(b.date));
  const logged = days.filter((d) => d.kcal !== null && d.kcal > 0 && d.complete);
  // Calendar days covered by the weigh-ins (both ends included); the weight change is spread over the days in between.
  const elapsed = weights.length > 1 ? daysBetween(weights[0].date, weights[weights.length - 1].date) : 0;
  const spanDays = weights.length > 1 ? elapsed + 1 : 0;
  const base = { formulaBase, loggedDays: logged.length, weighIns: weights.length, spanDays };

  if (spanDays < ADAPTIVE_MIN.spanDays || logged.length < ADAPTIVE_MIN.loggedDays || weights.length < ADAPTIVE_MIN.weighIns) {
    return {
      ...base,
      status: 'not_enough',
      base: formulaBase,
      adaptiveBase: null,
      trendChangeKg: null,
      weight: 0,
      clamped: false,
      text: loc(
        `Your own maintenance is worked out once there are 14 days with at least 10 complete days logged and 8 weigh-ins (now ${logged.length} days and ${weights.length} weigh-ins over ${spanDays} days). Until then the formula is used.`,
        `Je eigen onderhoud wordt berekend zodra er 14 dagen zijn met minstens 10 complete gelogde dagen en 8 wegingen (nu ${logged.length} dagen en ${weights.length} wegingen over ${spanDays} dagen). Tot die tijd geldt de formule.`,
      ),
    };
  }

  const trend = ewma(weights);
  const change = trend[trend.length - 1] - trend[0];
  const avgIntake = logged.reduce((a, d) => a + d.kcal!, 0) / logged.length;
  const avgWorkout = logged.reduce((a, d) => a + d.workoutKcal, 0) / logged.length;
  const avgActivity = logged.reduce((a, d) => a + (d.activityKcal ?? 0), 0) / logged.length;
  const counted = input.countActivities ?? false;
  const adaptiveBase = avgIntake - (change * KCAL_PER_KG) / elapsed - avgWorkout - (counted ? avgActivity : 0);
  const weight = Math.min(1, logged.length / 28);
  let result = formulaBase + weight * (adaptiveBase - formulaBase);
  let clamped = false;
  if (input.previous) {
    const step = MAX_TDEE_STEP * Math.max(1, input.previous.weeksAgo);
    const moved = counted === (input.previous.countActivities ?? false) ? 0 : (counted ? -1 : 1) * weight * avgActivity;
    const lo = input.previous.base + moved - step;
    const hi = input.previous.base + moved + step;
    if (result < lo || result > hi) {
      result = Math.min(hi, Math.max(lo, result));
      clamped = true;
    }
  }
  const r = Math.round(result);
  return {
    ...base,
    status: 'ok',
    base: r,
    adaptiveBase: Math.round(adaptiveBase),
    trendChangeKg: Math.round(change * 100) / 100,
    weight,
    clamped,
    text: loc(
      `Over ${spanDays} days you ate on average ${kcalText(avgIntake).en} kcal and your trend weight changed ${change >= 0 ? '+' : '−'}${n(Math.abs(change), 2).en} kg. That points to ${kcalText(adaptiveBase).en} kcal maintenance without training; it counts for ${Math.round(weight * 100)} %, the formula for the rest${clamped ? ', and it moves at most 150 kcal a week' : ''}: ${kcalText(r).en} kcal.`,
      `Over ${spanDays} dagen at je gemiddeld ${kcalText(avgIntake).nl} kcal en veranderde je trendgewicht ${change >= 0 ? '+' : '−'}${n(Math.abs(change), 2).nl} kg. Dat wijst op ${kcalText(adaptiveBase).nl} kcal onderhoud zonder training; dat telt voor ${Math.round(weight * 100)} % mee, de formule voor de rest${clamped ? ', en het verschuift hooguit 150 kcal per week' : ''}: ${kcalText(r).nl} kcal.`,
    ),
  };
}

// ---------- Pace of a cut ----------

/** Whether strength holds up, from Open Strength: the last three weeks against the four before. */
export interface StrengthTrend {
  exercises: number;
  changePct: number | null;
  down: number;
  up: number;
}

/** From when strength counts as falling on a cut: this much on average, over enough exercises, most of them down. */
export const STRENGTH_LOSS = { exercises: 3, changePct: -3 };
/** The slowest pace the advice goes to; from there it suggests a break at maintenance. */
export const GENTLE_RATE = 0.25;
/** Less protein than this (g per kg) is worth fixing first. */
export const LOW_PROTEIN = 1.6;

export function strengthFalling(t: StrengthTrend | null): boolean {
  return !!t && t.changePct !== null && t.exercises >= STRENGTH_LOSS.exercises && t.changePct <= STRENGTH_LOSS.changePct && t.down > t.exercises / 2;
}

/**
 * Losing strength on a cut can mean losing muscle: suggest a calmer pace (0.25 % a week slower, or a break at
 * maintenance from the slowest one). Only a suggestion: nothing changes until you confirm it. With your own calorie
 * target the pace does nothing, so then there is only the advice.
 */
export function paceAdvice(
  s: Pick<TargetSettings, 'phase' | 'ratePctPerWeek' | 'kcalOverride'>,
  trend: StrengthTrend | null,
  proteinPerKg14d: number | null,
): { text: Localized; suggestion: { phase: Phase; ratePctPerWeek: number } | null } | null {
  if (s.phase !== 'cut' || !trend || !strengthFalling(trend)) return null;
  const rate = effectiveRate('cut', s.ratePctPerWeek);
  const loss = n(Math.abs(trend.changePct!), 1);
  const facts = loc(
    `Your strength is down ${loss.en} % on average over the last three weeks (${trend.down} of ${trend.exercises} exercises), while you are losing weight. That can mean you lose muscle too.`,
    `Je kracht is de laatste drie weken gemiddeld ${loss.nl} % gedaald (${trend.down} van ${trend.exercises} oefeningen), terwijl je afvalt. Dat kan betekenen dat je ook spiermassa verliest.`,
  );
  const protein =
    proteinPerKg14d !== null && proteinPerKg14d < LOW_PROTEIN
      ? loc(
          ` You also ate ${n(proteinPerKg14d, 1).en} g protein per kg; get that to at least ${n(LOW_PROTEIN, 1).en} first.`,
          ` Je at ook maar ${n(proteinPerKg14d, 1).nl} g eiwit per kg; breng dat eerst naar minstens ${n(LOW_PROTEIN, 1).nl}.`,
        )
      : loc('', '');
  const own = s.kcalOverride != null;
  const suggestion = own
    ? null
    : rate > GENTLE_RATE
      ? { phase: 'cut' as const, ratePctPerWeek: Math.max(GENTLE_RATE, Math.round((rate - 0.25) * 100) / 100) }
      : { phase: 'maintain' as const, ratePctPerWeek: 0 };
  const what = own
    ? loc(' You set your own calorie target; a somewhat higher one helps you keep muscle.', ' Je hebt een eigen caloriedoel; iets hoger helpt om spiermassa te behouden.')
    : suggestion!.phase === 'cut'
      ? loc(' A calmer pace helps you keep it.', ' Een rustiger tempo helpt om die te behouden.')
      : loc(' You already go slowly; a few weeks at maintenance helps you recover.', ' Je gaat al rustig; een paar weken op onderhoud helpt om te herstellen.');
  return { text: loc(facts.en + protein.en + what.en, facts.nl + protein.nl + what.nl), suggestion };
}

/** Everything eaten and burned over a list of complete days, and how often another 7700 kcal (≈ 1 kg) was reached. */
export interface BalanceSum {
  days: number;
  from: string;
  eatenKcal: number;
  burnedKcal: number;
  /** Eaten minus burned: below 0 is less eaten than burned. */
  balanceKcal: number;
  /** What the balance comes to in body weight (kg), at 7700 kcal per kg. */
  weightKg: number;
  /** Each full 7700 kcal in the direction the balance is now, with the day the total got there (and stayed). */
  steps: { kcal: number; date: string }[];
  /** kcal from here to the next full 7700. */
  toNextKcal: number;
}

/** Adds up the energy balance of complete days, oldest first. null without any. */
export function sumBalance(days: { date: string; eatenKcal: number; burnKcal: number }[]): BalanceSum | null {
  if (!days.length) return null;
  const eatenKcal = days.reduce((s, d) => s + d.eatenKcal, 0);
  const burnedKcal = days.reduce((s, d) => s + d.burnKcal, 0);
  const balanceKcal = eatenKcal - burnedKcal;
  const direction = balanceKcal > 0 ? 1 : -1;
  const reached: string[] = [];
  let running = 0;
  for (const d of days) {
    running += d.eatenKcal - d.burnKcal;
    const full = Math.max(0, Math.floor((direction * running) / KCAL_PER_KG));
    // Falling back below a step takes it away; getting there again counts from that day.
    if (reached.length > full) reached.length = full;
    while (reached.length < full) reached.push(d.date);
  }
  return {
    days: days.length,
    from: days[0].date,
    eatenKcal,
    burnedKcal,
    balanceKcal,
    weightKg: Math.round((balanceKcal / KCAL_PER_KG) * 10) / 10 + 0, // + 0: never −0
    steps: reached.map((date, i) => ({ kcal: direction * (i + 1) * KCAL_PER_KG, date })),
    toNextKcal: (reached.length + 1) * KCAL_PER_KG - Math.abs(balanceKcal),
  };
}

// ---------- Losing or gaining ----------

/** A smaller change of the trend weight over a period than this is noise (water, a meal): the weight is stable. */
const STABLE_KG = 0.3;
/** The same for the average calorie balance a day, used only without enough weigh-ins. */
const STABLE_KCAL = 100;
/** The least a period needs: a week between the first and last weigh-in, a week of complete days. */
const MIN_PERIOD_DAYS = 7;
/** A weigh-in this long before the period still says what you weighed when it started. */
const START_SLACK_DAYS = 14;

/**
 * Losing or gaining, over the last 4 weeks, 3 months and everything. The scale decides: it also sees the days that
 * weren't logged. The calories are an average per complete day, so gaps in the diary don't pull the comparison off. A
 * longer period that holds nothing more than the one before it is left out. Weigh-ins and days are oldest first.
 */
export function weightPeriods(now: string, weights: WeighIn[], days: { date: string; eatenKcal: number; burnKcal: number }[]): WeightPeriod[] {
  const trend = ewma(weights);
  const round = (x: number, f: number) => Math.round(x * f) / f + 0; // + 0: never −0
  const out: WeightPeriod[] = [];
  for (const [id, length] of [['4w', 28], ['3m', 91], ['all', null]] as const) {
    const from = length === null ? '' : addDays(now, -length);
    const earliest = length === null ? '' : addDays(from, -START_SLACK_DAYS);
    let first = weights.findIndex((w) => w.date > from);
    const last = weights.length - 1;
    let scale: WeightPeriod['scale'] = null;
    if (first >= 0) {
      if (first > 0 && weights[first - 1].date >= earliest) first--;
      const span = daysBetween(weights[first].date, weights[last].date);
      const change = trend[last] - trend[first];
      if (span >= MIN_PERIOD_DAYS) scale = { from: weights[first].date, to: weights[last].date, changeKg: round(change, 10), perWeekKg: round((change / span) * 7, 100) };
    }
    const counted = days.filter((d) => d.date > from);
    const perDay = counted.reduce((s, d) => s + d.eatenKcal - d.burnKcal, 0) / Math.max(1, counted.length);
    const calories = counted.length >= MIN_PERIOD_DAYS ? { days: counted.length, perDayKcal: round(perDay, 1), perWeekKg: round((perDay * 7) / KCAL_PER_KG, 100) } : null;
    const way = (x: number, stable: number) => (Math.abs(x) < stable ? ('stable' as const) : x < 0 ? ('down' as const) : ('up' as const));
    const direction = scale ? way(scale.changeKg, STABLE_KG) : calories ? way(calories.perDayKcal, STABLE_KCAL) : null;
    const prev = out.at(-1);
    if (prev && prev.scale?.from === scale?.from && prev.calories?.days === calories?.days) continue;
    out.push({ id, direction, source: scale ? 'scale' : calories ? 'calories' : null, scale, calories });
  }
  return out;
}
