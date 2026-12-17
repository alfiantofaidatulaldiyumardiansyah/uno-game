import { buildDeck, randomCard } from "./deck.ts";
import { shuffle } from "./rng.ts";
import { PRESET_RULES } from "./types.ts";
import type {
  Action,
  Card,
  Color,
  ErrorCode,
  GameEvent,
  GameOptions,
  GameState,
  Result,
  Rng,
  Rules,
  GameMode,
} from "./types.ts";

export const CATCH_WINDOW_MS = 3000;
export const CHALLENGE_RESPONSE_MS = 10_000;

class Reject extends Error {
  code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}
const reject = (code: ErrorCode, message: string): never => {
  throw new Reject(code, message);
};

// ---------- helpers ----------

export const topCard = (s: GameState): Card => s.discard[s.discard.length - 1];

export function isValidPlay(card: Card, s: GameState): boolean {
  if (card.kind === "wild" || card.kind === "wild4" || card.kind === "blank") return true;
  if (card.color !== null && card.color === s.activeColor) return true;
  const top = topCard(s);
  if (card.kind === "number") return top.kind === "number" && card.value === top.value;
  return card.kind === top.kind; // same symbol
}

export const hasValidCard = (s: GameState, playerIdx: number): boolean =>
  s.players[playerIdx].hand.some((c) => isValidPlay(c, s));

const idxOf = (s: GameState, id: string): number => s.players.findIndex((p) => p.id === id);

function step(s: GameState, from: number, steps: number): number {
  const n = s.players.length;
  return (((from + s.direction * steps) % n) + n) % n;
}

function advance(s: GameState, steps = 1): void {
  s.current = step(s, s.current, steps);
}

/**
 * Ambil satu kartu dari dek. Urutan: kartu daur ulang -> kartu baru acak (jika masih boleh dibuat)
 * -> kocok ulang discard (kecuali kartu teratas). Null jika benar-benar habis.
 */
function takeCard(s: GameState, rng: Rng, ev: GameEvent[]): Card | null {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (s.drawPile.length > 0) return s.drawPile.pop()!;
    if (s.fresh === null || s.fresh > 0) {
      if (s.fresh !== null) s.fresh -= 1;
      return randomCard(s.nextCardId++, rng);
    }
    if (s.discard.length > 1) {
      const top = s.discard.pop()!;
      s.drawPile = shuffle(s.discard, rng);
      s.discard = [top];
      ev.push({ type: "reshuffled" });
    } else return null;
  }
  return s.drawPile.pop() ?? null;
}

/** Draw up to n cards into player's hand. Handles reshuffle. Returns count actually drawn. */
function drawCards(s: GameState, playerIdx: number, n: number, rng: Rng, ev: GameEvent[]): Card[] {
  const got: Card[] = [];
  for (let i = 0; i < n; i++) {
    const c = takeCard(s, rng, ev);
    if (!c) break;
    s.players[playerIdx].hand.push(c);
    got.push(c);
  }
  const p = s.players[playerIdx];
  p.drawn += got.length;
  if (p.hand.length > 1) p.saidUno = false;
  if (got.length) ev.push({ type: "drew", playerId: p.id, count: got.length });
  return got;
}

/** Batasi jumlah kartu penalti sesuai aturan penalty limit. */
const capPenalty = (s: GameState, n: number): number => (s.rules.penaltyCap > 0 ? Math.min(n, s.rules.penaltyCap) : n);

/** Ambil kartu sampai ketemu yang bisa dimainkan (atau dek habis). Satu event "drew" saja. */
function drawUntilPlayable(s: GameState, playerIdx: number, rng: Rng, ev: GameEvent[]): Card | null {
  const p = s.players[playerIdx];
  let n = 0;
  let playable: Card | null = null;
  for (let i = 0; i < 2000; i++) {
    const c = takeCard(s, rng, ev);
    if (!c) break;
    p.hand.push(c);
    n++;
    if (isValidPlay(c, s)) {
      playable = c;
      break;
    }
  }
  p.drawn += n;
  if (p.hand.length > 1) p.saidUno = false;
  if (n) ev.push({ type: "drew", playerId: p.id, count: n });
  return playable;
}

