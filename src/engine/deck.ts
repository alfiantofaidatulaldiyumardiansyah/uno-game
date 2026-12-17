import { COLORS, type Card, type Rng } from "./types.ts";

/** 112 cards (108 standar + 4 Blank), unique ids 0..111. */
export function buildDeck(): Card[] {
  const cards: Card[] = [];
  let id = 0;
  for (const color of COLORS) {
    cards.push({ id: id++, color, kind: "number", value: 0 });
    for (let v = 1; v <= 9; v++) {
      cards.push({ id: id++, color, kind: "number", value: v });
      cards.push({ id: id++, color, kind: "number", value: v });
    }
    for (const kind of ["skip", "reverse", "draw2"] as const) {
      cards.push({ id: id++, color, kind, value: null });
      cards.push({ id: id++, color, kind, value: null });
    }
  }
  for (let i = 0; i < 4; i++) cards.push({ id: id++, color: null, kind: "wild", value: null });
  for (let i = 0; i < 4; i++) cards.push({ id: id++, color: null, kind: "wild4", value: null });
  for (let i = 0; i < 4; i++) cards.push({ id: id++, color: null, kind: "blank", value: null });
  return cards;
}

const TEMPLATES = buildDeck();

/** Kartu baru acak (tanpa batas per jenis). Peluang mengikuti komposisi dek standar. */
export function randomCard(id: number, rng: Rng): Card {
  const t = TEMPLATES[rng.int(TEMPLATES.length)];
  return { id, color: t.color, kind: t.kind, value: t.value };
}
