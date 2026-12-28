# Serverul pe Cloudflare (mutat de pe Supabase)

Pages Functions + D1 (`DB`) + R2 (`FILES`), pe același domeniu cu aplicația.
`server/` răspunde la aceleași cereri ca Supabase (`/rest/v1`, `/auth/v1`,
`/storage/v1`, `/functions/v1`), deci web-ul (supabase-js), Android și `tk` au
rămas aproape neschimbate. Workerul din `cron/` ține ceasul (Pages n-are cron).

- **Accesul** stă DOAR în `server/schema.ts` (fostele politici RLS). D1 n-are RLS:
  o interogare scrisă pe lângă `rest.ts`/`rpc.ts` nu e păzită de nimic.
- **Regulile fostelor triggere** (recurență, amânare, coș, mutare): `server/issues.ts`,
  `server/rpc.ts`. `supabase/` e versiunea veche, păstrată până la mutare.
- **Numerotarea**: `projects.last_number` e podeaua. Tichetele închise vechi n-au
  fost aduse, dar numerele lor nu se refolosesc.
- **Ce s-a adus** (decizia omului, 28 dec. 2026): tichetele deschise din toate
  proiectele; închisele doar din `h` și `nk`. Regula: `scripts/import-plan.mjs`.
- **Google Calendar a fost scos** la cererea lui, 28 dec. 2026.
- Limite D1: 100 de parametri pe interogare (listele merg prin `json_each`), 32 de
  argumente pe funcție SQL, fără tranzacții interactive (`batch`), tipar `LIKE` de cel
  mult 50 de octeți (`ilike` fără wildcard devine egalitate în `rest.ts`).
- Service worker-ul nu are voie să prindă `/rest|auth|storage|functions/`:
  linkurile de fișiere sunt pe același domeniu și ar deschide aplicația.

## Local

```bash
npx wrangler d1 migrations apply horizontal --local
node scripts/import-d1.mjs            # din .export/, apoi compară câmp cu câmp
node scripts/account.mjs <email>      # parolă nouă
VITE_DATA_SOURCE=supabase npm run build && npx wrangler pages dev --port 8791
node scripts/test-cloudflare.mjs      # în Chromium, pe serverul local
```

Secretele locale stau în `.dev.vars` (negitat).

## Producție (contul lightsongjs)

Logarea wrangler e separată de cea implicită a calculatorului (Turboterm):
`XDG_CONFIG_HOME=~/.config/horizontal-cloudflare npx wrangler …`. Un push pe `master`
publică aplicația și serverul; **`cron/` se publică separat**:
`npx wrangler deploy -c cron/wrangler.jsonc`. Migrațiile D1, înainte de push:
`npx wrangler d1 migrations apply horizontal --remote`.

- `wrangler.jsonc` e sursa legăturilor (DB, FILES); secretele sunt în Pages și,
  aceleași valori, în workerul de ceas. Cheia VAPID publică e constantă în `src/lib/push.ts`.
- Parolă nouă pentru cineva: `node scripts/account.mjs <email> --remote`.
- Previzualizările Pages folosesc ACEEAȘI bază ca producția.
- Verificarea parolei cere ~25 ms de calcul, peste cei 10 ms ai planului gratuit;
  măsurat 28 dec. 2026, Cloudflare o tolerează. Dacă apar erori 1102 la logare, de aici vin.

## Sesiune refuzată de server

Un token bun după ceas, dar a cărui sesiune nu mai există (parolă schimbată,
bază refăcută) dădea „JWT expired or invalid” pe tot ecranul până la o oră.
`fetchRenewing` (`src/lib/supabase.ts`) încearcă o singură reînnoire la 401;
dacă serverul spune `refresh_token_not_found`, închide sesiunea local și apare
logarea. supabase-js nu face asta singur; o pană de rețea nu deloghează.