function chaosEvent(s: GameState, playerIdx: number, rng: Rng, ev: GameEvent[]): void {
  const effect = (["reverse", "skip", "draw2"] as const)[rng.int(3)];
  ev.push({ type: "chaos", effect, playerId: s.players[playerIdx].id });
  if (effect === "reverse") {
    s.direction = (s.direction * -1) as 1 | -1;
    ev.push({ type: "reversed", direction: s.direction });
    s.current = step(s, playerIdx, 1);
  } else if (effect === "skip") {
    ev.push({ type: "skipped", playerId: s.players[s.current].id });
    advance(s, 1);
  } else {
    drawCards(s, s.current, 2, rng, ev);
  }
}

/** Tentukan aturan efektif; mode Random diacak di sini (server, saat permainan mulai). */
function resolveRules(options: GameOptions, rng: Rng): { mode: GameMode; rules: Rules; deckLimit: number } {
  const mode = options.mode ?? "custom";
  let rules: Rules = { ...(options.rules ?? PRESET_RULES.custom) };
  let deckLimit: number = options.deckLimit ?? 0;
  if (mode === "classic") {
    rules = { ...PRESET_RULES.classic };
  } else if (mode === "chaos") {
    rules = { ...PRESET_RULES.chaos, penaltyCap: [0, 100, 200, 300][rng.int(4)] };
    deckLimit = 0;
  } else if (mode === "random") {
    rules = {
      stack: rng.int(2) === 1,
      drawUntilPlayable: rng.int(2) === 1,
      drawAnytime: rng.int(2) === 1,
      penaltyCap: [0, 0, 100, 200, 300][rng.int(5)],
      chaosEvents: rng.int(4) === 0,
    };
    deckLimit = [0, 100, 200, 300][rng.int(4)];
  }
  return { mode, rules, deckLimit };
}

function setDeadline(s: GameState, now: number): void {
  if (s.phase !== "playing") {
    s.deadline = null;
    return;
  }
  if (s.pending?.kind === "challenge") s.deadline = now + CHALLENGE_RESPONSE_MS;
  else if (s.options.turnTimerSec > 0) s.deadline = now + s.options.turnTimerSec * 1000;
  else s.deadline = null;
}

function finish(s: GameState, winnerId: string, now: number, ev: GameEvent[]): void {
  s.phase = "finished";
  s.winner = winnerId;
  s.finishedAt = now;
  s.pending = null;
  s.drawnCardId = null;
  s.catchWindow = null;
  s.deadline = null;
  ev.push({ type: "win", playerId: winnerId });
}

/** Ends the current player's turn and moves to the next. */
function endTurn(s: GameState, steps = 1): void {
  s.drawnCardId = null;
  advance(s, steps);
}

// ---------- creation ----------

export function createGame(
  playerIds: string[],
  options: GameOptions,
  rng: Rng,
  now: number,
): { state: GameState; events: GameEvent[] } {
  const n = playerIds.length;
  if (n < 2 || n > 8) throw new Error("UNO needs 2-8 players");
  if (new Set(playerIds).size !== n) throw new Error("duplicate player ids");

  const { mode, rules, deckLimit } = resolveRules(options, rng);
  const classicDeck = mode === "classic";
  const players = playerIds.map((id) => ({ id, hand: [] as Card[], saidUno: false, played: 0, drawn: 0 }));
  const dealer = rng.int(n);
  // Classic: dek standar 108 kartu (tanpa Blank). Mode lain: kartu dibuat acak saat diambil.
  const stdDeck = classicDeck ? shuffle(buildDeck().filter((c) => c.kind !== "blank"), rng) : [];
  const seed = {
    drawPile: stdDeck,
    discard: [] as Card[],
    fresh: classicDeck ? 0 : deckLimit > 0 ? deckLimit : null,
    nextCardId: classicDeck ? 112 : 0,
  };
  const deckTotal = classicDeck ? stdDeck.length : deckLimit > 0 ? deckLimit : null;
  const deal = (): Card => takeCard(seed as unknown as GameState, rng, []) as Card;
  for (let r = 0; r < 7; r++) for (const p of players) p.hand.push(deal());

  let top: Card;
  const rejected: Card[] = [];
  for (;;) {
    top = deal();
    if (top.kind !== "wild4" && top.kind !== "blank") break;
    rejected.push(top); // Wild Draw Four / Blank kembali ke dek, lalu buka kartu lain
  }
  const drawPile = [...rejected, ...seed.drawPile];

  const s: GameState = {
    phase: "playing",
    options: { ...options, deckLimit: (options.deckLimit ?? 0) },
    players,
    drawPile,
    fresh: seed.fresh,
    deckTotal,
    mode,
    rules,
    nextCardId: seed.nextCardId,
    discard: [top],
    direction: 1,
    current: (dealer + 1) % n,
    activeColor: top.color,
    pending: null,
    drawnCardId: null,
    catchWindow: null,
    version: 0,
    winner: null,
    startedAt: now,
    finishedAt: null,
    deadline: null,
  };
  const ev: GameEvent[] = [];

  switch (top.kind) {
    case "wild":
      s.pending = { kind: "openingColor" };
      break;
    case "skip":
      ev.push({ type: "skipped", playerId: players[s.current].id });
      advance(s);
      break;
    case "draw2":
      drawCards(s, s.current, 2, rng, ev);
      ev.push({ type: "skipped", playerId: players[s.current].id });
      advance(s);
      break;
    case "reverse":
      s.direction = -1;
      s.current = dealer; // dealer plays first
      ev.push({ type: "reversed", direction: -1 });
      break;
    default:
      break;
  }
  ev.unshift({ type: "game_started", firstPlayerId: players[s.current].id });
  ev.push({ type: "turn", playerId: players[s.current].id });
  setDeadline(s, now);
  return { state: s, events: ev };
}

