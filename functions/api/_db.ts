// API-ul de tichete vorbește cu serverul de date din același proces, nu prin
// rețea: un `fetch` al unei funcții Pages spre propriul domeniu nu e de încredere.
import { handle, type Env } from '../../server/index'

let bound: Env | null = null
/** Pus de middleware la fiecare cerere; legăturile sunt aceleași în tot izolatul. */
export const bindEnv = (env: Partial<Env>) => { bound = env.DB ? env as Env : null }
export const dbFetch: typeof fetch = async (input, init) =>
  bound && typeof input === 'string' && input.startsWith(`${bound.SUPABASE_URL}/`)
    ? handle(new Request(input, init as RequestInit), bound)
    : globalThis.fetch(input as string, init as RequestInit)
