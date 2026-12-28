// Web push fără dependențe: VAPID (RFC 8292) + criptare aes128gcm (RFC 8291).
// Pachetul `web-push` cere module Node pe care Workers nu le are.
import { b64u, unb64u } from './auth'

const enc = new TextEncoder()
export interface Sub { endpoint: string; p256dh: string; auth: string }
export interface Vapid { publicKey: string; privateKey: string; subject: string }

const join = (...p: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0))
  let i = 0
  for (const x of p) { out.set(x, i); i += x.length }
  return out
}
async function hkdf(salt: Uint8Array<ArrayBuffer>, ikm: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, len: number) {
  const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, len * 8))
}
export async function encrypt(sub: Sub, payload: string): Promise<Uint8Array<ArrayBuffer>> {
  const ua = unb64u(sub.p256dh)
  const mine = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']) as CryptoKeyPair
  const pub = new Uint8Array(await crypto.subtle.exportKey('raw', mine.publicKey) as ArrayBuffer)
  const theirs = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  // workers-types numește câmpul `$public`; la rulare e `public`, ca în standard.
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs } as unknown as SubtleCryptoDeriveKeyAlgorithm, mine.privateKey, 256))
  const ikm = await hkdf(unb64u(sub.auth), shared, join(enc.encode('WebPush: info\0'), ua, pub), 32)
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0') as Uint8Array<ArrayBuffer>, 16)
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0') as Uint8Array<ArrayBuffer>, 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, join(enc.encode(payload), new Uint8Array([2]))))
  return join(salt, new Uint8Array([0, 0, 16, 0, pub.length]), pub, body)
}
export async function vapidHeader(v: Vapid, endpoint: string, nowMs: number): Promise<string> {
  const pub = unb64u(v.publicKey)
  const key = await crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', d: v.privateKey, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const j = (o: unknown) => b64u(enc.encode(JSON.stringify(o)))
  const head = `${j({ typ: 'JWT', alg: 'ES256' })}.${j({ aud: new URL(endpoint).origin, exp: Math.floor(nowMs / 1000) + 12 * 3600, sub: v.subject })}`
  return `vapid t=${head}.${b64u(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head)))}, k=${v.publicKey}`
}
/** Trimite și întoarce statusul HTTP al serviciului de push. */
export async function sendPush(v: Vapid, sub: Sub, payload: string, o: { ttl: number; topic?: string }): Promise<number> {
  const r = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidHeader(v, sub.endpoint, Date.now()), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: String(o.ttl), Urgency: 'high', ...(o.topic ? { Topic: o.topic } : {}) },
    body: await encrypt(sub, payload),
  })
  await r.body?.cancel()
  return r.status
}