// ---------- action handling ----------

export function applyAction(state: GameState, action: Action, rng: Rng): Result {
  const s: GameState = structuredClone(state);
  const ev: GameEvent[] = [];
  try {
    if (s.phase !== "playing") reject("not_playing", "Permainan tidak sedang berjalan");
    handle(s, action, rng, ev);
    s.version += 1;
    return { ok: true, state: s, events: ev };
  } catch (e) {
    if (e instanceof Reject) return { ok: false, code: e.code, message: e.message };
    throw e;
  }
}

function requireTurn(s: GameState, playerId: string): number {
  const i = idxOf(s, playerId);
  if (i < 0) return reject("not_a_player", "Bukan pemain di permainan ini");
  if (i !== s.current) return reject("not_your_turn", "Bukan giliran Anda");
  return i;
}

function closeCatchWindowIfOther(s: GameState, actorId: string): void {
  if (s.catchWindow && s.catchWindow.playerId !== actorId) s.catchWindow = null;
}

function handle(s: GameState, a: Action, rng: Rng, ev: GameEvent[]): void {
  switch (a.type) {
    case "color":
      return doColor(s, a, ev);
    case "play":
      return doPlay(s, a, rng, ev);
    case "draw":
      return doDraw(s, a, rng, ev);
    case "pass":
      return doPass(s, a, ev);
    case "uno":
      return doUno(s, a, ev);
    case "catch":
      return doCatch(s, a, rng, ev);
    case "challenge":
      return doChallenge(s, a, rng, ev);
    case "timeout":
      return doTimeout(s, a, rng, ev);
    case "leave":
      return doLeave(s, a, rng, ev);
    default:
      return reject("bad_request", "Aksi tidak dikenal");
  }
}

function startTurn(s: GameState, now: number, ev: GameEvent[]): void {
  ev.push({ type: "turn", playerId: s.players[s.current].id });
  setDeadline(s, now);
}

function doColor(s: GameState, a: Extract<Action, { type: "color" }>, ev: GameEvent[]): void {
  if (s.pending?.kind !== "openingColor") return reject("bad_request", "Tidak perlu memilih warna");
  requireTurn(s, a.playerId);
  s.activeColor = a.color;
  s.pending = null;
  ev.push({ type: "color_chosen", playerId: a.playerId, color: a.color });
  setDeadline(s, a.now);
}

