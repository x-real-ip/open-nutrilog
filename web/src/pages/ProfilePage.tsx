import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { macroGrams } from '@shared/nutrition.ts';
import type { DayTarget, Language, MacroSplit, Meal, Phase, PicnicStatus, Profile, ProfileLimits, Range, Sex, TargetResponse } from '@shared/types.ts';
import { api } from '../api.ts';
import { useInfo, useRefreshInfo, useSetLanguage } from '../App.tsx';
import { Help, outOfRange, SettingNumber } from '../components/SettingField.tsx';
import { WeighInImportSheet } from '../components/WeighInImportSheet.tsx';
import { ErrorState, Loading, toast, useLoad } from '../components/ui.tsx';
import { disableNotifications, enableNotifications, notificationsOn, pushSupport } from '../notifications.ts';
import { parseNumber } from '../food.ts';
import { kg, longDate, num, versionLabel } from '../format.ts';
import { getLang, t } from '../i18n.ts';

type ProfileInput = Omit<Profile, 'updatedAt'>;

/** Each language is named in itself, so you can find yours whatever the current language is. */
const LANGUAGES: { id: Language; label: string }[] = [
  { id: 'en', label: 'English' },
  { id: 'nl', label: 'Nederlands' },
];

/** A guide for the activity factor: what each step looks like. You type your own value. */
const NEAT_GUIDE = (): { value: number; label: string; sub: string }[] => [
  { value: 1.2, label: t('Mostly sitting', 'Vooral zittend'), sub: t('Desk job, little walking', 'Kantoorwerk, weinig lopen') },
  { value: 1.4, label: t('Some walking', 'Wat lopen'), sub: t('Desk job, but on your feet now and then; 5–8k steps', 'Kantoorwerk, maar af en toe op de been; 5–8k stappen') },
  { value: 1.55, label: t('On your feet a lot', 'Veel op de been'), sub: t('Retail, teaching, lots of walking; 10k+ steps', 'Winkel, onderwijs, veel lopen; 10k+ stappen') },
  { value: 1.7, label: t('Physical work', 'Lichamelijk werk'), sub: t('Construction, warehouse, care', 'Bouw, magazijn, zorg') },
];

/** The pace a phase starts at when you switch to it. */
const START_RATE: Record<Phase, number> = { cut: 0.5, maintain: 0, bulk: 0.25 };

const WEEKDAYS = (): string[] => [
  t('Mon', 'ma'),
  t('Tue', 'di'),
  t('Wed', 'wo'),
  t('Thu', 'do'),
  t('Fri', 'vr'),
  t('Sat', 'za'),
  t('Sun', 'zo'),
];
const CARRY_MODES = (): { value: Profile['carryMode']; label: string; sub: string }[] => [
  { value: 'off', label: t('Off', 'Uit'), sub: t('Every day has its own target.', 'Elke dag heeft zijn eigen doel.') },
  { value: 'day', label: t('Next day', 'Volgende dag'), sub: t('Eat more today, get less tomorrow; eat less, get more.', 'Vandaag meer gegeten, morgen minder; minder gegeten, morgen meer.') },
  { value: 'week', label: t('Weekly average', 'Weekgemiddelde'), sub: t('Spread over the days left in the week.', 'Verdeeld over de resterende dagen van de week.') },
];

/** +240, −755. */
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;

/** The split added up; NaN while a field is empty. */
const splitTotal = (m: MacroSplit) => m.protein + m.carbs + m.fat;

/** The numbers of the form that are out of range (or empty where needed), by name, for the save check. */
function invalidSettings(p: ProfileInput, limits: ProfileLimits): string[] {
  const checks: [boolean, string][] = [
    [p.age !== null && outOfRange(p.age, limits.age), t('age', 'leeftijd')],
    [p.heightCm !== null && outOfRange(p.heightCm, limits.heightCm), t('height', 'lengte')],
    [p.weightKg !== null && outOfRange(p.weightKg, limits.weightKg), t('weight', 'gewicht')],
    [outOfRange(p.neat, limits.neat), t('activity outside training', 'activiteit buiten training')],
    [p.phase !== 'maintain' && outOfRange(p.ratePctPerWeek, { min: limits.ratePctPerWeek.min, max: limits.ratePctPerWeekByPhase[p.phase] }), t('pace', 'tempo')],
    [p.macroSplit === null && p.proteinGPerKg !== null && outOfRange(p.proteinGPerKg, limits.proteinGPerKg), t('protein per kg', 'eiwit per kg')],
    [p.macroSplit !== null && (splitTotal(p.macroSplit) !== 100 || Object.values(p.macroSplit).some((v) => outOfRange(v, limits.macroPct))), t('macros in %', 'macro’s in %')],
    [outOfRange(p.trainingMinutes, limits.trainingMinutes), t('training length', 'trainingsduur')],
    [outOfRange(p.metStrength, limits.metStrength), t('intensity', 'intensiteit')],
    [outOfRange(p.workoutEnergyShare, limits.workoutEnergyShare), t('training energy', 'trainingsenergie')],
    [p.kcalOverride !== null && outOfRange(p.kcalOverride, limits.kcalOverride), t('own target', 'eigen doel')],
    [outOfRange(p.maxBelowBmrKcal, limits.maxBelowBmrKcal), t('below your resting energy', 'onder je ruststofwisseling')],
    [p.carryMode !== 'off' && outOfRange(p.carryMaxKcal, limits.carryMaxKcal), t('making up limit', 'grens voor verrekenen')],
    [p.shiftDays.length > 0 && outOfRange(p.shiftKcal, limits.shiftKcal), t('extra on higher days', 'extra op hogere dagen')],
    [p.fasting && outOfRange(p.fastingGoalHours, limits.fastingGoalHours), t('fasting goal', 'vastendoel')],
  ];
  return checks.filter(([bad]) => bad).map(([, name]) => name);
}

/** Strip server-only fields so a saved profile can be sent back as is. */
function input(p: Profile): ProfileInput {
  const { updatedAt: _updatedAt, ...rest } = p;
  return rest;
}

/** A number typed with a comma or a point; empty means "not set". */
function NumberField({ label, value, onChange, suffix, digits = 1 }: { label: string; value: number | null; onChange: (v: number | null) => void; suffix?: string; digits?: number }) {
  const [text, setText] = useState(value === null ? '' : num(value, digits));
  useEffect(() => {
    if (parseNumber(text) !== value) setText(value === null ? '' : num(value, digits));
    // Only follow outside changes; typing keeps its own text (e.g. "80," on the way to "80,5").
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <label className="field">
      <span>
        {label}
        {suffix ? ` (${suffix})` : ''}
      </span>
      <input
        className="input num"
        inputMode="decimal"
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          onChange(parseNumber(e.target.value));
        }}
      />
    </label>
  );
}

/** Your own macro split: a % per macro with the grams it gives today, as you type. Has to add up to 100 %. */
function MacroSplitFields({
  value,
  onChange,
  range,
  target,
  weightKg,
}: {
  value: MacroSplit;
  onChange: (m: MacroSplit) => void;
  range: Range;
  target: DayTarget | null;
  weightKg: number | null;
}) {
  const names: Record<keyof MacroSplit, string> = { protein: t('Protein', 'Eiwit'), carbs: t('Carbohydrates', 'Koolhydraten'), fat: t('Fat', 'Vet') };
  const total = splitTotal(value);
  const rest = 100 - value.protein - value.fat;
  const today = target && macroGrams(target.kcal, value);
  const restDay = target && target.workoutKcal > 0 ? macroGrams(target.restKcal, value) : null;
  return (
    <>
      <div className="grid-3">
        {(Object.keys(names) as (keyof MacroSplit)[]).map((k) => (
          <div key={k} className="stack" style={{ gap: 4 }}>
            <NumberField label={names[k]} suffix="%" digits={0} value={Number.isNaN(value[k]) ? null : value[k]} onChange={(v) => onChange({ ...value, [k]: v === null ? NaN : Math.round(v) })} />
            <span className="num" data-macro={k}>
              {today && !outOfRange(value[k], range) ? `${today[k]} g` : '–'}
            </span>
          </div>
        ))}
      </div>
      <div className={`small ${total === 100 ? 'faint' : 'error'}`} role="status">
        {Number.isNaN(total)
          ? t('Fill in all three; together 100 %.', 'Vul alle drie in; samen 100 %.')
          : t(`Total ${total} %${total === 100 ? '' : ' (has to be 100 %)'}.`, `Totaal ${total} %${total === 100 ? '' : ' (moet 100 % zijn)'}.`)}{' '}
        {total !== 100 && rest >= 0 && rest <= 100 && (
          <button type="button" className="link-btn small" onClick={() => onChange({ ...value, carbs: rest })}>
            {t(`Make carbohydrates ${rest} %`, `Maak koolhydraten ${rest} %`)}
          </button>
        )}
      </div>
      {target && today && total === 100 && (
        <p className="small setting-effect" style={{ margin: 0 }}>
          {t(`Of today’s ${target.kcal} kcal.`, `Van je ${target.kcal} kcal van vandaag.`)}
          {weightKg ? ` ${t(`Protein is then ${num(today.protein / weightKg, 1)} g per kg.`, `Eiwit is dan ${num(today.protein / weightKg, 1)} g per kg.`)}` : ''}
          {restDay &&
            ` ${t(
              `On a rest day (${target.restKcal} kcal): ${restDay.protein} g protein, ${restDay.carbs} g carbohydrates, ${restDay.fat} g fat.`,
              `Op een rustdag (${target.restKcal} kcal): ${restDay.protein} g eiwit, ${restDay.carbs} g koolhydraten, ${restDay.fat} g vet.`,
            )}`}
        </p>
      )}
      <Help
        hint={t(
          'The split holds on every day. The grams follow that day’s target, so a training day gets more of all three.',
          'De verhouding geldt op elke dag. De grammen volgen het doel van die dag, dus een trainingsdag krijgt van alle drie meer.',
        )}
        more={
          <>
            <p>
              {t(
                'Protein and carbohydrates have 4 kcal a gram, fat has 9. So 30 % of 2000 kcal is 150 g protein, but 67 g fat.',
                'Eiwit en koolhydraten hebben 4 kcal per gram, vet 9. Dus 30 % van 2000 kcal is 150 g eiwit, maar 67 g vet.',
              )}
            </p>
            <p>
              {t(
                'With a low calorie target a percentage can leave you short of protein: 1.6–2.2 g per kg is the usual range for strength training. Fat is best kept above about 20 %.',
                'Bij een laag caloriedoel kan een percentage te weinig eiwit opleveren: 1,6–2,2 g per kg is gebruikelijk bij krachttraining. Houd vet liever boven ongeveer 20 %.',
              )}
            </p>
          </>
        }
      />
    </>
  );
}

