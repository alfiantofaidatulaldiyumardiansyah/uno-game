import { createHash } from "node:crypto";

// ---- tunables ----
export const HEARTBEAT_STALE_MS = 15_000; // no heartbeat for this long => shown as Disconnected
export const DISCONNECT_AUTOPASS_MS = 20_000;
export const DISCONNECT_REMOVE_MS = 120_000;
export const INACTIVE_ROOM_MS = 30 * 60_000;
export const ROULETTE_MS = 4_000;
export const MAP_IDS = ["neon_arcade", "wild_west", "tropical_beach", "royal_castle"] as const;
export type MapId = (typeof MAP_IDS)[number];

export class ApiError extends Error {
  status: number;
  code: string;
  data?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** Wraps a Route Handler body: converts ApiError into a JSON error response. */
export async function respond(fn: () => Promise<unknown> | unknown): Promise<Response> {
  try {
    const body = await fn();
    return Response.json(body ?? { ok: true });
  } catch (e) {
    if (e instanceof ApiError) {
      return Response.json({ error: { ...e.data, code: e.code, message: e.message } }, { status: e.status });
    }
    console.error("unhandled", e instanceof Error ? e.message : "unknown error");
    return Response.json({ error: { code: "internal", message: "Terjadi kesalahan di server" } }, { status: 500 });
  }
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  try {
    const text = await req.text();
    if (text.length > 4096) throw new ApiError(413, "too_large", "Payload terlalu besar");
    const v = text ? JSON.parse(text) : {};
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(400, "bad_request", "Payload tidak valid");
  }
}

/**
 * Identitas tanpa database: browser membuat token acak (rahasia) dan menyimpannya di localStorage.
 * ID publik pemain = hash dari token, jadi ID yang terlihat pemain lain tidak bisa dipakai menyamar.
 */
export function userIdFromToken(token: string): string {
  return createHash("sha256").update(`uno:${token}`).digest("hex").slice(0, 32);
}

export async function authUser(req: Request): Promise<{ id: string }> {
  const h = req.headers.get("authorization") ?? "";
  let token = h.startsWith("Bearer ") ? h.slice(7) : "";
  if (!token) token = new URL(req.url).searchParams.get("token") ?? ""; // EventSource tidak bisa kirim header
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) throw new ApiError(401, "unauthorized", "Sesi tidak ditemukan");
  return { id: userIdFromToken(token) };
}

export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

// ---- rate limit (in-memory) ----
const buckets = new Map<string, number[]>();
export function rateLimit(key: string, max: number, windowMs: number): void {
  const now = Date.now();
  const arr = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (arr.length >= max) {
    buckets.set(key, arr);
    throw new ApiError(429, "rate_limited", "Terlalu banyak percobaan. Coba lagi sebentar.");
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 5000) for (const [k, v] of buckets) if (!v.length || now - v[v.length - 1] > windowMs) buckets.delete(k);
}
