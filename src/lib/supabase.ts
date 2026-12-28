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

/** Null în modul local (`VITE_DATA_SOURCE` ≠ `supabase`). */
export const supabase: SupabaseClient | null =
  supabaseUrl && supabaseAnonKey ? withoutReadRetries(createClient(supabaseUrl, supabaseAnonKey)) : null

export function requireSupabase(): SupabaseClient {
  if (!supabase) {
    throw new Error(
      'Serverul nu e configurat: VITE_DATA_SOURCE trebuie să fie `supabase`.',
    )
  }
  return supabase
}
