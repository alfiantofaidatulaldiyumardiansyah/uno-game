/** Shared by client and server. FR-1 / AC-14. */
export const NAME_MIN = 2;
export const NAME_MAX = 16;

export type NameCheck = { ok: true; name: string } | { ok: false; message: string };

export function checkName(raw: unknown): NameCheck {
  if (typeof raw !== "string") return { ok: false, message: "Nama wajib diisi" };
  const name = raw.normalize("NFC").trim().replace(/\s+/g, " ");
  if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) return { ok: false, message: "Nama tidak boleh berisi karakter kontrol" };
  const len = [...name].length;
  if (len === 0) return { ok: false, message: "Nama wajib diisi" };
  if (len < NAME_MIN) return { ok: false, message: `Nama minimal ${NAME_MIN} karakter` };
  if (len > NAME_MAX) return { ok: false, message: `Nama maksimal ${NAME_MAX} karakter` };
  return { ok: true, name };
}

export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I (SEC-6)
export const ROOM_CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;

export function normalizeCode(raw: string): string {
  return raw.trim().toUpperCase();
}