function doPlay(s: GameState, a: Extract<Action, { type: "play" }>, rng: Rng, ev: GameEvent[]): void {
  const pi = requireTurn(s, a.playerId);
  if (s.pending?.kind === "openingColor") return reject("pending_action", "Pilih warna dulu");
  if (s.pending?.kind === "challenge") return reject("pending_action", "Menunggu respons challenge");
  closeCatchWindowIfOther(s, a.playerId);

  const player = s.players[pi];
  const ci = player.hand.findIndex((c) => c.id === a.cardId);
  if (ci < 0) return reject("card_not_in_hand", "Kartu bukan milik Anda");
  const card = player.hand[ci];

  if (s.drawnCardId !== null && card.id !== s.drawnCardId)
    return reject("invalid_card", "Hanya kartu yang baru diambil yang boleh dimainkan");

  if (s.pending?.kind === "stack") {
    if (card.kind !== "draw2" && card.kind !== "wild4") return reject("invalid_card", "Ada penalti tertunda: tumpuk +2 / +4 atau ambil kartu");
  } else if (!isValidPlay(card, s)) {
    return reject("invalid_card", "Kartu tidak cocok dengan kartu di atas");
  }

  const isWild = card.kind === "wild" || card.kind === "wild4";
  if (isWild && !a.color) return reject("color_required", "Pilih warna untuk kartu Wild");

  player.hand.splice(ci, 1);
  s.discard.push(card);
  player.played += 1;
  s.drawnCardId = null;
  s.activeColor = isWild ? a.color! : card.kind === "blank" ? s.activeColor : card.color;
  ev.push({ type: "played", playerId: player.id, card, activeColor: s.activeColor });

  const last = player.hand.length === 0;
  if (player.hand.length === 1 && !player.saidUno) {
    s.catchWindow = { playerId: player.id, expiresAt: a.now + CATCH_WINDOW_MS };
  }

  const n = s.players.length;
  switch (card.kind) {
    case "number":
    case "wild":
    case "blank":
      if (last) return finish(s, player.id, a.now, ev);
      endTurn(s);
      break;
    case "skip":
      if (last) return finish(s, player.id, a.now, ev);
      ev.push({ type: "skipped", playerId: s.players[step(s, s.current, 1)].id });
      endTurn(s, 2);
      break;
    case "reverse":
      s.direction = (s.direction * -1) as 1 | -1;
      ev.push({ type: "reversed", direction: s.direction });
      if (last) return finish(s, player.id, a.now, ev);
      if (n === 2) {
        ev.push({ type: "skipped", playerId: s.players[step(s, s.current, 1)].id });
        endTurn(s, 2); // acts as Skip
      } else endTurn(s, 1);
      break;
    case "draw2":
    case "wild4": {
      // +2 dan +4 bisa ditumpuk (dicampur pun boleh) tanpa batas, sampai ada pemain yang tidak punya +2/+4.
      const prior = s.pending?.kind === "stack" ? s.pending.amount : 0;
      const amount = prior + (card.kind === "draw2" ? 2 : 4);
      if (last) {
        const target = step(s, s.current, 1);
        s.pending = null;
        drawCards(s, target, capPenalty(s, amount), rng, ev);
        ev.push({ type: "skipped", playerId: s.players[target].id });
        return finish(s, player.id, a.now, ev);
      }
      if (s.rules.stack) {
        s.pending = { kind: "stack", amount };
        endTurn(s, 1); // pemain berikutnya: tumpuk lagi atau ambil seluruhnya
      } else {
        // Tanpa stacking: target langsung mengambil penalti dan dilewati.
        const target = step(s, s.current, 1);
        drawCards(s, target, capPenalty(s, amount), rng, ev);
        ev.push({ type: "skipped", playerId: s.players[target].id });
        endTurn(s, 2);
      }
      break;
    }
  }
  if (s.rules.chaosEvents && s.pending === null && rng.int(10) === 0) chaosEvent(s, pi, rng, ev);
  startTurn(s, a.now, ev);
}

function doDraw(s: GameState, a: Extract<Action, { type: "draw" }>, rng: Rng, ev: GameEvent[]): void {
  const pi = requireTurn(s, a.playerId);
  if (s.pending?.kind === "openingColor") return reject("pending_action", "Pilih warna dulu");
  if (s.pending?.kind === "challenge") return reject("pending_action", "Menunggu respons challenge");
  closeCatchWindowIfOther(s, a.playerId);

  if (s.pending?.kind === "stack") {
    // Take the entire pending penalty, then lose the turn.
    const amount = s.pending.amount;
    s.pending = null;
    drawCards(s, pi, capPenalty(s, amount), rng, ev);
    ev.push({ type: "skipped", playerId: a.playerId });
    endTurn(s, 1);
    return startTurn(s, a.now, ev);
  }
  if (s.drawnCardId !== null) return reject("must_draw_first", "Sudah mengambil kartu; mainkan atau pass");
  if (!s.rules.drawAnytime && hasValidCard(s, pi)) return reject("has_valid_card", "Anda punya kartu yang valid");

  let playable: Card | null;
  if (s.rules.drawUntilPlayable) playable = drawUntilPlayable(s, pi, rng, ev);
  else {
    const got = drawCards(s, pi, 1, rng, ev);
    playable = got.length === 1 && isValidPlay(got[0], s) ? got[0] : null;
  }
  if (playable) {
    s.drawnCardId = playable.id; // may play only this card, or pass
    setDeadline(s, a.now);
    return;
  }
  endTurn(s, 1);
  startTurn(s, a.now, ev);
}

