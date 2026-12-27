import type {
  BalanceResponse,
  AiSettingsUpdate,
  AiSettingsView,
  AiUsageSummary,
  AppInfo,
  CoachMessage,
  BodyWeightEntry,
  DayMark,
  DiaryDay,
  DiaryEntry,
  EntryInput,
  FastingState,
  LabelReading,
  LinkedStrength,
  MealProposal,
  PhaseSuggestion,
  PicnicArticle,
  PicnicImport,
  PicnicStatus,
  Meal,
  Product,
  ProductInput,
  ProductLists,
  ProductPreference,
  Profile,
  ProfileLimits,
  ProgressResponse,
  Recipe,
  RecipeInput,
  MealSuggestions,
  SavedMeal,
  SavedMealItem,
  SourcesInfo,
  TargetResponse,
  WeekReport,
} from '@shared/types.ts';
import { sumNutrients } from '@shared/nutrition.ts';
import { deletePending, getPending, pendingAll, putPending, type PendingOp } from './offlineStore.ts';
import { t } from './i18n.ts';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(t('No connection to the server', 'Geen verbinding met de server'), 0);
  }
  if (res.status === 401) window.dispatchEvent(new Event('open-nutrilog:unauthorized'));
  const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new ApiError(data?.error ?? t(`Request failed (${res.status})`, `Verzoek mislukt (${res.status})`), res.status);
  return data as T;
}

