import { useEffect, useState } from 'react';
import { api, flushQueue, isPending, removeEntry } from '../api.ts';
import { t } from '../i18n.ts';
import { Sheet, toast } from './ui.tsx';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const items = (n: number) => (n === 1 ? 'item' : 'items');

/**
 * Deleting picked entries: only on this day (through the offline queue), or also the same food in the same meal on
 * the days after, all of them or up to a day (for undoing what was copied ahead). Shows how many go on later days.
 */
export function DeleteSheet({ open, entryIds, day, onClose, onDone }: { open: boolean; entryIds: string[]; day: string; onClose: () => void; onDone: () => void }) {
  const [scope, setScope] = useState<'day' | 'later'>('day');
  const [until, setUntil] = useState('');
  const [laterCount, setLaterCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const n = entryIds.length;

  useEffect(() => {
    if (!open) return;
    setScope('day');
    setUntil('');
    setLaterCount(null);
  }, [open]);

  // How many go on later days; asked again when the end changes.
  useEffect(() => {
    if (!open || scope !== 'later') return;
    let live = true;
    setLaterCount(null);
    void (async () => {
      try {
        await flushQueue();
        const r = await api.deleteEntries({ entryIds, later: { until: DAY.test(until) ? until : null }, dryRun: true });
        if (live) setLaterCount(r.later);
      } catch (e) {
        if (live) toast((e as Error).message);
      }
    })();
    return () => {
      live = false;
    };
  }, [open, scope, until, entryIds]);

  const submit = async () => {
    setBusy(true);
    try {
      if (scope === 'day') {
        for (const id of entryIds) await removeEntry(id, day);
        toast(t(`Deleted ${n} ${items(n)}`, `${n} ${items(n)} verwijderd`));
      } else {
        // Later days are deleted on the server, so what this device logged has to get there first.
        await flushQueue();
        if (entryIds.some(isPending)) {
          toast(t('Some items aren’t synced yet. Try again when you’re online.', 'Sommige items zijn nog niet gesynchroniseerd. Probeer het opnieuw als je online bent.'));
          return;
        }
        const r = await api.deleteEntries({ entryIds, later: { until: DAY.test(until) ? until : null } });
        toast(t(`Deleted ${r.deleted} ${items(r.deleted)}, and ${r.later} on later days`, `${r.deleted} ${items(r.deleted)} verwijderd, en ${r.later} op latere dagen`));
      }
      onDone();
      onClose();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = t(`Delete ${n} ${items(n)}`, `${n} ${items(n)} verwijderen`);
  return (
    <Sheet open={open} onClose={onClose} label={title}>
      <div className="stack">
        <h2 style={{ margin: 0 }}>{title}</h2>
        <div className="seg">
          <button type="button" aria-pressed={scope === 'day'} onClick={() => setScope('day')}>
            {t('Only this day', 'Alleen deze dag')}
          </button>
          <button type="button" aria-pressed={scope === 'later'} onClick={() => setScope('later')}>
            {t('Also later days', 'Ook latere dagen')}
          </button>
        </div>
        {scope === 'later' && (
          <>
            <label className="field">
              <span>{t('Up to and including (empty: all later days)', 'Tot en met (leeg: alle latere dagen)')}</span>
              <input className="input" type="date" min={day} value={until} onChange={(e) => setUntil(e.target.value)} />
            </label>
            <p className="faint small" style={{ margin: 0 }} aria-live="polite">
              {laterCount === null
                ? t('Counting…', 'Tellen…')
                : laterCount === 0
                  ? t('No later days have the same food in the same meal.', 'Geen latere dagen hebben hetzelfde product in dezelfde maaltijd.')
                  : t(
                      `Also ${laterCount} ${items(laterCount)} on later days: the same food in the same meal.`,
                      `Ook ${laterCount} ${items(laterCount)} op latere dagen: hetzelfde product in dezelfde maaltijd.`,
                    )}
            </p>
          </>
        )}
        <button className="btn danger block" disabled={busy || (scope === 'later' && laterCount === null)} onClick={() => void submit()}>
          {scope === 'later' && laterCount ? t(`Delete ${n + laterCount} items`, `${n + laterCount} items verwijderen`) : title}
        </button>
      </div>
    </Sheet>
  );
}
