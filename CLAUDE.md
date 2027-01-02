# CLAUDE.md

Working agreements for this repository. Open Nutrilog is the sibling of
[Open Strength](https://github.com/x-real-ip/open-strength): same stack, same layout, same conventions. When Open
Strength has already solved something (auth, migrations, i18n, AI settings, offline queue, CI, release), copy its
approach and adapt it. There is no shared package between the two repos; copying is fine.

## Language

- Code, comments, commits, PRs, release notes and documentation (`README.md`): **English**.
- Everything the user sees exists in **English (default) and Dutch**; the profile's `language` picks one.
  - Web: write text in place as `t('English', 'Nederlands')` (`web/src/i18n.ts`). Numbers through `num()`/`kg()`/`grams()`
    in `web/src/format.ts` (42.5 in English, 42,5 in Dutch), dates through `locale()`.
  - Server: `loc(en, nl)` and `UserError(status, en, nl)` (`server/i18n.ts`); pick with `langOf(profile)`.
    Text that is stored (meal names, target explanations) is stored with both languages via `encode()` and read
    back with `pick()`, so switching language also covers existing data.
  - The AI writes in the profile's language (`AI_LANGUAGE` in `server/i18n.ts`).

## Stack

- Node 22 + TypeScript. The server runs `.ts` directly (type stripping), so there is no
  server build step; `npm run build` builds the PWA in `web/`.
- Fastify serves both the API and the built PWA from one image
  (`ghcr.io/x-real-ip/open-nutrilog`). Don't split it into separate web/api images.
- PostgreSQL only, via `pg`. Schema changes are new entries appended to `migrations` in
  `server/db.ts`; never edit a migration that has shipped. Migrations must stay
  idempotent (`npm run migrate` runs as an init container on every rollout).
- Single user: the profile is the row with `id = 1`.
  A new profile field goes in `profileSchema` (`server/services/profile.ts`, with a default) and the `Profile` type;
  the PWA takes a new profile's defaults from `GET /api/profile`, so it keeps no copy of them. A number in the profile
  gets its range in `PROFILE_LIMITS` (sent along as `limits`), and the profile page shows it as a free field
  (`SettingNumber`) with an explanation, not as a set of preset buttons.
- Nutrient maths (units, servings, totals) lives in `shared/nutrition.ts` and is used by both the server and the PWA,
  so a queued entry shows the same numbers as after the server saved it. Don't duplicate it. Which serving a product
  list shows is `listServing` there; never guess a piece weight.
- Sheets and the phone's back button: `useBackCloses` in `web/src/components/ui.tsx` keeps the browser history in step
  with the open sheet. A sheet that can return to the one before it passes `onBack`; don't touch `history` elsewhere.
- Diary entries are written with `PUT /api/diary/entries/:id` by an id the app makes, so the offline queue can retry
  safely. Entries keep a snapshot of name and nutrients; never recompute old entries from a changed product.

## Days and time zones

- "A day" is a calendar day in the profile's time zone (`TZ`, else `Europe/Amsterdam`). Diary days, day totals,
  training days and the date ranges sent between the apps all go through `server/services/days.ts`; never use
  `toISOString().slice(0, 10)` on an instant to get a day.
- The web app takes "today" from `/api/info`, not from the device clock.

## Versions

- The release tag decides the version. CI passes it into the image as `APP_VERSION` (tag `v1.2.3` → `1.2.3`);
  other builds show `dev-<commit>`. `package.json` has no version.
- No version numbers in PRs or commits: not in titles, descriptions or files; the version is chosen when the
  release is published.
- Release notes come from release-drafter (PR titles and labels). PRs do not edit `CHANGELOG.md`.
  Write a clear PR title instead.

## Deployment

- Deploy only via `x-real-ip/gitops` (`manifests/open-nutrilog/`). No Kubernetes manifests in
  this repo.
- A release tag `v*` deploys: CI dispatches to gitops, which pins the image tag. Never
  push to `main` of gitops directly; Argo CD applies it immediately. Use a PR.

## Food data

- **NEVO (RIVM) is not open data.** Never commit NEVO data to this repo and never bake it into the image. It comes
  in only through the import (UI or `npm run import:nevo`), is stored read-only with its version, and is shown with
  the attribution RIVM requires. Tests use a small synthetic fixture in NEVO's format.
- Open Food Facts (ODbL) is fetched by the server only, never by the browser, with a descriptive `User-Agent`,
  throttled, and cached in Postgres. Our own products are never sent to OFF.
- Local edits of a NEVO or OFF product are stored as an override that links to the source; source rows are never
  changed by hand.
- Exports never contain NEVO rows (only `nevoRefs`: id → NEVO code); the import keeps the NEVO already present and
  maps references through the code. Test fixtures are synthetic (`server/tests/fixtures/README.md`).
- A recipe is a product with source `recipe`, worked out from `recipe_ingredients` (`services/recipes.ts`); every change
  to a product calls the recipes hook so recipes follow. A recipe can't be an ingredient of a recipe.

## Targets

- Calorie and macro targets come from `server/services/targets.ts` only: deterministic, pure functions, fully
  unit-tested. The AI never sets targets; it may explain them, and a suggested change goes through the engine and
  needs the user's confirmation.
- `dayTargets.ts` only gathers the engine's inputs (profile, weigh-ins, day marks, intake, workouts); it never works
  out a number itself. Every step of a target carries its own explanation (`Step.text`, both languages), which the
  "How your target is built" page shows as is: change the rule and its text together.
- Higher days (`dayShift`) keep the week's total the same, and meal targets (`mealTargets`) only split the day's target;
  both live in `targets.ts` like every other number.
- The floor is the BMR minus `maxBelowBmrKcal` (0–1000, 0 by default: never below the BMR), before training.
- An own target (`kcalOverride`) replaces maintenance plus the phase and is followed even below that floor (the user's
  choice, with a note); then it is the floor for higher days and making up for other days instead.
- Making up for other days (`carryMode`, at most `carryMaxKcal` a day either way): the weekly average (`carryOver`) is
  measured against each day's own target (`baseTargetKcal`), never against an already adjusted one, so it can't
  compound. The next day (`carryNextDay`) is measured against the target the day before was shown (with its own carry),
  so making up evens out; it chains from the first complete day after a gap, at most `CARRY_CHAIN_DAYS` back, so
  `targetFor()` and `daySummaries()` give the same number. `dayTargets.ts` only gathers those days.
  Making up starts from the day's own target after the floor, and `carryKcal` is what it really moved: when the
  own target is already at the floor, eating over takes nothing off, and the texts say so.
  Today counts for the days after it as soon as it is ticked as complete (both modes); the reports and the adaptive
  maintenance still leave today out.
- The total balance (`sumBalance` in `targets.ts`, `GET /api/balance`) covers every day ticked as complete, against what the
  day burns, never against the target. It is added up on every read and not stored.
- Losing or gaining (`weightPeriods` in `targets.ts`, sent along with `GET /api/balance`): the trend weight decides, the
  calories only without enough weigh-ins. Calories are compared as an average per complete day, never as a total.
- An own macro split (`macroSplit`, whole % adding up to 100) replaces protein per kg and carb cycling, and applies to the
  whole day's target, training included. Its grams come from `macroGrams` in `shared/nutrition.ts`, which the profile
  page uses too.
- Keep the spec example green: a man of 80 kg, 180 cm, 40 years, NEAT 1.4, cutting 0.5 %/week → BMR 1730,
  base 2422, cut −440, rest-day target 1982 kcal; a 45-minute workout at MET 5.0 adds 240 → 2222 kcal; protein
  2.0 g/kg = 160 g.

## AI

- Claude calls go through the official `@anthropic-ai/sdk` (`server/services/ai.ts`); other providers through the
  OpenAI-compatible chat API. Every call is recorded in `ai_usage`; the monthly budget stops the AI.
- AI settings saved in the app (`services/aiSettings.ts`, settings key `ai`) win over `AI_*` environment variables.
  Never send the API key to the browser. A stored or environment key goes only to the provider it was set for:
  picking another provider drops the stored key. Keep `MODEL_PRICES` in line with the published price list.
- The AI never sets targets and never logs anything by itself: meal input returns a proposal the user confirms, with
  products matched by the normal search; AI nutrient estimates are used only without a match and are stored with
  `ai_estimate`. A coach suggestion (`SUGGESTION {...}`) is only previewed through `targetFor()` and saved after the
  user confirms. Photos are kept only when `storePhotos` is on.
  A nutrition label read from a photo (`services/labelAi.ts`) only fills in the product form; the user checks and
  saves it, and label photos are never kept.
- The coach looks things up itself with the tools in `services/coachTools.ts`; `complete()` runs the rounds, for both
  providers. Those tools only read: never add one that writes. They check their own input (the model wrote it), cap
  what one answer holds, and read Open Strength only through `services/strength.ts`. New data that you log in the app
  belongs in a tool too. Lookups end after a few rounds or 30 seconds (a proxy gives up after 60), each round checks
  the budget, and the conversation in the loop is only appended to (thinking blocks are bound to it). A model
  without tool calling answers from `nutritionFacts()` alone, so the basics stay there.
- The e2e tests run against `e2e/fake-ai.mjs`, never a real provider.

## Suggestions

- `services/suggestions.ts` finds what you usually eat per meal by counting the diary (`suggest()` is pure and
  unit-tested); no AI and no stored model. Only days before the day (and never after today) count, so entries copied
  ahead don't make a habit. The app filters out what is already logged that day, so a tap drops out at once.

## Picnic (optional, experimental)

- Picnic has no official API; `services/picnic.ts` uses the unofficial `picnic-api` package behind the small `PicnicApi`
  interface, so tests run against a fake (`setPicnicApi`) and never a real account.
- Only reading (deliveries, product pages). Never store the password; keep only Picnic's auth key in settings key
  `picnic`, never send it to the browser, never export it. An auth failure unlinks with a clear message.
- Nutrition values come from the free text of Picnic's "Voedingswaarde" section (`parsePicnicNutrition`): add a test
  case for every new format seen. Without values the user gets a draft, never guessed numbers.

## Push reminders

- Web Push as in Open Strength (`services/push.ts`, `web-push`). VAPID keys and device subscriptions are settings
  rows (`vapid`, `push:<hash>`), so they never reach an export. Reminders (`services/reminders.ts`) are checked every
  minute; each is claimed once a day in settings (`reminder:<kind>`), so a restart or a second replica doesn't send it
  twice, and only within 30 minutes of its time. Tests use `setPushSender`, never a real push service.

## Integration with Open Strength

- Both apps work fully when the other is down or not configured; linked features degrade quietly. Never block a
  page load on the other app: render first, then add the linked data.
- `/api/integration/v1/*` accepts only a bearer token (constant-time compare) and answers 404 when no token is
  configured. A session cookie is not enough.
- Calls to Open Strength go through `services/strength.ts` only: 2 s timeout, 60 s cache, 15 s pause after a failure,
  never throwing. Its workouts reach the target engine through `setWorkoutSource()` and its other activities through
  `setActivitySource()`, nowhere else.
- Weigh-ins are sent to Open Strength (`integration_outbox` while it is down) and it reads the nutrition phase and the
  day; `/api/integration/v1/*` is read only. Read from Open Strength: workouts (training days), other activities (their
  energy) and the strength trend (pace advice); never its weigh-ins, profile or steps. Don't add calls that bring other
  data here. An older Open Strength without a route (404) counts as not sharing it.
- Activities are never counted twice: `tdee_history.activities_counted` says whether a week's maintenance leaves them
  out, and only in those weeks they are added to their days. Walks and steps are in the activity factor, so they stay out.
- The pace advice (`paceAdvice` in `targets.ts`, `services/paceAdvice.ts`) only suggests: the user confirms it, and an
  answer keeps it quiet for three weeks.

## Checks before a PR

```bash
npm run typecheck && npm test && npm run build
yamllint .
E2E_DATABASE_URL=postgres://… npm run test:e2e   # browser tests; also run in CI
```

Change UI text or flows? Update the e2e tests too: they click through the app by visible text, in both languages.

CI builds the image from the `Dockerfile`; there is no Docker setup for local use.
