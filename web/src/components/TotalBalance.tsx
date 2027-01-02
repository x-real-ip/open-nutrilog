import type { BalanceResponse } from '@shared/types.ts';
import { dateWithYear, kcal, kg, num, signed } from '../format.ts';
import { t } from '../i18n.ts';
import { LineChart } from './Charts.tsx';

const whole = (x: number) => num(x, 0);
/** How many reached steps of 7700 kcal are listed; the rest is folded away. */
const SHOWN = 3;

function Steps({ steps }: { steps: { kcal: number; date: string }[] }) {
  return (
    <div className="list">
      {steps.map((s) => (
        <div className="list-row" key={s.kcal}>
          <div className="grow">
            <div className="title">{dateWithYear(s.date)}</div>
          </div>
          <span className="num muted">{signed(s.kcal, kcal)}</span>
        </div>
      ))}
    </div>
  );
}

/** Eaten against burned over all days ticked as complete, and when each 7700 kcal (about 1 kg) was reached. */
export function TotalBalance({ data }: { data: BalanceResponse }) {
  const title = t('Total calorie balance', 'Totale caloriebalans');
  const { total, line, missing, trainingUnknown } = data;
  if (!total)
    return (
      <section className="section stack" aria-label={title}>
        <h2>{title}</h2>
        <p className="muted small" style={{ margin: 0 }}>
          {missing
            ? t('Fill in your sex, age, height and weight in your profile to see this.', 'Vul in je profiel je geslacht, leeftijd, lengte en gewicht in om dit te zien.')
            : t('No complete day yet. Tick a day as complete in the diary to count it.', 'Nog geen complete dag. Vink een dag in het dagboek af als compleet om hem mee te tellen.')}
        </p>
      </section>
    );

  const less = total.balanceKcal <= 0;
  const amount = kcal(Math.abs(total.balanceKcal));
  const weight = total.weightKg === 0 ? '' : t(`: about ${kg(Math.abs(total.weightKg))} kg`, `: ongeveer ${kg(Math.abs(total.weightKg))} kg`);
  const next = (total.steps.length + 1) * 7700;
  const newest = [...total.steps].reverse();
  return (
    <section className="section stack" aria-label={title}>
      <div className="spread">
        <h2>{title}</h2>
        <span className="faint small">
          {total.days === 1 ? t('1 complete day', '1 complete dag') : t(`${total.days} complete days`, `${total.days} complete dagen`)}
        </span>
      </div>
      <div className="stat-row">
        <div className="stat">
          <div className="value num">{whole(total.eatenKcal)}</div>
          <div className="label">{t('kcal eaten', 'kcal gegeten')}</div>
        </div>
        <div className="stat">
          <div className="value num">{whole(total.burnedKcal)}</div>
          <div className="label">{t('kcal burned', 'kcal verbruikt')}</div>
        </div>
        <div className="stat">
          <div className="value num">{signed(total.balanceKcal, whole)}</div>
          <div className="label">{t('kcal balance', 'kcal balans')}</div>
        </div>
      </div>
      <p style={{ margin: 0 }}>
        {less
          ? t(`You ate ${amount} less than you burned${weight}.`, `Je at ${amount} minder dan je verbruikte${weight}.`)
          : t(`You ate ${amount} more than you burned${weight}.`, `Je at ${amount} meer dan je verbruikte${weight}.`)}
      </p>
      {line.length > 1 && (
        <LineChart
          title={t('Balance day by day, added up', 'Balans van dag tot dag, opgeteld')}
          sub={t('In kg, at 7700 kcal per kg. Going down: you eat less than you burn.', 'In kg, met 7700 kcal per kg. Omlaag: je eet minder dan je verbruikt.')}
          unit=" kg"
          data={line.map((d) => ({
            label: dateWithYear(d.date),
            value: d.totalKcal / 7700,
            detail: t(`${signed(d.balanceKcal, kcal)} that day, ${signed(d.totalKcal, kcal)} in total`, `${signed(d.balanceKcal, kcal)} die dag, ${signed(d.totalKcal, kcal)} in totaal`),
          }))}
          xs={line.map((d) => Date.parse(`${d.date}T00:00:00Z`))}
        />
      )}
      <div className="stack" style={{ gap: 6 }}>
        <div className="meter" role="meter" aria-valuenow={7700 - total.toNextKcal} aria-valuemin={0} aria-valuemax={7700} aria-label={t('Towards the next 7700 kcal', 'Op weg naar de volgende 7700 kcal')}>
          <span style={{ width: `${((7700 - total.toNextKcal) / 7700) * 100}%` }} />
        </div>
        <p className="muted small" style={{ margin: 0 }}>
          {less
            ? t(`${kcal(total.toNextKcal)} to go to ${next} kcal less.`, `Nog ${kcal(total.toNextKcal)} tot ${next} kcal minder.`)
            : t(`${kcal(total.toNextKcal)} to go to ${next} kcal more.`, `Nog ${kcal(total.toNextKcal)} tot ${next} kcal meer.`)}
        </p>
      </div>
      {newest.length > 0 && (
        <>
          <h3 style={{ margin: 0 }}>{t('Reached on', 'Bereikt op')}</h3>
          <Steps steps={newest.slice(0, SHOWN)} />
          {newest.length > SHOWN && (
            <details className="why small">
              <summary>{t(`${newest.length - SHOWN} earlier`, `${newest.length - SHOWN} eerdere`)}</summary>
              <Steps steps={newest.slice(SHOWN)} />
            </details>
          )}
        </>
      )}
      {trainingUnknown && (
        <p className="muted small" style={{ margin: 0 }}>
          {t('Open Strength is not reachable, so your training there is missing from this.', 'Open Strength is niet bereikbaar, dus je training daar ontbreekt hierin.')}
        </p>
      )}
      <p className="faint small" style={{ margin: 0 }}>
        {t(
          `Only days you ticked as complete, since ${dateWithYear(total.from)}. Burned is an estimate; 1 kg is about 7700 kcal.`,
          `Alleen dagen die je als compleet hebt afgevinkt, sinds ${dateWithYear(total.from)}. Het verbruik is een schatting; 1 kg is ongeveer 7700 kcal.`,
        )}
      </p>
    </section>
  );
}