/** Notifications on this device, and the times of the reminders (saved with the profile). */
function RemindersSection({ meals, value, onChange }: { meals: Meal[]; value: ProfileInput['reminders']; onChange: (r: ProfileInput['reminders']) => void }) {
  const support = pushSupport();
  const [on, setOn] = useState(notificationsOn());
  const [busy, setBusy] = useState(false);

  const toggle = async () => {
    setBusy(true);
    try {
      if (on) {
        await disableNotifications();
        setOn(false);
      } else if (await enableNotifications()) {
        setOn(true);
        toast(t('Notifications are on', 'Meldingen staan aan'));
      } else {
        toast(t('Notifications are blocked. Allow them in the browser settings.', 'Meldingen zijn geblokkeerd. Sta ze toe in de instellingen van je browser.'));
      }
    } catch (e) {
      // Private windows and browsers without a push service can't do this at all.
      toast(`${t('Notifications could not be turned on', 'Meldingen konden niet aan')}: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const mealTime = (id: number) => value.meals.find((m) => m.mealId === id)?.time ?? '';
  const setMealTime = (id: number, time: string) =>
    onChange({ ...value, meals: [...value.meals.filter((m) => m.mealId !== id), ...(time ? [{ mealId: id, time }] : [])].sort((a, b) => a.mealId - b.mealId) });

  return (
    <section className="section stack" aria-label={t('Reminders', 'Herinneringen')}>
      <h2>{t('Reminders', 'Herinneringen')}</h2>
      <p className="faint small" style={{ margin: 0 }}>
        {t(
          'A notification when a meal has nothing logged at its time, when you haven’t weighed yourself, and a summary of your day. Leave a time empty to skip it. Notifications are per device.',
          'Een melding als er op de tijd van een maaltijd nog niets gelogd is, als je je nog niet gewogen hebt, en een samenvatting van je dag. Laat een tijd leeg om hem over te slaan. Meldingen zijn per apparaat.',
        )}
      </p>
      <Help
        more={
          <>
            <p>
              {t(
                'Each reminder comes at most once a day, within half an hour after its time, in your profile’s time zone. A meal reminder only comes when nothing is logged in that meal yet, the weigh-in reminder only when you haven’t weighed yourself that day.',
                'Elke herinnering komt hoogstens één keer per dag, binnen een half uur na de tijd, in de tijdzone van je profiel. Een maaltijdherinnering komt alleen als er in die maaltijd nog niets gelogd is, de weegherinnering alleen als je je die dag nog niet gewogen hebt.',
              )}
            </p>
            <p>
              {t(
                'The times are saved with the profile and count for every device; whether a device gets them, you turn on per device with the button below.',
                'De tijden worden met het profiel opgeslagen en gelden voor elk apparaat; of een apparaat ze krijgt, zet je per apparaat aan met de knop hieronder.',
              )}
            </p>
          </>
        }
      />
      {support === 'supported' ? (
        <div className="stack" style={{ gap: 6 }}>
          <button type="button" className="btn block" disabled={busy} onClick={() => void toggle()}>
            {on ? t('Turn off notifications on this device', 'Meldingen op dit apparaat uitzetten') : t('Turn on notifications on this device', 'Meldingen op dit apparaat aanzetten')}
          </button>
          {on && (
            <button
              type="button"
              className="link-btn small"
              onClick={async () => {
                const { sent } = await api.pushTest();
                toast(sent ? t('Test notification sent', 'Testmelding verstuurd') : t('No device to send to', 'Geen apparaat om naar te sturen'));
              }}
            >
              {t('Send a test notification', 'Stuur een testmelding')}
            </button>
          )}
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          {support === 'install-first'
            ? t(
                'On iPhone and iPad, add the app to your home screen first (Share → Add to Home Screen), then open it from there and turn notifications on.',
                'Op iPhone en iPad zet je de app eerst op je beginscherm (Deel → Zet op beginscherm). Open hem daarvandaan en zet de meldingen aan.',
              )
            : t('This browser does not support notifications.', 'Deze browser ondersteunt geen meldingen.')}
        </p>
      )}
      <div className="grid-2">
        {meals.map((m) => (
          <label key={m.id} className="field">
            <span>{m.name}</span>
            <input className="input" type="time" value={mealTime(m.id)} onChange={(e) => setMealTime(m.id, e.target.value)} />
          </label>
        ))}
        <label className="field">
          <span>{t('Weigh-in', 'Wegen')}</span>
          <input className="input" type="time" value={value.weighIn ?? ''} onChange={(e) => onChange({ ...value, weighIn: e.target.value || null })} />
        </label>
        <label className="field">
          <span>{t('Summary of the day', 'Samenvatting van de dag')}</span>
          <input className="input" type="time" value={value.summary ?? ''} onChange={(e) => onChange({ ...value, summary: e.target.value || null })} />
        </label>
      </div>
    </section>
  );
}

/**
 * Which meals the diary shows, plus adding and deleting them. Saved right away, like hiding a meal from its menu in the
 * diary. A meal with logged items can only be hidden; the server says so.
 */
function MealsSection({ meals, setMeals, onDeleted }: { meals: Meal[]; setMeals: (m: Meal[]) => void; onDeleted: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const shown = meals.filter((m) => !m.hidden).length;

  const change = async (fn: () => Promise<{ meals: Meal[] }>, optimistic?: Meal[]) => {
    const before = meals;
    // Show the change right away; put it back if the server refuses.
    if (optimistic) setMeals(optimistic);
    setBusy(true);
    try {
      setMeals((await fn()).meals);
      return true;
    } catch (e) {
      setMeals(before);
      toast((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const add = async () => {
    const name = prompt(t('Name of the new meal', 'Naam van de nieuwe maaltijd'))?.trim();
    if (name) await change(() => api.addMeal(name));
  };

  const remove = async (m: Meal) => {
    if (!confirm(t(`Delete “${m.name}”?`, `“${m.name}” verwijderen?`))) return;
    if (await change(() => api.deleteMeal(m.id))) {
      await onDeleted();
      toast(t('Meal deleted', 'Maaltijd verwijderd'));
    }
  };

  return (
    <div className="stack">
      <div className="list">
        {meals.map((m) => (
          <div key={m.id} className="list-row">
            <label className="row grow" style={{ gap: 12 }}>
              <input
                type="checkbox"
                checked={!m.hidden}
                // At least one meal stays, or there is nowhere to log.
                disabled={busy || (!m.hidden && shown === 1)}
                onChange={(e) =>
                  void change(
                    () => api.updateMeal(m.id, m.name, !e.target.checked),
                    meals.map((x) => (x.id === m.id ? { ...x, hidden: !e.target.checked } : x)),
                  )
                }
              />
              <span className="grow">{m.name}</span>
            </label>
            <button type="button" className="link-btn small" disabled={busy} onClick={() => void remove(m)} aria-label={t(`Delete ${m.name}`, `${m.name} verwijderen`)}>
              {t('Delete', 'Verwijderen')}
            </button>
          </div>
        ))}
      </div>
      <button type="button" className="link-btn" style={{ justifySelf: 'start' }} onClick={() => void add()}>
        {t('Add a meal', 'Maaltijd toevoegen')}
      </button>
      <p className="faint small" style={{ margin: 0 }}>
        {t(
          'The diary shows the meals that are ticked. A hidden meal with something logged on a day still shows on that day. A meal with logged items can be hidden, not deleted. Rename a meal from its menu in the diary. For foods you often eat together, use a saved meal (Add food → Saved meals).',
          'Het dagboek toont de aangevinkte maaltijden. Een verborgen maaltijd waarin die dag iets gelogd is, blijft op die dag zichtbaar. Een maaltijd met gelogde items kun je verbergen, niet verwijderen. Een maaltijd hernoem je via het menu ervan in het dagboek. Voor producten die je vaak samen eet, gebruik je een vaste maaltijd (Eten toevoegen → Vaste maaltijden).',
        )}
      </p>
    </div>
  );
}

export default function ProfilePage() {
  const { data, error, loading, reload } = useLoad(() => api.profile());
  if (loading && !data) return <Loading />;
  if (error || !data) return <ErrorState message={error ?? ''} onRetry={reload} />;
  return <ProfileForm data={data} reload={reload} />;
}

/** The profile form. A new profile starts from the server's defaults, so a new field needs no default here. */
function ProfileForm({ data, reload }: { data: { profile: Profile | null; defaults: ProfileInput; limits: ProfileLimits }; reload: () => void }) {
  const limits = data.limits;
  const info = useInfo();
  const refreshInfo = useRefreshInfo();
  const setLanguage = useSetLanguage();
  const meals = useLoad(() => api.meals().then((r) => r.meals));
  const shownMeals = (meals.data ?? []).filter((m) => !m.hidden);
  const [importing, setImporting] = useState(false);
  const [p, setP] = useState<ProfileInput>(() => (data.profile ? input(data.profile) : { ...data.defaults, language: getLang() }));
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const saved = data.profile;
  const isNew = !saved;

  useEffect(() => {
    if (saved) setP(input(saved));
  }, [saved]);

  const set = <K extends keyof ProfileInput>(k: K, v: ProfileInput[K]) => setP((cur) => ({ ...cur, [k]: v }));
  // Unsaved changes keep the save button in view while you scroll.
  const dirty = !!saved && JSON.stringify({ ...p, language: saved.language }) !== JSON.stringify(input(saved));
  const invalid = invalidSettings(p, limits);

  // Today's target with the form as it is, from the server's target engine (nothing is saved). Waits until you stop
  // typing, and only asks with settings in range; the last answer wins.
  const [whatIf, setWhatIf] = useState<TargetResponse | null>(null);
  // Kept while a setting is out of range, so the macros in % still show their grams while you type.
  const [lastTarget, setLastTarget] = useState<DayTarget | null>(null);
  useEffect(() => {
    if (whatIf?.target) setLastTarget(whatIf.target);
  }, [whatIf]);
  const formKey = JSON.stringify({ ...p, language: getLang() });
  useEffect(() => {
    if (invalid.length) {
      setWhatIf(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api
        .whatIfTarget(JSON.parse(formKey))
        .then((r) => current && setWhatIf(r))
        .catch(() => current && setWhatIf(null));
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formKey, invalid.length]);
  /** A deleted meal leaves the split (the server scales the rest back to 100 %) and the reminders; take both over. */
  const mealDeleted = async () => {
    const { profile } = await api.profile();
    if (profile) setP((cur) => ({ ...cur, mealShares: profile.mealShares, reminders: { ...cur.reminders, meals: profile.reminders.meals } }));
  };

  // The language applies right away. An existing profile saves just that field (other edits are not
  // saved by it); a new profile only switches the screen until the form is saved.
  const chooseLanguage = async (language: Language) => {
    if (language === getLang()) return;
    try {
      if (saved) {
        await api.saveProfile({ ...input(saved), language });
        refreshInfo();
      }
      set('language', language);
      setLanguage(language);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  /** Start an own split from what the macros are now, so switching changes nothing by itself. */
  const startSplit = () => {
    const now = lastTarget;
    if (!now) return set('macroSplit', { protein: 30, carbs: 45, fat: 25 });
    const protein = Math.round((now.proteinG * 400) / now.kcal);
    const fat = Math.round((now.fatG * 900) / now.kcal);
    set('macroSplit', { protein, carbs: Math.max(0, 100 - protein - fat), fat: Math.min(fat, 100 - protein) });
  };
  const sharesTotal = p.mealShares.reduce((sum, x) => sum + x.pct, 0);
  const shareOf = (mealId: number) => p.mealShares.find((x) => x.mealId === mealId)?.pct ?? null;
  const setShare = (mealId: number, pct: number | null) =>
    setP((cur) => ({
      ...cur,
      mealShares: [...cur.mealShares.filter((x) => x.mealId !== mealId), ...(pct ? [{ mealId, pct: Math.max(0, Math.min(100, Math.round(pct))) }] : [])].sort((a, b) => a.mealId - b.mealId),
    }));
  /** A usual split: breakfast a quarter, lunch and dinner the most, snacks the rest; else equal parts. */
  const suggestShares = () => {
    const list = shownMeals;
    const usual = list.length === 4 ? [25, 35, 30, 10] : list.map((_, i) => Math.floor(100 / list.length) + (i < 100 % list.length ? 1 : 0));
    set('mealShares', list.map((m, i) => ({ mealId: m.id, pct: usual[i] })));
  };
  const toggleShiftDay = (d: number) =>
    setP((cur) => {
      const days = cur.shiftDays.includes(d) ? cur.shiftDays.filter((x) => x !== d) : [...cur.shiftDays, d].sort();
      return { ...cur, shiftDays: days, shiftKcal: days.length && !cur.shiftKcal ? 300 : cur.shiftKcal };
    });

  const save = async () => {
    if (invalid.length) {
      setFormError(t(`Check these settings first: ${invalid.join(', ')}.`, `Controleer eerst deze instellingen: ${invalid.join(', ')}.`));
      return;
    }
    if (p.mealShares.length && sharesTotal !== 100) {
      setFormError(t(`The shares per meal add up to ${sharesTotal} %; make that 100 %, or clear them.`, `De verdeling per maaltijd komt uit op ${sharesTotal} %; maak daar 100 % van, of wis hem.`));
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await api.saveProfile({ ...p, language: getLang() });
      toast(t('Profile saved', 'Profiel opgeslagen'));
      refreshInfo();
      reload();
    } catch (e) {
      setFormError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  // Switching phase keeps your pace when it fits the new phase, else starts at its usual one.
  const choosePhase = (phase: Phase) => {
    setP((cur) => ({ ...cur, phase, ratePctPerWeek: cur.ratePctPerWeek > 0 && cur.ratePctPerWeek <= limits.ratePctPerWeekByPhase[phase] ? cur.ratePctPerWeek : START_RATE[phase] }));
  };

  /** Language, start page and time zone: first when setting up (the language most of all), else at the end. */
  const appSection = (
        <section className="section stack" aria-label={t('App', 'App')}>
          <h2>{t('App', 'App')}</h2>
          <div className="field">
            <span>{t('Language', 'Taal')}</span>
            <div className="seg">
              {LANGUAGES.map((l) => (
                <button key={l.id} type="button" lang={l.id} aria-pressed={getLang() === l.id} onClick={() => void chooseLanguage(l.id)}>
                  {l.label}
                </button>
              ))}
            </div>
            <Help
              hint={t(
                'Applies right away. The explanations of your target, the reminders and the AI coach follow it too.',
                'Geldt meteen. De uitleg bij je doel, de herinneringen en de AI-coach volgen hem ook.',
              )}
            />
          </div>
          <div className="field">
            <span>{t('Open the app on', 'App openen op')}</span>
            <div className="seg">
              <button type="button" aria-pressed={p.startPage === 'diary'} onClick={() => set('startPage', 'diary')}>
                {t('Diary', 'Dagboek')}
              </button>
              <button type="button" aria-pressed={p.startPage === 'today'} onClick={() => set('startPage', 'today')}>
                {t('Today', 'Vandaag')}
              </button>
            </div>
            <Help
              hint={t(
                'Diary: log straight away. Today: see your budget, macros and what came along from earlier days first.',
                'Dagboek: meteen loggen. Vandaag: eerst je budget, macro’s en wat er van eerdere dagen meekwam zien.',
              )}
            />
          </div>
          <label className="field">
            <span>{t('Time zone', 'Tijdzone')}</span>
            <input
              className="input"
              value={p.timeZone}
              placeholder={info.timeZone}
              maxLength={64}
              autoCapitalize="off"
              spellCheck={false}
              onChange={(e) => set('timeZone', e.target.value.trim())}
            />
          </label>
          <p className="faint small" style={{ margin: 0 }}>
            {t(
              `A day in the diary runs from midnight to midnight in this zone. Empty means the server default (${info.timeZone}).`,
              `Een dag in het dagboek loopt van middernacht tot middernacht in deze zone. Leeg betekent de standaard van de server (${info.timeZone}).`,
            )}
          </p>
          <Help
            more={
            <>
              <p>
                {t(
                  'Use a name such as Europe/Amsterdam or America/New_York. It decides when a day starts for the diary, training days, fasting and the times of your reminders. Set it when you travel for long; for a short trip the server’s zone is usually fine.',
                  'Gebruik een naam zoals Europe/Amsterdam of America/New_York. Het bepaalt wanneer een dag begint voor het dagboek, trainingsdagen, vasten en de tijden van je herinneringen. Stel het in als je lang op reis bent; voor een korte reis is de zone van de server meestal prima.',
                )}
              </p>
            </>
          }
          />
        </section>
  );

  return (
    <main className="page">
      <div className="page-head">
        <h1>{isNew ? t('Set up your profile', 'Profiel instellen') : t('Profile', 'Profiel')}</h1>
      </div>
      {isNew && (
        <p className="muted" style={{ marginTop: -8 }}>
          {t(
            'A few details so your targets fit you. You can change everything later.',
            'Een paar gegevens zodat je doelen bij je passen. Je kunt alles later aanpassen.',
          )}
        </p>
      )}
      {isNew && appSection}

      {/* You: what the energy formula needs, and your weigh-ins. */}
      <section className="section stack" aria-label={t('About you', 'Over jou')}>
        <h2>{t('About you', 'Over jou')}</h2>
        <p className="faint small" style={{ margin: 0 }}>
          {t(
            'Sex, age, height and weight give your resting energy (BMR): what your body burns lying still for a day. Everything else is built on it.',
            'Geslacht, leeftijd, lengte en gewicht bepalen je ruststofwisseling (BMR): wat je lichaam op een dag in rust verbruikt. Al het andere wordt daarop gebouwd.',
          )}
        </p>
        <label className="field">
          <span>{t('Name', 'Naam')}</span>
          <input className="input" value={p.name} maxLength={60} onChange={(e) => set('name', e.target.value)} />
        </label>
        <div className="field">
          <span>{t('Sex (for the energy formula)', 'Geslacht (voor de energieformule)')}</span>
          <div className="seg">
            {(['male', 'female'] as Sex[]).map((s) => (
              <button key={s} type="button" aria-pressed={p.sex === s} onClick={() => set('sex', s)}>
                {s === 'male' ? t('Man', 'Man') : t('Woman', 'Vrouw')}
              </button>
            ))}
          </div>
          <Help
            more={
            <>
              <p>
                {t(
                  'Only used for the formula: with the same age, height and weight, a man’s resting energy is 166 kcal higher than a woman’s, because men have more muscle on average.',
                  'Alleen voor de formule: bij dezelfde leeftijd, lengte en gewicht is de ruststofwisseling van een man 166 kcal hoger dan die van een vrouw, omdat mannen gemiddeld meer spiermassa hebben.',
                )}
              </p>
            </>
          }
          />
        </div>
        <div className="grid-3">
          <SettingNumber label={t('Age', 'Leeftijd')} value={p.age} range={limits.age} required={false} onChange={(v) => set('age', v === null ? null : Math.round(v))} />
          <SettingNumber label={t('Height', 'Lengte')} unit="cm" value={p.heightCm} range={limits.heightCm} required={false} onChange={(v) => set('heightCm', v)} />
          <SettingNumber label={t('Weight', 'Gewicht')} unit="kg" value={p.weightKg} range={limits.weightKg} digits={1} required={false} onChange={(v) => set('weightKg', v)} />
        </div>
        <Help
          hint={t(
            'Your weight follows your latest weigh-in (Progress); changing it here also logs today’s weight.',
            'Je gewicht volgt je laatste weging (Voortgang); als je het hier aanpast, wordt het ook als weging van vandaag opgeslagen.',
          )}
          more={
            <>
              <p>
                {t(
                  'The app uses the Mifflin-St Jeor formula: 10 × kg + 6.25 × cm − 5 × age, + 5 for a man or − 161 for a woman. A man of 80 kg, 180 cm and 40 years has a BMR of 1730 kcal.',
                  'De app gebruikt de formule van Mifflin-St Jeor: 10 × kg + 6,25 × cm − 5 × leeftijd, + 5 voor een man of − 161 voor een vrouw. Een man van 80 kg, 180 cm en 40 jaar heeft een BMR van 1730 kcal.',
                )}
              </p>
              <p>
                {t(
                  'Each day uses the weight of that day (your latest weigh-in up to then), so your target follows as you lose or gain.',
                  'Elke dag gebruikt het gewicht van die dag (je laatste weging tot dan), dus je doel beweegt mee als je afvalt of aankomt.',
                )}
              </p>
              <p>
                {t(
                  'What each one does: 1 kg more is 10 kcal more resting energy, 1 cm more 6 kcal, a year older 5 kcal less. Your weight also sets your protein (grams per kg) and the kcal of your pace (a % of your weight).',
                  'Wat elk getal doet: 1 kg meer is 10 kcal meer ruststofwisseling, 1 cm meer 6 kcal, een jaar ouder 5 kcal minder. Je gewicht bepaalt ook je eiwit (gram per kg) en hoeveel kcal je tempo is (een % van je gewicht).',
                )}
              </p>
              <p>
                {t(
                  'The formula is an estimate: for most people it is within about 10 % of what they really burn. Weigh yourself a few times a week; the app then learns your real maintenance (see What you burn).',
                  'De formule is een schatting: voor de meeste mensen zit hij binnen ongeveer 10 % van wat ze echt verbruiken. Weeg je een paar keer per week; dan leert de app je echte onderhoud (zie Wat je verbruikt).',
                )}
              </p>
            </>
          }
        />
        {!isNew && (
          <button type="button" className="link-btn small" style={{ justifySelf: 'start' }} onClick={() => setImporting(true)}>
            {t('Import weigh-ins (FatSecret, CSV)…', 'Wegingen importeren (FatSecret, CSV)…')}
          </button>
        )}
      </section>

      {/* What you burn: activity outside training, and training. Together they make your maintenance. */}
      <section className="section stack" aria-label={t('What you burn', 'Wat je verbruikt')}>
        <h2>{t('What you burn', 'Wat je verbruikt')}</h2>
        <p className="faint small" style={{ margin: 0 }}>
          {t(
            'Your maintenance is your resting energy times your activity outside training. Training is added only on training days, so it is never counted twice.',
            'Je onderhoud is je ruststofwisseling keer je activiteit buiten training. Training komt er alleen op trainingsdagen bij, dus het telt nooit dubbel.',
          )}
        </p>
        <SettingNumber
          label={t('Activity outside training', 'Activiteit buiten training')}
          unit={t('factor', 'factor')}
          unitInRange={false}
          value={p.neat}
          range={limits.neat}
          digits={2}
          onChange={(v) => set('neat', v ?? NaN)}
          effect={
            whatIf?.target &&
            t(
              `Maintenance without training: ${whatIf.target.bmr} × ${num(p.neat, 2)} ≈ ${whatIf.target.base} kcal${whatIf.target.baseSource === 'adaptive' ? ' (now from your own data, see below)' : ''}.`,
              `Onderhoud zonder training: ${whatIf.target.bmr} × ${num(p.neat, 2)} ≈ ${whatIf.target.base} kcal${whatIf.target.baseSource === 'adaptive' ? ' (nu uit je eigen gegevens, zie hieronder)' : ''}.`,
            )
          }
          hint={t('How much you move on a normal day, without training. Use the guide below.', 'Hoeveel je op een gewone dag beweegt, zonder training. Gebruik de wijzer hieronder.')}
          more={
            <>
              <p>
                {t(
                  'In doubt, pick the lower value: most people overestimate how much they move. You can fine-tune between the steps, such as 1.3.',
                  'Twijfel je, kies dan de lagere waarde: de meeste mensen schatten hoeveel ze bewegen te hoog in. Je kunt tussen de stappen fijnafstemmen, zoals 1,3.',
                )}
              </p>
              <p>
                {t(
                  'Your own maintenance: once there are 14 days with at least 10 days ticked as complete and 8 weigh-ins, the app works out your maintenance from the last 4 weeks: what you ate on average, minus the energy in how your trend weight moved. It is mixed with this factor, and counts fully after 28 complete days. It moves at most 150 kcal a week, so one odd week doesn’t throw your target.',
                  'Je eigen onderhoud: zodra er 14 dagen zijn met minstens 10 als compleet aangevinkte dagen en 8 wegingen, rekent de app je onderhoud uit over de laatste 4 weken: wat je gemiddeld at, min de energie in hoe je trendgewicht veranderde. Het wordt gemengd met deze factor, en telt volledig na 28 complete dagen. Het verschuift hooguit 150 kcal per week, zodat één rare week je doel niet omgooit.',
                )}
              </p>
              <p>
                {t(
                  'Until then, if your weight moves differently from your pace for a few weeks (while you log everything), adjust this factor a step: 0.1 is about 150–200 kcal a day for most people.',
                  'Tot die tijd: beweegt je gewicht een paar weken anders dan je tempo (terwijl je alles logt), schuif deze factor dan een stap: 0,1 is voor de meeste mensen ongeveer 150–200 kcal per dag.',
                )}
              </p>
            </>
          }
        />
        <ul className="guide" aria-label={t('Guide for activity outside training', 'Wijzer voor activiteit buiten training')}>
          {NEAT_GUIDE().map((g, i, all) => (
            <li key={g.value} className={p.neat >= g.value && (i === all.length - 1 || p.neat < all[i + 1].value) ? 'on' : ''}>
              <span className="key">{num(g.value, 2)}</span>
              <span>
                <strong>{g.label}</strong> · {g.sub}
              </span>
            </li>
          ))}
        </ul>

        <h3>{t('Training', 'Training')}</h3>
        <div className="grid-2">
          <SettingNumber
            label={t('Usual training length', 'Gebruikelijke trainingsduur')}
            unit="min"
            value={p.trainingMinutes}
            range={limits.trainingMinutes}
            onChange={(v) => set('trainingMinutes', v === null ? NaN : Math.round(v))}
            hint={t('Counts when you mark a day as a training day before you train.', 'Telt als je een dag als trainingsdag markeert voordat je traint.')}
            more={
            <>
              <p>
                {t(
                  'A workout from Open Strength counts with its real length instead, also one still going (with the minutes so far). This length is only for days you mark as “Training today” yourself.',
                  'Een training uit Open Strength telt in plaats daarvan met de echte duur, ook een die nog loopt (met de minuten tot nu toe). Deze duur is alleen voor dagen die je zelf als “Training vandaag” markeert.',
                )}
              </p>
              <p>
                {t(
                  'Count the time you are really working, not the drive or the changing room. More than 2 hours does not count. Mark a day as “not a training day” and no training counts, not even from Open Strength.',
                  'Tel de tijd dat je echt bezig bent, niet de reis of de kleedkamer. Meer dan 2 uur telt niet mee. Markeer je een dag als “geen trainingsdag”, dan telt er geen training, ook niet uit Open Strength.',
                )}
              </p>
            </>
          }
          />
          <SettingNumber
            label={t('Intensity', 'Intensiteit')}
            unit="MET"
            value={p.metStrength}
            range={limits.metStrength}
            digits={1}
            onChange={(v) => set('metStrength', v ?? NaN)}
            hint={t('Strength training is about 5; circuit training 6–8.', 'Krachttraining is ongeveer 5; circuittraining 6–8.')}
            more={
            <>
              <p>
                {t(
                  'MET says how many times your resting energy an activity costs. Some values from the Compendium of Physical Activities: light strength training 3.5, hard strength training 5–6, circuit training 8, cycling at an easy pace 4, running at 10 km/h about 10.',
                  'MET zegt hoeveel keer je ruststofwisseling een activiteit kost. Een paar waarden uit het Compendium of Physical Activities: lichte krachttraining 3,5, zware krachttraining 5–6, circuittraining 8, rustig fietsen 4, hardlopen op 10 km/u ongeveer 10.',
                )}
              </p>
              <p>
                {t(
                  'Long rests between sets bring the average down: with a lot of rest, 3.5–4 is closer to the truth.',
                  'Lange pauzes tussen sets halen het gemiddelde omlaag: met veel rust zit 3,5–4 dichter bij de waarheid.',
                )}
              </p>
            </>
          }
          />
        </div>
        <SettingNumber
          label={t('Count training energy', 'Trainingsenergie meetellen')}
          unit="%"
          value={p.workoutEnergyShare}
          range={limits.workoutEnergyShare}
          onChange={(v) => set('workoutEnergyShare', v === null ? NaN : Math.round(v))}
          effect={t(
            `A 45-minute workout at MET 5 for someone of 80 kg burns (5 − 1) × 80 × 0.75 = 240 kcal; ${p.workoutEnergyShare} % of it is ${Math.round(2.4 * p.workoutEnergyShare)} kcal extra on that day.`,
            `Een training van 45 minuten op MET 5 voor iemand van 80 kg verbruikt (5 − 1) × 80 × 0,75 = 240 kcal; ${p.workoutEnergyShare} % daarvan is ${Math.round(2.4 * p.workoutEnergyShare)} kcal extra op die dag.`,
          )}
          hint={t(
            'How much of what a workout burns you get to eat back on that day.',
            'Hoeveel van wat een training verbruikt je op die dag terug mag eten.',
          )}
          more={
            <>
              <p>
                {t(
                  'A workout counts as (MET − 1) × your weight × hours, up to 2 hours. The “− 1” is the resting energy you would have burned anyway, so nothing is counted twice.',
                  'Een training telt als (MET − 1) × je gewicht × uren, tot 2 uur. De “− 1” is de ruststofwisseling die je toch al verbrandde, dus niets telt dubbel.',
                )}
              </p>
              <p>
                {t(
                  'Below 100 % gives a margin if you think your workouts burn less than the estimate; 0 % keeps training days the same as rest days.',
                  'Onder de 100 % geeft marge als je denkt dat je trainingen minder verbruiken dan de schatting; 0 % houdt trainingsdagen gelijk aan rustdagen.',
                )}
              </p>
            </>
          }
        />
        <StrengthStatus>
          <label className="row" style={{ gap: 12 }}>
            <input type="checkbox" checked={p.countActivities} onChange={(e) => set('countActivities', e.target.checked)} />
            <span>{t('Count cycling, running and other activities too', 'Tel fietsen, hardlopen en andere activiteiten ook mee')}</span>
          </label>
          <Help
            hint={t(
              'What you log in Open Strength adds its energy to that day’s target. Walks and steps don’t: they are in your activity outside training.',
              'Wat je in Open Strength logt, komt met zijn energie bij het doel van die dag. Wandelen en stappen niet: die zitten in je activiteit buiten training.',
            )}
            more={
              <>
                <p>
                  {t(
                    'It counts as (MET − 1) × your weight × hours, with the MET from Open Strength and the share above. 40 minutes of cycling to work (MET 6.8) at 80 kg is 309 kcal.',
                    'Het telt als (MET − 1) × je gewicht × uren, met de MET uit Open Strength en het percentage hierboven. 40 minuten naar je werk fietsen (MET 6,8) is bij 80 kg 309 kcal.',
                  )}
                </p>
                <p>
                  {t(
                    'So leave cycling and sports out of the factor for activity outside training. Your own maintenance, worked out from your data, leaves them out by itself, so nothing is counted twice. Days before this week keep the target they had.',
                    'Laat fietsen en sport dus buiten de factor voor activiteit buiten training. Je eigen onderhoud, berekend uit je gegevens, laat ze er vanzelf uit, dus niets telt dubbel. Dagen vóór deze week houden het doel dat ze hadden.',
                  )}
                </p>
              </>
            }
          />
        </StrengthStatus>
      </section>

      {/* Your goal: the phase, its pace, or your own target, and how far below the BMR it may go. */}
      <section className="section stack" aria-label={t('Goal', 'Doel')}>
        <h2>{t('Goal', 'Doel')}</h2>
        <div className="seg">
          {(['cut', 'maintain', 'bulk'] as Phase[]).map((ph) => (
            <button key={ph} type="button" aria-pressed={p.phase === ph} onClick={() => choosePhase(ph)}>
              {{ cut: t('Lose fat', 'Afvallen'), maintain: t('Maintain', 'Op gewicht'), bulk: t('Build', 'Aankomen') }[ph]}
            </button>
          ))}
        </div>
        <p className="faint small" style={{ margin: 0 }}>
          {
            {
              cut: t('Your target is your maintenance minus what your pace takes off.', 'Je doel is je onderhoud min wat je tempo eraf haalt.'),
              maintain: t('Your target is your maintenance: nothing is added or taken off.', 'Je doel is je onderhoud: er gaat niets af of bij.'),
              bulk: t('Your target is your maintenance plus what your pace adds.', 'Je doel is je onderhoud plus wat je tempo erbij doet.'),
            }[p.phase]
          }
        </p>
        <Help
          more={
          <>
            <p>
              {t(
                'Lose fat: a deficit set by your pace; protein goes up to 2.0 g per kg automatically, to keep your muscle while you lose.',
                'Afvallen: een tekort dat je tempo bepaalt; eiwit gaat automatisch naar 2,0 g per kg, om je spieren te houden terwijl je afvalt.',
              )}
            </p>
            <p>
              {t(
                'Maintain: no deficit or surplus. Once the app knows your own maintenance, your target follows what you really burn.',
                'Op gewicht: geen tekort of overschot. Zodra de app je eigen onderhoud kent, volgt je doel wat je echt verbruikt.',
              )}
            </p>
            <p>
              {t(
                'Build: a small surplus to gain muscle. Faster than 0.5 % a week mostly adds fat. Open Strength, when linked, reads your phase too.',
                'Aankomen: een klein overschot om spier op te bouwen. Sneller dan 0,5 % per week zet vooral vet aan. Open Strength leest je fase ook, als het gekoppeld is.',
              )}
            </p>
          </>
          }
        />
        {p.phase !== 'maintain' && (
          <SettingNumber
            label={t('Pace', 'Tempo')}
            unit={t('% of body weight per week', '% van je gewicht per week')}
            unitInRange={false}
            value={p.ratePctPerWeek}
            range={{ min: limits.ratePctPerWeek.min, max: limits.ratePctPerWeekByPhase[p.phase] }}
            digits={2}
            onChange={(v) => set('ratePctPerWeek', v ?? NaN)}
            effect={
              p.weightKg
                ? t(
                    `That is ${kg((p.ratePctPerWeek / 100) * p.weightKg)} kg a week${whatIf?.target ? `, ${Math.abs(whatIf.target.phaseAdjust)} kcal a day ${p.phase === 'cut' ? 'less' : 'more'}` : ''}.`,
                    `Dat is ${kg((p.ratePctPerWeek / 100) * p.weightKg)} kg per week${whatIf?.target ? `, ${Math.abs(whatIf.target.phaseAdjust)} kcal per dag ${p.phase === 'cut' ? 'minder' : 'meer'}` : ''}.`,
                  )
                : null
            }
            hint={
              p.phase === 'cut'
                ? t('0.5 % is a steady pace that keeps your strength; 0.75–1 % is fast.', '0,5 % is een rustig tempo waarbij je je kracht houdt; 0,75–1 % is snel.')
                : t('0.25 % keeps the fat you gain low; 0.5 % is fast.', '0,25 % houdt de vetaanwas laag; 0,5 % is snel.')
            }
            more={
              <p>
                {t(
                  `1 kg of body weight is about 7700 kcal, so the change a day is pace × weight × 7700 / 7. The pace goes up to ${num(limits.ratePctPerWeekByPhase.cut, 2)} % a week when losing and ${num(limits.ratePctPerWeekByPhase.bulk, 2)} % when building. A faster pace can bring your target below your resting energy; how far that may go is set below.`,
                  `1 kg lichaamsgewicht is ongeveer 7700 kcal, dus de verandering per dag is tempo × gewicht × 7700 / 7. Het tempo gaat tot ${num(limits.ratePctPerWeekByPhase.cut, 2)} % per week bij afvallen en ${num(limits.ratePctPerWeekByPhase.bulk, 2)} % bij aankomen. Een hoger tempo kan je doel onder je ruststofwisseling brengen; hoe ver dat mag, stel je hieronder in.`,
                )}
              </p>
            }
          />
        )}
        <div className="field">
          <span>{t('Calorie target', 'Caloriedoel')}</span>
          <div className="seg">
            <button type="button" aria-pressed={p.kcalOverride === null} onClick={() => set('kcalOverride', null)}>
              {t('Worked out', 'Berekend')}
            </button>
            <button type="button" aria-pressed={p.kcalOverride !== null} onClick={() => set('kcalOverride', p.kcalOverride ?? whatIf?.target?.restKcal ?? 2000)}>
              {t('My own', 'Zelf instellen')}
            </button>
          </div>
          <Help
            hint={t(
              'Worked out: maintenance plus your pace. My own: a fixed number for a rest day, for example from a dietitian.',
              'Berekend: onderhoud plus je tempo. Zelf instellen: een vast getal voor een rustdag, bijvoorbeeld van een diëtist.',
            )}
            more={
            <>
              <p>
                {t(
                  'With your own target, your weight, activity and pace no longer change the number; the app still works out your maintenance, and the energy balance on Today and in the diary stays measured against what you really burn.',
                  'Met een eigen doel veranderen je gewicht, activiteit en tempo het getal niet meer; de app rekent je onderhoud nog wel uit, en de energiebalans op Vandaag en in het dagboek blijft gemeten tegen wat je echt verbruikt.',
                )}
              </p>
              <p>
                {t(
                  'Worked out is the better choice when you weigh yourself regularly: it follows your weight and, later, your own maintenance.',
                  'Berekend is de betere keus als je je regelmatig weegt: het volgt je gewicht en, later, je eigen onderhoud.',
                )}
              </p>
            </>
          }
          />
        </div>
        {p.kcalOverride !== null && (
          <SettingNumber
            label={t('My target on a rest day', 'Mijn doel op een rustdag')}
            unit="kcal"
            value={p.kcalOverride}
            range={limits.kcalOverride}
            onChange={(v) => set('kcalOverride', v === null ? NaN : Math.round(v))}
            hint={t(
              'Replaces maintenance plus your pace. Training days, higher days and making up for other days still apply, and the macros follow it.',
              'Vervangt onderhoud plus je tempo. Trainingsdagen, hogere dagen en verrekenen met andere dagen blijven gelden, en de macro’s volgen het.',
            )}
            more={
            <>
              <p>
                {t(
                  'Fill in what you eat on a day without training: training days get their training energy on top.',
                  'Vul in wat je eet op een dag zonder training: trainingsdagen krijgen hun trainingsenergie erbovenop.',
                )}
              </p>
              <p>
                {t(
                  'Below your resting energy is allowed, with a note on Today. When it is below the floor set under “At most below your resting energy”, your own target is the floor: lower days and making up for other days don’t go below it.',
                  'Onder je ruststofwisseling mag, met een melding op Vandaag. Ligt het onder de grens bij “Maximaal onder je ruststofwisseling”, dan is je eigen doel de ondergrens: lagere dagen en verrekenen gaan er niet onder.',
                )}
              </p>
            </>
          }
          />
        )}
        <SettingNumber
          label={t('At most below your resting energy (BMR)', 'Maximaal onder je ruststofwisseling (BMR)')}
          unit="kcal"
          value={p.maxBelowBmrKcal}
          range={limits.maxBelowBmrKcal}
          onChange={(v) => set('maxBelowBmrKcal', v === null ? NaN : Math.round(v))}
          effect={
            whatIf?.target &&
            (p.maxBelowBmrKcal === 0
              ? t(
                  `Your resting energy is ${whatIf.target.bmr} kcal; your target doesn’t go below it.`,
                  `Je ruststofwisseling is ${whatIf.target.bmr} kcal; je doel gaat daar niet onder.`,
                )
              : t(
                  `Your resting energy is ${whatIf.target.bmr} kcal, so your target goes no lower than ${whatIf.target.bmr - p.maxBelowBmrKcal} kcal (before training).`,
                  `Je ruststofwisseling is ${whatIf.target.bmr} kcal, dus je doel gaat niet lager dan ${whatIf.target.bmr - p.maxBelowBmrKcal} kcal (vóór training).`,
                ))
          }
          hint={t(
            '0 means never below it. Your pace, lower days and making up for other days stop at this floor; training comes on top.',
            '0 betekent nooit eronder. Je tempo, lagere dagen en verrekenen met andere dagen stoppen bij deze grens; training komt erbovenop.',
          )}
          more={
            <>
              <p>
                {t(
                  'Below your resting energy is fine for losing fat for a while, as your daily activity burns more than that. Going far below it for long is hard on your energy, your sleep and your training; then a slower pace gets you there too.',
                  'Onder je ruststofwisseling is prima om een tijd af te vallen, want je dagelijkse activiteit verbruikt meer dan dat. Lang ver eronder zitten is zwaar voor je energie, je slaap en je training; dan brengt een rustiger tempo je er ook.',
                )}
              </p>
              <p>
                {t(
                  'When the floor holds back part of what you made up for, Today says so. An own target below the floor is followed as you set it.',
                  'Als de grens een deel van wat je verrekent tegenhoudt, zegt Vandaag dat. Een eigen doel onder de grens wordt gevolgd zoals je het instelt.',
                )}
              </p>
            </>
          }
        />
      </section>

      {/* Over the week: higher days, and making up for eating more or less. */}
      <section className="section stack" aria-label={t('Over the week', 'Over de week')}>
        <h2>{t('Over the week', 'Over de week')}</h2>
        <h3>{t('Higher days', 'Hogere dagen')}</h3>
        <div className="field">
          <span>{t('Days that get more', 'Dagen die meer krijgen')}</span>
          <div className="chips wrap">
            {WEEKDAYS().map((label, i) => (
              <button key={i} type="button" aria-pressed={p.shiftDays.includes(i + 1)} disabled={!p.shiftDays.includes(i + 1) && p.shiftDays.length >= 6} onClick={() => toggleShiftDay(i + 1)}>
                {label}
              </button>
            ))}
          </div>
          <Help
            hint={t(
              'Eat more on the days you pick, such as the weekend. The other days get a bit less, so your week adds up to the same and your pace doesn’t change.',
              'Eet meer op de dagen die je kiest, zoals het weekend. De andere dagen krijgen iets minder, zodat je week hetzelfde uitkomt en je tempo niet verandert.',
            )}
            more={
            <>
              <p>
                {t(
                  'Handy for a weekend with a dinner out, or days you train hard. Example: Saturday and Sunday +300 kcal; the other five days get 120 kcal less each (300 × 2 / 5).',
                  'Handig voor een weekend met een etentje, of dagen waarop je zwaar traint. Voorbeeld: zaterdag en zondag +300 kcal; de andere vijf dagen krijgen elk 120 kcal minder (300 × 2 / 5).',
                )}
              </p>
              <p>
                {t(
                  'Pick up to 6 days; with all 7 there is nothing left to give it back. A lower day doesn’t go below your floor; then the week comes out a little higher.',
                  'Kies hoogstens 6 dagen; met alle 7 is er niets meer om het van terug te halen. Een lagere dag gaat niet onder je ondergrens; dan komt de week iets hoger uit.',
                )}
              </p>
            </>
          }
          />
        </div>
        {p.shiftDays.length > 0 && (
          <SettingNumber
            label={t('Extra on those days', 'Extra op die dagen')}
            unit="kcal"
            value={p.shiftKcal}
            range={limits.shiftKcal}
            onChange={(v) => set('shiftKcal', v === null ? NaN : Math.round(v))}
            effect={
              p.shiftKcal > 0 &&
              t(
                `${p.shiftDays.length} day${p.shiftDays.length === 1 ? '' : 's'} +${p.shiftKcal} kcal; the other ${7 - p.shiftDays.length} days get ${Math.round((p.shiftKcal * p.shiftDays.length) / (7 - p.shiftDays.length))} kcal less each.`,
                `${p.shiftDays.length} dag${p.shiftDays.length === 1 ? '' : 'en'} +${p.shiftKcal} kcal; de andere ${7 - p.shiftDays.length} dagen krijgen elk ${Math.round((p.shiftKcal * p.shiftDays.length) / (7 - p.shiftDays.length))} kcal minder.`,
              )
            }
            hint={t('What each higher day gets on top of its target.', 'Wat elke hogere dag bovenop zijn doel krijgt.')}
            more={
            <>
              <p>
                {t(
                  'The more days and the higher the extra, the more the other days give up: 2 days of +600 means 240 kcal less on each of the other 5. Keep the lower days easy to stick to.',
                  'Hoe meer dagen en hoe hoger het extra, hoe meer de andere dagen inleveren: 2 dagen +600 betekent 240 kcal minder op elk van de andere 5. Houd de lagere dagen goed vol te houden.',
                )}
              </p>
            </>
          }
          />
        )}

        <h3>{t('Make up for eating more or less', 'Meer of minder eten verrekenen')}</h3>
        <div className="field">
          <div className="list" role="radiogroup" aria-label={t('Make up for eating more or less', 'Meer of minder eten verrekenen')}>
            {CARRY_MODES().map((o) => (
              <button key={o.value} type="button" className="list-row" role="radio" aria-checked={p.carryMode === o.value} onClick={() => set('carryMode', o.value)}>
                <div className="grow">
                  <div className="title">{o.label}</div>
                  <div className="sub">{o.sub}</div>
                </div>
                <span className={`radio${p.carryMode === o.value ? ' on' : ''}`} aria-hidden="true" />
              </button>
            ))}
          </div>
          <Help
            hint={t(
              'Only days you ticked as complete in the diary count. Today shows what came along and why.',
              'Alleen dagen die je in het dagboek als compleet hebt aangevinkt, tellen mee. Vandaag laat zien wat er meekwam en waarom.',
            )}
            more={
              <>
                <p>
                  {t(
                    'Next day: what you ate over or under a day’s target moves the day after. It chains: the day after is measured against the target it was shown, so it evens out.',
                    'Volgende dag: wat je boven of onder het doel van een dag at, verschuift de dag erna. Het gaat door: de dag erna wordt gemeten tegen het doel dat hij kreeg, zodat het uitmiddelt.',
                  )}
                </p>
                <p>
                  {t(
                    'Weekly average: what you ate over or under so far this week is spread over the days left, so the week averages out to your target. Every Monday starts fresh, so Sunday is not made up for.',
                    'Weekgemiddelde: wat je deze week tot nu toe boven of onder je doelen at, wordt verdeeld over de resterende dagen, zodat de week uitkomt op je doel. Elke maandag begint opnieuw, dus zondag wordt niet verrekend.',
                  )}
                </p>
              </>
            }
          />
        </div>
        {p.carryMode !== 'off' && (
          <SettingNumber
            label={p.carryMode === 'day' ? t('At most to the next day', 'Hoogstens naar de volgende dag') : t('At most a day', 'Hoogstens per dag')}
            unit="kcal"
            value={p.carryMaxKcal}
            range={limits.carryMaxKcal}
            onChange={(v) => set('carryMaxKcal', v === null ? NaN : Math.round(v))}
            effect={
              p.carryMode === 'day'
                ? t(
                    `Target 1800 and you eat 2400: the next day gets ${Math.min(600, p.carryMaxKcal)} kcal less (${1800 - Math.min(600, p.carryMaxKcal)} kcal); eat less, and it gets more. What goes past ${p.carryMaxKcal} kcal is let go.`,
                    `Doel 1800 en je eet 2400: de volgende dag krijg je ${Math.min(600, p.carryMaxKcal)} kcal minder (${1800 - Math.min(600, p.carryMaxKcal)} kcal); eet je minder, dan krijg je meer. Wat boven ${p.carryMaxKcal} kcal uitkomt, laten we gaan.`,
                  )
                : t(
                    `Eat 600 kcal more on Monday, and the six days after get ${Math.min(100, p.carryMaxKcal)} kcal less each; at most ${p.carryMaxKcal} kcal a day either way.`,
                    `Eet je maandag 600 kcal meer, dan krijgen de zes dagen erna elk ${Math.min(100, p.carryMaxKcal)} kcal minder; maximaal ${p.carryMaxKcal} kcal per dag omhoog of omlaag.`,
                  )
            }
            hint={t(
              'The most one day’s target moves, up or down. A low limit keeps days steady; a high one makes up faster.',
              'Hoeveel het doel van één dag hoogstens omhoog of omlaag gaat. Een lage grens houdt dagen rustig; een hoge verrekent sneller.',
            )}
            more={
            <>
              <p>
                {t(
                  'The limit works both ways: eat 1000 kcal less with a limit of 300 and the next day gets only 300 more. What goes past it is let go, so one big day doesn’t follow you for a week.',
                  'De grens werkt beide kanten op: eet je 1000 kcal minder met een grens van 300, dan krijgt de volgende dag maar 300 meer. Wat erboven uitkomt, laten we gaan, zodat één grote dag je niet een week achtervolgt.',
                )}
              </p>
              <p>
                {t(
                  'Making up can’t take a day below your floor (resting energy minus what you allow below it); Today then says not all of it applied.',
                  'Verrekenen kan een dag niet onder je ondergrens brengen (ruststofwisseling min wat je eronder toestaat); Vandaag zegt dan dat niet alles eraf ging.',
                )}
              </p>
            </>
          }
          />
        )}
      </section>

      {/* What the settings above give today, worked out by the server's target engine before you save. */}
      <section className="section panel what-if" aria-label={t('Your target with these settings', 'Je doel met deze instellingen')} aria-live="polite">
        <h3 style={{ margin: 0 }}>{t('Your target today with these settings', 'Je doel vandaag met deze instellingen')}</h3>
        {whatIf?.target ? (
          <>
            <div className="big">{whatIf.target.kcal} kcal</div>
            <dl>
              <dt>{t('Resting energy (BMR)', 'Ruststofwisseling (BMR)')}</dt>
              <dd>{whatIf.target.bmr} kcal</dd>
              <dt>{whatIf.target.baseSource === 'adaptive' ? t('Maintenance (from your data)', 'Onderhoud (uit je gegevens)') : t('Maintenance without training', 'Onderhoud zonder training')}</dt>
              <dd>{whatIf.target.base} kcal</dd>
              {whatIf.target.phaseAdjust !== 0 && (
                <>
                  <dt>{t('Pace', 'Tempo')}</dt>
                  <dd>{signed(whatIf.target.phaseAdjust)} kcal</dd>
                </>
              )}
              <dt>{t('Rest-day target', 'Doel op een rustdag')}</dt>
              <dd>{whatIf.target.restKcal} kcal</dd>
              {whatIf.target.workoutKcal > 0 && (
                <>
                  <dt>{t('Training today', 'Training vandaag')}</dt>
                  <dd>{signed(whatIf.target.workoutKcal)} kcal</dd>
                </>
              )}
              <dt>{t('Protein · carbs · fat', 'Eiwit · koolhydraten · vet')}</dt>
              <dd>
                {whatIf.target.proteinG} · {whatIf.target.carbsG} · {whatIf.target.fatG} g
              </dd>
            </dl>
            <details className="why small">
              <summary>{t('How it is built, step by step', 'Hoe het is opgebouwd, stap voor stap')}</summary>
              <ol className="setting-more" style={{ paddingLeft: 18 }}>
                {whatIf.target.steps.map((s) => (
                  <li key={s.id}>{s.text}</li>
                ))}
              </ol>
            </details>
            <p className="faint small" style={{ margin: 0 }}>
              {dirty
                ? t('Not saved yet: save to use these settings.', 'Nog niet opgeslagen: sla op om deze instellingen te gebruiken.')
                : t('Includes what came along from earlier days and today’s training, if any.', 'Inclusief wat er van eerdere dagen meekwam en de training van vandaag, als die er is.')}
            </p>
          </>
        ) : (
          <p className="faint small" style={{ margin: 0 }}>
            {invalid.length
              ? t('Fix the settings marked in red to see your target.', 'Verbeter de rood gemarkeerde instellingen om je doel te zien.')
              : t('Fill in sex, age, height and weight to see your target.', 'Vul geslacht, leeftijd, lengte en gewicht in om je doel te zien.')}
          </p>
        )}
      </section>

      {/* Macros: protein from your weight, fat a floor, carbs the rest; or your own split in %. */}
      <section className="section stack" aria-label={t('Macros', 'Macro’s')}>
        <h2>{t('Macros', 'Macro’s')}</h2>
        <div className="seg" role="group" aria-label={t('How the macros are set', 'Hoe de macro’s worden bepaald')}>
          <button type="button" aria-pressed={p.macroSplit === null} onClick={() => set('macroSplit', null)}>
            {t('From my weight', 'Vanuit mijn gewicht')}
          </button>
          <button type="button" aria-pressed={p.macroSplit !== null} onClick={() => p.macroSplit === null && startSplit()}>
            {t('My own split (%)', 'Eigen verhouding (%)')}
          </button>
        </div>
        {p.macroSplit !== null && (
          <MacroSplitFields value={p.macroSplit} onChange={(m) => set('macroSplit', m)} range={limits.macroPct} target={lastTarget} weightKg={p.weightKg} />
        )}
        {p.macroSplit === null && (
          <>
            <p className="faint small" style={{ margin: 0 }}>
              {t(
                'Protein comes from your body weight, fat is at least 25 % of your calories, and carbohydrates get the rest.',
                'Eiwit volgt uit je lichaamsgewicht, vet is minstens 25 % van je calorieën, en koolhydraten krijgen de rest.',
              )}
            </p>
            <div className="field">
              <span>{t('Protein', 'Eiwit')}</span>
              <div className="seg">
                <button type="button" aria-pressed={p.proteinGPerKg === null} onClick={() => set('proteinGPerKg', null)}>
                  {t('Automatic', 'Automatisch')} ({num(p.phase === 'cut' ? 2 : 1.8, 1)} g/kg)
                </button>
                <button type="button" aria-pressed={p.proteinGPerKg !== null} onClick={() => set('proteinGPerKg', p.proteinGPerKg ?? (p.phase === 'cut' ? 2 : 1.8))}>
                  {t('My own', 'Zelf instellen')}
                </button>
              </div>
              <Help
                hint={t(
                  'Automatic is 2.0 g per kg when losing fat (to keep your muscle) and 1.8 g otherwise.',
                  'Automatisch is 2,0 g per kg bij afvallen (om je spieren te houden) en anders 1,8 g.',
                )}
                more={
                <>
                  <p>
                    {t(
                      'Protein (4 kcal a gram) comes off your target first, then fat, and carbohydrates get what is left. It uses your weight of that day, so it follows as you lose or gain.',
                      'Eiwit (4 kcal per gram) gaat eerst van je doel af, dan vet, en koolhydraten krijgen wat overblijft. Het gebruikt je gewicht van die dag, dus het beweegt mee als je afvalt of aankomt.',
                    )}
                  </p>
                </>
              }
              />
            </div>
            {p.proteinGPerKg !== null && (
              <SettingNumber
                label={t('Protein per kg body weight', 'Eiwit per kg lichaamsgewicht')}
                unit="g"
                value={p.proteinGPerKg}
                range={limits.proteinGPerKg}
                digits={1}
                onChange={(v) => set('proteinGPerKg', v ?? NaN)}
                effect={p.weightKg ? t(`At ${kg(p.weightKg)} kg that is ${Math.round(p.proteinGPerKg * p.weightKg)} g a day.`, `Bij ${kg(p.weightKg)} kg is dat ${Math.round(p.proteinGPerKg * p.weightKg)} g per dag.`) : null}
                hint={t('1.6–2.2 g per kg is the usual range for strength training.', '1,6–2,2 g per kg is gebruikelijk bij krachttraining.')}
                more={
                <>
                  <p>
                    {t(
                      'More protein leaves fewer carbohydrates for the same calories. With a lot of body fat, grams per kg of body weight run high; a lower number (such as 1.6) is then usually enough.',
                      'Meer eiwit laat minder koolhydraten over bij dezelfde calorieën. Met veel lichaamsvet komt gram per kg lichaamsgewicht hoog uit; een lager getal (zoals 1,6) is dan meestal genoeg.',
                    )}
                  </p>
                </>
              }
              />
            )}
            <label className="row" style={{ gap: 12 }}>
              <input type="checkbox" checked={p.carbCycling} onChange={(e) => set('carbCycling', e.target.checked)} />
              <span>{t('Extra energy on training days goes to carbohydrates', 'Extra energie op trainingsdagen gaat naar koolhydraten')}</span>
            </label>
            <Help
              hint={t(
                'On: what training adds goes to carbohydrates, the fuel for training. Off: it is shared out over fat and carbohydrates like the rest of the day.',
                'Aan: wat training toevoegt, gaat naar koolhydraten, de brandstof voor training. Uit: het wordt over vet en koolhydraten verdeeld zoals de rest van de dag.',
              )}
              more={
              <>
                <p>
                  {t(
                    'Example, a workout of 240 kcal: on, 60 g carbohydrates extra; off, 7 g fat and 45 g carbohydrates extra (a quarter fat, the rest carbohydrates).',
                    'Voorbeeld, een training van 240 kcal: aan, 60 g koolhydraten extra; uit, 7 g vet en 45 g koolhydraten extra (een kwart vet, de rest koolhydraten).',
                  )}
                </p>
                <p>
                  {t(
                    'Fat (9 kcal a gram) is at least 25 % of your rest-day calories, enough for your hormones; protein stays the same on every day.',
                    'Vet (9 kcal per gram) is minstens 25 % van je calorieën op een rustdag, genoeg voor je hormonen; eiwit is elke dag hetzelfde.',
                  )}
                </p>
              </>
              }
            />
          </>
        )}
      </section>

      {/* The diary: its meals, a target per meal, reminders and fasting. */}
      <section className="section stack" aria-label={t('Meals', 'Maaltijden')}>
        <h2>{t('Meals', 'Maaltijden')}</h2>
        {!isNew && meals.data && <MealsSection meals={meals.data} setMeals={meals.setData} onDeleted={mealDeleted} />}
        <label className="row" style={{ gap: 12 }}>
          <input type="checkbox" checked={p.suggestions} onChange={(e) => set('suggestions', e.target.checked)} />
          <span>{t('Suggest what I usually eat in a meal', 'Suggesties tonen van wat ik vaak eet bij een maaltijd')}</span>
        </label>
        <p className="faint small" style={{ margin: 0 }}>
          {t(
            'Found in your own diary of the last 6 weeks (no AI): foods you logged in a meal on at least 3 days and on a third of them, or on the same weekday for the last weeks, with the amount you usually take. Tap one in the diary to log it.',
            'Gevonden in je eigen dagboek van de laatste 6 weken (zonder AI): producten die je bij een maaltijd op minstens 3 dagen en een derde van die dagen logde, of de laatste weken op dezelfde weekdag, met de hoeveelheid die je meestal neemt. Tik er een aan in het dagboek om hem te loggen.',
          )}
        </p>
        <section className="stack" aria-label={t('Per meal', 'Per maaltijd')}>
        <div className="spread">
          <h3>{t('Target per meal', 'Doel per maaltijd')}</h3>
          {p.mealShares.length > 0 ? (
            <button type="button" className="link-btn" onClick={() => set('mealShares', [])}>
              {t('Clear', 'Wissen')}
            </button>
          ) : (
            <button type="button" className="link-btn" onClick={suggestShares}>
              {t('Use a usual split', 'Gebruikelijke verdeling')}
            </button>
          )}
        </div>
        <div className="grid-2">
          {shownMeals.map((m) => (
            <NumberField key={m.id} label={m.name} suffix="%" digits={0} value={shareOf(m.id)} onChange={(v) => setShare(m.id, v)} />
          ))}
        </div>
        <p className={`small ${p.mealShares.length && sharesTotal !== 100 ? 'error' : 'faint'}`} style={{ margin: 0 }}>
          {p.mealShares.length
            ? t(`Total ${sharesTotal} % (has to be 100 %). The diary then shows a target per meal.`, `Totaal ${sharesTotal} % (moet 100 % zijn). Het dagboek toont dan een doel per maaltijd.`)
            : t('Optional: split your day’s target over the meals, and the diary shows a target per meal.', 'Optioneel: verdeel je dagdoel over de maaltijden, dan toont het dagboek een doel per maaltijd.')}
        </p>
        <Help
          more={
          <>
            <p>
              {t(
                'Each meal gets its share of that day’s target, so on a training day or a higher day every meal gets more. A hidden meal’s share is spread over the others.',
                'Elke maaltijd krijgt zijn deel van het doel van die dag, dus op een trainingsdag of hogere dag krijgt elke maaltijd meer. Het deel van een verborgen maaltijd wordt over de andere verdeeld.',
              )}
            </p>
            <p>
              {t(
                'The usual split is breakfast 25 %, lunch 35 %, dinner 30 % and snacks 10 %; change it to how you really eat, for example less at breakfast when you fast in the morning.',
                'De gebruikelijke verdeling is ontbijt 25 %, lunch 35 %, avondeten 30 % en tussendoortjes 10 %; pas hem aan aan hoe je echt eet, bijvoorbeeld minder bij het ontbijt als je ’s ochtends vast.',
              )}
            </p>
          </>
          }
        />
        </section>
      </section>

      {!isNew && <RemindersSection meals={shownMeals} value={p.reminders} onChange={(r) => set('reminders', r)} />}

      <section className="section stack" aria-label={t('Fasting', 'Vasten')}>
        <h2>{t('Fasting', 'Vasten')}</h2>
        <label className="row" style={{ gap: 12 }}>
          <input type="checkbox" checked={p.fasting} onChange={(e) => set('fasting', e.target.checked)} />
          <span>{t('Show the fasting timer on Today', 'Toon de vastentimer op Vandaag')}</span>
        </label>
        {p.fasting && (
          <SettingNumber
            label={t('Usual goal', 'Gebruikelijk doel')}
            unit={t('hours', 'uur')}
            value={p.fastingGoalHours}
            range={limits.fastingGoalHours}
            onChange={(v) => set('fastingGoalHours', v === null ? NaN : Math.round(v))}
            hint={t('What a new fast starts with; you can change it per fast. 16 hours is the usual 16:8.', 'Waarmee een nieuwe vast begint; je kunt het per vast aanpassen. 16 uur is het gebruikelijke 16:8.')}
            more={
            <>
              <p>
                {t(
                  'Start and end a fast on Today. You can start it back in time (when you forgot) and plan the end ahead. 12 hours is an easy start; 16:8 is the most common; 18–20 hours is for those used to it.',
                  'Start en stop een vast op Vandaag. Je kunt hem terug in de tijd starten (als je het vergat) en het einde vooruit plannen. 12 uur is een makkelijke start; 16:8 is het meest gebruikt; 18–20 uur is voor wie eraan gewend is.',
                )}
              </p>
              <p>
                {t(
                  'Fasting changes nothing in your targets: what you eat counts for the day you eat it.',
                  'Vasten verandert niets aan je doelen: wat je eet, telt voor de dag waarop je het eet.',
                )}
              </p>
            </>
          }
          />
        )}
        <p className="faint small" style={{ margin: 0 }}>
          {t('For intermittent fasting, such as 16:8. It only keeps time; your targets stay the same.', 'Voor intermittent fasting, zoals 16:8. Het houdt alleen de tijd bij; je doelen blijven hetzelfde.')}
        </p>
      </section>

      {!isNew && appSection}

      <section className={`section stack save-bar${dirty ? ' dirty' : ''}`}>
        {formError && <p className="error">{formError}</p>}
        {dirty && <p className="small muted" style={{ margin: 0 }}>{t('You have unsaved changes.', 'Je hebt niet-opgeslagen wijzigingen.')}</p>}
        <button className="btn primary big block" disabled={saving} onClick={() => void save()}>
          {t('Save', 'Opslaan')}
        </button>
      </section>
      {saved && (
        <Link className="btn block" style={{ marginTop: 10 }} to="/targets">
          {t('How your target is built', 'Hoe je doel is opgebouwd')}
        </Link>
      )}

      {/* Links with other apps, your data and the app itself: saved right away, apart from the form above. */}
      <PicnicSection />
      <DataSection />
      <AboutSection />
      <WeighInImportSheet open={importing} onClose={() => setImporting(false)} onDone={reload} />
    </main>
  );
}

/**
 * The link with Open Strength, shown with training: its status. Data goes one way: your weigh-ins and nutrition go
 * there, only your workouts come here. Loaded after the page, never blocking it.
 */
function StrengthStatus({ children }: { children: ReactNode }) {
  const { data } = useLoad(() => api.linkedStrength().catch(() => null));
  if (!data) return null;
  return (
    <div className="panel small stack" style={{ gap: 6 }} aria-label="Open Strength" role="region">
      <strong>Open Strength</strong>
      <div>
        {data.status === 'ok'
          ? t('Linked: workouts count on training days.', 'Gekoppeld: trainingen tellen mee op trainingsdagen.')
          : data.status === 'unreachable'
            ? t('Open Strength is not reachable right now; mark training days yourself.', 'Open Strength is nu niet bereikbaar; markeer trainingsdagen zelf.')
            : t('Not linked. Mark training days yourself on Today.', 'Niet gekoppeld. Markeer trainingsdagen zelf op Vandaag.')}
      </div>
      {data.status !== 'off' && (
        <div className="faint">
          {t(
            'Your weight and nutrition go from here to Open Strength; your workouts, other activities and strength trend come back. Weigh yourself here.',
            'Je gewicht en voeding gaan van hier naar Open Strength; je trainingen, andere activiteiten en krachtverloop komen terug. Weeg je hier.',
          )}
        </div>
      )}
      {data.pendingWeights > 0 && <div className="faint">{t(`${data.pendingWeights} weigh-ins waiting to be sent.`, `${data.pendingWeights} wegingen wachten om verstuurd te worden.`)}</div>}
      {data.status !== 'off' && children}
    </div>
  );
}

/**
 * Picnic (optional, experimental): link your account to add products from your recent deliveries. Your password goes
 * to Picnic only; the app keeps the key Picnic hands out, never in the browser.
 */
function PicnicSection() {
  const refreshInfo = useRefreshInfo();
  const { data, setData } = useLoad(() => api.picnic().catch(() => null));
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  if (!data) return null;

  const run = async (fn: () => Promise<PicnicStatus | void>, done?: string) => {
    setBusy(true);
    try {
      const next = await fn();
      if (next) setData(next);
      if (done) toast(done);
      refreshInfo();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const login = () =>
    run(async () => {
      const s = await api.picnicLogin(email.trim(), password);
      setPassword('');
      // Picnic asks for a code: send it straight away.
      if (s.awaiting2fa) await api.picnicSend2fa('SMS');
      return s;
    });

  return (
    <section className="section stack" aria-label="Picnic">
      <h2>Picnic</h2>
      {data.linked ? (
        <>
          <p className="muted small" style={{ margin: 0 }}>
            {t(
              `Linked since ${data.linkedAt ? longDate(data.linkedAt.slice(0, 10)) : ''}. Under Add food → Picnic you find what was delivered lately.`,
              `Gekoppeld sinds ${data.linkedAt ? longDate(data.linkedAt.slice(0, 10)) : ''}. Onder Eten toevoegen → Picnic vind je wat er laatst bezorgd is.`,
            )}
          </p>
          <button className="btn block" disabled={busy} onClick={() => void run(() => api.picnicUnlink(), t('Picnic unlinked', 'Picnic ontkoppeld'))}>
            {t('Unlink Picnic', 'Picnic ontkoppelen')}
          </button>
        </>
      ) : data.awaiting2fa ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => api.picnicVerify2fa(code.trim()), t('Picnic linked', 'Picnic gekoppeld'));
          }}
        >
          <p className="muted small" style={{ margin: 0 }}>
            {t('Picnic sent you a code by text message.', 'Picnic heeft je een code per sms gestuurd.')}
          </p>
          <label className="field">
            <span>{t('Code', 'Code')}</span>
            <input className="input num" inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} />
          </label>
          <button className="btn primary block" disabled={busy || code.trim().length < 3}>
            {t('Confirm', 'Bevestigen')}
          </button>
          <button type="button" className="link-btn small" disabled={busy} onClick={() => void run(async () => void (await api.picnicSend2fa('SMS')), t('Code sent again', 'Code opnieuw verstuurd'))}>
            {t('Send the code again', 'Code opnieuw sturen')}
          </button>
        </form>
      ) : (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            void login();
          }}
        >
          <p className="muted small" style={{ margin: 0 }}>
            {t(
              'Optional and experimental: add products from your Picnic deliveries. Picnic has no official link, so this can stop working when Picnic changes its app. Your password goes to Picnic only and is not stored.',
              'Optioneel en experimenteel: producten uit je Picnic-bezorgingen toevoegen. Picnic heeft geen officiële koppeling, dus dit kan ophouden als Picnic zijn app verandert. Je wachtwoord gaat alleen naar Picnic en wordt niet bewaard.',
            )}
          </p>
          <label className="field">
            <span>{t('Picnic e-mail', 'Picnic-e-mail')}</span>
            <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label className="field">
            <span>{t('Picnic password', 'Picnic-wachtwoord')}</span>
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <button className="btn block" disabled={busy || !email.trim() || !password}>
            {t('Link Picnic', 'Picnic koppelen')}
          </button>
        </form>
      )}
    </section>
  );
}

function DataSection() {
  const fileRef = useRef<HTMLInputElement>(null);
  const nevoRef = useRef<HTMLInputElement>(null);
  const [nevoBusy, setNevoBusy] = useState(false);

  const importNevo = async (file: File) => {
    setNevoBusy(true);
    try {
      const { nevo } = await api.importNevo(file);
      toast(t(`${nevo.count} NEVO foods imported (version ${nevo.version})`, `${nevo.count} NEVO-voedingsmiddelen geïmporteerd (versie ${nevo.version})`));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setNevoBusy(false);
      if (nevoRef.current) nevoRef.current.value = '';
    }
  };

  const importFile = async (file: File) => {
    if (!confirm(t('Importing replaces all current data. Continue?', 'Importeren vervangt alle huidige gegevens. Doorgaan?'))) return;
    try {
      await api.importJson(JSON.parse(await file.text()));
      toast(t('Data imported', 'Gegevens geïmporteerd'));
      setTimeout(() => location.reload(), 600);
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <section className="section stack">
      <h2>{t('Data', 'Gegevens')}</h2>
      <p className="faint small" style={{ margin: 0 }}>
        {t(
          'Database backups happen on the server. Exports are for your own copy or to move your data.',
          'Back-ups van de database gebeuren op de server. Exports zijn voor je eigen kopie of om gegevens te verhuizen.',
        )}
      </p>
      <div className="list">
        <a className="list-row" href="/api/export/json" download>
          <div className="grow">
            <div className="title">{t('Export everything', 'Alles exporteren')}</div>
            <div className="sub">{t('JSON file with all your data (without NEVO data)', 'JSON-bestand met al je gegevens (zonder NEVO-gegevens)')}</div>
          </div>
        </a>
        <a className="list-row" href="/api/export/diary.csv" download>
          <div className="grow">
            <div className="title">{t('Export the diary as CSV', 'Dagboek exporteren als CSV')}</div>
            <div className="sub">{t('Every logged item, for spreadsheets', 'Alles wat je gelogd hebt, voor spreadsheets')}</div>
          </div>
        </a>
        <button className="list-row" onClick={() => fileRef.current?.click()}>
          <div className="grow">
            <div className="title">{t('Import from an export file', 'Importeren uit exportbestand')}</div>
            <div className="sub">{t('Replaces the current data; NEVO stays', 'Vervangt de huidige gegevens; NEVO blijft staan')}</div>
          </div>
        </button>
        <button className="list-row" disabled={nevoBusy} onClick={() => nevoRef.current?.click()}>
          <div className="grow">
            <div className="title">{nevoBusy ? t('Importing NEVO…', 'NEVO importeren…') : t('Import NEVO file', 'NEVO-bestand importeren')}</div>
            <div className="sub">{t('The CSV (or .zip) from NEVO-online, after accepting RIVM’s conditions', 'De CSV (of .zip) van NEVO-online, na het accepteren van de voorwaarden van het RIVM')}</div>
          </div>
        </button>
      </div>
      <input ref={fileRef} type="file" accept="application/json" hidden onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
      <input
        ref={nevoRef}
        type="file"
        accept=".csv,.txt,.zip,text/csv,application/zip"
        hidden
        aria-label={t('NEVO file', 'NEVO-bestand')}
        onChange={(e) => e.target.files?.[0] && void importNevo(e.target.files[0])}
      />
    </section>
  );
}

function AboutSection() {
  const info = useInfo();
  return (
    <section className="section stack">
      <h2>{t('About the app', 'Over de app')}</h2>
      <div className="list">
        <Link className="list-row" to="/ai">
          <div className="grow">
            <div className="title">{t('AI settings and usage', 'AI-instellingen en verbruik')}</div>
            <div className="sub">
              {info.aiConfigured
                ? t(`On: ${info.aiModel}`, `Aan: ${info.aiModel}`)
                : t('Off: describing or photographing meals is off, the coach shows facts', 'Uit: maaltijden beschrijven of fotograferen staat uit, de coach toont feiten')}
            </div>
          </div>
        </Link>
        <Link className="list-row" to="/recipes">
          <div className="grow">
            <div className="title">{t('My recipes', 'Mijn recepten')}</div>
          </div>
        </Link>
        <Link className="list-row" to="/saved-meals">
          <div className="grow">
            <div className="title">{t('Saved meals', 'Vaste maaltijden')}</div>
          </div>
        </Link>
        <Link className="list-row" to="/sources">
          <div className="grow">
            <div className="title">{t('Sources', 'Bronnen')}</div>
            <div className="sub">{t('Open Food Facts, NEVO and your own data', 'Open Food Facts, NEVO en je eigen gegevens')}</div>
          </div>
        </Link>
      </div>
      <div className="panel small muted stack" style={{ gap: 4 }}>
        {info.user && info.authMode !== 'none' && (
          <div>
            {t('Signed in as', 'Ingelogd als')} {info.user.name ?? info.user.username}
          </div>
        )}
        <div>
          {t('Version', 'Versie')} {versionLabel(info.version)}
        </div>
      </div>
      {info.authMode !== 'none' && (
        <button
          className="btn block"
          onClick={async () => {
            const res = await api.logout();
            location.href = res.redirect ?? '/';
          }}
        >
          {t('Sign out', 'Uitloggen')}
        </button>
      )}
    </section>
  );
}
