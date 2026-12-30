import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { DayTarget, TargetResponse } from '@shared/types.ts';
import { sumNutrients } from '@shared/nutrition.ts';
import { useInfo } from '../App.tsx';
import { api, onQueueChange, withPending } from '../api.ts';
import { FastingCard } from '../components/FastingCard.tsx';
import { SuggestionCard } from '../components/SuggestionCard.tsx';
import { ErrorState, Loading, toast, useLoad } from '../components/ui.tsx';
import { IconChevron } from '../components/Icons.tsx';
import { addDaysTo, grams, kcal, kg, longDate, num, signed, versionLabel } from '../format.ts';
import { t } from '../i18n.ts';

/** A ring that fills as the day's target is eaten; red when over. */
function BudgetRing({ eaten, target }: { eaten: number; target: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const f = target > 0 ? Math.min(1, eaten / target) : 0;
  const over = eaten > target;
  return (
    <svg className="ring" viewBox="0 0 120 120" aria-hidden="true">
      <circle cx="60" cy="60" r={r} className="ring-track" />
      <circle cx="60" cy="60" r={r} className={`ring-fill${over ? ' over' : ''}`} strokeDasharray={`${f * c} ${c}`} transform="rotate(-90 60 60)" />
    </svg>
  );
}

function MacroBar({ label, eaten, target, color }: { label: string; eaten: number; target: number; color: string }) {
  const f = target > 0 ? Math.min(1, eaten / target) : 0;
  return (
    <div className="macro">
      <div className="spread small">
        <span>{label}</span>
        <span className="num muted">
          {grams(eaten)} / {grams(target)}
        </span>
      </div>
      <div className="track" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.round(eaten)}>
        <div className="bar" style={{ width: `${f * 100}%`, background: color }} />
      </div>
    </div>
  );
}