function doPass(s: GameState, a: Extract<Action, { type: "pass" }>, ev: GameEvent[]): void {
  requireTurn(s, a.playerId);
  if (s.drawnCardId === null) return reject("nothing_to_pass", "Pass hanya setelah mengambil kartu yang valid");
  closeCatchWindowIfOther(s, a.playerId);
  ev.push({ type: "passed", playerId: a.playerId });
  endTurn(s, 1);
  startTurn(s, a.now, ev);
}

function doUno(s: GameState, a: Extract<Action, { type: "uno" }>, ev: GameEvent[]): void {
  const pi = idxOf(s, a.playerId);
  if (pi < 0) return reject("not_a_player", "Bukan pemain di permainan ini");
  const p = s.players[pi];
  const onTurnWithTwo = pi === s.current && p.hand.length === 2 && s.pending === null;
  const justPlayedOne = p.hand.length === 1 && s.catchWindow?.playerId === p.id && a.now <= s.catchWindow.expiresAt;
  if (!onTurnWithTwo && !justPlayedOne) return reject("uno_not_allowed", "UNO belum diperlukan");
  p.saidUno = true;
  if (justPlayedOne) s.catchWindow = null;
  ev.push({ type: "uno", playerId: p.id });
}

function doCatch(s: GameState, a: Extract<Action, { type: "catch" }>, rng: Rng, ev: GameEvent[]): void {
  if (idxOf(s, a.playerId) < 0) return reject("not_a_player", "Bukan pemain di permainan ini");
  const w = s.catchWindow;
  const ti = idxOf(s, a.targetId);
  if (!w || ti < 0 || w.playerId !== a.targetId || a.targetId === a.playerId)
    return reject("catch_not_allowed", "Tidak ada yang bisa ditangkap");
  const t = s.players[ti];
  if (a.now > w.expiresAt || t.saidUno || t.hand.length !== 1)
    return reject("catch_not_allowed", "Tidak ada yang bisa ditangkap");
  s.catchWindow = null;
  ev.push({ type: "caught", playerId: t.id, byId: a.playerId });
  drawCards(s, ti, 2, rng, ev);
}

function doChallenge(s: GameState, a: Extract<Action, { type: "challenge" }>, rng: Rng, ev: GameEvent[]): void {
  const p = s.pending;
  if (p?.kind !== "challenge") return reject("no_pending_challenge", "Tidak ada Wild Draw Four yang menunggu respons");
  if (a.playerId !== p.target) return reject("not_your_turn", "Hanya target yang bisa merespons");
  closeCatchWindowIfOther(s, a.playerId);
  const ti = idxOf(s, p.target);
  const bi = idxOf(s, p.by);
  s.pending = null;

  if (!a.accept) {
    if (p.legit) {
      ev.push({ type: "challenge_result", challengerId: p.target, playedById: p.by, result: "legit" });
      drawCards(s, ti, 6, rng, ev);
      ev.push({ type: "skipped", playerId: p.target });
      if (p.last) return finish(s, p.by, a.now, ev);
      advance(s, 1);
    } else {
      ev.push({ type: "challenge_result", challengerId: p.target, playedById: p.by, result: "illegit" });
      drawCards(s, bi, 4, rng, ev);
      // target plays normally: current stays on target; player who bluffed does not win even with last card
    }
  } else {
    ev.push({ type: "challenge_result", challengerId: p.target, playedById: p.by, result: "accepted" });
    drawCards(s, ti, 4, rng, ev);
    ev.push({ type: "skipped", playerId: p.target });
    if (p.last) return finish(s, p.by, a.now, ev);
    advance(s, 1);
  }
  s.drawnCardId = null;
  startTurn(s, a.now, ev);
}

