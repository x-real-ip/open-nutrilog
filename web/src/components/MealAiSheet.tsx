import { useEffect, useRef, useState } from 'react';
import type { EntryInput, MealLine, MealProposal, Product } from '@shared/types.ts';
import { scale } from '@shared/nutrition.ts';
import { api, newId, saveEntry } from '../api.ts';
import { useInfo } from '../App.tsx';
import { parseNumber, previewEntry } from '../food.ts';
import { dayInText, kcal, num } from '../format.ts';
import { getLang, t } from '../i18n.ts';
import { resizePhoto } from '../photo.ts';
import { listen, speechSupported } from '../speech.ts';
import { SourceBadge } from './AddFoodSheet.tsx';
import { Sheet, toast } from './ui.tsx';

/** What a line logs: a product, the AI's own estimate, or nothing. */
type Choice = { kind: 'product'; product: Product } | { kind: 'estimate' } | { kind: 'skip' };

interface Row {
  line: MealLine;
  grams: string;
  choice: Choice;
}

function initialChoice(line: MealLine): Choice {
  if (line.candidates[0]) return { kind: 'product', product: line.candidates[0] };
  return line.estimate ? { kind: 'estimate' } : { kind: 'skip' };
}

/** kcal for a row as it would be logged. */
function rowKcal(r: Row): number {
  const g = parseNumber(r.grams) ?? 0;
  if (r.choice.kind === 'product') return scale(r.choice.product.per100, g).kcal;
  if (r.choice.kind === 'estimate' && r.line.estimate) return (r.line.estimate.kcal * g) / Math.max(1, r.line.grams);
  return 0;
}

/**
 * Describe, speak or photograph a meal. Speaking uses the browser's speech recognition where there is one, else the
 * keyboard's microphone, and then goes the way of describing. The AI lists foods and amounts, the server matches them to products here, and you
 * confirm each line (another match, another amount, the AI's estimate, or skip) before anything is logged.
 */