export const api = {
  info: () => request<AppInfo>('GET', '/api/info'),
  login: (password: string) => request<{ ok: true }>('POST', '/api/auth/login', { password }),
  logout: () => request<{ ok: true; redirect: string | null }>('POST', '/api/auth/logout'),

  profile: () => request<{ profile: Profile | null; defaults: Omit<Profile, 'updatedAt'>; limits: ProfileLimits }>('GET', '/api/profile'),
  /** Today's target with unsaved profile settings; nothing is stored. */
  whatIfTarget: (profile: Omit<Profile, 'updatedAt'>) => request<TargetResponse>('POST', '/api/targets/what-if', profile),
  saveProfile: (p: Omit<Profile, 'updatedAt'>) => request<{ profile: Profile }>('PUT', '/api/profile', p),

  search: (q: string) => request<{ products: Product[] }>('GET', `/api/products/search?q=${encodeURIComponent(q)}`),
  searchOnline: (q: string) => request<{ products: Product[] }>('GET', `/api/products/search?q=${encodeURIComponent(q)}&online=1`),
  recipe: (id: number) => request<{ recipe: Recipe }>('GET', `/api/recipes/${id}`),
  saveRecipe: (id: number | null, r: RecipeInput) => request<{ recipe: Recipe }>(id ? 'PUT' : 'POST', id ? `/api/recipes/${id}` : '/api/recipes', r),
  sources: () => request<SourcesInfo>('GET', '/api/sources'),
  linkedStrength: () => request<LinkedStrength>('GET', '/api/linked/strength'),
  answerPaceAdvice: () => request<{ ok: true }>('POST', '/api/pace-advice/answered'),
  productLists: () => request<ProductLists>('GET', '/api/products/lists'),
  barcode: (code: string) => request<{ product: Product }>('GET', `/api/products/barcode/${encodeURIComponent(code)}`),
  product: (id: number) => request<{ product: Product }>('GET', `/api/products/${id}`),
  createProduct: (p: ProductInput) => request<{ product: Product }>('POST', '/api/products', p),
  updateProduct: (id: number, p: ProductInput) => request<{ product: Product }>('PUT', `/api/products/${id}`, p),
  deleteProduct: (id: number) => request<{ ok: true }>('DELETE', `/api/products/${id}`),
  setPreference: (id: number, preference: ProductPreference | null) => request<{ product: Product }>('PUT', `/api/products/${id}/preference`, { preference }),

  meals: () => request<{ meals: Meal[] }>('GET', '/api/meals'),
  addMeal: (name: string) => request<{ meals: Meal[] }>('POST', '/api/meals', { name }),
  updateMeal: (id: number, name: string, hidden: boolean) => request<{ meals: Meal[] }>('PUT', `/api/meals/${id}`, { name, hidden }),
  deleteMeal: (id: number) => request<{ meals: Meal[] }>('DELETE', `/api/meals/${id}`),

  day: (day: string) => request<DiaryDay>('GET', `/api/diary/${day}`),
  copy: (body: { from: string; to?: string; days?: string[]; mealId?: number | null; entryIds?: string[]; toMealId?: number | null }) =>
    request<DiaryDay & { copied: number }>('POST', '/api/diary/copy', body),
  move: (body: { entryIds: string[]; day?: string | null; mealId?: number | null }) => request<{ moved: number }>('POST', '/api/diary/move', body),
  deleteEntries: (body: { entryIds: string[]; later?: { until: string | null } | null; dryRun?: boolean }) =>
    request<{ deleted: number; later: number }>('POST', '/api/diary/delete', body),

  suggestions: (day: string) => request<{ day: string; meals: MealSuggestions[] }>('GET', `/api/suggestions/${day}`),
  savedMeals: () => request<{ savedMeals: SavedMeal[] }>('GET', '/api/saved-meals'),
  createSavedMeal: (name: string, entryIds: string[]) => request<{ savedMeal: SavedMeal }>('POST', '/api/saved-meals', { name, entryIds }),
  updateSavedMeal: (id: number, name: string, itemIds?: number[]) => request<{ savedMeal: SavedMeal }>('PUT', `/api/saved-meals/${id}`, { name, itemIds }),
  deleteSavedMeal: (id: number) => request<{ ok: true }>('DELETE', `/api/saved-meals/${id}`),

  readLabel: (image: string) => request<{ label: LabelReading }>('POST', '/api/ai/label', { image }),

  target: (day: string) => request<TargetResponse>('GET', `/api/targets/${day}`),
  setMark: (day: string, mark: Partial<DayMark>) => request<TargetResponse>('PUT', `/api/days/${day}/mark`, mark),
  bodyWeights: () => request<{ entries: BodyWeightEntry[] }>('GET', '/api/body-weights'),
  logBodyWeight: (weightKg: number, date?: string) => request<{ entries: BodyWeightEntry[] }>('POST', '/api/body-weights', { weightKg, date }),
  deleteBodyWeight: (id: number) => request<{ entries: BodyWeightEntry[] }>('DELETE', `/api/body-weights/${id}`),
  importBodyWeights: (entries: { date: string; weightKg: number }[], overwrite: boolean) =>
    request<{ added: number; updated: number; skipped: number; entries: BodyWeightEntry[] }>('POST', '/api/body-weights/import', { entries, overwrite }),
  balance: () => request<BalanceResponse>('GET', '/api/balance'),
  progress: (days = 56) => request<ProgressResponse>('GET', `/api/progress?days=${days}`),
  fasting: () => request<FastingState>('GET', '/api/fasting'),
  startFast: (goalHours: number, startedAt?: string) => request<FastingState>('POST', '/api/fasting/start', { goalHours, startedAt }),
  changeFast: (change: { goalHours?: number; startedAt?: string; plannedEndAt?: string | null }) => request<FastingState>('PUT', '/api/fasting/current', change),
  endFast: (endedAt?: string) => request<FastingState>('POST', '/api/fasting/end', { endedAt }),
  deleteFast: (id: number) => request<FastingState>('DELETE', `/api/fasting/${id}`),
  weekReport: (day?: string) => request<WeekReport>('GET', `/api/week-report${day ? `?day=${day}` : ''}`),

  pushKey: () => request<{ publicKey: string }>('GET', '/api/push/key'),
  pushSubscribe: (sub: PushSubscriptionJSON) => request<{ ok: true }>('POST', '/api/push/subscriptions', sub),
  pushUnsubscribe: (endpoint: string) => request<{ ok: true }>('DELETE', '/api/push/subscriptions', { endpoint }),
  pushTest: () => request<{ sent: number }>('POST', '/api/push/test'),

  aiSettings: () => request<AiSettingsView>('GET', '/api/settings/ai'),
  saveAiSettings: (update: AiSettingsUpdate) => request<AiSettingsView>('PUT', '/api/settings/ai', update),
  testAi: () => request<{ ok: true; reply: string; ms: number }>('POST', '/api/settings/ai/test'),
  usage: () => request<AiUsageSummary>('GET', '/api/usage'),
  coachMessages: () => request<{ messages: CoachMessage[] }>('GET', '/api/coach/messages'),
  sendCoach: (content: string) => request<{ messages: CoachMessage[] }>('POST', '/api/coach/messages', { content }),
  clearCoach: () => request<{ ok: true }>('DELETE', '/api/coach/messages'),
  previewTarget: (s: PhaseSuggestion) => request<TargetResponse>('POST', '/api/targets/preview', s),
  mealFromText: (text: string) => request<MealProposal>('POST', '/api/ai/meal/text', { text }),
  mealFromPhoto: (image: string, note: string) => request<MealProposal>('POST', '/api/ai/meal/photo', { image, note }),

  picnic: () => request<PicnicStatus>('GET', '/api/picnic'),
  picnicLogin: (email: string, password: string) => request<PicnicStatus>('POST', '/api/picnic/login', { email, password }),
  picnicSend2fa: (channel: 'SMS' | 'EMAIL') => request<{ ok: true }>('POST', '/api/picnic/2fa/send', { channel }),
  picnicVerify2fa: (code: string) => request<PicnicStatus>('POST', '/api/picnic/2fa/verify', { code }),
  picnicUnlink: () => request<PicnicStatus>('DELETE', '/api/picnic'),
  picnicArticles: () => request<{ articles: PicnicArticle[] }>('GET', '/api/picnic/articles'),
  picnicImport: (id: string) => request<PicnicImport>('POST', `/api/picnic/articles/${encodeURIComponent(id)}/import`),

  importJson: (data: unknown) => request<{ ok: true }>('POST', '/api/import/json', data),
  /** The NEVO file as downloaded (CSV or zip), sent as is. */
  importNevo: async (file: File) => {
    let res: Response;
    try {
      res = await fetch(`/api/nevo/import?filename=${encodeURIComponent(file.name)}`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' },
        body: file,
      });
    } catch {
      throw new ApiError(t('No connection to the server', 'Geen verbinding met de server'), 0);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(data?.error ?? t(`Request failed (${res.status})`, `Verzoek mislukt (${res.status})`), res.status);
    return data as { nevo: { version: string; count: number } };
  },
};

