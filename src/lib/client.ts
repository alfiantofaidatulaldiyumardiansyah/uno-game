"use client";
import { checkName } from "./validation.ts";

// ---- local prefs ----
const get = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const set = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
};
const num = (k: string, d: number) => {
  const v = Number(get(k));
  return get(k) === null || Number.isNaN(v) ? d : Math.min(1, Math.max(0, v));
};
export const prefs = {
  getName: () => get("uno.name") ?? "",
  setName: (n: string) => set("uno.name", n),
  /** efek suara */
  sound: () => get("uno.sound") !== "off",
  setSound: (on: boolean) => set("uno.sound", on ? "on" : "off"),
  /** musik latar */
  music: () => get("uno.music") !== "off",
  setMusic: (on: boolean) => set("uno.music", on ? "on" : "off"),
  musicVol: () => num("uno.musicVol", 0.6),
  setMusicVol: (v: number) => set("uno.musicVol", String(v)),
  sfxVol: () => num("uno.sfxVol", 0.8),
  setSfxVol: (v: number) => set("uno.sfxVol", String(v)),
  reduceMotion: () => get("uno.reduce") === "on",
  setReduceMotion: (on: boolean) => set("uno.reduce", on ? "on" : "off"),
};

// ---- sesi tanpa akun & tanpa database ----
function newToken(): string {
  const bytes = new Uint8Array(24);
  (globalThis.crypto ?? ({} as Crypto)).getRandomValues?.(bytes);
  if (bytes.every((b) => b === 0)) for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function token(): string {
  let t = get("uno.token");
  if (!t || !/^[A-Za-z0-9_-]{16,128}$/.test(t)) {
    t = newToken();
    set("uno.token", t);
  }
  return t;
}

let cachedId: string | null = null;

/** Identitas = token acak di browser ini. ID publik diturunkan server dari token. */
export async function ensureSession(): Promise<{ userId: string; token: string }> {
  const tk = token();
  if (cachedId) return { userId: cachedId, token: tk };
  const res = await fetch("/api/session", { headers: { Authorization: `Bearer ${tk}` }, cache: "no-store" }).catch(() => null);
  const json = await res?.json().catch(() => null);
  if (!res || !res.ok || !json?.userId) throw new Error("Gagal membuat sesi. Coba lagi.");
  cachedId = json.userId as string;
  return { userId: cachedId, token: tk };
}

export class ClientApiError extends Error {
  code: string;
  data: Record<string, unknown>;
  status: number;
  constructor(status: number, code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

export async function api<T = Record<string, unknown>>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const tk = token();
  const res = await fetch(path, {
    method: init.method ?? (init.body ? "POST" : "GET"),
    headers: { Authorization: `Bearer ${tk}`, "Content-Type": "application/json" },
    body: init.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = json?.error ?? {};
    const { code, message, ...rest } = e;
    throw new ClientApiError(res.status, code ?? "error", message ?? "Terjadi kesalahan", rest);
  }
  return json as T;
}

export const validName = checkName;
