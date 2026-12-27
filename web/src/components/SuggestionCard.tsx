import { useState } from 'react';
import type { PhaseSuggestion, TargetResponse } from '@shared/types.ts';
import { api } from '../api.ts';
import { kcal } from '../format.ts';
import { decimal, t } from '../i18n.ts';
import { toast } from './ui.tsx';

const phaseLabel = (s: PhaseSuggestion) =>
  s.phase === 'maintain'
    ? t('maintain', 'op gewicht blijven')
    : `${s.phase === 'cut' ? t('lose fat', 'afvallen') : t('build', 'aankomen')}, ${decimal(String(s.ratePctPerWeek))} % ${t('a week', 'per week')}`;

/**
 * A suggested phase or pace (from the coach, or because strength drops): never applied by itself. "Apply" lets the target engine work out the new target,
 * and only "Confirm" saves the new phase in your profile.
 */
export function SuggestionCard({ suggestion, title, onApplied }: { suggestion: PhaseSuggestion; title: string; onApplied?: () => void }) {
  const [preview, setPreview] = useState<{ now: TargetResponse; next: TargetResponse } | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const show = async () => {
    setState('busy');
    try {
      const day = (await api.info()).today;
      const [now, next] = await Promise.all([api.target(day), api.previewTarget(suggestion)]);
      setPreview({ now, next });
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setState('idle');
    }
  };
  const confirmChange = async () => {
    setState('busy');
    try {
      const { profile } = await api.profile();
      if (!profile) throw new Error(t('Set up your profile first.', 'Stel eerst je profiel in.'));
      const { updatedAt: _u, ...rest } = profile;
      await api.saveProfile({ ...rest, phase: suggestion.phase, ratePctPerWeek: suggestion.phase === 'maintain' ? rest.ratePctPerWeek : suggestion.ratePctPerWeek });
      toast(t('Your phase is changed', 'Je fase is aangepast'));
      setState('done');
      onApplied?.();
    } catch (e) {
      toast((e as Error).message);
      setState('idle');
    }
  };
  if (state === 'done') return <div className="panel small">{t(`Applied: ${phaseLabel(suggestion)}.`, `Toegepast: ${phaseLabel(suggestion)}.`)}</div>;
  return (
    <div className="panel stack suggestion" aria-label={t('Suggestion', 'Voorstel')}>
      <div className="small">
        {title}: <b>{phaseLabel(suggestion)}</b>
      </div>
      {preview ? (
        <>
          <div className="small muted">
            {preview.next.target && preview.now.target
              ? t(
                  `Your target today would go from ${kcal(preview.now.target.kcal)} to ${kcal(preview.next.target.kcal)} (worked out by the target engine).`,
                  `Je doel van vandaag gaat dan van ${kcal(preview.now.target.kcal)} naar ${kcal(preview.next.target.kcal)} (berekend door de doelberekening).`,
                )
              : t('Complete your profile to see the new target.', 'Vul je profiel aan om het nieuwe doel te zien.')}
          </div>
          <div className="grid-2">
            <button className="btn primary" disabled={state === 'busy'} onClick={() => void confirmChange()}>
              {t('Confirm', 'Bevestigen')}
            </button>
            <button className="btn" onClick={() => setPreview(null)}>
              {t('Cancel', 'Annuleren')}
            </button>
          </div>
        </>
      ) : (
        <button className="btn" disabled={state === 'busy'} onClick={() => void show()}>
          {t('Apply…', 'Toepassen…')}
        </button>
      )}
    </div>
  );
}
