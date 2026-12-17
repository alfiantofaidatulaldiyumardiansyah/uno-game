import {
  COLORS,
  DEFAULT_OPTIONS,
  MAX_PENALTY_CAP,
  PRESET_RULES,
  ROOM_DEFAULT_OPTIONS,
  applyAction,
  cryptoRng,
  createGame,
  gameStats,
  privateView,
  publicView,
  type Action,
  type Color,
  type GameEvent,
  type GameMode,
  type GameOptions,
  type GameState,
  type Rules,
} from "../engine/index.ts";
import { THROW_IDS, type ChatMsg } from "../lib/throwables.ts";
import { ROOM_CODE_ALPHABET, ROOM_CODE_RE, checkName, normalizeCode } from "../lib/validation.ts";
import {
  ApiError,
  DISCONNECT_AUTOPASS_MS,
  DISCONNECT_REMOVE_MS,
  HEARTBEAT_STALE_MS,
  INACTIVE_ROOM_MS,
  MAP_IDS,
  ROULETTE_MS,
  rateLimit,
} from "./core.ts";

import { DEL_IF_EQ, cmd, pipe, shared, toObject, withLock, type Cmd } from "./persist.ts";

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface RoomRow {
  id: string;
  code: string;
  name: string;
  host_id: string;
  privacy: "public" | "private";
  capacity: number;
  status: "waiting" | "starting" | "playing" | "finished" | "closed";
  map: string | null;
  options: GameOptions;
  starting_until: string | null;
}
export interface MemberRow {
  room_id: string;
  user_id: string;
  name: string;
  ready: boolean;
  last_seen: string;
  joined_at: string;
  wins: number;
  games: number;
}
export interface GameRow {
  id: string;
  room_id: string;
  number: number;
  version: number;
  state: GameState;
}

// ---------------------------------------------------------------- in-memory store (tanpa database)
// Semua data hidup di memori proses server. Restart server = semua room & progres hilang (disengaja).

interface ThrowRec {
  id: string;
  fromId: string;
  toId: string;
  item: string;
  at: number;
}
interface RoomFull extends RoomRow {
  last_activity: number;
  chat: ChatMsg[];
  throws?: ThrowRec[]; // lemparan terbaru; dikirim lewat snapshot karena SSE tidak jalan lintas instance
}
interface Sub {
  userId: string;
  send: (event: string, data: unknown) => void;
}
interface Store {
  rooms: Map<string, RoomFull>; // by id
  codes: Map<string, string>; // code -> id
  members: Map<string, MemberRow[]>; // roomId -> members (urut join)
  bans: Map<string, Set<string>>;
  games: Map<string, GameRow>; // roomId -> game terbaru
  processed: Map<string, unknown>; // idempotensi aksi
  userRoom: Map<string, string>; // userId -> roomId
  pendingUsers: Map<string, { code: string; bound: boolean }>; // perubahan userId -> room yang belum ditulis ke Redis
  subs: Map<string, Set<Sub>>;
  timer?: ReturnType<typeof setInterval>;
}

const g = globalThis as unknown as { __unoStore?: Store };
function store(): Store {
  if (!g.__unoStore) {
    g.__unoStore = {
      rooms: new Map(),
      codes: new Map(),
      members: new Map(),
      bans: new Map(),
      games: new Map(),
      processed: new Map(),
      userRoom: new Map(),
      pendingUsers: new Map(),
      subs: new Map(),
    };
  }
  const st = g.__unoStore;
  if (!st.timer && !shared) {
    // pengganti cron: jaga deadline, disconnect, dan bersihkan room tidak aktif
    st.timer = setInterval(() => {
      sweep().catch(() => undefined);
    }, 3000);
    (st.timer as unknown as { unref?: () => void }).unref?.();
  }
  return st;
}

const iso = (ms: number) => new Date(ms).toISOString();
const isConnected = (m: MemberRow, now: number) => now - Date.parse(m.last_seen) < HEARTBEAT_STALE_MS;

// ---------------------------------------------------------------- penyimpanan bersama (Redis)
// Dengan env Redis terpasang (mis. di Vercel), setiap request: kunci room -> muat dari Redis -> proses -> simpan.
// Tanpa env, semua berjalan di memori proses seperti sebelumnya.

const TTL_S = 6 * 3600;
const rKey = (code: string) => `uno:r:${code}`; // blob room (JSON)
const sKey = (code: string) => `uno:s:${code}`; // hash userId -> last_seen (ms), ditulis tiap polling tanpa lock
const lKey = (code: string) => `uno:l:${code}`; // lock
const uKey = (userId: string) => `uno:u:${userId}`; // userId -> kode room yang diikuti
const PUB = "uno:pub"; // set kode room Public yang sedang menunggu

interface Blob {
  room: RoomFull;
  members: MemberRow[];
  bans: string[];
  game: GameRow | null;
  processed: [string, unknown][];
}

function serialize(roomId: string): Blob | null {
  const st = store();
  const room = st.rooms.get(roomId);
  if (!room) return null;
  const processed: [string, unknown][] = [];
  for (const [k, v] of st.processed) if (k.startsWith(`${roomId}:`)) processed.push([k, v]);
  return {
    room,
    members: membersOf(roomId),
    bans: [...(st.bans.get(roomId) ?? [])],
    game: st.games.get(roomId) ?? null,
    processed: processed.slice(-300),
  };
}

