import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { PicnicArticle, PicnicImport, Product, ProductLists, SavedMeal } from '@shared/types.ts';
import { useInfo } from '../App.tsx';
import { api } from '../api.ts';
import { servingEnergy, sourceLabel } from '../food.ts';
import { kcal } from '../format.ts';
import { t } from '../i18n.ts';
import { IconPlus, IconStar } from './Icons.tsx';
import { Sheet, toast } from './ui.tsx';

type Tab = 'recent' | 'frequent' | 'favorites' | 'mine' | 'meals' | 'picnic';

const TABS = (picnic: boolean, meals: boolean): { id: Tab; label: string }[] => [
  { id: 'frequent', label: t('Frequent', 'Vaak') },
  { id: 'recent', label: t('Recent', 'Recent') },
  ...(meals ? [{ id: 'meals' as Tab, label: t('Saved meals', 'Vaste maaltijden') }] : []),
  { id: 'favorites', label: t('Favourites', 'Favorieten') },
  { id: 'mine', label: t('My foods', 'Mijn producten') },
  ...(picnic ? [{ id: 'picnic' as Tab, label: 'Picnic' }] : []),
];

/** Your recent Picnic deliveries (when linked): tapping one reads it into a product, or a draft to complete. */
function PicnicList({
  articles,
  onLoaded,
  onPick,
  onDraft,
}: {
  /** Kept by the sheet, so coming back from a product shows them right away. */
  articles: PicnicArticle[] | null;
  onLoaded: (a: PicnicArticle[]) => void;
  onPick: (p: Product) => void;
  onDraft?: (d: NonNullable<PicnicImport['draft']>) => void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    if (articles) return;
    api
      .picnicArticles()
      .then((r) => onLoaded(r.articles))
      .catch((e: Error) => setError(e.message));
  }, []);
  const pick = async (a: PicnicArticle) => {
    setBusy(a.id);
    try {
      const r = await api.picnicImport(a.id);
      if (r.product) onPick(r.product);
      else if (onDraft) onDraft(r.draft);
      else toast(t('Picnic shows no nutrition values for this product.', 'Picnic toont geen voedingswaarden voor dit product.'));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  if (error) return <p className="error">{error}</p>;
  if (!articles) return <p className="muted">{t('Loading your Picnic deliveries…', 'Je Picnic-bezorgingen laden…')}</p>;
  if (!articles.length) return <p className="muted">{t('No delivered products found.', 'Geen bezorgde producten gevonden.')}</p>;
  return (
    <div className="list" onTouchStart={blurField}>
      {articles.map((a) => (
        <button key={a.id} className="list-row" disabled={busy !== null} onClick={() => void pick(a)}>
          <div className="grow">
            <div className="title">{a.name}</div>
            <div className="sub">
              {[a.unitQuantity, a.times > 1 ? t(`in ${a.times} deliveries`, `in ${a.times} bezorgingen`) : null].filter(Boolean).join(' · ')}{' '}
              {a.productId && <span className="badge picnic">Picnic</span>}
            </div>
          </div>
          {busy === a.id && <span className="spinner small-spinner" aria-label={t('Reading', 'Lezen')} />}
        </button>
      ))}
    </div>
  );
}

/** Your saved meals: tapping one logs all of its foods at once. */
function SavedMealList({ meals, onPick, onClose }: { meals: SavedMeal[] | null; onPick: (m: SavedMeal) => void; onClose: () => void }) {
  if (!meals) return <p className="muted">{t('Loading…', 'Laden…')}</p>;
  return (
    <>
      {meals.length ? (
        <div className="list" onTouchStart={blurField}>
          {meals.map((m) => (
            <button key={m.id} className="list-row" onClick={() => onPick(m)}>
              <div className="grow">
                <div className="title">{m.name}</div>
                <div className="sub">
                  {m.items.length === 1 ? t('1 food', '1 product') : t(`${m.items.length} foods`, `${m.items.length} producten`)} · {m.items.map((i) => i.name).join(', ')}
                </div>
              </div>
              <span className="num">{Math.round(m.totals.kcal)}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">
          {t(
            'Save what you often eat together from a meal’s menu in the diary (tap the meal’s name), then log it here in one tap.',
            'Sla op wat je vaak samen eet via het menu van een maaltijd in het dagboek (tik op de naam van de maaltijd), en log het hier met één tik.',
          )}
        </p>
      )}
      {meals.length > 0 && (
        <Link className="link-btn" to="/saved-meals" onClick={onClose}>
          {t('Manage saved meals', 'Vaste maaltijden beheren')}
        </Link>
      )}
    </>
  );
}

/** Closes the on-screen keyboard by leaving the field that has it. */
export function blurField() {
  const el = document.activeElement;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) el.blur();
}

export function SourceBadge({ source }: { source: Product['source'] | null }) {
  if (!source) return null;
  return <span className={`badge ${source}`}>{sourceLabel(source)}</span>;
}

/** A product in a list: the energy of one serving when it has one, with the energy per 100 g/ml behind it. */
export function ProductRow({ product, onPick }: { product: Product; onPick: (p: Product) => void }) {
  const serving = servingEnergy(product);
  const per100 = `${kcal(product.per100.kcal)} / 100 ${product.unit}`;
  return (
    <button className={`list-row${product.preference === 'hidden' ? ' hidden-row' : ''}`} onClick={() => onPick(product)}>
      <div className="grow">
        <div className="title">
          {product.preference === 'favorite' && (
            <span className="fav-mark" aria-label={t('Favourite', 'Favoriet')}>
              <IconStar size={14} filled />
            </span>
          )}
          {product.name}
        </div>
        <div className="sub">
          {[product.brand, serving ?? per100].filter(Boolean).join(' · ')}
          {serving && <span className="faint"> · {per100}</span>} <SourceBadge source={product.source} />
        </div>
      </div>
    </button>
  );
}

/**
 * Finding something to log: a search over all products, or one of your lists. Picking a product opens the amount
 * sheet; scanning, quick add and a new product are one tap away. It remembers the search, the tab and the scroll
 * position while it is closed: opened with `resume` (back from the amount sheet) it shows them again.
 */
export function AddFoodSheet({
  open,
  title,
  resume = null,
  onClose,
  onPick: pick,
  onScan,
  onQuickAdd,
  onNewProduct,
  onDescribe,
  onVoice,
  onPhoto,
  onPicnicDraft,
  onSavedMeal,
  allowRecipes = true,
}: {
  open: boolean;
  title: string;
  /** The product you come back from, as it is now (you may have starred or edited it); null for a fresh start. */
  resume?: Product | null;
  onClose: () => void;
  onPick: (p: Product) => void;
  /** Buttons are shown only for the handlers that are given (the recipe editor only picks products). */
  onScan?: () => void;
  onQuickAdd?: () => void;
  onNewProduct?: (name: string) => void;
  /** Only when AI is on: describe or photograph the meal. */
  onDescribe?: () => void;
  /** Only when AI is on: speak the meal (the browser's speech recognition, or the keyboard's microphone). */
  onVoice?: () => void;
  onPhoto?: () => void;
  /** A Picnic product without readable nutrition values: complete it as your own product. */
  onPicnicDraft?: (d: NonNullable<PicnicImport['draft']>) => void;
  /** The diary only: log a saved meal (all its foods). */
  onSavedMeal?: (m: SavedMeal) => void;
  /** A recipe can't be an ingredient of another recipe. */
  allowRecipes?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Product[] | null>(null);
  const [lists, setLists] = useState<ProductLists | null>(null);
  const [savedMeals, setSavedMeals] = useState<SavedMeal[] | null>(null);
  const [tab, setTab] = useState<Tab>('frequent');
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState<'idle' | 'busy' | 'done'>('idle');
  const seq = useRef(0);
  const autoTimer = useRef<number | undefined>(undefined);
  const [picnic, setPicnic] = useState<PicnicArticle[] | null>(null);
  const content = useRef<HTMLDivElement>(null);
  const scrolled = useRef(0);
  const scroller = () => content.current?.closest('.sheet') ?? null;

  const onPick = (p: Product) => {
    scrolled.current = scroller()?.scrollTop ?? 0;
    pick(p);
  };

  useLayoutEffect(() => {
    if (open && resume) scroller()?.scrollTo(0, scrolled.current);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (resume) {
      setResults((cur) => cur?.map((p) => (p.id === resume.id || p.id === resume.overrideOf ? resume : p)) ?? null);
      // Your lists may have changed too (a new favourite); without a connection they stay as they were.
      api
        .productLists()
        .then(setLists)
        .catch(() => {});
      return;
    }
    setPicnic(null);
    setQuery('');
    setResults(null);
    setError(null);
    setOnline('idle');
    api
      .productLists()
      .then((l) => {
        setLists(l);
        // Start where there is something to pick.
        // What you eat often first; until there is any, what you ate last.
        setTab(l.frequent.length ? 'frequent' : l.recent.length ? 'recent' : l.favorites.length ? 'favorites' : l.mine.length ? 'mine' : 'frequent');
      })
      .catch((e: Error) => setError(e.message));
    if (onSavedMeal) {
      setSavedMeals(null);
      api
        .savedMeals()
        .then((r) => setSavedMeals(r.savedMeals))
        .catch(() => setSavedMeals([]));
    }
  }, [open]);

  // Search as you type, a moment after the last key; answers to older queries are ignored.
  useEffect(() => {
    const q = query.trim();
    setOnline('idle');
    setError(null);
    window.clearTimeout(autoTimer.current);
    const n = ++seq.current;
    if (!q) {
      setResults(null);
      return;
    }
    const timer = window.setTimeout(() => {
      api
        .search(q)
        .then((r) => {
          if (n !== seq.current) return;
          setResults(r.products);
          // Nothing here: ask Open Food Facts right away (a short pause first, so it isn't every keystroke).
          if (!r.products.length && q.length >= 3) autoTimer.current = window.setTimeout(() => n === seq.current && void searchOnline(q), 500);
        })
        .catch((e: Error) => n === seq.current && setError(e.message));
    }, 200);
    return () => window.clearTimeout(timer);
  }, [query]);

  // Open Food Facts itself, only when asked: their search limit is low and the local data usually has it.
  const searchOnline = async (q: string = query.trim()) => {
    const n = seq.current;
    setOnline('busy');
    setError(null);
    try {
      const r = await api.searchOnline(q);
      // Only when the query hasn't changed meanwhile.
      if (n === seq.current) {
        setResults((cur) => {
          const known = new Set((cur ?? []).map((p) => p.id));
          return [...(cur ?? []), ...r.products.filter((p) => !known.has(p.id))];
        });
      }
      setOnline('done');
    } catch (e) {
      setError((e as Error).message);
      setOnline('idle');
    }
  };

  const info = useInfo();
  const listTab = tab !== 'picnic' && tab !== 'meals';
  const shown = (results ?? (listTab ? (lists?.[tab] ?? []) : [])).filter((p) => allowRecipes || p.source !== 'recipe');
  const empty = results
    ? online === 'busy'
      ? ''
      : t('Nothing found.', 'Niets gevonden.')
    : {
        recent: t('What you log shows up here.', 'Wat je logt, verschijnt hier.'),
        frequent: t('What you log more than once shows up here.', 'Wat je vaker logt, verschijnt hier.'),
        favorites: t('Tap the star on a product to make it a favourite.', 'Tik op de ster bij een product om het favoriet te maken.'),
        mine: t('Products you add yourself show up here.', 'Producten die je zelf toevoegt, verschijnen hier.'),
        meals: '',
        picnic: '',
      }[tab];

  return (
    <Sheet open={open} onClose={onClose} label={title} tall>
      <div className="stack" ref={content}>
        <h2 style={{ margin: 0 }}>{title}</h2>
        <input
          className="input"
          type="search"
          enterKeyHint="search"
          placeholder={t('Search foods', 'Zoek een product')}
          aria-label={t('Search foods', 'Zoek een product')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          // "Search" on the keyboard: put the keyboard away so the results get the room.
          onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
        />
        {/* While you search, the results get the room (the keyboard takes half the screen). */}
        {!query.trim() && (onDescribe || onVoice || onPhoto) && (
          <div className={onVoice ? 'grid-3' : 'grid-2'}>
            {onDescribe && (
              <button className="btn" onClick={onDescribe}>
                {t('Describe', 'Beschrijven')}
              </button>
            )}
            {onVoice && (
              <button className="btn" onClick={onVoice}>
                {t('Speak', 'Inspreken')}
              </button>
            )}
            {onPhoto && (
              <button className="btn" onClick={onPhoto}>
                {t('Photo', 'Foto')}
              </button>
            )}
          </div>
        )}
        {!query.trim() && (onScan || onQuickAdd || onNewProduct) && (
          <div className="grid-3">
            {onScan && (
              <button className="btn" onClick={onScan}>
                {t('Scan', 'Scannen')}
              </button>
            )}
            {onQuickAdd && (
              <button className="btn" onClick={onQuickAdd}>
                {t('Quick add', 'Snel toevoegen')}
              </button>
            )}
            {onNewProduct && (
              <button className="btn" onClick={() => onNewProduct(query.trim())}>
                <IconPlus size={18} /> {t('New', 'Nieuw')}
              </button>
            )}
          </div>
        )}

        {!results && (
          <div className="chips" role="tablist">
            {TABS(info.picnicLinked, !!onSavedMeal).map((x) => (
              <button key={x.id} role="tab" aria-pressed={tab === x.id} aria-selected={tab === x.id} onClick={() => setTab(x.id)}>
                {x.label}
              </button>
            ))}
          </div>
        )}

        {error && <p className="error">{error}</p>}
        {tab === 'picnic' && !results && <PicnicList articles={picnic} onLoaded={setPicnic} onPick={onPick} onDraft={onPicnicDraft} />}
        {tab === 'meals' && !results && onSavedMeal && <SavedMealList meals={savedMeals} onPick={onSavedMeal} onClose={onClose} />}
        {!listTab && !results ? null : shown.length > 0 ? (
          // Scrolling through the results puts the keyboard away, like other apps do.
          <div className="list" onTouchStart={blurField}>
            {shown.map((p) => (
              <ProductRow key={p.id} product={p} onPick={onPick} />
            ))}
          </div>
        ) : (
          (results || lists) && <p className="muted">{empty}</p>
        )}
        {results && results.length < 8 && online !== 'done' && (
          <button className="btn block" disabled={online === 'busy'} onClick={() => void searchOnline()}>
            {online === 'busy' ? t('Searching Open Food Facts…', 'Open Food Facts doorzoeken…') : t('Search Open Food Facts', 'Zoeken in Open Food Facts')}
          </button>
        )}
        {results && onNewProduct && (
          <button className="link-btn" onClick={() => onNewProduct(query.trim())}>
            {t(`Add “${query.trim()}” as your own product`, `“${query.trim()}” als eigen product toevoegen`)}
          </button>
        )}
        {tab === 'mine' && !results && allowRecipes && (
          <Link className="btn block" to="/recipes/new" onClick={onClose}>
            <IconPlus size={18} /> {t('New recipe', 'Nieuw recept')}
          </Link>
        )}
        {tab === 'mine' && !results && lists && lists.hidden.length > 0 && (
          <>
            <h3 className="small muted" style={{ margin: '8px 0 0' }}>
              {t('Hidden', 'Verborgen')}
            </h3>
            <div className="list">
              {lists.hidden.map((p) => (
                <ProductRow key={p.id} product={p} onPick={onPick} />
              ))}
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
