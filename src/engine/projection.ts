import { topCard } from "./engine.ts";
import type { Card, Color, GameMode, GameState, Rules } from "./types.ts";

export interface PublicView {
  version: number;
  mode: GameMode;
  rules: Rules;
  phase: "playing" | "finished";
  players: { id: string; handCount: number; saidUno: boolean }[];
  currentPlayerId: string;
  direction: 1 | -1;
  activeColor: Color | null;
  topCard: Card;
  /** null = dek tanpa batas (∞) */
  drawPileCount: number | null;
  pending:
    | null
    | { kind: "openingColor" }
    | { kind: "challenge"; byId: string; targetId: string }
    | { kind: "stack"; amount: number };
  deadline: number | null;
  catchWindow: { playerId: string; expiresAt: number } | null;
  winnerId: string | null;
}

export interface PrivateView {
  hand: Card[];
  /** card id that may still be played after a draw (K-7) */
  drawnCardId: number | null;
}

/** Public projection: never contains hidden cards, deck order, or Wild Draw Four legitimacy. */
export function publicView(s: GameState): PublicView {
  let pending: PublicView["pending"] = null;
  if (s.pending?.kind === "challenge") pending = { kind: "challenge", byId: s.pending.by, targetId: s.pending.target };
  else if (s.pending?.kind === "stack") pending = { kind: "stack", amount: s.pending.amount };
  else if (s.pending?.kind === "openingColor") pending = { kind: "openingColor" };
  return {
    version: s.version,
    mode: s.mode,
    rules: s.rules,
    phase: s.phase,
    players: s.players.map((p) => ({ id: p.id, handCount: p.hand.length, saidUno: p.saidUno })),
    currentPlayerId: s.players[s.current].id,
    direction: s.direction,
    activeColor: s.activeColor,
    topCard: topCard(s),
    drawPileCount: s.fresh === null ? null : s.drawPile.length + s.fresh,
    pending,
    deadline: s.deadline,
    catchWindow: s.catchWindow,
    winnerId: s.winner,
  };
}

export function privateView(s: GameState, playerId: string): PrivateView {
  const p = s.players.find((x) => x.id === playerId);
  return { hand: p ? p.hand.map((c) => ({ ...c })) : [], drawnCardId: s.players[s.current]?.id === playerId ? s.drawnCardId : null };
}