function hydrate(blob: Blob, seen: Record<string, string> = {}): RoomFull {
  const st = store();
  const room = blob.room;
  for (const m of blob.members) {
    const t = Number(seen[m.user_id]);
    if (t && t > Date.parse(m.last_seen)) m.last_seen = iso(t);
    st.userRoom.set(m.user_id, room.id);
  }
  st.rooms.set(room.id, room);
  st.codes.set(room.code, room.id);
  st.members.set(room.id, blob.members);
  st.bans.set(room.id, new Set(blob.bans));
  if (blob.game) st.games.set(room.id, blob.game);
  else st.games.delete(room.id);
  for (const k of [...st.processed.keys()]) if (k.startsWith(`${room.id}:`)) st.processed.delete(k);
  for (const [k, v] of blob.processed) st.processed.set(k, v);
  return room;
}

function userCmds(): Cmd[] {
  const st = store();
  const out: Cmd[] = [];
  for (const [uid, p] of st.pendingUsers) {
    if (p.bound) out.push(["SET", uKey(uid), p.code, "EX", TTL_S]);
    else out.push(["EVAL", DEL_IF_EQ, 1, uKey(uid), p.code]);
  }
  st.pendingUsers.clear();
  return out;
}

async function saveShared(code: string, roomId: string): Promise<void> {
  const st = store();
  const room = st.rooms.get(roomId);
  const cmds: Cmd[] = [];
  if (!room || room.status === "closed") {
    cmds.push(["DEL", rKey(code)], ["DEL", sKey(code)], ["SREM", PUB, code]);
  } else {
    cmds.push(["SET", rKey(code), JSON.stringify(serialize(roomId)), "EX", TTL_S], ["EXPIRE", sKey(code), TTL_S]);
    cmds.push([room.privacy === "public" && room.status === "waiting" ? "SADD" : "SREM", PUB, code]);
  }
  cmds.push(...userCmds());
  await pipe(cmds);
}

/** Jalankan operasi pada satu room dengan state terbaru, lalu simpan hasilnya (aman lintas instance). */
async function mutateRoom<T>(rawCode: string, fn: (room: RoomFull) => T | Promise<T>): Promise<T> {
  if (!shared) return fn(roomByCode(rawCode));
  const code = normalizeCode(rawCode);
  if (!ROOM_CODE_RE.test(code)) throw new ApiError(404, "not_found", "Room tidak ditemukan");
  return withLock(lKey(code), async () => {
    const [raw, seenFlat] = await pipe([["GET", rKey(code)], ["HGETALL", sKey(code)]]);
    if (!raw) throw new ApiError(404, "not_found", "Room tidak ditemukan");
    const room = hydrate(JSON.parse(raw as string) as Blob, toObject(seenFlat));
    let result: T;
    try {
      result = await fn(room);
    } catch (e) {
      await saveShared(code, room.id).catch(() => undefined); // perubahan sebagian (mis. timeout giliran) tetap disimpan
      throw e;
    }
    await saveShared(code, room.id);
    return result;
  });
}

/** Kode room yang saat ini diikuti pemain (null jika tidak ada / sudah basi). */
async function currentRoomCode(userId: string): Promise<string | null> {
  const st = store();
  if (!shared) {
    const rid = st.userRoom.get(userId);
    const r = rid ? st.rooms.get(rid) : undefined;
    return r && r.status !== "closed" ? r.code : null;
  }
  const code = await cmd<string | null>("GET", uKey(userId));
  if (!code) return null;
  const [raw, seenFlat] = await pipe([["GET", rKey(code)], ["HGETALL", sKey(code)]]);
  if (raw) {
    const m = (JSON.parse(raw as string) as Blob).members.find((x) => x.user_id === userId);
    if (m) {
      const last = Math.max(Number(toObject(seenFlat)[userId]) || 0, Date.parse(m.last_seen));
      if (Date.now() - last <= DISCONNECT_REMOVE_MS) return code;
      // sudah lama putus: keluarkan dari room lamanya supaya tidak menghalangi
      await mutateRoom(code, (r) => {
        if (membersOf(r.id).some((x) => x.user_id === userId)) removeMember(r, userId);
      }).catch(() => undefined);
    }
  }
  await cmd("EVAL", DEL_IF_EQ, 1, uKey(userId), code).catch(() => undefined);
  return null;
}

function bindUser(userId: string, room: RoomRow): void {
  const st = store();
  st.userRoom.set(userId, room.id);
  st.pendingUsers.set(userId, { code: room.code, bound: true });
}
function unbindUser(userId: string, room: RoomRow): void {
  const st = store();
  if (st.userRoom.get(userId) === room.id) st.userRoom.delete(userId);
  st.pendingUsers.set(userId, { code: room.code, bound: false });
}

// ---------------------------------------------------------------- loading

function roomByCode(code: string): RoomFull {
  const c = normalizeCode(code);
  if (!ROOM_CODE_RE.test(c)) throw new ApiError(404, "not_found", "Room tidak ditemukan");
  const id = store().codes.get(c);
  const room = id ? store().rooms.get(id) : undefined;
  if (!room || room.status === "closed") throw new ApiError(404, "not_found", "Room tidak ditemukan");
  return room;
}
const roomById = (id: string): RoomFull | null => store().rooms.get(id) ?? null;
const membersOf = (roomId: string): MemberRow[] => store().members.get(roomId) ?? [];
const latestGame = (roomId: string): GameRow | null => store().games.get(roomId) ?? null;
function requireMember(room: RoomRow, userId: string): MemberRow {
  const m = membersOf(room.id).find((x) => x.user_id === userId);
  if (m) return m;
  if (store().bans.get(room.id)?.has(userId)) throw new ApiError(403, "kicked", "Anda dikeluarkan dari room ini");
  throw new ApiError(403, "not_member", "Anda bukan anggota room ini");
}
const touch = (roomId: string) => {
  const r = roomById(roomId);
  if (r) r.last_activity = Date.now();
};

