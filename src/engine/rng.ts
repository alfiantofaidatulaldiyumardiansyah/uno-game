import type { Rng } from "./types.ts";

/** Cryptographic RNG (production). Uses Web Crypto, available in Node and Edge runtimes. */
export const cryptoRng: Rng = {
  int(n: number): number {
    if (!Number.isInteger(n) || n <= 0) throw new Error("rng.int: n must be positive integer");
    const max = Math.floor(0x100000000 / n) * n;
    const buf = new Uint32Array(1);
    for (;;) {
      globalThis.crypto.getRandomValues(buf);
      if (buf[0] < max) return buf[0] % n;
    }
  },
};

/** Deterministic seeded RNG (tests). mulberry32. */
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return {
    int(n: number): number {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      const r = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      return Math.floor(r * n);
    },
  };
}

export function shuffle<T>(arr: T[], rng: Rng): T[] {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = rng.int(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
