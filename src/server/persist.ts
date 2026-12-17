// Penyimpanan bersama (Redis lewat REST API) supaya room tidak hilang di hosting serverless seperti Vercel,
// di mana tiap request bisa dilayani instance berbeda. Kompatibel dengan Upstash Redis / Vercel KV.
//
// Env yang dibaca (salah satu pasangan):
//   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
//   KV_REST_API_URL        + KV_REST_API_TOKEN
//
import { ApiError } from "./core.ts";

// Tanpa env tersebut (mis. `npm run dev` di PC), aplikasi memakai memori proses seperti sebelumnya.

const URL_ = (process.env.UPSTASH_REDIS_REST_URL ?? process.env.KV_REST_API_URL ?? "").replace(/\/+$/, "");
const TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN ?? process.env.KV_REST_API_TOKEN ?? "";

/** true = state disimpan di Redis bersama; false = memori proses (satu server). */
export const shared = Boolean(URL_ && TOKEN);

export type Cmd = (string | number)[];

async function post(path: string, body: unknown): Promise<unknown> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(`${URL_}${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`redis http ${res.status}`);
      return await res.json();
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("redis unreachable");
}

/** Satu perintah Redis. */
export async function cmd<T = unknown>(...args: Cmd): Promise<T> {
  const r = (await post("", args)) as { result?: T; error?: string };
  if (r.error) throw new Error(`redis: ${r.error}`);
  return r.result as T;
}

/** Beberapa perintah dalam satu HTTP request (dieksekusi berurutan). */
export async function pipe(cmds: Cmd[]): Promise<unknown[]> {
  if (cmds.length === 0) return [];
  const r = (await post("/pipeline", cmds)) as { result?: unknown; error?: string }[];
  if (!Array.isArray(r)) throw new Error("redis: respons pipeline tidak valid");
  return r.map((x) => {
    if (x.error) throw new Error(`redis: ${x.error}`);
    return x.result;
  });
}

/** Hasil HGETALL (array datar [k, v, k, v]) -> objek. */
export function toObject(flat: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(flat)) for (let i = 0; i + 1 < flat.length; i += 2) out[String(flat[i])] = String(flat[i + 1]);
  return out;
}

/** Hapus key hanya jika nilainya sama dengan ARGV[1]. */
export const DEL_IF_EQ = "if redis.call('get',KEYS[1])==ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

/** Kunci terdistribusi sederhana per room agar dua request tidak saling menimpa state. */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (!shared) return fn();
  const token = globalThis.crypto.randomUUID();
  const deadline = Date.now() + 8000;
  for (;;) {
    const ok = await cmd<string | null>("SET", key, token, "NX", "PX", 10000);
    if (ok === "OK") break;
    if (Date.now() > deadline) throw new ApiError(503, "busy", "Server sedang sibuk, coba lagi sebentar");
    await new Promise((r) => setTimeout(r, 40 + Math.floor(Math.random() * 60)));
  }
  try {
    return await fn();
  } finally {
    await cmd("EVAL", DEL_IF_EQ, 1, key, token).catch(() => undefined);
  }
}