// ---------------------------------------------------------------- state push (SSE)

export function subscribe(code: string, userId: string, send: (event: string, data: unknown) => void): () => void {
  const room = roomByCode(code);
  requireMember(room, userId);
  const st = store();
  const sub: Sub = { userId, send };
  if (!st.subs.has(room.id)) st.subs.set(room.id, new Set());
  st.subs.get(room.id)!.add(sub);
  const m = membersOf(room.id).find((x) => x.user_id === userId);
  if (m) m.last_seen = iso(Date.now());
  // kirim keadaan awal
  try {
    const members = membersOf(room.id);
    const game = room.status === "waiting" ? null : latestGame(room.id);
    send("chat_history", room.chat);
    send("state", buildPublic(room, members, game));
    if (game && (room.status === "playing" || room.status === "finished")) send("hand", privateView(game.state, userId));
  } catch {
    /* ignore */
  }
  return () => {
    st.subs.get(room.id)?.delete(sub);
  };
}

function buildPublic(room: RoomRow, members: MemberRow[], game: GameRow | null, events: GameEvent[] = []) {
  const now = Date.now();
  return {
    serverNow: now,
    room: {
      id: room.id,
      code: room.code,
      name: room.name,
      hostId: room.host_id,
      privacy: room.privacy,
      capacity: room.capacity,
      status: room.status,
      map: room.map,
      options: room.options,
      startingUntil: room.starting_until ? Date.parse(room.starting_until) : null,
    },
    members: members.map((m) => ({
      id: m.user_id,
      name: m.name,
      ready: m.ready,
      connected: isConnected(m, now),
      isHost: m.user_id === room.host_id,
      wins: m.wins,
      games: m.games,
    })),
    game: game && room.status !== "waiting" ? publicView(game.state) : null,
    stats: game && game.state.phase === "finished" ? gameStats(game.state) : null,
    events,
  };
}

function pushState(roomId: string, events: GameEvent[] = []): void {
  const room = roomById(roomId);
  const subs = store().subs.get(roomId);
  if (!room || !subs || subs.size === 0) return;
  const members = membersOf(roomId);
  const game = room.status === "waiting" ? null : latestGame(roomId);
  const pub = buildPublic(room, members, game, events);
  for (const s of subs) {
    try {
      s.send("state", pub);
      if (game && (room.status === "playing" || room.status === "finished")) s.send("hand", privateView(game.state, s.userId));
    } catch {
      subs.delete(s);
    }
  }
}

// ---------------------------------------------------------------- game persistence

function saveGame(game: GameRow, next: GameState): GameRow {
  const cur = latestGame(game.room_id);
  if (!cur || cur.id !== game.id || cur.version !== game.version) throw new ApiError(409, "conflict", "Status permainan berubah, coba lagi");
  const saved: GameRow = { ...game, version: next.version, state: next };
  store().games.set(game.room_id, saved);
  return saved;
}

function applyGameAction(room: RoomRow, game: GameRow, action: Action): { game: GameRow; events: GameEvent[] } {
  const res = applyAction(game.state, action, cryptoRng);
  if (!res.ok) throw new ApiError(422, res.code, res.message);
  const saved = saveGame(game, res.state);
  if (saved.state.phase === "finished" && room.status === "playing") finishRoom(room, saved);
  return { game: saved, events: res.events };
}

function finishRoom(room: RoomRow, game: GameRow): void {
  if (room.status !== "playing") return;
  room.status = "finished";
  for (const m of membersOf(room.id)) {
    m.games += 1;
    if (game.state.winner === m.user_id) m.wins += 1;
  }
}

/** Enforce turn / challenge deadlines. Safe to call from any request. */
function enforceDeadlines(room: RoomRow, game: GameRow): GameRow {
  let gm = game;
  for (let i = 0; i < 5; i++) {
    const s = gm.state;
    if (s.phase !== "playing" || !s.deadline || Date.now() < s.deadline) break;
    try {
      gm = applyGameAction(room, gm, { type: "timeout", now: Date.now() }).game;
    } catch {
      break;
    }
  }
  return gm;
}

// ---------------------------------------------------------------- lifecycle helpers

function beginRoulette(room: RoomFull): void {
  if (room.status !== "waiting" && room.status !== "finished") throw new ApiError(409, "conflict", "Status room berubah, coba lagi");
  room.map = MAP_IDS[cryptoRng.int(MAP_IDS.length)];
  room.status = "starting";
  room.starting_until = iso(Date.now() + ROULETTE_MS);
  room.last_activity = Date.now();
}

function finalizeStarting(room: RoomFull): void {
  if (room.status !== "starting") return;
  const members = membersOf(room.id);
  if (members.length < 2) {
    room.status = "waiting";
    room.starting_until = null;
    return;
  }
  const prev = latestGame(room.id);
  const now = Date.now();
  const { state } = createGame(members.map((m) => m.user_id), room.options ?? DEFAULT_OPTIONS, cryptoRng, now);
  store().games.set(room.id, {
    id: `${room.id}:${(prev?.number ?? 0) + 1}`,
    room_id: room.id,
    number: (prev?.number ?? 0) + 1,
    version: state.version,
    state,
  });
  room.status = "playing";
  room.starting_until = null;
}

function closeRoom(roomId: string): void {
  const st = store();
  const room = st.rooms.get(roomId);
  if (!room) return;
  room.status = "closed";
  for (const m of membersOf(roomId)) unbindUser(m.user_id, room);
  // data room langsung dibuang dari memori
  st.codes.delete(room.code);
  st.rooms.delete(roomId);
  st.members.delete(roomId);
  st.bans.delete(roomId);
  st.games.delete(roomId);
  st.subs.delete(roomId);
  for (const k of st.processed.keys()) if (k.startsWith(`${roomId}:`)) st.processed.delete(k);
}