function TrainingLine({ target, day, onChange }: { target: TargetResponse; day: string; onChange: (r: TargetResponse) => void }) {
  const marked = target.mark.training === true;
  const ignored = target.mark.training === false;
  const w: DayTarget['workout'] = target.target?.workout ?? null;
  const linked = w && w.source !== 'planned';
  const setTraining = async (training: boolean | null) => {
    try {
      onChange(await api.setMark(day, { training }));
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const toggle = () => setTraining(marked ? null : true);
  // A workout from Open Strength counts by itself; "doesn't count" is for the odd day it shouldn't.
  if (linked || ignored) {
    return (
      <div className="spread training-line">
        <span className={`tag ${linked ? 'training' : ''}`}>
          {linked
            ? w!.source === 'in_progress'
              ? t(`Training now (Open Strength, ${w!.minutes} min so far)`, `Nu aan het trainen (Open Strength, tot nu toe ${w!.minutes} min)`)
              : t(`Trained today: ${w!.minutes} min in Open Strength`, `Vandaag getraind: ${w!.minutes} min in Open Strength`)
            : t('Not counted as a training day', 'Telt niet als trainingsdag')}
        </span>
        <button className="btn small-btn" onClick={() => void setTraining(ignored ? null : false)}>
          {ignored ? t('Count it again', 'Toch meetellen') : t('Don’t count it', 'Niet meetellen')}
        </button>
      </div>
    );
  }
  return (
    <div className="spread training-line">
      <span>
        {target.target?.isTrainingDay ? <span className="tag training">{t('Training day', 'Trainingsdag')}</span> : <span className="tag">{t('Rest day', 'Rustdag')}</span>}
      </span>
      <button className="btn small-btn" aria-pressed={marked} onClick={() => void toggle()}>
        {marked ? t('Not training today', 'Vandaag geen training') : t('Training today', 'Vandaag training')}
      </button>
    </div>
  );
}

export default function TodayPage() {
  const info = useInfo();
  // Follows the day: an installed app can stay open past midnight.
  const { data, error, loading, reload, setData } = useLoad(() => Promise.all([api.profile(), api.day(info.today), api.target(info.today)]), [info.today]);
  const [, setTick] = useState(0);
  // Queued entries show right away; once sent, reload so they come from the server.
  useEffect(
    () =>
      onQueueChange(() => {
        setTick((n) => n + 1);
        void reload();
      }),
    [info.today],
  );
  // Last week at a glance; loaded separately, so the page never waits for it.
  const week = useLoad(() => api.weekReport(), [info.today]);
  // Only days ticked as complete count, so Today asks about yesterday; loaded separately, so the page never waits for it.
  const yesterday = addDaysTo(info.today, -1);
  const prev = useLoad(() => Promise.all([api.day(yesterday), api.target(yesterday)]), [yesterday]);
  // The advice to slow down when strength drops, from Open Strength; loaded separately too.
  const strength = useLoad(() => api.linkedStrength().catch(() => null), [info.today]);
  const answerAdvice = async (applied: boolean) => {
    try {
      await api.answerPaceAdvice();
      if (applied) void reload();
      else void strength.reload();
    } catch (err) {
      toast((err as Error).message);
    }
  };
  const advice = strength.data?.paceAdvice ?? null;
  const markYesterday = async () => {
    try {
      const mark = await api.setMark(yesterday, { complete: true });
      if (prev.data) prev.setData([prev.data[0], mark]);
      // Making up for other days and the weekly report follow it.
      void reload();
      void week.reload();
    } catch (err) {
      toast((err as Error).message);
    }
  };

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;

  const [{ profile }, day, target] = data;
  const view = withPending(day);
  const eaten = view.totals;
  const goal = target.target;

  return (
    <main className="page">
      <div className="brand">
        OPEN NUTRILOG <span className="version">{versionLabel(info.version)}</span>
      </div>
      <div className="page-head">
        <h1>{t('Today', 'Vandaag')}</h1>
      </div>
      <p className="muted" style={{ marginTop: -8 }}>
        {longDate(info.today)}
      </p>

      {(!profile || target.missing.length > 0) && (
        <section className="section panel stack">
          <p style={{ margin: 0 }}>
            {profile
              ? t('Add your sex, age, height and weight to get a daily target.', 'Vul je geslacht, leeftijd, lengte en gewicht in voor een dagdoel.')
              : t('Welcome! Set up your profile to get started.', 'Welkom! Stel je profiel in om te beginnen.')}
          </p>
          <Link className="btn primary block" to="/profile">
            {t('Set up your profile', 'Profiel instellen')}
          </Link>
        </section>
      )}

      {goal ? (
        <section className="section panel budget" aria-label={t('Today’s budget', 'Budget van vandaag')}>
          <div className="budget-top">
            <div className="ring-wrap">
              <BudgetRing eaten={eaten.kcal} target={goal.kcal} />
              <div className="ring-center">
                <div className="value num">{Math.abs(Math.round(goal.kcal - eaten.kcal))}</div>
                <div className="small muted">{eaten.kcal > goal.kcal ? t('kcal over', 'kcal te veel') : t('kcal left', 'kcal over')}</div>
              </div>
            </div>
            <div className="stack" style={{ gap: 6 }}>
              <div>
                <div className="small muted">{t('Target', 'Doel')}</div>
                <div className="num big-num">{kcal(goal.kcal)}</div>
              </div>
              <div>
                <div className="small muted">{t('Eaten', 'Gegeten')}</div>
                <div className="num big-num">{kcal(eaten.kcal)}</div>
              </div>
              {goal.workoutKcal > 0 && <div className="small muted">{t(`incl. ${goal.workoutKcal} kcal training`, `incl. ${goal.workoutKcal} kcal training`)}</div>}
              {goal.activityKcal > 0 && (
                <div className="small muted">
                  {t(`incl. ${goal.activityKcal} kcal activities`, `incl. ${goal.activityKcal} kcal activiteiten`)}
                </div>
              )}
            </div>
          </div>
          {profile && profile.carryMode !== 'off' && <CarryNotice carry={goal.carry} mode={profile.carryMode} applied={goal.carryKcal} />}
          <div className="macros">
            <MacroBar label={t('Protein', 'Eiwit')} eaten={eaten.protein} target={goal.proteinG} color="var(--macro-protein)" />
            <MacroBar label={t('Carbohydrates', 'Koolhydraten')} eaten={eaten.carbs} target={goal.carbsG} color="var(--macro-carbs)" />
            <MacroBar label={t('Fat', 'Vet')} eaten={eaten.fat} target={goal.fatG} color="var(--macro-fat)" />
          </div>
          {goal.activities.length > 0 && (
            <div className="small muted">
              {t('Counted from Open Strength', 'Meegeteld uit Open Strength')}: {goal.activities.map((a) => `${a.name} ${a.minutes} min`).join(', ')}
            </div>
          )}
          <TrainingLine target={target} day={info.today} onChange={(r) => setData([data[0], data[1], r])} />
          {profile?.kcalOverride != null && profile.kcalOverride < goal.bmr ? (
            <p className="notice small" style={{ margin: 0 }}>
              {t(
                `Your own target is below your resting energy (${goal.bmr} kcal). That is your choice; going that low for long isn’t good for you or your training.`,
                `Je eigen doel ligt onder je ruststofwisseling (${goal.bmr} kcal). Dat is jouw keuze; langere tijd zo laag is niet goed voor je of je training.`,
              )}
            </p>
          ) : goal.floorHit ? (
            <p className="notice small" style={{ margin: 0 }}>
              {goal.restKcal >= goal.bmr
                ? t(
                    'Your target is kept at your resting energy. You can allow a target below it in your profile.',
                    'Je doel blijft op je ruststofwisseling. In je profiel kun je een doel daaronder toestaan.',
                  )
                : t(
                    `Your target is kept at ${goal.restKcal} kcal: ${goal.bmr - goal.restKcal} kcal below your resting energy, the most you allow.`,
                    `Je doel blijft op ${goal.restKcal} kcal: ${goal.bmr - goal.restKcal} kcal onder je ruststofwisseling, het maximum dat je toestaat.`,
                  )}
            </p>
          ) : (
            goal.restKcal < goal.bmr && (
              <p className="notice small" style={{ margin: 0 }}>
                {t(
                  `Your target is ${goal.bmr - goal.restKcal} kcal below your resting energy (${goal.bmr} kcal).`,
                  `Je doel ligt ${goal.bmr - goal.restKcal} kcal onder je ruststofwisseling (${goal.bmr} kcal).`,
                )}
              </p>
            )
          )}
          <Link className="link-btn small" to="/targets">
            {t('How your target is built', 'Hoe je doel is opgebouwd')}
          </Link>
        </section>
      ) : (
        <section className="section panel day-total" aria-label={t('Eaten today', 'Vandaag gegeten')}>
          <div className="muted small">{t('Eaten today', 'Vandaag gegeten')}</div>
          <div className="value num">{kcal(eaten.kcal)}</div>
        </section>
      )}

      {advice && (
        <section className="section panel stack" aria-label={t('Your strength', 'Je kracht')}>
          <p style={{ margin: 0 }}>{advice.text}</p>
          {advice.suggestion && <SuggestionCard suggestion={advice.suggestion} title={t('Suggestion', 'Voorstel')} onApplied={() => void answerAdvice(true)} />}
          <button className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => void answerAdvice(false)}>
            {t('Hide for three weeks', 'Drie weken verbergen')}
          </button>
        </section>
      )}

      {prev.data && prev.data[0].entries.length > 0 && !prev.data[1].mark.complete && (
        <section className="section panel stack" aria-label={t('Yesterday', 'Gisteren')}>
          <p style={{ margin: 0 }}>
            {t(
              'Did you log everything yesterday? Only days you tick as complete count for your own maintenance, making up for other days and the weekly report.',
              'Heb je gisteren alles gelogd? Alleen dagen die je als compleet aanvinkt, tellen mee voor je eigen onderhoud, het verrekenen van andere dagen en het weekoverzicht.',
            )}
          </p>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" onClick={() => void markYesterday()}>
              {t('Yes, all logged', 'Ja, alles gelogd')}
            </button>
            <Link className="btn" to={`/diary/${yesterday}`}>
              {t('Open the diary', 'Dagboek openen')}
            </Link>
          </div>
        </section>
      )}

      {goal && <EnergyBalance goal={goal} eaten={eaten.kcal} />}

      <section className="section">
        <div className="list">
          {view.meals
            .filter((m) => !m.hidden || view.entries.some((e) => e.mealId === m.id))
            .map((m) => {
              const entries = view.entries.filter((e) => e.mealId === m.id);
              const eatenKcal = sumNutrients(entries.map((e) => e.nutrients)).kcal;
              const goal = target.meals.find((g) => g.mealId === m.id);
              return (
                <Link key={m.id} className="list-row" to="/diary">
                  <div className="grow">
                    <div className="title">{m.name}</div>
                    <div className="sub">
                      {entries.length
                        ? t(`${entries.length} item${entries.length === 1 ? '' : 's'}`, `${entries.length} ${entries.length === 1 ? 'item' : 'items'}`)
                        : t('Nothing yet', 'Nog niets')}
                    </div>
                  </div>
                  <span className="num muted">{goal ? `${Math.round(eatenKcal)} / ${kcal(goal.kcal)}` : entries.length ? kcal(eatenKcal) : ''}</span>
                </Link>
              );
            })}
        </div>
      </section>

      {profile?.fasting && <FastingCard defaultGoal={profile.fastingGoalHours} />}
      {week.data && week.data.completeDays > 0 && (
        <section className="section list">
          <Link className="list-row" to="/week" aria-label={t('Last week: weekly report', 'Vorige week: weekoverzicht')}>
            <div className="grow">
              <div className="title">{t('Last week', 'Vorige week')}</div>
              <div className="sub">
                {[
                  week.data.avgKcal !== null ? t(`${kcal(week.data.avgKcal)} a day`, `${kcal(week.data.avgKcal)} per dag`) : null,
                  week.data.proteinTargetDays ? t(`protein ${week.data.proteinHitDays}/${week.data.proteinTargetDays} days`, `eiwit ${week.data.proteinHitDays}/${week.data.proteinTargetDays} dagen`) : null,
                  week.data.trendChangeKg !== null ? `${signed(week.data.trendChangeKg, kg)} kg` : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            </div>
            <IconChevron />
          </Link>
        </section>
      )}
    </main>
  );
}

/**
 * What today eats so far against what the whole day is expected to burn: resting energy, daily activity and training.
 * The burn is for the whole day, so the balance starts low in the morning and fills up as you eat.
 */
function EnergyBalance({ goal, eaten }: { goal: DayTarget; eaten: number }) {
  const balance = Math.round(eaten - goal.burnKcal);
  const activity = goal.base - goal.bmr;
  const n = (x: number) => num(x, 0);
  const training = goal.workoutKcal > 0;
  const moved = goal.activityKcal > 0 ? t(` + other activities ${n(goal.activityKcal)}`, ` + andere activiteiten ${n(goal.activityKcal)}`) : '';
  // The adaptive estimate can fall below the resting energy (usually when not everything is logged): then there is no
  // daily activity to show, only the estimate itself.
  const breakdown =
    activity < 0
      ? t(
          `Burned: estimated maintenance ${n(goal.base)}${training ? ` + training ${n(goal.workoutKcal)}` : ''}${moved} kcal. That is below your resting energy (${n(goal.bmr)} kcal), which usually means not everything was logged.`,
          `Verbruik: geschat onderhoud ${n(goal.base)}${training ? ` + training ${n(goal.workoutKcal)}` : ''}${moved} kcal. Dat is lager dan je ruststofwisseling (${n(goal.bmr)} kcal); meestal is dan niet alles gelogd.`,
        )
      : training
        ? t(
            `Burned: resting energy ${n(goal.bmr)} + daily activity ${n(activity)} + training ${n(goal.workoutKcal)}${moved} kcal.`,
            `Verbruik: ruststofwisseling ${n(goal.bmr)} + dagelijkse activiteit ${n(activity)} + training ${n(goal.workoutKcal)}${moved} kcal.`,
          )
        : t(`Burned: resting energy ${n(goal.bmr)} + daily activity ${n(activity)}${moved} kcal.`, `Verbruik: ruststofwisseling ${n(goal.bmr)} + dagelijkse activiteit ${n(activity)}${moved} kcal.`);
  const source =
    goal.baseSource === 'adaptive'
      ? t('Daily activity comes from what you ate and how your weight moved.', 'De dagelijkse activiteit volgt uit wat je at en hoe je gewicht veranderde.')
      : t('Daily activity comes from the activity level in your profile.', 'De dagelijkse activiteit komt uit het activiteitsniveau in je profiel.');
  return (
    <section className="section panel stack" aria-label={t('Energy balance', 'Energiebalans')}>
      <div className="stat-row">
        <div className="stat">
          <div className="value num">{n(eaten)}</div>
          <div className="label">{t('kcal eaten so far', 'kcal gegeten tot nu toe')}</div>
        </div>
        <div className="stat">
          <div className="value num">{n(goal.burnKcal)}</div>
          <div className="label">{t('kcal expected burn today', 'kcal verwacht verbruik vandaag')}</div>
        </div>
        <div className="stat">
          <div className="value num">{signed(balance, n)}</div>
          <div className="label">{t('kcal balance so far', 'kcal balans tot nu toe')}</div>
        </div>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {breakdown} {activity < 0 ? '' : source}
      </p>
    </section>
  );
}

/**
 * What came along from earlier days, whenever making up is on: yesterday (next day) or this week so far (weekly
 * average), also when nothing moved and why.
 */
function CarryNotice({ carry, mode, applied }: { carry: DayTarget['carry']; mode: 'day' | 'week'; applied: number }) {
  const label = mode === 'day' ? t('Next day', 'Volgende dag') : t('Weekly average', 'Weekgemiddelde');
  const text = () => {
    if (!carry)
      return t(
        'Nothing carried over from yesterday: it isn’t logged, or not ticked as complete.',
        'Niets meegenomen van gisteren: die dag is niet gelogd of niet als compleet aangevinkt.',
      );
    const over = carry.balance > 0;
    // What really moved: the floor (resting energy minus what you allow below it) can hold part or all of it back.
    const moved = Math.abs(applied);
    const isHeld = applied !== carry.perDay;
    const amount = Math.abs(carry.balance);
    const cap = carry.capped
      ? carry.mode === 'day'
        ? t(` At most ${carry.max} kcal moves to the next day; the rest is let go.`, ` Er gaat hoogstens ${carry.max} kcal mee naar de volgende dag; de rest laten we gaan.`)
        : t(` At most ${carry.max} kcal a day; the rest is let go.`, ` Maximaal ${carry.max} kcal per dag; de rest laten we gaan.`)
      : '';
    if (isHeld && applied === 0) {
      const eaten =
        carry.mode === 'day'
          ? t(`Yesterday you ate ${amount} kcal more than your target.`, `Gisteren at je ${amount} kcal meer dan je doel.`)
          : t(`Weekly average: this week you ate ${amount} kcal more than your targets so far.`, `Weekgemiddelde: deze week at je tot nu toe ${amount} kcal meer dan je doelen.`);
      return eaten + t(' Your target is already at its floor, so nothing comes off today.', ' Je doel zit al op de ondergrens, dus er gaat vandaag niets af.');
    }
    const held = isHeld ? t(' Your target doesn’t go below its floor, so the rest doesn’t come off.', ' Je doel gaat niet onder de ondergrens, dus de rest gaat er niet af.') : '';
    if (carry.mode === 'day') {
      if (carry.balance === 0) return t('Yesterday you ate exactly your target, so nothing is carried over.', 'Gisteren at je precies je doel, dus er wordt niets meegenomen.');
      return (
        (over
          ? t(`Yesterday you ate ${amount} kcal more than your target, so today gets ${moved} kcal less.`, `Gisteren at je ${amount} kcal meer dan je doel, dus vandaag krijg je ${moved} kcal minder.`)
          : t(`Yesterday you ate ${amount} kcal less than your target, so today gets ${moved} kcal more.`, `Gisteren at je ${amount} kcal minder dan je doel, dus vandaag krijg je ${moved} kcal meer.`)) + cap + held
      );
    }
    if (carry.balance === 0)
      return t(
        'Weekly average: nothing to make up for yet this week (only complete days before today count).',
        'Weekgemiddelde: deze week nog niets te verrekenen (alleen volledige dagen vóór vandaag tellen).',
      );
    return (
      (over
        ? t(
            `Weekly average: ${moved} kcal less today. This week you ate ${amount} kcal more than your targets so far; that is spread over the ${carry.daysLeft} days left.`,
            `Weekgemiddelde: vandaag ${moved} kcal minder. Deze week at je tot nu toe ${amount} kcal meer dan je doelen; dat wordt verdeeld over de ${carry.daysLeft} resterende dagen.`,
          )
        : t(
            `Weekly average: ${moved} kcal more today. This week you ate ${amount} kcal less than your targets so far; that is spread over the ${carry.daysLeft} days left.`,
            `Weekgemiddelde: vandaag ${moved} kcal meer. Deze week at je tot nu toe ${amount} kcal minder dan je doelen; dat wordt verdeeld over de ${carry.daysLeft} resterende dagen.`,
          )) + cap + held
    );
  };
  return (
    <p className="notice small carry" style={{ margin: 0 }} aria-label={label}>
      {text()}
    </p>
  );
}
