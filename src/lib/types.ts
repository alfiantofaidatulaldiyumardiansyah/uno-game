import type { Card, GameEvent, GameOptions, PlayerStats, PublicView } from "../engine/index.ts";

export interface MemberView {
  id: string;
  name: string;
  ready: boolean;
  connected: boolean;
  isHost: boolean;
  wins: number;
  games: number;
}

export interface RoomView {
  id: string;
  code: string;
  name: string;
  hostId: string;
  privacy: "public" | "private";
  capacity: number;
  status: "waiting" | "starting" | "playing" | "finished" | "closed";
  map: "neon_arcade" | "wild_west" | "tropical_beach" | "royal_castle" | null;
  options: GameOptions;
  startingUntil: number | null;
}

export interface RoomPayload {
  serverNow: number;
  room: RoomView;
  members: MemberView[];
  game: PublicView | null;
  stats: { players: PlayerStats[]; durationMs: number | null } | null;
  events: GameEvent[];
}

export interface Snapshot extends RoomPayload {
  chat?: import("./throwables.ts").ChatMsg[];
  throws?: { id: string; fromId: string; toId: string; item: string }[];
  hand: { hand: Card[]; drawnCardId: number | null } | null;
}