function removeMember(room: RoomFull, userId: string): void {
  const st = store();
  st.members.set(room.id, membersOf(room.id).filter((m) => m.user_id !== userId));
  unbindUser(userId, room);
  const remaining = membersOf(room.id);
  if (remaining.length === 0) return closeRoom(room.id);

  if (room.host_id === userId) room.host_id = remaining[0].user_id; // host migration

  if (room.status === "starting" && remaining.length < 2) {
    room.status = "waiting";
    room.starting_until = null;
  }
  if (room.status === "playing") {
    const game = latestGame(room.id);
    if (game && game.state.phase === "playing" && game.state.players.some((p) => p.id === userId)) {
      try {
        applyGameAction(room, game, { type: "leave", playerId: userId, now: Date.now() });
      } catch {
        /* retry on next maintenance pass */
      }
    }
  }
}

/** Roulette completion, deadlines, disconnect handling. */
export function maintain(roomId: string): void {
  let room = roomById(roomId);
  if (!room || room.status === "closed") return;
  const now = Date.now();

  if (room.status === "starting" && room.starting_until && now >= Date.parse(room.starting_until)) {
    finalizeStarting(room);
    room = roomById(roomId);
    if (!room) return;
  }

  // Buang pemain yang terputus terlalu lama di status apa pun (waiting/finished juga),
  // supaya room Public tidak menjadi "room hantu" dan slot tidak tertahan.
  for (const m of [...membersOf(room.id)]) {
    if (now - Date.parse(m.last_seen) > DISCONNECT_REMOVE_MS) {
      removeMember(room, m.user_id);
      if (!roomById(roomId)) return; // room ditutup karena kosong
    }
  }
  if (room.status !== "playing") return;

  let game = latestGame(room.id);
  if (!game) return;
  game = enforceDeadlines(room, game);

  for (const m of [...membersOf(room.id)]) {
    const idle = now - Date.parse(m.last_seen);
    if (idle > DISCONNECT_AUTOPASS_MS && game.state.phase === "playing") {
      const cur = game.state.players[game.state.current];
      if (cur?.id === m.user_id) {
        try {
          game = applyGameAction(room, game, { type: "timeout", now }).game;
        } catch {
          /* retry later */
        }
      }
    }
  }
}

// ---------------------------------------------------------------- public API

export async function listPublicRooms() {
  const now = Date.now();
  if (shared) {
    const codes = ((await cmd<string[] | null>("SMEMBERS", PUB)) ?? []).slice(0, 100);
    if (!codes.length) return [];
    const cmds: Cmd[] = [];
    for (const c of codes) cmds.push(["GET", rKey(c)], ["HGETALL", sKey(c)]);
    const res = await pipe(cmds);
    const out: { code: string; name: string; host: string; players: number; capacity: number; at: number }[] = [];
    const drop: Cmd[] = [];
    const unlist: string[] = [];
    codes.forEach((c, i) => {
      const raw = res[2 * i];
      if (!raw) return void unlist.push(c);
      const blob = JSON.parse(raw as string) as Blob;
      const seen = toObject(res[2 * i + 1]);
      const r = blob.room;
      if (r.privacy !== "public" || r.status !== "waiting") return void unlist.push(c);
      const live = blob.members.map((m) => ({ ...m, last_seen: iso(Math.max(Number(seen[m.user_id]) || 0, Date.parse(m.last_seen))) }));
      // semua anggota sudah lama putus: room ditinggalkan, hapus
      if (live.length === 0 || live.every((m) => now - Date.parse(m.last_seen) > DISCONNECT_REMOVE_MS)) {
        drop.push(["DEL", rKey(c)], ["DEL", sKey(c)]);
        return void unlist.push(c);
      }
      if (live.length >= r.capacity || !live.some((m) => isConnected(m, now))) return;
      out.push({ code: r.code, name: r.name, host: live.find((m) => m.user_id === r.host_id)?.name ?? live[0]?.name ?? "—", players: live.length, capacity: r.capacity, at: r.last_activity });
    });
    if (unlist.length) await pipe([["SREM", PUB, ...unlist], ...drop]).catch(() => undefined);
    return out.sort((a, b) => b.at - a.at).slice(0, 50).map(({ at: _at, ...rest }) => rest);
  }
  const st = store();
  return [...st.rooms.values()]
    .filter((r) => r.privacy === "public" && r.status === "waiting")
    .map((r) => ({ r, ms: membersOf(r.id) }))
    // sembunyikan room kosong / semua anggotanya sudah terputus, dan room yang penuh
    .filter(({ r, ms }) => ms.length > 0 && ms.length < r.capacity && ms.some((m) => isConnected(m, now)))
    .sort((a, b) => b.r.last_activity - a.r.last_activity)
    .slice(0, 50)
    .map(({ r, ms }) => ({
      code: r.code,
      name: r.name,
      host: ms.find((m) => m.user_id === r.host_id)?.name ?? ms[0]?.name ?? "—",
      players: ms.length,
      capacity: r.capacity,
    }));
}

/** Info sesi: id publik + (opsional) room yang masih diikuti. */
export async function sessionInfo(userId: string) {
  const code = await currentRoomCode(userId);
  return { userId, room: code ? { code } : null };
}