/** Server-driven: turn timer expired, or disconnected player auto-action. */
function doTimeout(s: GameState, a: Extract<Action, { type: "timeout" }>, rng: Rng, ev: GameEvent[]): void {
  if (s.pending?.kind === "challenge") {
    return doChallenge(s, { type: "challenge", playerId: s.pending.target, accept: true, now: a.now }, rng, ev);
  }
  const cur = s.players[s.current];
  if (s.pending?.kind === "openingColor") {
    // pick the most common color in hand (fallback red)
    const counts: Record<string, number> = {};
    for (const c of cur.hand) if (c.color) counts[c.color] = (counts[c.color] ?? 0) + 1;
    const best = (Object.entries(counts).sort((x, y) => y[1] - x[1])[0]?.[0] ?? "red") as Color;
    return doColor(s, { type: "color", playerId: cur.id, color: best, now: a.now }, ev);
  }
  closeCatchWindowIfOther(s, cur.id);
  if (s.pending?.kind === "stack") {
    return doDraw(s, { type: "draw", playerId: cur.id, now: a.now }, rng, ev);
  }
  if (s.drawnCardId !== null) {
    return doPass(s, { type: "pass", playerId: cur.id, now: a.now }, ev);
  }
  // draw one card; it is not auto-played; turn passes (spec section 7)
  drawCards(s, s.current, 1, rng, ev);
  endTurn(s, 1);
  startTurn(s, a.now, ev);
}

function doLeave(s: GameState, a: Extract<Action, { type: "leave" }>, rng: Rng, ev: GameEvent[]): void {
  const li = idxOf(s, a.playerId);
  if (li < 0) return reject("not_a_player", "Bukan pemain di permainan ini");
  const leaver = s.players[li];
  ev.push({ type: "player_left", playerId: leaver.id });

  const wasCurrent = li === s.current;
  const currentId = s.players[s.current].id;
  const nextId = s.players[step(s, li, 1)].id;

  // return hand to draw pile and reshuffle
  s.drawPile = shuffle([...s.drawPile, ...leaver.hand], rng);
  s.players.splice(li, 1);

  if (s.catchWindow?.playerId === leaver.id) s.catchWindow = null;

  if (s.players.length === 1) return finish(s, s.players[0].id, a.now, ev);

  const pend = s.pending;
  if (pend?.kind === "challenge" && (pend.by === leaver.id || pend.target === leaver.id)) {
    if (pend.by === leaver.id) {
      // The bluffer left: target is released without penalty and plays on.
      s.pending = null;
      s.current = idxOf(s, pend.target);
    } else {
      s.pending = null;
      s.current = idxOf(s, nextId);
    }
    s.drawnCardId = null;
    return startTurn(s, a.now, ev);
  }

  if (wasCurrent) {
    if (s.pending?.kind === "stack") s.pending = null;
    s.drawnCardId = null;
    s.current = idxOf(s, nextId);
    startTurn(s, a.now, ev);
  } else {
    s.current = idxOf(s, currentId);
  }
}

// ---------- invariants & stats ----------

export function allCards(s: GameState): Card[] {
  return [...s.drawPile, ...s.discard, ...s.players.flatMap((p) => p.hand)];
}

/** GE-6: ID kartu unik; pada dek berbatas, kartu di semua zona + sisa kartu baru = batas dek. */
export function checkInvariants(s: GameState): void {
  const cards = allCards(s);
  if (new Set(cards.map((c) => c.id)).size !== cards.length) throw new Error("invariant: duplicate card ids");
  if (s.fresh !== null && s.deckTotal !== null && cards.length + s.fresh !== s.deckTotal)
    throw new Error(`invariant: ${cards.length}+${s.fresh} cards (expected ${s.deckTotal})`);
}

export interface PlayerStats {
  playerId: string;
  played: number;
  drawn: number;
  remaining: number;
}

export function gameStats(s: GameState): { players: PlayerStats[]; durationMs: number | null } {
  return {
    players: s.players.map((p) => ({ playerId: p.id, played: p.played, drawn: p.drawn, remaining: p.hand.length })),
    durationMs: s.finishedAt === null ? null : s.finishedAt - s.startedAt,
  };
}
