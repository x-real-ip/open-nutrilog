import type { WeightPeriod } from '@shared/types.ts';
import { dateWithYear, kcal, kg, num, signed } from '../format.ts';
import { t } from '../i18n.ts';

/** The scale and the calories this far apart (kg a week) don't tell the same story. */
const APART_KG = 0.25;

const twoDecimals = (x: number) => num(x, 2);

function periodName(id: WeightPeriod['id']): string {
  if (id === '4w') return t('Last 4 weeks', 'Laatste 4 weken');
  if (id === '3m') return t('Last 3 months', 'Laatste 3 maanden');
  return t('All days', 'Alle dagen');
}

function word(d: WeightPeriod['direction']): string {
  if (d === 'down') return t('Losing', 'Je valt af');
  if (d === 'up') return t('Gaining', 'Je komt aan');
  if (d === 'stable') return t('Stable', 'Gelijk');
  return t('Not enough data', 'Te weinig gegevens');
}

function headline(p: WeightPeriod): string {
  if (p.direction === 'down') return t('You are losing weight', 'Je valt af');
  if (p.direction === 'up') return t('You are gaining weight', 'Je komt aan');
  return t('Your weight is stable', 'Je gewicht blijft gelijk');
}

/** Losing or gaining at a glance: the answer first, then per period what the scale and the calories say. */
export function WeightDirection({ periods }: { periods: WeightPeriod[] }) {
  const title = t('Losing or gaining?', 'Val je af of kom je aan?');
  // The shortest period that can tell: that is how it goes now.
  const now = periods.find((p) => p.direction !== null);
  if (!now)
    return (
      <section className="section stack" aria-label={title}>
        <h2>{title}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {t(
            'Not enough data yet. It takes two weigh-ins at least a week apart, or 7 days ticked as complete.',
            'Nog te weinig gegevens. Er zijn twee wegingen nodig met minstens een week ertussen, of 7 dagen die je als compleet hebt aangevinkt.',
          )}
        </p>
      </section>
    );
  const apart = now.scale && now.calories && Math.abs(now.scale.perWeekKg - now.calories.perWeekKg) > APART_KG;
  return (
    <section className="section panel stack" aria-label={title}>
      <div>
        <div className="muted small">{title}</div>
        <div className="big-num">{headline(now)}</div>
        <div className="small">
          {now.scale
            ? t(
                `${signed(now.scale.changeKg, kg)} kg since ${dateWithYear(now.scale.from)}, ${signed(now.scale.perWeekKg, twoDecimals)} kg a week.`,
                `${signed(now.scale.changeKg, kg)} kg sinds ${dateWithYear(now.scale.from)}, ${signed(now.scale.perWeekKg, twoDecimals)} kg per week.`,
              )
            : t('Going by your calories only; weigh yourself weekly to be sure.', 'Alleen op basis van je calorieën; weeg je wekelijks om het zeker te weten.')}
        </div>
      </div>
      <div className="list">
        {periods.map((p) => (
          <div className="list-row" key={p.id}>
            <div className="grow">
              <div className="title">{periodName(p.id)}</div>
              <div className="sub">
                {p.scale
                  ? t(`Scale: ${signed(p.scale.changeKg, kg)} kg (${signed(p.scale.perWeekKg, twoDecimals)} a week)`, `Weegschaal: ${signed(p.scale.changeKg, kg)} kg (${signed(p.scale.perWeekKg, twoDecimals)} per week)`)
                  : t('Scale: too few weigh-ins', 'Weegschaal: te weinig wegingen')}
              </div>
              <div className="sub">
                {p.calories
                  ? t(
                      `Calories: ${signed(p.calories.perDayKcal, kcal)} a day over ${p.calories.days} complete days (${signed(p.calories.perWeekKg, twoDecimals)} kg a week)`,
                      `Calorieën: ${signed(p.calories.perDayKcal, kcal)} per dag over ${p.calories.days} complete dagen (${signed(p.calories.perWeekKg, twoDecimals)} kg per week)`,
                    )
                  : t('Calories: fewer than 7 complete days', 'Calorieën: minder dan 7 complete dagen')}
              </div>
            </div>
            <span className="muted">{word(p.direction)}</span>
          </div>
        ))}
      </div>
      {apart && (
        <p className="notice small" style={{ margin: 0 }}>
          {t(
            'The scale and your calories don’t agree. Go by the scale: usually not everything was logged, you burn more or less than estimated, or it is water.',
            'De weegschaal en je calorieën spreken elkaar tegen. Ga uit van de weegschaal: meestal is niet alles gelogd, verbruik je meer of minder dan geschat, of is het vocht.',
          )}
        </p>
      )}
      <p className="faint small" style={{ margin: 0 }}>
        {t(
          'The scale decides, by its trend: it also counts days you didn’t log. Less than 0.3 kg over a period is stable.',
          'De weegschaal beslist, op basis van de trend: die telt ook dagen mee die je niet hebt gelogd. Minder dan 0,3 kg over een periode is gelijk.',
        )}
      </p>
    </section>
  );
}
