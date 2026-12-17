/** Item yang bisa dilempar ke pemain lain. Hanya efek hiburan, tidak mengubah jalannya game. */
export const THROW_ITEMS = [
  { id: "sandal", label: "Sandal", emoji: "🩴", impact: "bonk", shout: "PLAK!" },
  { id: "telur", label: "Telur", emoji: "🥚", impact: "splat", shout: "PYAR!" },
  { id: "durian", label: "Durian", emoji: "", impact: "thud", shout: "DUARR!" },
  { id: "tomat", label: "Tomat", emoji: "🍅", impact: "splat", shout: "CRATT!" },
  { id: "sepatu", label: "Sepatu", emoji: "👟", impact: "bonk", shout: "BUGH!" },
  { id: "pisang", label: "Pisang", emoji: "🍌", impact: "slip", shout: "TERPELESET!" },
] as const;

export type ThrowId = (typeof THROW_ITEMS)[number]["id"];
export const THROW_IDS: string[] = THROW_ITEMS.map((i) => i.id);
export const itemById = (id: string) => THROW_ITEMS.find((i) => i.id === id);

export interface ChatMsg {
  id: string;
  userId: string;
  name: string;
  text: string;
  at: number;
}
export interface ThrowEvt {
  id: string;
  fromId: string;
  toId: string;
  item: string;
}
