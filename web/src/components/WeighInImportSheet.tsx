import { useMemo, useRef, useState } from 'react';
import { parseWeighIns } from '@shared/weighInImport.ts';
import { useInfo } from '../App.tsx';
import { api } from '../api.ts';
import { kg, shortDate } from '../format.ts';
import { t } from '../i18n.ts';
import { Sheet, toast } from './ui.tsx';

/**
 * A weight history from another app (FatSecret, a spreadsheet): pasted or picked as a file, read on this device, shown
 * before anything is saved, then imported in one go.
 */
export function WeighInImportSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const info = useInfo();
  const [text, setText] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseWeighIns(text, info.today), [text, info.today]);
  const { entries } = parsed;
  const sample = entries.length > 6 ? [...entries.slice(0, 3), null, ...entries.slice(-3)] : entries;

  const importAll = async () => {
    setBusy(true);
    try {
      const r = await api.importBodyWeights(entries, overwrite);
      toast(
        t(
          `Imported: ${r.added} added${r.updated ? `, ${r.updated} replaced` : ''}${r.skipped ? `, ${r.skipped} days kept` : ''}`,
          `Geïmporteerd: ${r.added} toegevoegd${r.updated ? `, ${r.updated} vervangen` : ''}${r.skipped ? `, ${r.skipped} dagen behouden` : ''}`,
        ),
      );
      setText('');
      onDone();
      onClose();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = t('Import weigh-ins', 'Wegingen importeren');
  return (
    <Sheet open={open} onClose={onClose} label={title} tall>
      <div className="stack">
        <h2 style={{ margin: 0 }}>{title}</h2>
        <p className="faint small" style={{ margin: 0 }}>
          {t(
            'Paste your weight history, or pick a CSV file. From FatSecret: open your weight history on fatsecret.com in a browser, select the list and copy it. Every line needs a date and a weight.',
            'Plak je gewichtsgeschiedenis, of kies een CSV-bestand. Uit FatSecret: open je gewichtsgeschiedenis op fatsecret.com in een browser, selecteer de lijst en kopieer hem. Elke regel heeft een datum en een gewicht nodig.',
          )}
        </p>
        <textarea
          className="textarea"
          rows={6}
          aria-label={t('Weight history', 'Gewichtsgeschiedenis')}
          placeholder={t('28 November 2026  82.4 kg', '28 november 2026  82,4 kg')}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="button" className="btn block" onClick={() => fileRef.current?.click()}>
          {t('Choose a file', 'Bestand kiezen')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.txt,text/csv,text/plain"
          hidden
          aria-label={t('Weight history file', 'Bestand met gewichtsgeschiedenis')}
          onChange={async (e) => {
            const file = e.target.files?.[0];
            if (file) setText(await file.text());
            e.target.value = '';
          }}
        />

        {text.trim() && (
          <section className="stack" aria-label={t('Preview', 'Voorbeeld')} style={{ gap: 6 }}>
            <p style={{ margin: 0 }}>
              {entries.length
                ? t(
                    `Found ${entries.length} weigh-ins, from ${shortDate(entries[0].date)} to ${shortDate(entries[entries.length - 1].date)}.`,
                    `${entries.length} wegingen gevonden, van ${shortDate(entries[0].date)} tot ${shortDate(entries[entries.length - 1].date)}.`,
                  )
                : t('No weigh-ins found yet: every line needs a date and a weight.', 'Nog geen wegingen gevonden: elke regel heeft een datum en een gewicht nodig.')}
            </p>
            {sample.length > 0 && (
              <div className="list">
                {sample.map((e, i) =>
                  e ? (
                    <div key={e.date} className="list-row">
                      <span className="grow">{shortDate(e.date)} {e.date.slice(0, 4)}</span>
                      <span className="num">{kg(e.weightKg)} kg</span>
                    </div>
                  ) : (
                    <div key={`gap-${i}`} className="list-row faint small">
                      …
                    </div>
                  ),
                )}
              </div>
            )}
            {(parsed.skipped > 0 || parsed.duplicates > 0) && (
              <p className="faint small" style={{ margin: 0 }}>
                {[
                  parsed.skipped ? t(`${parsed.skipped} lines skipped (no date and weight, or in the future)`, `${parsed.skipped} regels overgeslagen (geen datum en gewicht, of in de toekomst)`) : null,
                  parsed.duplicates ? t(`${parsed.duplicates} days twice (the first counts)`, `${parsed.duplicates} dagen dubbel (de eerste telt)`) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            )}
          </section>
        )}

        <label className="row" style={{ gap: 12 }}>
          <input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
          <span>{t('Replace days that already have a weigh-in', 'Dagen die al een weging hebben vervangen')}</span>
        </label>
        <button className="btn primary big block" disabled={busy || entries.length === 0} onClick={() => void importAll()}>
          {entries.length ? t(`Import ${entries.length} weigh-ins`, `${entries.length} wegingen importeren`) : title}
        </button>
      </div>
    </Sheet>
  );
}