export function MealAiSheet({
  open,
  mode,
  day,
  mealId,
  mealName,
  onClose,
}: {
  open: boolean;
  mode: 'text' | 'voice' | 'photo';
  day: string;
  mealId: number;
  mealName: string;
  onClose: () => void;
}) {
  const info = useInfo();
  const [text, setText] = useState('');
  const [photo, setPhoto] = useState<string | null>(null);
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [listening, setListening] = useState(false);
  /** Speaking didn't work in this browser: use the keyboard's microphone. */
  const [useKeyboard, setUseKeyboard] = useState(false);
  const stopListening = useRef<() => void>(() => {});
  const byText = mode !== 'photo';

  useEffect(() => {
    if (!open) return;
    setText('');
    setPhoto(null);
    setRows(null);
    setUseKeyboard(false);
    if (mode === 'voice') startListening();
    return () => stopListening.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, mode]);

  /** Listen once; what was heard goes into the field and, when it is final, straight to the AI. */
  const startListening = () => {
    if (!speechSupported()) {
      setUseKeyboard(true);
      window.setTimeout(() => textRef.current?.focus(), 50);
      return;
    }
    setListening(true);
    let heard = '';
    stopListening.current = listen(
      getLang(),
      (words) => {
        heard = words;
        setText(words);
      },
      (error) => {
        setListening(false);
        if (error && error !== 'no-speech' && error !== 'aborted') {
          setUseKeyboard(true);
          window.setTimeout(() => textRef.current?.focus(), 50);
        } else if (heard.trim().length >= 2) void read(heard);
      },
    );
  };


  const read = async (said?: string) => {
    setBusy(true);
    try {
      const proposal: MealProposal = byText ? await api.mealFromText(said ?? text) : await api.mealFromPhoto(photo!, text);
      if (!proposal.lines.length) toast(t('No food found. Try describing it differently.', 'Geen eten gevonden. Probeer het anders te beschrijven.'));
      setRows(proposal.lines.map((line) => ({ line, grams: String(line.grams), choice: initialChoice(line) })));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const pickPhoto = async (file: File) => {
    try {
      setPhoto(await resizePhoto(file));
    } catch {
      toast(t('This photo could not be opened.', 'Deze foto kon niet worden geopend.'));
    }
  };

  const logAll = async () => {
    if (!rows) return;
    let n = 0;
    for (const r of rows) {
      const g = parseNumber(r.grams);
      if (!g || g <= 0 || r.choice.kind === 'skip') continue;
      const id = newId();
      if (r.choice.kind === 'product') {
        const p = r.choice.product;
        const input: EntryInput = { day, mealId, productId: p.id, amount: g, unit: p.unit };
        await saveEntry(input, previewEntry(id, input, p));
      } else if (r.line.estimate) {
        // The AI's estimate was for its own amount; a changed amount scales it.
        const f = g / Math.max(1, r.line.grams);
        const e = r.line.estimate;
        const k = Math.round(e.kcal * f);
        const s = (x: number | null) => (x === null ? null : Math.round(x * f * 10) / 10);
        const input: EntryInput = { day, mealId, productId: null, amount: Math.max(k, 0.1), unit: 'kcal', quick: { name: r.line.name, kcal: k, protein: s(e.protein), carbs: s(e.carbs), fat: s(e.fat), aiEstimate: true } };
        const preview = previewEntry(id, input, null);
        await saveEntry(input, { ...preview, aiEstimate: true });
      }
      n++;
    }
    const when = day === info.today ? null : dayInText(day, info.today);
    toast(when ? t(`${n} logged for ${when}`, `${n} gelogd voor ${when}`) : t(`${n} logged`, `${n} gelogd`));
    onClose();
  };

  const total = rows ? rows.reduce((a, r) => a + rowKcal(r), 0) : 0;
  const count = rows ? rows.filter((r) => r.choice.kind !== 'skip' && (parseNumber(r.grams) ?? 0) > 0).length : 0;
  const title =
    mode === 'text' ? t('Describe a meal', 'Maaltijd beschrijven') : mode === 'voice' ? t('Speak a meal', 'Maaltijd inspreken') : t('Photo of a meal', 'Foto van een maaltijd');

  return (
    <Sheet open={open} onClose={onClose} label={title} tall>
      <div className="stack">
        <h2 style={{ margin: 0 }}>{title}</h2>
        {!rows ? (
          <>
            {mode === 'photo' && (
              <>
                <p className="notice small" style={{ margin: 0 }}>
                  {t(
                    `The photo is sent to your AI provider (${info.aiModel}) to be read. Portions are estimates you can change.`,
                    `De foto wordt naar je AI-aanbieder (${info.aiModel}) gestuurd om te lezen. Porties zijn schattingen die je kunt aanpassen.`,
                  )}
                </p>
                {photo ? (
                  <img className="meal-photo" src={photo} alt={t('Your photo', 'Je foto')} />
                ) : null}
                <button className="btn block" onClick={() => fileRef.current?.click()}>
                  {photo ? t('Another photo', 'Andere foto') : t('Take or choose a photo', 'Foto maken of kiezen')}
                </button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  hidden
                  aria-label={t('Meal photo', 'Maaltijdfoto')}
                  onChange={(e) => e.target.files?.[0] && void pickPhoto(e.target.files[0])}
                />
              </>
            )}
            {mode === 'voice' && (
              <div className="stack" style={{ gap: 6 }}>
                {useKeyboard ? (
                  <p className="notice small" style={{ margin: 0 }}>
                    {t(
                      'This browser can’t turn speech into text itself. Tap the microphone on your keyboard and say what you ate, for example “two slices of wholemeal bread with cheese and an apple”.',
                      'Deze browser kan zelf geen spraak omzetten in tekst. Tik op de microfoon van je toetsenbord en zeg wat je at, bijvoorbeeld “twee sneetjes volkorenbrood met kaas en een appel”.',
                    )}
                  </p>
                ) : (
                  <button className={`btn block${listening ? ' listening' : ''}`} disabled={busy} onClick={() => (listening ? stopListening.current() : startListening())}>
                    {listening ? t('Listening… tap to stop', 'Luisteren… tik om te stoppen') : t('Speak again', 'Opnieuw inspreken')}
                  </button>
                )}
                {!useKeyboard && (
                  <span className="faint small">{t('Your browser turns speech into text (Chrome does this through Google).', 'Je browser zet spraak om in tekst (Chrome doet dat via Google).')}</span>
                )}
              </div>
            )}
            <label className="field">
              <span>{byText ? t(`What did you eat for ${mealName.toLowerCase()}?`, `Wat at je bij ${mealName.toLowerCase()}?`) : t('Note (optional)', 'Toelichting (optioneel)')}</span>
              <textarea
                ref={textRef}
                className="textarea"
                rows={byText ? 3 : 2}
                maxLength={byText ? 1000 : 500}
                placeholder={byText ? t('2 slices of wholemeal bread with cheese and an apple', '2 sneetjes volkorenbrood met kaas en een appel') : ''}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
            </label>
            <button className="btn primary big block" disabled={busy || listening || (byText ? text.trim().length < 2 : !photo)} onClick={() => void read()}>
              {busy ? t('Reading…', 'Lezen…') : t('Read', 'Lezen')}
            </button>
          </>
        ) : (
          <>
            <p className="faint small" style={{ margin: 0 }}>
              {t('Check every line: the match, the amount, or skip it. Nothing is logged until you confirm.', 'Controleer elke regel: de match, de hoeveelheid, of sla hem over. Er wordt niets gelogd tot je bevestigt.')}
            </p>
            <div className="list">
              {rows.map((r, i) => (
                <div className="list-row meal-line" key={i} aria-label={r.line.name}>
                  <div className="grow stack" style={{ gap: 8 }}>
                    <div className="spread">
                      <div className="title">{r.line.name}</div>
                      <span className="num muted">{r.choice.kind === 'skip' ? '–' : kcal(rowKcal(r))}</span>
                    </div>
                    <div className="row">
                      <input
                        className="input num"
                        style={{ maxWidth: 100, minHeight: 44 }}
                        inputMode="decimal"
                        aria-label={t(`Grams of ${r.line.name}`, `Gram ${r.line.name}`)}
                        value={r.grams}
                        onChange={(e) => setRows((rs) => rs!.map((x, j) => (j === i ? { ...x, grams: e.target.value } : x)))}
                      />
                      <span className="muted">g</span>
                    </div>
                    <div className="chips">
                      {r.line.candidates.map((p) => (
                        <button
                          key={p.id}
                          aria-pressed={r.choice.kind === 'product' && r.choice.product.id === p.id}
                          onClick={() => setRows((rs) => rs!.map((x, j) => (j === i ? { ...x, choice: { kind: 'product', product: p } } : x)))}
                        >
                          {p.name}
                          {p.brand ? ` · ${p.brand}` : ''} <SourceBadge source={p.source} />
                        </button>
                      ))}
                      {r.line.estimate && (
                        <button aria-pressed={r.choice.kind === 'estimate'} onClick={() => setRows((rs) => rs!.map((x, j) => (j === i ? { ...x, choice: { kind: 'estimate' } } : x)))}>
                          {t('AI estimate', 'AI-schatting')} · {num(r.line.estimate.kcal, 0)} kcal
                        </button>
                      )}
                      <button aria-pressed={r.choice.kind === 'skip'} onClick={() => setRows((rs) => rs!.map((x, j) => (j === i ? { ...x, choice: { kind: 'skip' } } : x)))}>
                        {t('Skip', 'Overslaan')}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <button className="btn primary big block" disabled={count === 0} onClick={() => void logAll()}>
              {t(`Log ${count} · ${kcal(total)}`, `${count} loggen · ${kcal(total)}`)}
            </button>
            <button className="btn block" onClick={() => setRows(null)}>
              {t('Start again', 'Opnieuw')}
            </button>
          </>
        )}
      </div>
    </Sheet>
  );
}