/** Reset: keluarkan pemain dari room apa pun yang masih ia ikuti. */
export async function resetSession(userId: string) {
  const st = store();
  const code = shared ? await cmd<string | null>("GET", uKey(userId)) : (() => { const rid = st.userRoom.get(userId); return rid ? st.rooms.get(rid)?.code ?? null : null; })();
  if (code) {
    try {
      await mutateRoom(code, (room) => {
        if (membersOf(room.id).some((m) => m.user_id === userId)) {
          removeMember(room, userId);
          pushState(room.id);
        }
      });
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "not_found")) throw e;
    }
    if (shared) await cmd("EVAL", DEL_IF_EQ, 1, uKey(userId), code).catch(() => undefined);
  }
  st.userRoom.delete(userId);
  return { ok: true };
}

function genCode(): string {
  let s = "";
  for (let i = 0; i < 6; i++) s += ROOM_CODE_ALPHABET[cryptoRng.int(ROOM_CODE_ALPHABET.length)];
  return s;
}

function uniqueName(room: RoomRow, wanted: string, userId?: string): string {
  const others = membersOf(room.id).filter((m) => m.user_id !== userId).map((m) => m.name.toLowerCase());
  let name = wanted;
  for (let i = 2; others.includes(name.toLowerCase()); i++) name = `${wanted.slice(0, 16 - String(i).length - 1)}_${i}`;
  return name;
}

function newMember(roomId: string, userId: string, name: string): MemberRow {
  const now = iso(Date.now());
  return { room_id: roomId, user_id: userId, name, ready: false, last_seen: now, joined_at: now, wins: 0, games: 0 };
}

export async function createRoom(userId: string, ip: string, rawName: unknown, body: Record<string, unknown>) {
  rateLimit(`create:${userId}`, 5, 60_000);
  rateLimit(`create-ip:${ip}`, 20, 60_000);
  const n = checkName(rawName);
  if (!n.ok) throw new ApiError(400, "bad_name", n.message);
  const st = store();

  const existing = await currentRoomCode(userId);
  if (existing) throw new ApiError(409, "already_in_room", "Anda masih berada di room lain", { roomCode: existing });

  const privacy = body.privacy === "public" ? "public" : "private";
  const capacity = Number.isInteger(body.capacity) ? (body.capacity as number) : 8;
  if (capacity < 2 || capacity > 8) throw new ApiError(400, "bad_capacity", "Kapasitas harus 2–8");
  const rn = typeof body.roomName === "string" ? body.roomName.trim().slice(0, 40) : "";
  const roomName = rn || `Room ${n.name}`;

  const id = globalThis.crypto.randomUUID();
  const build = (code: string): RoomFull => ({
    id,
    code,
    name: roomName,
    host_id: userId,
    privacy,
    capacity,
    status: "waiting",
    map: null,
    options: { ...ROOM_DEFAULT_OPTIONS, rules: { ...PRESET_RULES.classic } },
    starting_until: null,
    last_activity: Date.now(),
    chat: [],
  });
  const install = (room: RoomFull) => {
    st.rooms.set(id, room);
    st.codes.set(room.code, id);
    st.members.set(id, [newMember(id, userId, n.name)]);
    bindUser(userId, room);
  };

  for (let i = 0; i < 8; i++) {
    const code = genCode();
    if (!shared) {
      if (st.codes.has(code)) continue;
      install(build(code));
      return { code };
    }
    install(build(code));
    // klaim kode secara atomik di Redis (NX): hanya satu room yang bisa memegang kode ini
    const ok = await cmd<string | null>("SET", rKey(code), JSON.stringify(serialize(id)), "NX", "EX", TTL_S);
    if (ok === "OK") {
      await saveShared(code, id);
      return { code };
    }
    st.rooms.delete(id);
    st.codes.delete(code);
    st.members.delete(id);
    st.userRoom.delete(userId);
    st.pendingUsers.delete(userId);
  }
  throw new ApiError(500, "internal", "Gagal membuat kode room, coba lagi");
}

export async function joinRoom(userId: string, ip: string, rawName: unknown, rawCode: string) {
  rateLimit(`join:${userId}`, 10, 60_000); // code-guessing protection
  rateLimit(`join-ip:${ip}`, 40, 60_000);
  const n = checkName(rawName);
  if (!n.ok) throw new ApiError(400, "bad_name", n.message);
  const code = normalizeCode(rawCode);
  if (!ROOM_CODE_RE.test(code)) throw new ApiError(404, "not_found", "Room tidak ditemukan");

  const other = await currentRoomCode(userId);
  if (other && other !== code) throw new ApiError(409, "already_in_room", "Anda masih berada di room lain", { roomCode: other });

  return mutateRoom(code, (room) => {
    const st = store();
    if (membersOf(room.id).some((m) => m.user_id === userId)) return { code, rejoined: true };
    if (st.bans.get(room.id)?.has(userId)) throw new ApiError(403, "banned", "Anda dikeluarkan dari room ini");
    if (room.status !== "waiting") throw new ApiError(409, "not_waiting", "Permainan sudah dimulai di room ini");
    if (membersOf(room.id).length >= room.capacity) throw new ApiError(409, "full", "Room penuh");

    membersOf(room.id).push(newMember(room.id, userId, uniqueName(room, n.name)));
    bindUser(userId, room);
    room.last_activity = Date.now();
    pushState(room.id);
    return { code, rejoined: false };
  });
}

