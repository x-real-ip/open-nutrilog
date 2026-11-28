import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import type { AppInfo, Language } from '@shared/types.ts';
import { api } from './api.ts';
import { getLang, setLang, t } from './i18n.ts';
import { BottomNav, ErrorState, Loading, ToastHost } from './components/ui.tsx';
import AiPage from './pages/AiPage.tsx';
import CoachPage from './pages/CoachPage.tsx';
import DiaryPage from './pages/DiaryPage.tsx';
import FastingPage from './pages/FastingPage.tsx';
import LoginPage from './pages/LoginPage.tsx';
import ProfilePage from './pages/ProfilePage.tsx';
import ProgressPage from './pages/ProgressPage.tsx';
import RecipePage from './pages/RecipePage.tsx';
import RecipesPage from './pages/RecipesPage.tsx';
import SavedMealsPage from './pages/SavedMealsPage.tsx';
import WeekPage from './pages/WeekPage.tsx';
import SourcesPage from './pages/SourcesPage.tsx';
import TargetsPage from './pages/TargetsPage.tsx';
import TodayPage from './pages/TodayPage.tsx';

const InfoContext = createContext<AppInfo | null>(null);
export const useInfo = () => useContext(InfoContext)!;
const RefreshInfoContext = createContext<() => void>(() => {});
/** Reload /api/info, e.g. after the profile changed. */
export const useRefreshInfo = () => useContext(RefreshInfoContext);
const SetLanguageContext = createContext<(lang: Language) => void>(() => {});
/** Switch the UI language right away; every screen remounts in the new language. */
export const useSetLanguage = () => useContext(SetLanguageContext);

export default function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  // Bumped when the language changes, so every screen remounts and reloads its text.
  const [lang, setLangState] = useState(getLang());
  const [error, setError] = useState<string | null>(null);
  // The server's version when this page loaded; another one later means a new release is out.
  const loadedVersion = useRef<string | null>(null);
  const [updateReady, setUpdateReady] = useState(false);
  const noteVersion = (i: AppInfo) => {
    if (loadedVersion.current === null) loadedVersion.current = i.version;
    else if (i.version !== loadedVersion.current) setUpdateReady(true);
  };

  const load = () => {
    setError(null);
    api
      .info()
      .then((i) => {
        noteVersion(i);
        if (i.language !== getLang()) {
          setLang(i.language);
          setLangState(i.language);
        }
        setInfo(i);
      })
      .catch((e: Error) => setError(e.message));
  };

  useEffect(() => {
    load();
    const onUnauthorized = () => setInfo((i) => (i ? { ...i, authenticated: false } : i));
    window.addEventListener('open-nutrilog:unauthorized', onUnauthorized);
    // An installed app can stay open in the background for days: when it comes back, and every half hour, look for a
    // new release (and a new day). Quietly: offline it just stays as it is.
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.serviceWorker
        ?.getRegistration()
        .then((r) => r?.update())
        .catch(() => {});
      api
        .info()
        .then((i) => {
          noteVersion(i);
          setInfo((cur) => (cur && cur.today === i.today ? cur : i));
        })
        .catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 30 * 60_000);
    return () => {
      window.removeEventListener('open-nutrilog:unauthorized', onUnauthorized);
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
    };
  }, []);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!info) return <Loading />;
  if (info.authRequired && !info.authenticated) return <LoginPage info={info} onSuccess={load} />;

  return (
    <InfoContext.Provider value={info}>
      <RefreshInfoContext.Provider value={load}>
        <SetLanguageContext.Provider
          value={(l) => {
            setLang(l);
            setLangState(l);
          }}
        >
          {updateReady && (
            <div className="update-bar" role="status">
              <span>{t('A new version is ready', 'Er is een nieuwe versie')}</span>
              <button type="button" className="btn small-btn primary" onClick={() => window.location.reload()}>
                {t('Update', 'Bijwerken')}
              </button>
            </div>
          )}
          <div className="shell with-nav">
            <Routes key={lang}>
              <Route path="/" element={info.startPage === 'diary' ? <Navigate to="/diary" replace /> : <TodayPage />} />
              <Route path="/today" element={<TodayPage />} />
              <Route path="/diary" element={<DiaryPage />} />
              <Route path="/diary/:day" element={<DiaryPage />} />
              <Route path="/progress" element={<ProgressPage />} />
              <Route path="/fasting" element={<FastingPage />} />
              <Route path="/week" element={<WeekPage />} />
              <Route path="/week/:day" element={<WeekPage />} />
              <Route path="/profile" element={<ProfilePage />} />
              <Route path="/targets" element={<TargetsPage />} />
              <Route path="/recipes" element={<RecipesPage />} />
              <Route path="/recipes/:id" element={<RecipePage />} />
              <Route path="/saved-meals" element={<SavedMealsPage />} />
              <Route path="/sources" element={<SourcesPage />} />
              <Route path="/coach" element={<CoachPage />} />
              <Route path="/ai" element={<AiPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </div>
          <BottomNav version={info.version} />
          <ToastHost />
        </SetLanguageContext.Provider>
      </RefreshInfoContext.Provider>
    </InfoContext.Provider>
  );
}
