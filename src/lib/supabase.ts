import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Exportate ca să le poată da login-ul și cutiei Android (propria ei sesiune).
// Serverul e pe ACELAȘI domeniu cu aplicația (Cloudflare Pages, `server/`) și
// vorbește protocolul Supabase, deci clientul supabase-js a rămas. Un
// `VITE_SUPABASE_URL` rămas în mediu e ignorat dinadins: n-are voie să ducă
// aplicația înapoi la baza veche.
export const supabaseUrl: string | undefined =
  import.meta.env.VITE_DATA_SOURCE === 'supabase' && typeof location !== 'undefined' ? location.origin : undefined
/** Nu e un secret și nu deschide nimic; clientul cere doar să existe. */
export const supabaseAnonKey: string | undefined = supabaseUrl && 'horizontal'

/**
 * postgrest-js reîncearcă singur orice citire căzută pe rețea, de trei ori, cu
 * 1 + 2 + 4 s între ele. Pentru un client care are propria plasă (cache-ul și
 * coada din `src/data/offline/`) asta înseamnă că fiecare citire offline
 * „eșuează" abia după ~7 s: o pornire fără rețea arăta atât timp „se trimite"
 * și refuza captura. Eșecul trebuie să vină din prima, ca să cadă pe cache.
 * supabase-js nu trece opțiunea `retry` mai departe, deci o punem direct pe
 * clientul REST; `supabase.test.ts` pică dacă o versiune nouă mută câmpul.
 */
export function withoutReadRetries(client: SupabaseClient): SupabaseClient {
  ;(client as unknown as { rest: { retry?: boolean } }).rest.retry = false
  return client
}

/** Sesiunile altor servere (Supabase, dinainte de mutare): `pickStoredSession` ar putea-o alege pe cea moartă. */
function dropForeignSessions(url: string): void {
  try {
    const mine = `sb-${new URL(url).hostname.split('.')[0]}-auth-token`
    for (const k of Object.keys(localStorage)) if (/^sb-.+-auth-token$/.test(k) && k !== mine) localStorage.removeItem(k)
  } catch { /* fără localStorage nu e nimic de curățat */ }
}
if (supabaseUrl) dropForeignSessions(supabaseUrl)

/**
 * Un token refuzat de server deși după ceas e încă bun: sesiunea a fost
 * închisă din altă parte (parolă nouă, bază nouă). Fără asta, aplicația arăta
 * „JWT expired” până la o oră. O singură reînnoire pentru toate cererile
 * căzute deodată; dacă și ea e refuzată, sesiunea se închide aici (supabase-js nu
 * o face singur) și apare logarea.
 */
let renewing: Promise<string | null> | null = null
async function renew(): Promise<string | null> {
  if (!supabase) return null
  try {
    const { data, error } = await supabase.auth.refreshSession()
    // Numai un refuz limpede închide sesiunea; o pană de rețea nu deloghează.
    if (error?.code === 'refresh_token_not_found') await supabase.auth.signOut({ scope: 'local' })
    return data.session?.access_token ?? null
  } catch {
    return null
  }
}

async function fetchRenewing(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const res = await fetch(input, init)
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  const sent = new Headers(init?.headers).get('Authorization')
  if (res.status !== 401 || !supabase || !sent || url.includes('/auth/v1/')) return res
  renewing ??= renew().finally(() => { renewing = null })
  const token = await renewing
  if (!token || typeof input !== 'string') return res
  const headers = new Headers(init?.headers)
  headers.set('Authorization', `Bearer ${token}`)
  return fetch(input, { ...init, headers })
}

/** Null în modul local (`VITE_DATA_SOURCE` ≠ `supabase`). */
export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey ? withoutReadRetries(createClient(supabaseUrl, supabaseAnonKey, { global: { fetch: fetchRenewing } })) : null

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      'Serverul nu e configurat: VITE_DATA_SOURCE trebuie să fie `supabase`.',
    )
  }
  return supabase
}