function snapshotBody(room0: RoomFull, userId: string) {
  const me = requireMember(room0, userId);
  me.last_seen = iso(Date.now());
  try {
    maintain(room0.id);
  } catch {
    /* ignore */
  }
  const room = roomById(room0.id);
  if (!room || room.status === "closed") throw new ApiError(404, "not_found", "Room sudah ditutup");
  requireMember(room, userId);
  const members = membersOf(room.id);
  const game = room.status === "waiting" ? null : latestGame(room.id);
  const pub = buildPublic(room, members, game);
  const hand = game && (room.status === "playing" || room.status === "finished") ? privateView(game.state, userId) : null;
  const throws = (room.throws ?? []).filter((t) => Date.now() - t.at < 20_000);
  return { ...pub, hand, chat: room.chat, throws };
}

/** Penanda perubahan state yang harus disimpan (bukan sekadar last_seen). */
function signature(roomId: string): string {
  const room = roomById(roomId);
  if (!room) return "gone";
  const g = latestGame(roomId);
  return [room.status, room.host_id, room.starting_until, membersOf(roomId).map((m) => m.user_id).join(","), g?.id, g?.version].join("|");
}

export async function snapshot(userId: string, rawCode: string) {
  if (!shared) return snapshotBody(roomByCode(rawCode), userId);

  // Jalur cepat (polling): baca saja + tandai last_seen lewat HSET tanpa lock. Hanya bila state perlu berubah
  // (roulette selesai, timeout giliran, pemain putus dibuang) baru masuk jalur lock + simpan.
  const code = normalizeCode(rawCode);
  if (!ROOM_CODE_RE.test(code)) throw new ApiError(404, "not_found", "Room tidak ditemukan");
  const res = await pipe([["GET", rKey(code)], ["HSET", sKey(code), userId, Date.now()], ["EXPIRE", sKey(code), TTL_S], ["HGETALL", sKey(code)]]);
  if (!res[0]) throw new ApiError(404, "not_found", "Room tidak ditemukan");
  const room = hydrate(JSON.parse(res[0] as string) as Blob, toObject(res[3]));
  requireMember(room, userId);
  const before = signature(room.id);
  let out: ReturnType<typeof snapshotBody> | undefined;
  let err: unknown;
  try {
    out = snapshotBody(room, userId);
  } catch (e) {
    err = e;
  }
  if (signature(room.id) !== before) return mutateRoom(code, (r) => snapshotBody(r, userId));
  if (err) throw err;
  return out!;
}

// ---------------------------------------------------------------- intents

const LOBBY_INTENTS = new Set(["ready", "rename", "options", "kick", "leave", "start", "rematch", "back_to_lobby", "heartbeat"]);
const GAME_INTENTS = new Set(["play_card", "color", "draw", "pass", "say_uno", "catch_uno", "challenge_response"]);

export async function handleIntent(userId: string, code: string, body: Record<string, unknown>) {
  const type = body.type;
  if (typeof type !== "string") throw new ApiError(400, "bad_request", "Intent tidak valid");
  rateLimit(`act:${userId}`, 240, 60_000);

  if (type === "leave") {
    // Leave selalu berhasil: kalau room sudah tutup / pemain sudah tidak jadi anggota, anggap sudah keluar.
    try {
      await mutateRoom(code, (r) => {
        if (membersOf(r.id).some((m) => m.user_id === userId)) {
          removeMember(r, userId);
          pushState(r.id);
        }
      });
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "not_found")) throw e;
    }
    const c = normalizeCode(code);
    if (shared) await cmd("EVAL", DEL_IF_EQ, 1, uKey(userId), c).catch(() => undefined);
    else {
      const rid = store().codes.get(c);
      if (!rid || !store().rooms.get(rid) || store().userRoom.get(userId) === rid) store().userRoom.delete(userId);
    }
    return { ok: true };
  }

  return mutateRoom(code, (room) => {
    const me = requireMember(room, userId);
    if (type === "chat") return chatIntent(room, me, body);
    if (type === "throw") return throwIntent(room, me, body);
    if (LOBBY_INTENTS.has(type)) return lobbyIntent(room, me, type, body);
    if (GAME_INTENTS.has(type)) return gameIntent(room, me, type, body);
    throw new ApiError(400, "bad_request", "Intent tidak dikenal");
  });
}

function broadcastRoom(room: RoomRow, event: string, data: unknown): void {
  for (const s of store().subs.get(room.id) ?? []) {
    try {
      s.send(event, data);
    } catch {
      /* ignore */
    }
  }
}

function chatIntent(room: RoomFull, me: MemberRow, body: Record<string, unknown>) {
  rateLimit(`chat:${me.user_id}`, 8, 10_000);
  if (typeof body.text !== "string") throw new ApiError(400, "bad_request", "Pesan tidak valid");
  // eslint-disable-next-line no-control-regex
  const text = body.text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
  if (!text) throw new ApiError(400, "bad_request", "Pesan kosong");
  const msg: ChatMsg = { id: globalThis.crypto.randomUUID(), userId: me.user_id, name: me.name, text, at: Date.now() };
  room.chat.push(msg);
  if (room.chat.length > 60) room.chat.splice(0, room.chat.length - 60);
  room.last_activity = Date.now();
  broadcastRoom(room, "chat", msg);
  return { ok: true };
}

/** Lempar item ke pemain lain — murni hiburan, tidak menyentuh state game. */
function throwIntent(room: RoomFull, me: MemberRow, body: Record<string, unknown>) {
  rateLimit(`throw:${me.user_id}`, 3, 5_000);
  const target = body.targetId;
  const item = body.item;
  if (typeof target !== "string" || typeof item !== "string" || !THROW_IDS.includes(item)) throw new ApiError(400, "bad_request", "Lemparan tidak valid");
  if (target === me.user_id) throw new ApiError(422, "bad_target", "Tidak bisa melempar diri sendiri");
  if (!membersOf(room.id).some((m) => m.user_id === target)) throw new ApiError(404, "not_found", "Pemain tidak ditemukan");
  const rec: ThrowRec = { id: globalThis.crypto.randomUUID(), fromId: me.user_id, toId: target, item, at: Date.now() };
  room.last_activity = rec.at;
  room.throws = [...(room.throws ?? []).filter((t) => rec.at - t.at < 20_000), rec].slice(-10);
  broadcastRoom(room, "throw", { id: rec.id, fromId: rec.fromId, toId: rec.toId, item });
  return { ok: true };
}

