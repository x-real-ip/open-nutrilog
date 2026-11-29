import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Fast, FastingState } from '@shared/types.ts';
import { api } from '../api.ts';
import { locale, t } from '../i18n.ts';
import { toast, useLoad } from './ui.tsx';

export const FAST_GOALS = [12, 14, 16, 18, 20];
const HOUR = 3_600_000;

/** "14 h 05 min" (Dutch: "14 u 05 min"). */
export function duration(hours: number): string {
  const total = Math.max(0, Math.floor(hours * 60));
  return `${Math.floor(total / 60)} ${t('h', 'u')} ${String(total % 60).padStart(2, '0')} min`;
}

/** A time of day, with the weekday when it isn't today. */
export function clock(iso: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(locale(), sameDay ? { hour: '2-digit', minute: '2-digit' } : { weekday: 'short', hour: '2-digit', minute: '2-digit' });
}

/** A local date-time for <input type="datetime-local">. */
function localInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Hours since the start, counted on this device so the timer moves without asking the server. */
const elapsed = (f: Fast) => (Date.now() - new Date(f.startedAt).getTime()) / HOUR;

/** A time picked in <input type="datetime-local"> as an instant, or null when empty or not a time. */
function fromInput(text: string): string | null {
  const d = new Date(text);
  return text && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

/**
 * The fasting timer: start a fast with a goal (now or earlier), see how long it has run, end it now, earlier, or
 * plan its end ahead (it then ends by itself). `full` (the fasting page) adds changing the goal, and the history.
 */
export function FastingCard({ defaultGoal, full = false }: { defaultGoal: number; full?: boolean }) {
  const { data, setData } = useLoad(() => api.fasting());
  const [goal, setGoal] = useState(defaultGoal);
  const [busy, setBusy] = useState(false);
  /** A start or end time being picked: for a new fast, the running fast's start, or its end. */
  const [startText, setStartText] = useState<string | null>(null);
  const [endText, setEndText] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  // The timer moves every half minute.
  useEffect(() => {
    const id = window.setInterval(() => setTick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => setGoal(defaultGoal), [defaultGoal]);
  // A planned end that has come: the server has ended the fast at that time.
  const planned = data?.current?.plannedEndAt;
  useEffect(() => {
    if (planned && Date.now() >= Date.parse(planned)) void api.fasting().then(setData).catch(() => undefined);
  }, [tick, planned, setData]);

  const run = async (fn: () => Promise<FastingState>, done?: string) => {
    setBusy(true);
    try {
      setData(await fn());
      if (done) toast(done);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) return null;
  const cur = data.current;
  const last = data.recent[0];
  const hours = cur ? elapsed(cur) : 0;
  const f = cur ? Math.min(1, hours / cur.goalHours) : 0;
  const goalAt = cur ? new Date(new Date(cur.startedAt).getTime() + cur.goalHours * HOUR).toISOString() : '';

  return (
    <section className="section panel stack fasting" aria-label={t('Fasting', 'Vasten')}>
      <div className="spread">
        <h2 style={{ margin: 0 }}>{t('Fasting', 'Vasten')}</h2>
        {!full && (
          <Link className="link-btn small" to="/fasting">
            {t('History', 'Geschiedenis')}
          </Link>
        )}
      </div>

      {cur ? (
        <>
          <div className="spread">
            <span className="value num">{duration(hours)}</span>
            <span className={hours >= cur.goalHours ? 'tag ok' : 'muted small'}>
              {hours >= cur.goalHours ? t('Goal reached', 'Doel gehaald') : t(`Goal ${cur.goalHours} h at ${clock(goalAt)}`, `Doel ${cur.goalHours} u om ${clock(goalAt)}`)}
            </span>
          </div>
          <div className="track" role="meter" aria-label={t('Fast progress', 'Voortgang vasten')} aria-valuemin={0} aria-valuemax={cur.goalHours} aria-valuenow={Math.round(hours * 10) / 10}>
            <div className="bar" style={{ width: `${f * 100}%` }} />
          </div>
          <div className="muted small">
            {t(`Started ${clock(cur.startedAt)}`, `Gestart ${clock(cur.startedAt)}`)}
            {cur.plannedEndAt && <span className="tag warn" style={{ marginLeft: 8 }}>{t(`Stops at ${clock(cur.plannedEndAt)}`, `Stopt om ${clock(cur.plannedEndAt)}`)}</span>}
          </div>
          <button className="btn primary block" disabled={busy} onClick={() => void run(() => api.endFast(), t('Fast ended', 'Vasten beëindigd'))}>
            {cur.plannedEndAt ? t('End fast now', 'Vasten nu beëindigen') : t('End fast', 'Vasten beëindigen')}
          </button>

          {endText === null ? (
            <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
              <button className="link-btn small" onClick={() => setEndText(localInput(cur.plannedEndAt ?? new Date(Date.now() + HOUR).toISOString()))}>
                {cur.plannedEndAt ? t('Change the planned end', 'Gepland einde wijzigen') : t('Stop at another time…', 'Op een ander tijdstip stoppen…')}
              </button>
              {cur.plannedEndAt && (
                <button className="link-btn small" disabled={busy} onClick={() => void run(() => api.changeFast({ plannedEndAt: null }), t('Planned end dropped', 'Gepland einde geschrapt'))}>
                  {t('Drop the planned end', 'Gepland einde schrappen')}
                </button>
              )}
            </div>
          ) : (
            <TimeRow
              label={t('End of the fast', 'Einde van het vasten')}
              hint={t('Earlier ends it then; later plans the end, and it stops by itself.', 'Eerder beëindigt het dan; later plant het einde, en het stopt vanzelf.')}
              value={endText}
              onChange={setEndText}
              busy={busy}
              onSave={(iso) =>
                void run(async () => {
                  const r = await api.endFast(iso);
                  setEndText(null);
                  return r;
                }, Date.parse(iso) > Date.now() ? t('End planned', 'Einde gepland') : t('Fast ended', 'Vasten beëindigd'))
              }
            />
          )}

          {startText === null ? (
            <button className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => setStartText(localInput(cur.startedAt))}>
              {t('I started at another time', 'Ik ben op een ander tijdstip begonnen')}
            </button>
          ) : (
            <TimeRow
              label={t('Start of the fast', 'Start van het vasten')}
              value={startText}
              max={localInput(new Date().toISOString())}
              onChange={setStartText}
              busy={busy}
              onSave={(iso) =>
                void run(async () => {
                  const r = await api.changeFast({ startedAt: iso });
                  setStartText(null);
                  return r;
                }, t('Start changed', 'Start aangepast'))
              }
            />
          )}
          {full && (
            <div className="field">
              <span>{t('Goal', 'Doel')}</span>
              <div className="chips wrap">
                {FAST_GOALS.map((g) => (
                  <button key={g} type="button" aria-pressed={cur.goalHours === g} disabled={busy} onClick={() => void run(() => api.changeFast({ goalHours: g }))}>
                    {g} {t('h', 'u')}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      ) : (
        <>
          {last && (
            <div className="muted small">
              {t(`Last fast: ${duration(last.hours)}`, `Laatste vasten: ${duration(last.hours)}`)}
              {last.reached ? t(' (goal reached)', ' (doel gehaald)') : ''}
            </div>
          )}
          <div className="chips wrap" role="group" aria-label={t('Goal', 'Doel')}>
            {FAST_GOALS.map((g) => (
              <button key={g} type="button" aria-pressed={goal === g} onClick={() => setGoal(g)}>
                {g} {t('h', 'u')}
              </button>
            ))}
          </div>
          {startText !== null && (
            <label className="field">
              <span>{t('Start of the fast', 'Start van het vasten')}</span>
              <input className="input" type="datetime-local" max={localInput(new Date().toISOString())} value={startText} onChange={(e) => setStartText(e.target.value)} />
            </label>
          )}
          <button
            className="btn primary block"
            disabled={busy || (startText !== null && !fromInput(startText))}
            onClick={() =>
              void run(async () => {
                const r = await api.startFast(goal, startText === null ? undefined : fromInput(startText)!);
                setStartText(null);
                return r;
              }, t('Fast started', 'Vasten gestart'))
            }
          >
            {t(`Start a ${goal}-hour fast`, `Start ${goal} uur vasten`)}
          </button>
          {startText === null ? (
            <button className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => setStartText(localInput(new Date(Date.now() - HOUR).toISOString()))}>
              {t('I started earlier…', 'Ik ben al eerder begonnen…')}
            </button>
          ) : (
            <button className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => setStartText(null)}>
              {t('Start now instead', 'Toch nu starten')}
            </button>
          )}
        </>
      )}

      {full && data.recent.length > 0 && (
        <div className="list" aria-label={t('Earlier fasts', 'Eerdere keren')}>
          {data.recent.map((x) => (
            <div key={x.id} className="list-row">
              <div className="grow">
                <div className="title">
                  {duration(x.hours)} {x.reached && <span className="tag ok">{t('goal', 'doel')}</span>}
                </div>
                <div className="sub">
                  {new Date(x.startedAt).toLocaleString(locale(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })} · {t(`goal ${x.goalHours} h`, `doel ${x.goalHours} u`)}
                </div>
              </div>
              <button
                className="link-btn small"
                disabled={busy}
                aria-label={t(`Remove the fast of ${clock(x.startedAt)}`, `Vasten van ${clock(x.startedAt)} verwijderen`)}
                onClick={() => confirm(t('Remove this fast?', 'Dit vasten verwijderen?')) && void run(() => api.deleteFast(x.id))}
              >
                {t('Remove', 'Verwijderen')}
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Picking a start or end time, with a save button. */
function TimeRow({ label, hint, value, max, onChange, busy, onSave }: { label: string; hint?: string; value: string; max?: string; onChange: (v: string) => void; busy: boolean; onSave: (iso: string) => void }) {
  const iso = fromInput(value);
  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row" style={{ gap: 8 }}>
        <input className="input" type="datetime-local" aria-label={label} max={max} value={value} onChange={(e) => onChange(e.target.value)} />
        <button className="btn small-btn" disabled={busy || !iso} onClick={() => iso && onSave(iso)}>
          {t('Save', 'Opslaan')}
        </button>
      </div>
      {hint && <div className="faint small">{hint}</div>}
    </div>
  );
}
