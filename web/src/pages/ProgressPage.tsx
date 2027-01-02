import { useState, type FormEvent } from 'react';
import type { ProgressResponse } from '@shared/types.ts';
import { Link } from 'react-router-dom';
import { useInfo } from '../App.tsx';
import { api } from '../api.ts';
import { BarChart, LineChart } from '../components/Charts.tsx';
import { TotalBalance } from '../components/TotalBalance.tsx';
import { WeightDirection } from '../components/WeightDirection.tsx';
import { ErrorState, Loading, toast, useLoad } from '../components/ui.tsx';
import { parseNumber } from '../food.ts';
import { addDaysTo, dateWithYear, grams, kcal, kg, num, shortDate, signed } from '../format.ts';
import { t } from '../i18n.ts';

const RANGES = [28, 56, 91];

/** Periods for the weight chart: weight moves slowly, so these reach further back than the intake's. */
const WEIGHT_RANGES = [
  { id: '3m', days: 91, label: () => t('3 months', '3 maanden') },
  { id: '6m', days: 182, label: () => t('6 months', '6 maanden') },
  { id: '1y', days: 365, label: () => t('1 year', '1 jaar') },
  { id: 'all', days: null, label: () => t('All', 'Alles') },
] as const;
type WeightRange = (typeof WEIGHT_RANGES)[number]['id'];

type WeightPoint = ProgressResponse['weights'][number];

/**
 * Your weight over time: the trend line with each weigh-in as a dot, on a real time axis (a gap without weigh-ins
 * stays a gap), with its own period. It opens on the shortest period that has at least two weigh-ins.
 */
function WeightChart({ weights, today }: { weights: WeightPoint[]; today: string }) {
  const inRange = (r: (typeof WEIGHT_RANGES)[number]) => (r.days === null ? weights : weights.filter((w) => w.date >= addDaysTo(today, -r.days)));
  const [range, setRange] = useState<WeightRange>(() => (WEIGHT_RANGES.find((r) => inRange(r).length > 1) ?? WEIGHT_RANGES[3]).id);
  if (weights.length < 2) return null;
  const shown = inRange(WEIGHT_RANGES.find((r) => r.id === range)!);
  const first = shown[0];
  const last = shown.at(-1);
  const long = first && last ? Date.parse(last.date) - Date.parse(first.date) > 300 * 86_400_000 : false;
  const label = (d: string) => (long ? dateWithYear(d) : shortDate(d));
  const change = first && last && shown.length > 1 ? Math.round((last.trendKg - first.trendKg) * 10) / 10 : null;
  return (
    <div className="stack" style={{ gap: 8 }}>
      <div className="chips" aria-label={t('Weight period', 'Periode gewicht')}>
        {WEIGHT_RANGES.map((r) => (
          <button key={r.id} aria-pressed={range === r.id} onClick={() => setRange(r.id)}>
            {r.label()}
          </button>
        ))}
      </div>
      {shown.length > 1 ? (
        <LineChart
          title={t('Weight', 'Gewicht')}
          sub={
            change !== null
              ? t(
                  `Trend ${change > 0 ? '+' : change < 0 ? '−' : '±'}${kg(Math.abs(change))} kg from ${label(first!.date)}. Line: the trend; dots: your weigh-ins.`,
                  `Trend ${change > 0 ? '+' : change < 0 ? '−' : '±'}${kg(Math.abs(change))} kg sinds ${label(first!.date)}. Lijn: de trend; stippen: je wegingen.`,
                )
              : undefined
          }
          unit=" kg"
          data={shown.map((w) => ({
            label: label(w.date),
            value: w.trendKg,
            detail: t(`${kg(w.weightKg)} kg (trend ${kg(w.trendKg)} kg)`, `${kg(w.weightKg)} kg (trend ${kg(w.trendKg)} kg)`),
          }))}
          points={shown.map((w) => w.weightKg)}
          xs={shown.map((w) => Date.parse(`${w.date}T00:00:00Z`))}
        />
      ) : (
        <p className="muted small" style={{ margin: 0 }}>
          {t('No weigh-ins in this period; choose a longer one.', 'Geen wegingen in deze periode; kies een langere.')}
        </p>
      )}
    </div>
  );
}