function requireHost(room: RoomRow, userId: string): void {
  if (room.host_id !== userId) throw new ApiError(403, "forbidden", "Hanya host yang boleh melakukan ini");
}

function lobbyIntent(room: RoomFull, me: MemberRow, type: string, body: Record<string, unknown>) {
  const uid = me.user_id;
  const now = Date.now();
  const st = store();

  switch (type) {
    case "heartbeat": {
      me.last_seen = iso(now);
      try {
        maintain(room.id);
      } catch {
        /* ignore */
      }
      return { ok: true };
    }
    case "ready": {
      if (room.status !== "waiting") throw new ApiError(409, "bad_state", "Room tidak sedang menunggu");
      me.ready = body.ready === true;
      break;
    }
    case "rename": {
      if (room.status !== "waiting" && room.status !== "finished") throw new ApiError(409, "bad_state", "Nama tidak bisa diganti saat bermain");
      const n = checkName(body.name);
      if (!n.ok) throw new ApiError(400, "bad_name", n.message);
      me.name = uniqueName(room, n.name, uid);
      break;
    }
    case "options": {
      requireHost(room, uid);
      if (room.status !== "waiting") throw new ApiError(409, "locked", "Opsi terkunci setelah permainan dimulai");
      const opts = { ...(room.options ?? DEFAULT_OPTIONS) };
      let capacity = room.capacity;
      let privacy = room.privacy;
      if (body.capacity !== undefined) {
        const c = body.capacity;
        const count = membersOf(room.id).length;
        if (!Number.isInteger(c) || (c as number) < 2 || (c as number) > 8) throw new ApiError(400, "bad_capacity", "Kapasitas harus 2–8");
        if ((c as number) < count) throw new ApiError(409, "capacity_below_players", "Kapasitas tidak boleh di bawah jumlah pemain");
        capacity = c as number;
      }
      if (body.privacy !== undefined) {
        if (body.privacy !== "public" && body.privacy !== "private") throw new ApiError(400, "bad_request", "Privacy tidak valid");
        privacy = body.privacy;
      }
      if (body.turnTimerSec !== undefined) {
        if (![0, 30, 60, 90].includes(body.turnTimerSec as number)) throw new ApiError(400, "bad_request", "Timer tidak valid");
        opts.turnTimerSec = body.turnTimerSec as GameOptions["turnTimerSec"];
      }
      if (body.mode !== undefined) {
        const modes: GameMode[] = ["classic", "random", "custom", "chaos"];
        if (!modes.includes(body.mode as GameMode)) throw new ApiError(400, "bad_request", "Mode tidak valid");
        const next = body.mode as GameMode;
        if (next !== (opts.mode ?? "custom")) opts.rules = { ...PRESET_RULES[next] };
        opts.mode = next;
      }
      if (body.rules !== undefined) {
        if ((opts.mode ?? "custom") !== "custom") throw new ApiError(409, "bad_request", "Aturan hanya bisa diubah di mode Custom");
        const r = body.rules as Partial<Record<keyof Rules, unknown>> | null;
        if (!r || typeof r !== "object") throw new ApiError(400, "bad_request", "Aturan tidak valid");
        const next: Rules = { ...(opts.rules ?? PRESET_RULES.custom) };
        for (const k of ["stack", "drawUntilPlayable", "drawAnytime", "chaosEvents"] as const) {
          if (r[k] !== undefined) {
            if (typeof r[k] !== "boolean") throw new ApiError(400, "bad_request", "Aturan tidak valid");
            next[k] = r[k] as boolean;
          }
        }
        if (r.penaltyCap !== undefined) {
          const c = r.penaltyCap;
          if (!Number.isInteger(c) || (c as number) < 0 || (c as number) > MAX_PENALTY_CAP) throw new ApiError(400, "bad_request", `Batas penalti 0–${MAX_PENALTY_CAP}`);
          next.penaltyCap = c as number;
        }
        opts.rules = next;
      }
      if (body.deckLimit !== undefined) {
        if (![0, 100, 200, 300].includes(body.deckLimit as number)) throw new ApiError(400, "bad_request", "Batas dek tidak valid");
        opts.deckLimit = body.deckLimit as GameOptions["deckLimit"];
      }
      if (body.stackDraw2 !== undefined) {
        if (typeof body.stackDraw2 !== "boolean") throw new ApiError(400, "bad_request", "Opsi tidak valid");
        opts.stackDraw2 = body.stackDraw2;
      }
      room.capacity = capacity;
      room.privacy = privacy;
      room.options = opts;
      break;
    }
    case "kick": {
      rateLimit(`kick:${uid}`, 10, 60_000);
      requireHost(room, uid);
      if (room.status !== "waiting") throw new ApiError(409, "bad_state", "Kick hanya bisa saat menunggu");
      const target = body.targetId;
      if (typeof target !== "string") throw new ApiError(400, "bad_request", "Target tidak valid");
      if (target === uid) throw new ApiError(422, "cannot_kick_self", "Host tidak bisa mengeluarkan dirinya sendiri");
      if (!membersOf(room.id).some((m) => m.user_id === target)) return { ok: true };
      if (!st.bans.has(room.id)) st.bans.set(room.id, new Set());
      st.bans.get(room.id)!.add(target);
      for (const s of st.subs.get(room.id) ?? []) if (s.userId === target) s.send("kicked", { userId: target });
      removeMember(room, target);
      break;
    }
    case "leave": {
      removeMember(room, uid);
      break;
    }
    case "start": {
      requireHost(room, uid);
      if (room.status !== "waiting") throw new ApiError(409, "bad_state", "Room tidak sedang menunggu");
      const members = membersOf(room.id);
      const connected = members.filter((m) => m.user_id === uid || isConnected(m, now));
      if (connected.length < 2) throw new ApiError(422, "not_enough_players", "Minimal 2 pemain terhubung");
      if (members.some((m) => m.user_id !== room.host_id && !m.ready)) throw new ApiError(422, "not_ready", "Semua pemain harus Ready");
      beginRoulette(room);
      break;
    }
    case "rematch": {
      requireHost(room, uid);
      if (room.status !== "finished") throw new ApiError(409, "bad_state", "Rematch hanya setelah permainan selesai");
      const members = membersOf(room.id);
      const connected = members.filter((m) => m.user_id === uid || isConnected(m, now));
      if (connected.length < 2) {
        room.status = "waiting";
        break;
      }
      beginRoulette(room);
      break;
    }
    case "back_to_lobby": {
      requireHost(room, uid);
      if (room.status !== "finished") throw new ApiError(409, "bad_state", "Hanya setelah permainan selesai");
      room.status = "waiting";
      for (const m of membersOf(room.id)) m.ready = false;
      break;
    }
  }
  touch(room.id);
  pushState(room.id);
  // selesai roulette tepat waktu: jadwalkan finalisasi agar tidak menunggu polling
  if (!shared && room.status === "starting" && room.starting_until) {
    const ms = Math.max(0, Date.parse(room.starting_until) - Date.now()) + 30;
    const id = room.id;
    setTimeout(() => {
      try {
        maintain(id);
        pushState(id);
      } catch {
        /* ignore */
      }
    }, ms);
  }
  return { ok: true };
}

