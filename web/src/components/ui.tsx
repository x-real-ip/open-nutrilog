import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { versionLabel } from '../format.ts';
import { t } from '../i18n.ts';
import { IconBack, IconCoach, IconDiary, IconProfile, IconProgress, IconToday } from './Icons.tsx';

/** Bottom tab bar on phones; a sidebar with the logo and version on wide screens (see styles.css). */
export function BottomNav({ version }: { version: string }) {
  const items = [
    { to: '/today', label: t('Today', 'Vandaag'), icon: <IconToday /> },
    { to: '/diary', label: t('Diary', 'Dagboek'), icon: <IconDiary /> },
    { to: '/progress', label: t('Progress', 'Voortgang'), icon: <IconProgress /> },
    { to: '/coach', label: t('Coach', 'Coach'), icon: <IconCoach /> },
    { to: '/profile', label: t('Profile', 'Profiel'), icon: <IconProfile /> },
  ];
  return (
    <nav className="nav" aria-label={t('Main menu', 'Hoofdmenu')}>
      <div className="nav-brand" aria-hidden="true">
        OPEN NUTRILOG <span className="version">{versionLabel(version)}</span>
      </div>
      {items.map((i) => (
        <NavLink key={i.to} to={i.to} className={({ isActive }) => (isActive ? 'active' : '')}>
          {i.icon}
          {i.label}
        </NavLink>
      ))}
    </nav>
  );
}

/**
 * Back to where you came from: one step back in the app's history, or `fallback` when the page was opened directly
 * (a link, a notification, a reload), so it never leaves the app.
 */
export function BackButton({ fallback, label }: { fallback: string; label?: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <button type="button" className="icon-btn" aria-label={label ?? t('Back', 'Terug')} onClick={() => (location.key !== 'default' ? navigate(-1) : navigate(fallback, { replace: true }))}>
      <IconBack />
    </button>
  );
}

/** The head of a page you reach from another one: a back button and the title. */
export function SubpageHead({ title, fallback }: { title: string; fallback: string }) {
  return (
    <div className="page-head" style={{ justifyContent: 'flex-start', alignItems: 'center' }}>
      <BackButton fallback={fallback} />
      <h1>{title}</h1>
    </div>
  );
}

/** Space the on-screen keyboard takes where the browser doesn't shrink the page for it (Safari on iOS). */
function keyboardInset(): number {
  const vv = window.visualViewport;
  return vv ? Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) : 0;
}

// The phone's back button (or gesture) closes an open sheet instead of leaving the page. An open sheet has one history
// entry of its own (same URL, its depth marked in the state); a sheet that can go back to the one before it (search →
// amount) has two, so back goes there first. `syncHistory` keeps the entries in step with the sheet that is open: a
// sheet closed by a tap steps back over its entries, so the next back leaves the page as expected.
const sheetStack: { level: number; back: (depth: number) => void }[] = [];
let stepping = false;
let listening = false;
const SHEET_MARK = 'nutrilogSheet';
const sheetDepth = () => Number((window.history.state as Record<string, unknown> | null)?.[SHEET_MARK] ?? 0);

function syncHistory() {
  // Stepping back is asynchronous: wait for it, onPopState then looks again.
  if (stepping) return;
  const want = sheetStack[sheetStack.length - 1]?.level ?? 0;
  const have = sheetDepth();
  if (have > want) {
    stepping = true;
    window.history.go(want - have);
  }
  for (let d = have + 1; d <= want; d++) window.history.pushState({ ...(window.history.state ?? {}), [SHEET_MARK]: d }, '');
}

function onPopState() {
  const own = stepping;
  stepping = false;
  const top = sheetStack[sheetStack.length - 1];
  const depth = sheetDepth();
  if (!own && top && depth < top.level) top.back(depth);
  else syncHistory();
}

function useBackCloses(open: boolean, onClose: () => void, onBack?: () => void) {
  const handlers = useRef({ onClose, onBack });
  handlers.current = { onClose, onBack };
  const level = onBack ? 2 : 1;
  useEffect(() => {
    if (!open) return;
    if (!listening) {
      window.addEventListener('popstate', onPopState);
      listening = true;
    }
    const entry = {
      level,
      back: (depth: number) => {
        const { onClose: close, onBack: back } = handlers.current;
        if (depth > 0 && back) back();
        else close();
      },
    };
    sheetStack.push(entry);
    syncHistory();
    return () => {
      sheetStack.splice(sheetStack.indexOf(entry), 1);
      // Once it is clear whether another sheet took over.
      window.setTimeout(syncHistory, 0);
    };
  }, [open, level]);
}

/**
 * A panel that slides up from the bottom. With the on-screen keyboard open it stays above the keyboard (the viewport
 * resizes, see index.html; Safari gets the room through --kb), keeps the focused field in view, and the page behind
 * it doesn't scroll. `tall` gives it a fixed height, so it doesn't jump while its content changes (search results).
 * With `onBack` the phone's back button goes to the sheet before this one; a tap beside the sheet still closes it.
 */
export function Sheet({ open, onClose, onBack, children, label, tall = false }: { open: boolean; onClose: () => void; onBack?: () => void; children: ReactNode; label: string; tall?: boolean }) {
  const [kb, setKb] = useState(0);
  useBackCloses(open, onClose, onBack);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  useEffect(() => {
    if (!open) return;
    const body = document.body.style;
    const before = body.overflow;
    body.overflow = 'hidden';
    const vv = window.visualViewport;
    const update = () => setKb(keyboardInset());
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    // Once the keyboard is up, bring the field you are typing in into view inside the sheet.
    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (el.matches('input, textarea')) window.setTimeout(() => el.scrollIntoView({ block: 'nearest' }), 250);
    };
    document.addEventListener('focusin', onFocus);
    return () => {
      body.overflow = before;
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      document.removeEventListener('focusin', onFocus);
      setKb(0);
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="scrim" style={kb ? ({ '--kb': `${kb}px` } as CSSProperties) : undefined} onClick={onClose}>
      <div className={`sheet${tall ? ' tall' : ''}`} role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <div className="grip" />
        {children}
      </div>
    </div>
  );
}

export function Loading() {
  return (
    <div className="center-screen">
      <div className="spinner" role="status" aria-label={t('Loading', 'Laden')} />
    </div>
  );
}

export function ErrorState({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="center-screen">
      <div className="stack" style={{ justifyItems: 'center' }}>
        <p className="error">{message}</p>
        {onRetry && (
          <button className="btn" onClick={onRetry}>
            {t('Try again', 'Opnieuw proberen')}
          </button>
        )}
      </div>
    </div>
  );
}

let toastListener: ((msg: string) => void) | null = null;
export function toast(msg: string) {
  toastListener?.(msg);
}

export function ToastHost() {
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    let timer: number | undefined;
    toastListener = (m) => {
      setMsg(m);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setMsg(null), 2800);
    };
    return () => {
      toastListener = null;
      window.clearTimeout(timer);
    };
  }, []);
  return msg ? (
    <div className="toast" role="status">
      {msg}
    </div>
  ) : null;
}

/**
 * Minimal data hook: load on mount and when `deps` change, expose reload. Only the latest load counts: flipping
 * quickly through days never shows an older day's answer that came in late.
 */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(0);
  const reload = () => {
    const n = ++latest.current;
    setLoading(true);
    setError(null);
    return loader()
      .then((d) => n === latest.current && setData(d))
      .catch((e: Error) => n === latest.current && setError(e.message))
      .finally(() => n === latest.current && setLoading(false));
  };
  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { data, error, loading, reload, setData };
}