export default function ProgressPage() {
  const info = useInfo();
  const [range, setRange] = useState(28);
  const { data, error, loading, reload } = useLoad(() => Promise.all([api.progress(range), api.bodyWeights()]), [range]);
  // Loaded apart (it goes through every day), so the page doesn't wait for it.
  const balance = useLoad(() => api.balance(), []);
  const [weight, setWeight] = useState('');
  const [busy, setBusy] = useState(false);

  if (loading && !data) return <Loading />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;
  if (!data) return null;
  const [p, { entries }] = data;

  const logWeight = async (e: FormEvent) => {
    e.preventDefault();
    const value = parseNumber(weight);
    if (value === null) return;
    setBusy(true);
    try {
      await api.logBodyWeight(value, info.today);
      setWeight('');
      toast(t('Weight saved', 'Gewicht opgeslagen'));
      void reload();
      void balance.reload();
    } catch (err) {
      toast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: number, date: string, w: number) => {
    if (!confirm(t(`Remove ${kg(w)} kg of ${shortDate(date)}?`, `${kg(w)} kg van ${shortDate(date)} verwijderen?`))) return;
    try {
      await api.deleteBodyWeight(id);
      void reload();
      void balance.reload();
    } catch (err) {
      toast((err as Error).message);
    }
  };

  const latest = p.weights.at(-1);
  const logged = p.days.filter((d) => d.logged);
  const change = p.weeklyChangeKg;

  return (
    <main className="page">
      <div className="page-head spread">
        <h1>{t('Progress', 'Voortgang')}</h1>
        <Link className="link-btn" to="/week">
          {t('Weekly report', 'Weekoverzicht')}
        </Link>
      </div>

      {balance.data && <WeightDirection periods={balance.data.periods} />}

      <section className="section stack" aria-label={t('Body weight', 'Lichaamsgewicht')}>
        <div className="spread">
          <h2>{t('Body weight', 'Lichaamsgewicht')}</h2>
          {latest && (
            <span className="faint small">
              {t('trend', 'trend')} {kg(latest.trendKg)} kg
              {change !== null ? ` · ${change > 0 ? '+' : change < 0 ? '−' : '±'}${kg(Math.abs(change))} kg ${t('a week', 'per week')}` : ''}
            </span>
          )}
        </div>
        <form className="row" style={{ gap: 8 }} onSubmit={logWeight}>
          <input
            className="input num"
            inputMode="decimal"
            placeholder={latest ? kg(latest.weightKg) : 'kg'}
            aria-label={t('Weight today in kg', 'Gewicht vandaag in kg')}
            value={weight}
            onChange={(e) => setWeight(e.target.value)}
            style={{ flex: 1 }}
          />
          <button className="btn primary" disabled={busy || parseNumber(weight) === null}>
            {t('Save today', 'Vandaag opslaan')}
          </button>
        </form>
        <WeightChart weights={p.weights} today={info.today} />
        {entries.length > 0 && (
          <div className="list">
            {[...entries]
              .reverse()
              .slice(0, 5)
              .map((e) => (
                <div className="list-row" key={e.id}>
                  <div className="grow">
                    <div className="title">{kg(e.weightKg)} kg</div>
                    <div className="sub">{shortDate(e.date)}</div>
                  </div>
                  <button className="link-btn small" onClick={() => void remove(e.id, e.date, e.weightKg)} aria-label={t(`Remove ${shortDate(e.date)}`, `${shortDate(e.date)} verwijderen`)}>
                    {t('Remove', 'Verwijderen')}
                  </button>
                </div>
              ))}
          </div>
        )}
      </section>

      {balance.data ? <TotalBalance data={balance.data} /> : balance.error ? <ErrorState message={balance.error} onRetry={balance.reload} /> : null}

      <section className="section stack" aria-label={t('Intake', 'Inname')}>
        <h2>{t('Intake', 'Inname')}</h2>
        <div className="chips" aria-label={t('Period', 'Periode')}>
          {RANGES.map((r) => (
            <button key={r} aria-pressed={range === r} onClick={() => setRange(r)}>
              {t(`${r / 7} weeks`, `${r / 7} weken`)}
            </button>
          ))}
        </div>
        {logged.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            {t('Log what you eat in the diary to see it here.', 'Log wat je eet in het dagboek om het hier te zien.')}
          </p>
        ) : (
          <>
            <BarChart
              title={t('Energy per day', 'Energie per dag')}
              sub={t('Bars: eaten. Lines: your target that day.', 'Balken: gegeten. Streepjes: je doel van die dag.')}
              unit=" kcal"
              data={p.days.map((d) => ({
                label: shortDate(d.date),
                value: d.kcal,
                detail: [
                  d.targetKcal ? `${kcal(d.kcal)} / ${kcal(d.targetKcal)}` : kcal(d.kcal),
                  d.logged && d.burnKcal !== null ? t(`balance ${signed(d.kcal - d.burnKcal, kcal)}`, `balans ${signed(d.kcal - d.burnKcal, kcal)}`) : null,
                  d.isTrainingDay ? t('training', 'training') : null,
                ]
                  .filter(Boolean)
                  .join(' · '),
              }))}
              reference={p.days.map((d) => d.targetKcal)}
            />
            <div className="list">
              {[...p.weeks]
                .filter((w) => w.loggedDays > 0)
                .reverse()
                .map((w) => (
                <Link className="list-row" key={w.weekStart} to={`/week/${w.weekStart}`}>
                  <div className="grow">
                    <div className="title">{t(`Week of ${shortDate(w.weekStart)}`, `Week van ${shortDate(w.weekStart)}`)}</div>
                    <div className="sub">{t(`${w.loggedDays} days logged`, `${w.loggedDays} dagen gelogd`)}</div>
                  </div>
                  <span className="num muted">
                    {w.avgKcal !== null ? `${kcal(w.avgKcal)}${w.avgTargetKcal !== null ? ` / ${w.avgTargetKcal}` : ''}` : '–'}
                  </span>
                </Link>
              ))}
            </div>
          </>
        )}
        {p.averages && (
          <div className="stat-row" aria-label={t('Average of the last 7 days', 'Gemiddelde van de laatste 7 dagen')}>
            <div className="stat">
              <div className="value">{grams(p.averages.proteinG)}</div>
              <div className="label">{t('Protein / day', 'Eiwit / dag')}</div>
            </div>
            <div className="stat">
              <div className="value">{grams(p.averages.carbsG)}</div>
              <div className="label">{t('Carbs / day', 'Koolh. / dag')}</div>
            </div>
            <div className="stat">
              <div className="value">{grams(p.averages.fatG)}</div>
              <div className="label">{t('Fat / day', 'Vet / dag')}</div>
            </div>
          </div>
        )}
        {p.averages && (
          <p className="faint small" style={{ margin: 0 }}>
            {t(
              `Average of the last ${p.averages.days} complete days: ${kcal(p.averages.kcal)}${latest ? `, ${num(p.averages.proteinG / latest.weightKg, 1)} g protein per kg` : ''}.`,
              `Gemiddelde van de laatste ${p.averages.days} complete dagen: ${kcal(p.averages.kcal)}${latest ? `, ${num(p.averages.proteinG / latest.weightKg, 1)} g eiwit per kg` : ''}.`,
            )}
          </p>
        )}
      </section>

      {p.tdee.length > 1 && (
        <section className="section">
          <LineChart
            title={t('Maintenance without training', 'Onderhoud zonder training')}
            sub={t('Per week: the formula, then your own data', 'Per week: de formule, daarna je eigen data')}
            unit=" kcal"
            data={p.tdee.map((w) => ({ label: shortDate(w.weekStart), value: w.baseKcal, detail: `${kcal(w.baseKcal)}${w.adaptiveKcal === null ? ` (${t('formula', 'formule')})` : ''}` }))}
          />
        </section>
      )}
    </main>
  );
}