function gameIntent(room: RoomFull, me: MemberRow, type: string, body: Record<string, unknown>) {
  const uid = me.user_id;
  if (room.status !== "playing") throw new ApiError(409, "not_playing", "Permainan tidak sedang berjalan");

  const key = body.idempotencyKey;
  const expected = body.expectedVersion;
  if (typeof key !== "string" || key.length === 0 || key.length > 64) throw new ApiError(400, "bad_request", "idempotencyKey wajib");
  if (!Number.isInteger(expected)) throw new ApiError(400, "bad_request", "expectedVersion wajib");

  let game = latestGame(room.id);
  if (!game) throw new ApiError(409, "not_playing", "Permainan belum dimulai");

  const pk = `${room.id}:${game.id}:${uid}:${key}`;
  const done = store().processed.get(pk);
  if (done) return done; // duplikat: tanpa efek kedua

  game = enforceDeadlines(room, game);
  if (game.state.version !== expected) {
    throw new ApiError(409, "stale_version", "State sudah berubah", { version: game.state.version });
  }

  const now = Date.now();
  let action: Action;
  switch (type) {
    case "play_card": {
      if (!Number.isInteger(body.cardId)) throw new ApiError(400, "bad_request", "cardId tidak valid");
      let color: Color | undefined;
      if (body.color !== undefined) {
        if (!COLORS.includes(body.color as Color)) throw new ApiError(400, "bad_request", "Warna tidak valid");
        color = body.color as Color;
      }
      action = { type: "play", playerId: uid, cardId: body.cardId as number, color, now };
      break;
    }
    case "color":
      if (!COLORS.includes(body.color as Color)) throw new ApiError(400, "bad_request", "Warna tidak valid");
      action = { type: "color", playerId: uid, color: body.color as Color, now };
      break;
    case "draw":
      action = { type: "draw", playerId: uid, now };
      break;
    case "pass":
      action = { type: "pass", playerId: uid, now };
      break;
    case "say_uno":
      action = { type: "uno", playerId: uid, now };
      break;
    case "catch_uno":
      if (typeof body.targetId !== "string") throw new ApiError(400, "bad_request", "Target tidak valid");
      action = { type: "catch", playerId: uid, targetId: body.targetId, now };
      break;
    default:
      if (typeof body.accept !== "boolean") throw new ApiError(400, "bad_request", "accept wajib");
      action = { type: "challenge", playerId: uid, accept: body.accept, now };
  }

  const { game: saved, events } = applyGameAction(room, game, action);
  const response = { ok: true, version: saved.state.version };
  const proc = store().processed;
  proc.set(pk, response);
  if (proc.size > 5000) for (const k of proc.keys()) { proc.delete(k); if (proc.size <= 2500) break; }
  touch(room.id);
  pushState(room.id, events);
  return response;
}

// ---------------------------------------------------------------- sweep (pengganti cron)

export async function sweep() {
  const st = store();
  const now = Date.now();
  for (const r of [...st.rooms.values()]) {
    const before = latestGame(r.id)?.version;
    const beforeStatus = r.status;
    const beforeMembers = membersOf(r.id).length;
    try {
      maintain(r.id);
    } catch {
      /* ignore */
    }
    if (!st.rooms.has(r.id)) continue; // sudah ditutup oleh maintain
    if (before !== latestGame(r.id)?.version || beforeStatus !== r.status || beforeMembers !== membersOf(r.id).length) pushState(r.id);
    if (now - r.last_activity > INACTIVE_ROOM_MS) closeRoom(r.id);
  }
}