// ---------------------------------------------------------------------------
// Diary sync queue. Changes are saved on the device first (IndexedDB, see offlineStore.ts) and pushed to the
// server; failed pushes stay queued and are retried, so logging works without a connection.

/** A random UUID; crypto.randomUUID only exists on secure origins, so fall back to getRandomValues. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const listeners = new Set<() => void>();

/** Called whenever the queue changes or a flush finished, so screens can show the latest state. */
export function onQueueChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

const notify = () => listeners.forEach((fn) => fn());

/** Whether this entry still has a change queued on this device. */
export function isPending(id: string): boolean {
  return getPending(id) !== undefined;
}

export function pendingCount(): number {
  return pendingAll().length;
}

/** The server's day with what is still queued on this device laid over it. */
export function withPending(day: DiaryDay): DiaryDay & { pendingIds: Set<string> } {
  const byId = new Map(day.entries.map((e) => [e.id, e]));
  const pendingIds = new Set<string>();
  for (const op of pendingAll()) {
    if (op.kind === 'delete') {
      byId.delete(op.id);
    } else if (op.preview.day === day.day) {
      byId.set(op.id, op.preview);
      pendingIds.add(op.id);
    } else {
      byId.delete(op.id); // moved to another day
    }
  }
  const entries = [...byId.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  return { ...day, entries, totals: sumNutrients(entries.map((e) => e.nutrients)), pendingIds };
}

let flushing: Promise<void> | null = null;

export function flushQueue(): Promise<void> {
  if (flushing) return flushing;
  flushing = (async () => {
    // Keep going while there is progress: changes made during a round (logging several items at once) are sent
    // right away instead of waiting for the next retry.
    for (let round = 0; round < 20; round++) {
      const ops = pendingAll();
      if (!ops.length) break;
      let stuck = false;
      for (const op of ops) {
        try {
          if (op.kind === 'put') await request('PUT', `/api/diary/entries/${op.id}`, op.input);
          else await request('DELETE', `/api/diary/entries/${op.id}`);
          // Only remove it if it wasn't changed again while we were sending.
          if (JSON.stringify(getPending(op.id)) === JSON.stringify(op)) await deletePending(op.id);
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status)) {
            // The server rejected it for good (e.g. the meal no longer exists): drop it, or it blocks the queue.
            await deletePending(op.id);
            continue;
          }
          stuck = true; // offline or a server error: keep everything, retry later
          break;
        }
      }
      if (stuck) break;
    }
  })().finally(() => {
    flushing = null;
    notify();
  });
  return flushing;
}

async function enqueue(op: PendingOp): Promise<void> {
  await putPending(op);
  notify();
  void flushQueue();
}

/** Logs or changes an entry: shown right away, sent when there is a connection. */
export function saveEntry(input: EntryInput, preview: DiaryEntry): Promise<void> {
  return enqueue({ kind: 'put', id: preview.id, input, preview });
}

/** Logs every food of a saved meal into a meal of a day, through the queue like any entry. */
export function logSavedMeal(meal: SavedMeal, day: string, mealId: number): Promise<void> {
  return logItems(meal.items, day, mealId);
}

/** Logs foods ready to log (a saved meal's, or suggestions) through the offline queue, in their order. */
export async function logItems(items: Omit<SavedMealItem, 'id'>[], day: string, mealId: number): Promise<void> {
  const now = Date.now();
  for (const [i, item] of items.entries()) {
    const input: EntryInput = { day, mealId, productId: item.productId, amount: item.amount, unit: item.unit, servingLabel: item.servingLabel, quick: item.quick };
    const preview: DiaryEntry = {
      ...input,
      id: newId(),
      name: item.name,
      brand: item.brand,
      source: item.source,
      quantity: item.quantity,
      nutrients: item.nutrients,
      aiEstimate: item.aiEstimate,
      createdAt: new Date(now + i).toISOString(),
    };
    await putPending({ kind: 'put', id: preview.id, input, preview });
  }
  notify();
  void flushQueue();
}

export function removeEntry(id: string, day: string): Promise<void> {
  return enqueue({ kind: 'delete', id, day });
}

window.addEventListener('online', () => void flushQueue());
setInterval(() => {
  if (pendingCount() > 0) void flushQueue();
}, 15_000);
