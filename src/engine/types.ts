export type Color = "red" | "blue" | "green" | "yellow";
export type Kind = "number" | "skip" | "reverse" | "draw2" | "wild" | "wild4" | "blank";

export const COLORS: Color[] = ["red", "blue", "green", "yellow"];

export interface Card {
  id: number;
  color: Color | null;
  kind: Kind;
  value: number | null;
}

export type GameMode = "classic" | "random" | "custom" | "chaos";

/** Aturan efektif yang dipakai engine selama permainan. */
export interface Rules {
  /** +2 / +4 bisa ditumpuk tanpa batas sampai ada pemain tanpa kartu +. */
  stack: boolean;
  /** Draw terus sampai ketemu kartu yang bisa dimainkan. */
  drawUntilPlayable: boolean;
  /** Boleh draw walau punya kartu yang cocok. */
  drawAnytime: boolean;
  /** Maks kartu yang diterima pemain dari satu penalti. 0 = tanpa batas. */
  penaltyCap: number;
  /** Efek acak (Chaos) bisa terjadi setelah kartu dimainkan. */
  chaosEvents: boolean;
}

export const PRESET_RULES: Record<GameMode, Rules> = {
  classic: { stack: false, drawUntilPlayable: false, drawAnytime: false, penaltyCap: 0, chaosEvents: false },
  random: { stack: false, drawUntilPlayable: false, drawAnytime: false, penaltyCap: 0, chaosEvents: false }, // diacak saat mulai
  custom: { stack: true, drawUntilPlayable: false, drawAnytime: false, penaltyCap: 0, chaosEvents: false },
  chaos: { stack: true, drawUntilPlayable: true, drawAnytime: true, penaltyCap: 0, chaosEvents: true },
};

export const MAX_PENALTY_CAP = 1000;

export interface GameOptions {
  /** Mode permainan. Opsional demi kompatibilitas data lama (dianggap custom). */
  mode?: GameMode;
  /** Aturan untuk mode custom. */
  rules?: Rules;
  stackDraw2: boolean;
  /** 0 = off */
  turnTimerSec: 0 | 30 | 60 | 90;
  /** 0 = dek tanpa batas (kartu dibuat acak saat diambil); selain itu total kartu dalam permainan. */
  deckLimit: 0 | 100 | 200 | 300;
}

/** Komposisi acuan: 108 standar + 4 Blank. Dipakai sebagai bobot peluang saat kartu dibuat acak. */
export const DECK_SIZE = 112;

export const DECK_LIMITS = [0, 100, 200, 300] as const;

/** stackDraw2 dipertahankan demi kompatibilitas; +2 dan +4 SELALU bisa ditumpuk tanpa batas. */
export const DEFAULT_OPTIONS: GameOptions = { stackDraw2: true, turnTimerSec: 0, deckLimit: 0, mode: "custom", rules: { ...PRESET_RULES.custom } };

/** Opsi awal room baru: mode Classic. */
export const ROOM_DEFAULT_OPTIONS: GameOptions = { stackDraw2: false, turnTimerSec: 0, deckLimit: 0, mode: "classic", rules: { ...PRESET_RULES.classic } };

export interface PlayerState {
  id: string;
  hand: Card[];
  saidUno: boolean;
  played: number;
  drawn: number;
}

export type Pending =
  | { kind: "openingColor" }
  | { kind: "challenge"; by: string; target: string; legit: boolean; last: boolean }
  | { kind: "stack"; amount: number };

export interface GameState {
  phase: "playing" | "finished";
  options: GameOptions;
  players: PlayerState[]; // seat order
  /** Kartu daur ulang (hasil kocok discard / kartu pemain keluar). Kartu baru dibuat acak saat draw. */
  drawPile: Card[];
  /** Sisa kartu baru yang boleh dibuat. null = tanpa batas. */
  fresh: number | null;
  /** Total kartu pada dek berbatas (semua zona + fresh). null = tanpa batas. */
  deckTotal: number | null;
  mode: GameMode;
  /** Aturan efektif (sudah diacak untuk mode Random). */
  rules: Rules;
  /** ID kartu berikutnya yang akan dibuat. */
  nextCardId: number;
  discard: Card[];
  direction: 1 | -1;
  current: number;
  activeColor: Color | null;
  pending: Pending | null;
  /** card drawn this turn that may still be played (K-7) */
  drawnCardId: number | null;
  catchWindow: { playerId: string; expiresAt: number } | null;
  version: number;
  winner: string | null;
  startedAt: number;
  finishedAt: number | null;
  /** deadline (ms epoch) for the current turn / challenge response, or null */
  deadline: number | null;
}

export type Action =
  | { type: "play"; playerId: string; cardId: number; color?: Color; now: number }
  | { type: "color"; playerId: string; color: Color; now: number }
  | { type: "draw"; playerId: string; now: number }
  | { type: "pass"; playerId: string; now: number }
  | { type: "uno"; playerId: string; now: number }
  | { type: "catch"; playerId: string; targetId: string; now: number }
  | { type: "challenge"; playerId: string; accept: boolean; now: number }
  | { type: "timeout"; now: number }
  | { type: "leave"; playerId: string; now: number };

export type GameEvent =
  | { type: "game_started"; firstPlayerId: string }
  | { type: "played"; playerId: string; card: Card; activeColor: Color | null }
  | { type: "drew"; playerId: string; count: number }
  | { type: "skipped"; playerId: string }
  | { type: "reversed"; direction: 1 | -1 }
  | { type: "color_chosen"; playerId: string; color: Color }
  | { type: "passed"; playerId: string }
  | { type: "uno"; playerId: string }
  | { type: "caught"; playerId: string; byId: string }
  | { type: "challenge_pending"; byId: string; targetId: string }
  | { type: "challenge_result"; challengerId: string; playedById: string; result: "legit" | "illegit" | "accepted" }
  | { type: "reshuffled" }
  | { type: "chaos"; effect: "reverse" | "skip" | "draw2"; playerId: string }
  | { type: "player_left"; playerId: string }
  | { type: "turn"; playerId: string }
  | { type: "win"; playerId: string };

export type ErrorCode =
  | "not_playing"
  | "not_your_turn"
  | "not_a_player"
  | "card_not_in_hand"
  | "invalid_card"
  | "color_required"
  | "must_draw_first"
  | "has_valid_card"
  | "nothing_to_pass"
  | "pending_action"
  | "uno_not_allowed"
  | "catch_not_allowed"
  | "no_pending_challenge"
  | "bad_request";

export type Result =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; code: ErrorCode; message: string };

export interface Rng {
  /** uniform integer in [0, n) */
  int(n: number): number;
}
