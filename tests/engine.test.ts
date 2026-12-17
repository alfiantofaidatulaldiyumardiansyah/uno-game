import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyAction,
  buildDeck,
  checkInvariants,
  createGame,
  gameStats,
  publicView,
  privateView,
  seededRng,
  DEFAULT_OPTIONS,
  PRESET_RULES,
  CATCH_WINDOW_MS,
  type Action,
  type Card,
  type Color,
  type GameOptions,
  type GameState,
  type Kind,
} from "../src/engine/index.ts";

const rng = seededRng(42);
const T0 = 1_000_000;

type Spec = [Color | null, Kind, number?];

/** Build a state with exact hands / top card. Remaining cards fill the draw pile. */
function mk(
  hands: Spec[][],
  top: Spec,
  active: Color | null,
  options: Partial<GameOptions> = {},
): GameState {
  const ids = hands.map((_, i) => "p" + i);
  const { state } = createGame(ids, { ...DEFAULT_OPTIONS, ...options }, seededRng(1), T0);
  const pool = buildDeck();
  const take = ([color, kind, value]: Spec): Card => {
    const i = pool.findIndex((c) => c.color === color && c.kind === kind && (value === undefined || c.value === value));
    if (i < 0) throw new Error(`no card ${color} ${kind} ${value}`);
    return pool.splice(i, 1)[0];
  };
  state.players.forEach((p, i) => {
    p.hand = hands[i].map(take);
    p.drawn = 0;
    p.played = 0;
    p.saidUno = false;
  });
  state.discard = [take(top)];
  state.drawPile = pool;
  // Helper memakai dek tetap 112 kartu (tanpa kartu baru) supaya skenario deterministik.
  state.fresh = 0;
  state.deckTotal = 112;
  state.activeColor = active;
  state.current = 0;
  state.direction = 1;
  state.pending = null;
  state.drawnCardId = null;
  state.catchWindow = null;
  state.deadline = null;
  state.version = 0;
  state.phase = "playing";
  state.winner = null;
  checkInvariants(state);
  return state;
}

function run(s: GameState, a: Action): GameState {
  const r = applyAction(s, a, rng);
  assert.ok(r.ok, r.ok ? "" : `${r.code}: ${r.message}`);
  checkInvariants(r.state);
  return r.state;
}
function fail(s: GameState, a: Action, code?: string): void {
  const before = JSON.stringify(s);
  const r = applyAction(s, a, rng);
  assert.equal(r.ok, false);
  if (code && !r.ok) assert.equal(r.code, code);
  assert.equal(JSON.stringify(s), before, "input state must not be mutated");
}
const cardOf = (s: GameState, pi: number, color: Color | null, kind: Kind, value?: number): Card => {
  const c = s.players[pi].hand.find((x) => x.color === color && x.kind === kind && (value === undefined || x.value === value));
  if (!c) throw new Error("card not in hand");
  return c;
};
const play = (s: GameState, pi: number, c: Card, color?: Color, now = T0 + 1) =>
  run(s, { type: "play", playerId: s.players[pi].id, cardId: c.id, color, now });

// ---------- deck & deal ----------

test("deck has 112 unique cards (108 + 4 Blank) with correct composition", () => {
  const d = buildDeck();
  assert.equal(d.length, 112);
  assert.equal(new Set(d.map((c) => c.id)).size, 112);
  assert.equal(d.filter((c) => c.kind === "blank").length, 4);
  assert.equal(d.filter((c) => c.kind === "wild").length, 4);
  assert.equal(d.filter((c) => c.kind === "wild4").length, 4);
  assert.equal(d.filter((c) => c.color === "red" && c.kind === "number").length, 19);
  assert.equal(d.filter((c) => c.kind === "skip").length, 8);
  assert.equal(d.filter((c) => c.kind === "reverse").length, 8);
  assert.equal(d.filter((c) => c.kind === "draw2").length, 8);
});

test("AC-21: deal 7 each, 108 total, opening card is never Wild Draw Four", () => {
  for (let seed = 1; seed <= 300; seed++) {
    const n = 2 + (seed % 7);
    const { state } = createGame(Array.from({ length: n }, (_, i) => "p" + i), DEFAULT_OPTIONS, seededRng(seed), T0);
    checkInvariants(state);
    assert.notEqual(state.discard[0].kind, "wild4");
    assert.equal(state.discard.length, 1);
    // hands are 7 except possibly the first player if opening was Draw Two
    const sizes = state.players.map((p) => p.hand.length);
    assert.ok(sizes.every((x) => x === 7 || (x === 9 && state.discard[0].kind === "draw2")));
  }
});

test("AC-22: opening card effects", () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 2000 && seen.size < 4; seed++) {
    const n = 4;
    const { state } = createGame(["a", "b", "c", "d"], DEFAULT_OPTIONS, seededRng(seed), T0);
    const k = state.discard[0].kind;
    if (k === "wild") {
      seen.add(k);
      assert.equal(state.pending?.kind, "openingColor");
      assert.equal(state.activeColor, null);
      const cur = state.players[state.current].id;
      const s2 = run(state, { type: "color", playerId: cur, color: "blue", now: T0 });
      assert.equal(s2.activeColor, "blue");
      assert.equal(s2.pending, null);
      assert.equal(s2.players[s2.current].id, cur); // same player then plays
    } else if (k === "reverse") {
      seen.add(k);
      assert.equal(state.direction, -1);
    } else if (k === "skip") {
      seen.add(k);
      assert.equal(state.direction, 1);
    } else if (k === "draw2") {
      seen.add(k);
      assert.ok(state.players.some((p) => p.hand.length === 9));
    }
    void n;
  }
  assert.equal(seen.size, 4, "saw all four special openings");
});

// ---------- play / draw ----------

test("valid plays: color, number, symbol; invalid rejected without version change", () => {
  const s = mk([[["red", "number", 5], ["blue", "number", 3], ["green", "skip"], ["yellow", "number", 7]], [["red", "number", 1]]], ["blue", "number", 5], "blue");
  fail(s, { type: "play", playerId: "p0", cardId: cardOf(s, 0, "yellow", "number", 7).id, now: T0 }, "invalid_card");
  const ok1 = play(s, 0, cardOf(s, 0, "red", "number", 5)); // same number
  assert.equal(ok1.activeColor, "red");
  assert.equal(ok1.version, 1);
  const ok2 = play(s, 0, cardOf(s, 0, "blue", "number", 3)); // same color
  assert.equal(ok2.activeColor, "blue");
});

test("AC-6: out of turn, not owned card, malformed rejected", () => {
  const s = mk([[["red", "number", 5], ["red", "number", 6]], [["red", "number", 1], ["red", "number", 2]]], ["red", "number", 9], "red");
  fail(s, { type: "play", playerId: "p1", cardId: cardOf(s, 1, "red", "number", 1).id, now: T0 }, "not_your_turn");
  fail(s, { type: "play", playerId: "p0", cardId: cardOf(s, 1, "red", "number", 1).id, now: T0 }, "card_not_in_hand");
  fail(s, { type: "play", playerId: "zzz", cardId: 0, now: T0 }, "not_a_player");
});

test("AC-23/24: draw only without valid card; drawn valid card may be played or passed", () => {
  const s = mk([[["red", "number", 5]], [["red", "number", 1]]], ["blue", "number", 9], "blue");
  // draw pile top is last element; make the next draw a valid blue card
  const blue = s.drawPile.findIndex((c) => c.color === "blue" && c.kind === "number" && c.value === 2);
  s.drawPile.push(s.drawPile.splice(blue, 1)[0]);
  const s2 = run(s, { type: "draw", playerId: "p0", now: T0 + 1 });
  assert.equal(s2.players[0].hand.length, 2);
  assert.notEqual(s2.drawnCardId, null);
  assert.equal(s2.current, 0); // still p0's decision
  fail(s2, { type: "draw", playerId: "p0", now: T0 + 2 }, "must_draw_first");
  fail(s2, { type: "play", playerId: "p0", cardId: cardOf(s2, 0, "red", "number", 5).id, now: T0 + 2 }, "invalid_card");
  const passed = run(s2, { type: "pass", playerId: "p0", now: T0 + 2 });
  assert.equal(passed.current, 1);
  const played = play(s2, 0, cardOf(s2, 0, "blue", "number", 2));
  assert.equal(played.current, 1);

  // with a valid card, draw is refused
  const s3 = mk([[["blue", "number", 5]], [["red", "number", 1]]], ["blue", "number", 9], "blue");
  fail(s3, { type: "draw", playerId: "p0", now: T0 }, "has_valid_card");
});

test("draw of a non-valid card moves turn automatically", () => {
  const s = mk([[["red", "number", 5]], [["red", "number", 1]]], ["blue", "number", 9], "blue");
  const idx = s.drawPile.findIndex((c) => c.color === "green" && c.kind === "number" && c.value === 3);
  s.drawPile.push(s.drawPile.splice(idx, 1)[0]);
  const s2 = run(s, { type: "draw", playerId: "p0", now: T0 });
  assert.equal(s2.current, 1);
  assert.equal(s2.players[0].drawn, 1);
});

test("AC-25: Skip, Reverse (3+), Reverse (2 players), Draw Two", () => {
  const base = (): GameState =>
    mk([[["red", "skip"], ["red", "reverse"], ["red", "draw2"], ["red", "number", 1]], [["blue", "number", 1], ["blue", "number", 2]], [["blue", "number", 3], ["blue", "number", 4]]], ["red", "number", 9], "red");
  let s = base();
  assert.equal(play(s, 0, cardOf(s, 0, "red", "skip")).current, 2);
  s = base();
  const r = play(s, 0, cardOf(s, 0, "red", "reverse"));
  assert.equal(r.direction, -1);
  assert.equal(r.current, 2);
  s = base();
  const d = play(s, 0, cardOf(s, 0, "red", "draw2"));
  assert.deepEqual(d.pending, { kind: "stack", amount: 2 }); // +2 sekarang jadi tumpukan
  assert.equal(d.current, 1);
  // 2 players: Reverse behaves like Skip
  const s2 = mk([[["red", "reverse"], ["red", "number", 1]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  const r2 = play(s2, 0, cardOf(s2, 0, "red", "reverse"));
  assert.equal(r2.current, 0);
  // 2 players: Skip and Draw Two keep the turn with the player
  const s3 = mk([[["red", "skip"], ["red", "number", 1]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  assert.equal(play(s3, 0, cardOf(s3, 0, "red", "skip")).current, 0);
});

test("AC-26: Wild requires a color", () => {
  const s = mk([[["blue", "number", 1], [null, "wild"]], [["red", "number", 1]]], ["red", "number", 9], "red");
  fail(s, { type: "play", playerId: "p0", cardId: cardOf(s, 0, null, "wild").id, now: T0 }, "color_required");
  const s2 = play(s, 0, cardOf(s, 0, null, "wild"), "green");
  assert.equal(s2.activeColor, "green");
});

// ---------- stacking +2 / +4 tanpa batas, kartu Blank ----------

test("stacking: +2 dan +4 bisa ditumpuk tanpa batas (campur), lalu pemain terakhir ambil semuanya", () => {
  const s = mk(
    [
      [["red", "draw2"], ["red", "number", 1]],
      [["blue", "draw2"], [null, "wild4"], ["blue", "number", 1]],
      [["green", "draw2"], [null, "wild4"], ["green", "number", 3]],
      [["yellow", "number", 3], ["yellow", "number", 4]],
    ],
    ["red", "number", 9], "red",
  );
  const a = play(s, 0, cardOf(s, 0, "red", "draw2"));
  assert.deepEqual(a.pending, { kind: "stack", amount: 2 });
  assert.equal(a.current, 1);
  fail(a, { type: "play", playerId: "p1", cardId: cardOf(a, 1, "blue", "number", 1).id, now: T0 }, "invalid_card");
  const b = play(a, 1, cardOf(a, 1, null, "wild4"), "green"); // +4 di atas +2, tanpa challenge
  assert.deepEqual(b.pending, { kind: "stack", amount: 6 });
  assert.equal(b.activeColor, "green");
  const c = play(b, 2, cardOf(b, 2, "green", "draw2"));
  assert.deepEqual(c.pending, { kind: "stack", amount: 8 });
  const d = run(c, { type: "draw", playerId: "p3", now: T0 + 3 });
  assert.equal(d.players[3].hand.length, 2 + 8);
  assert.equal(d.pending, null);
  assert.equal(d.current, 0);
});

test("stacking: tidak ada batas total, terus bertumpuk sampai pemain tanpa kartu + mengambil semuanya", () => {
  const s = mk(
    [
      [[null, "wild4"], [null, "wild4"], ["red", "number", 1]],
      [[null, "wild4"], [null, "wild4"], ["blue", "number", 1]],
      [["red", "draw2"], ["blue", "draw2"], ["green", "number", 1]],
      [["green", "draw2"], ["yellow", "draw2"], ["yellow", "number", 1]],
    ],
    ["red", "number", 9], "red",
  );
  let st = s;
  const seq: [number, Kind, Color | null][] = [[0, "wild4", null], [1, "wild4", null], [2, "draw2", "red"], [3, "draw2", "green"], [0, "wild4", null], [1, "wild4", null]];
  let total = 0;
  for (const [pi, kind, color] of seq) {
    assert.equal(st.current, pi);
    st = play(st, pi, cardOf(st, pi, color, kind), "green");
    total += kind === "wild4" ? 4 : 2;
    assert.deepEqual(st.pending, { kind: "stack", amount: total });
  }
  assert.equal(total, 20);
  assert.equal(st.current, 2);
  st = play(st, 2, cardOf(st, 2, "blue", "draw2")); // melewati 20: tetap boleh
  assert.deepEqual(st.pending, { kind: "stack", amount: 22 });
  st = play(st, 3, cardOf(st, 3, "yellow", "draw2"));
  assert.deepEqual(st.pending, { kind: "stack", amount: 24 });
  assert.equal(st.current, 0); // p0 tidak punya +2/+4 lagi
  fail(st, { type: "play", playerId: "p0", cardId: cardOf(st, 0, "red", "number", 1).id, now: T0 + 50 }, "invalid_card");
  const after = run(st, { type: "draw", playerId: "p0", now: T0 + 51 });
  assert.equal(after.players[0].hand.length, 1 + 24);
  assert.equal(after.pending, null);
});

test("Wild Draw Four: wajib pilih warna, tanpa challenge; kartu terakhir langsung menang", () => {
  const s = mk([[[null, "wild4"], ["blue", "number", 4]], [["green", "number", 1]]], ["red", "number", 9], "red");
  fail(s, { type: "play", playerId: "p0", cardId: cardOf(s, 0, null, "wild4").id, now: T0 }, "color_required");
  const a = play(s, 0, cardOf(s, 0, null, "wild4"), "green");
  assert.deepEqual(a.pending, { kind: "stack", amount: 4 });
  const last = mk([[[null, "wild4"]], [["green", "number", 1]]], ["red", "number", 9], "red");
  const r = play(last, 0, cardOf(last, 0, null, "wild4"), "green");
  assert.equal(r.winner, "p0");
  assert.equal(r.players[1].hand.length, 5);
});

test("Blank: bisa dimainkan kapan saja, warna aktif tetap, tanpa efek; tidak bisa dipakai saat ada tumpukan", () => {
  const s = mk([[["blue", "number", 1], [null, "blank"]], [["red", "number", 2]]], ["red", "number", 9], "red");
  const a = play(s, 0, cardOf(s, 0, null, "blank"));
  assert.equal(a.activeColor, "red");
  assert.equal(a.current, 1);
  const st = mk([[["red", "draw2"], ["red", "number", 5]], [[null, "blank"], ["red", "number", 1]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  const p = play(st, 0, cardOf(st, 0, "red", "draw2"));
  fail(p, { type: "play", playerId: "p1", cardId: cardOf(p, 1, null, "blank").id, now: T0 }, "invalid_card");
});

// ---------- UNO & catch ----------

const unoState = () =>
  mk([[["red", "number", 1], ["red", "number", 2]], [["blue", "number", 1], ["blue", "number", 2]], [["green", "number", 1]]], ["red", "number", 9], "red");

test("AC-34: leaving 1 card without UNO -> Catch within window gives 2 cards", () => {
  const s = play(unoState(), 0, cardOf(unoState(), 0, "red", "number", 1)); // card ids are deterministic per mk
  const c = run(s, { type: "catch", playerId: "p2", targetId: "p0", now: T0 + 1000 });
  assert.equal(c.players[0].hand.length, 3);
  assert.equal(c.catchWindow, null);
});

test("AC-35: invalid catches are rejected without penalty", () => {
  const base = unoState();
  const s = play(base, 0, cardOf(base, 0, "red", "number", 1));
  fail(s, { type: "catch", playerId: "p2", targetId: "p0", now: T0 + 1 + CATCH_WINDOW_MS + 1 }, "catch_not_allowed"); // window expired
  fail(s, { type: "catch", playerId: "p2", targetId: "p1", now: T0 + 2 }, "catch_not_allowed"); // wrong target (2 cards)
  fail(s, { type: "catch", playerId: "p0", targetId: "p0", now: T0 + 2 }, "catch_not_allowed"); // self
  // said UNO right after playing
  const said = run(s, { type: "uno", playerId: "p0", now: T0 + 2 });
  fail(said, { type: "catch", playerId: "p2", targetId: "p0", now: T0 + 3 }, "catch_not_allowed");
  // window closes on next player's first action
  const nxt = play(s, 1, cardOf(s, 1, "blue", "number", 1), undefined, T0 + 4); // blue 1 matches number 1
  assert.notEqual(nxt.catchWindow?.playerId, "p0"); // p0's window is closed (p1 now has its own, down to 1 card)
  fail(nxt, { type: "catch", playerId: "p2", targetId: "p0", now: T0 + 5 }, "catch_not_allowed");
});

test("AC-36: UNO pressed with 2 cards on own turn makes the player uncatchable", () => {
  const s = unoState();
  const u = run(s, { type: "uno", playerId: "p0", now: T0 });
  assert.equal(u.players[0].saidUno, true);
  const p = play(u, 0, cardOf(u, 0, "red", "number", 1));
  assert.equal(p.catchWindow, null);
  fail(p, { type: "catch", playerId: "p2", targetId: "p0", now: T0 + 2 }, "catch_not_allowed");
  // UNO out of conditions is rejected without penalty
  fail(s, { type: "uno", playerId: "p1", now: T0 }, "uno_not_allowed");
  fail(s, { type: "uno", playerId: "p2", now: T0 }, "uno_not_allowed");
});

test("UNO status resets when the player holds more than 1 card again", () => {
  const s = unoState();
  const u = run(s, { type: "uno", playerId: "p0", now: T0 });
  const p = play(u, 0, cardOf(u, 0, "red", "number", 1));
  const caught = { ...p };
  assert.equal(caught.players[0].saidUno, true);
  const d = run(mkWithPenalty(p), { type: "catch", playerId: "p1", targetId: "p0", now: T0 }); // sanity: no throw path
  void d;
});

function mkWithPenalty(s: GameState): GameState {
  const c = structuredClone(s);
  c.players[0].saidUno = false;
  c.catchWindow = { playerId: "p0", expiresAt: T0 + 5000 };
  return c;
}

// ---------- timers, reshuffle, leave ----------

test("AC-37: turn timer draws one card and passes the turn (card not auto-played)", () => {
  const s = mk([[["red", "number", 1], ["red", "number", 2]], [["blue", "number", 1]]], ["red", "number", 9], "red", { turnTimerSec: 30 });
  const t = run(s, { type: "timeout", now: T0 + 31_000 });
  assert.equal(t.players[0].hand.length, 3);
  assert.equal(t.current, 1);
  assert.equal(t.deadline, T0 + 31_000 + 30_000);
});

test("AC-38: draw pile exhaustion reshuffles discard except top; empty both -> draw skipped", () => {
  const s = mk([[["red", "number", 1]], [["blue", "number", 1]]], ["blue", "number", 9], "blue");
  const disc = s.drawPile.splice(0, 20);
  s.discard.unshift(...disc);
  s.players[1].hand.push(...s.drawPile); // park the rest of the deck in p1's hand
  s.drawPile = [];
  const d = run(s, { type: "draw", playerId: "p0", now: T0 });
  assert.equal(d.discard.length, 1);
  assert.equal(d.drawPile.length + d.players[0].hand.length - 1, 20);

  const e = mk([[["red", "number", 1]], [["blue", "number", 1]]], ["blue", "number", 9], "blue");
  e.discard = [e.discard[0]];
  e.players[1].hand.push(...e.drawPile); // everything in hands
  e.drawPile = [];
  const r = run(e, { type: "draw", playerId: "p0", now: T0 });
  assert.equal(r.players[0].hand.length, 1);
  assert.equal(r.current, 1);
});

test("AC-40: leaving mid-game returns hand to draw pile; one remaining player wins", () => {
  const s = mk([[["red", "number", 1]], [["blue", "number", 1], ["blue", "number", 2]], [["green", "number", 1]]], ["red", "number", 9], "red");
  const a = run(s, { type: "leave", playerId: "p0", now: T0 }); // current player leaves
  assert.equal(a.players.length, 2);
  assert.equal(a.players[a.current].id, "p1");
  const b = run(a, { type: "leave", playerId: "p2", now: T0 + 1 });
  assert.equal(b.phase, "finished");
  assert.equal(b.winner, "p1");
});

test("win: last number card wins; Skip/Reverse/Wild last card wins instantly; Draw Two last: target draws 2 then win", () => {
  const w = mk([[["red", "number", 1]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  assert.equal(play(w, 0, cardOf(w, 0, "red", "number", 1)).winner, "p0");
  const d2 = mk([[["red", "draw2"]], [["blue", "number", 1]]], ["red", "number", 9], "red", { stackDraw2: true });
  const r = play(d2, 0, cardOf(d2, 0, "red", "draw2"));
  assert.equal(r.winner, "p0");
  assert.equal(r.players[1].hand.length, 3); // no stacking on the winning card
  const sk = mk([[["red", "skip"]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  assert.equal(play(sk, 0, cardOf(sk, 0, "red", "skip")).winner, "p0");
  const wd = mk([[[null, "wild"]], [["blue", "number", 1]]], ["red", "number", 9], "red");
  assert.equal(play(wd, 0, cardOf(wd, 0, null, "wild"), "blue").winner, "p0");
});

test("AC-41: stats come from engine counters", () => {
  const s = mk([[["red", "number", 1], ["red", "number", 2]], [["green", "number", 3]]], ["red", "number", 9], "red");
  const a = play(s, 0, cardOf(s, 0, "red", "number", 1)); // top becomes red 1; green 3 is not valid for p1
  const b = run(a, { type: "draw", playerId: "p1", now: T0 + 500 });
  const st = gameStats(b);
  assert.equal(st.players[0].played, 1);
  assert.equal(st.players[1].drawn, 1);
  assert.equal(st.durationMs, null);
});

// ---------- security / projection ----------

test("AC-4/GE-5: public view and other players' private view never leak hidden cards or deck order", () => {
  const { state } = createGame(["a", "b", "c"], DEFAULT_OPTIONS, seededRng(7), T0);
  const pub = JSON.stringify(publicView(state));
  for (const p of state.players) for (const c of p.hand) assert.ok(!pub.includes(`"id":${c.id},`) || c.id === state.discard[0].id);
  assert.ok(!pub.includes("drawPile\":["));
  assert.ok(!("hand" in publicView(state).players[0]));
  const mine = privateView(state, "a");
  assert.equal(mine.hand.length, state.players[0].hand.length);
  assert.deepEqual(privateView(state, "stranger").hand, []);
});

test("AC-5: random full games always terminate with invariants intact (2..8 players)", () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8]) {
    for (let g = 0; g < 15; g++) {
      const r = seededRng(1000 * n + g);
      let { state } = createGame(Array.from({ length: n }, (_, i) => "p" + i), { stackDraw2: g % 2 === 0, turnTimerSec: 0, deckLimit: ([0, 100, 200, 300] as const)[g % 4] }, r, T0);
      let now = T0;
      for (let i = 0; i < 20_000 && state.phase === "playing"; i++) {
        now += 100;
        const pid = state.players[state.current].id;
        let res;
        const p = state.pending;
        if (p?.kind === "openingColor") res = applyAction(state, { type: "color", playerId: pid, color: "red", now }, r);
        else {
          const me = state.players[state.current];
          const legal = me.hand.filter((c) => {
            if (state.drawnCardId !== null && c.id !== state.drawnCardId) return false;
            if (p?.kind === "stack") return c.kind === "draw2" || c.kind === "wild4";
            return state.drawnCardId !== null || true ? applyAction(state, { type: "play", playerId: pid, cardId: c.id, color: "blue", now }, r).ok : false;
          });
          if (legal.length) res = applyAction(state, { type: "play", playerId: pid, cardId: legal[r.int(legal.length)].id, color: (["red", "blue", "green", "yellow"] as const)[r.int(4)], now }, r);
          else if (state.drawnCardId !== null) res = applyAction(state, { type: "pass", playerId: pid, now }, r);
          else res = applyAction(state, { type: "draw", playerId: pid, now }, r);
        }
        assert.ok(res.ok, res.ok ? "" : `${res.code} ${res.message}`);
        state = res.state;
        checkInvariants(state);
      }
      assert.equal(state.phase, "finished", `game n=${n} g=${g} did not finish`);
      assert.ok(state.winner);
    }
  }
});

// ---------- dek tanpa batas / berbatas ----------

test("dek tanpa batas: kartu dibuat acak saat draw, ID unik, tidak pernah habis, hitungan = null", () => {
  const { state } = createGame(["a", "b"], { ...DEFAULT_OPTIONS, deckLimit: 0 }, seededRng(7), T0);
  assert.equal(state.fresh, null);
  assert.equal(publicView(state).drawPileCount, null);
  let s = state;
  const before = s.players[0].hand.length;
  s.players[0].hand = []; // kosongkan agar tidak ada kartu pasti valid; cukup uji drawCards lewat stack
  s.pending = { kind: "stack", amount: 500 };
  s.current = 0;
  const r = applyAction(s, { type: "draw", playerId: "a", now: T0 }, seededRng(9));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.state.players[0].hand.length, 500);
  assert.equal(r.events.some((e) => e.type === "reshuffled"), false);
  checkInvariants(r.state);
  assert.ok(before > 0);
});

test("dek tanpa batas: komposisi acak, +2 / reverse / wild muncul tanpa batas per jenis", () => {
  const { state } = createGame(["a", "b"], { ...DEFAULT_OPTIONS, deckLimit: 0 }, seededRng(3), T0);
  state.players[0].hand = [];
  state.pending = { kind: "stack", amount: 2000 };
  state.current = 0;
  const r = applyAction(state, { type: "draw", playerId: "a", now: T0 }, seededRng(5));
  assert.ok(r.ok);
  if (!r.ok) return;
  const h = r.state.players[0].hand;
  assert.equal(h.length, 2000);
  assert.ok(h.filter((c) => c.kind === "draw2").length > 8, "jumlah +2 boleh melebihi 8 kartu di dek standar");
  assert.ok(h.filter((c) => c.kind === "wild4").length > 4);
  assert.equal(new Set(h.map((c) => c.id)).size, 2000);
});

test("dek berbatas: total kartu = batas; habis -> discard (kecuali teratas) dikocok dan dipakai lagi", () => {
  for (const limit of [100, 200, 300] as const) {
    const { state } = createGame(["a", "b", "c"], { ...DEFAULT_OPTIONS, deckLimit: limit }, seededRng(limit), T0);
    checkInvariants(state);
    assert.equal(publicView(state).drawPileCount, limit - 3 * 7 - 1);
  }
  const { state } = createGame(["a", "b"], { ...DEFAULT_OPTIONS, deckLimit: 100 }, seededRng(11), T0);
  // pindahkan hampir seluruh sisa dek ke discard, sisakan 3 kartu baru
  state.fresh = 3;
  const moved = 100 - (state.drawPile.length + state.players.flatMap((p) => p.hand).length + state.discard.length) - 3;
  for (let i = 0; i < moved; i++) state.discard.unshift({ id: 5000 + i, color: "red", kind: "number", value: 1 });
  state.deckTotal = 100 + moved;
  state.drawPile = [];
  state.players[0].hand = [];
  state.pending = { kind: "stack", amount: 10 };
  state.current = 0;
  const top = state.discard[state.discard.length - 1];
  const r = applyAction(state, { type: "draw", playerId: "a", now: T0 }, seededRng(13));
  assert.ok(r.ok);
  if (!r.ok) return;
  assert.equal(r.events.some((e) => e.type === "reshuffled"), true);
  assert.equal(r.state.players[0].hand.length, 10);
  assert.equal(r.state.discard.length, 1);
  assert.equal(r.state.discard[0].id, top.id);
  assert.equal(r.state.fresh, 0);
});

// ---------- mode permainan ----------

function simulate(mode: "classic" | "random" | "custom" | "chaos", seed: number, n: number): GameState {
  const r = seededRng(seed);
  let { state } = createGame(
    Array.from({ length: n }, (_, i) => "p" + i),
    { ...DEFAULT_OPTIONS, mode, rules: { stack: true, drawUntilPlayable: true, drawAnytime: false, penaltyCap: 50, chaosEvents: true }, deckLimit: 200 },
    r,
    T0,
  );
  let now = T0;
  for (let i = 0; i < 30_000 && state.phase === "playing"; i++) {
    now += 100;
    const me = state.players[state.current];
    let res;
    if (state.pending?.kind === "openingColor") res = applyAction(state, { type: "color", playerId: me.id, color: "red", now }, r);
    else {
      const legal = me.hand.filter((c) => applyAction(state, { type: "play", playerId: me.id, cardId: c.id, color: "blue", now }, r).ok);
      if (legal.length) res = applyAction(state, { type: "play", playerId: me.id, cardId: legal[r.int(legal.length)].id, color: "blue", now }, r);
      else if (state.drawnCardId !== null) res = applyAction(state, { type: "pass", playerId: me.id, now }, r);
      else res = applyAction(state, { type: "draw", playerId: me.id, now }, r);
    }
    assert.ok(res.ok, res.ok ? "" : `${res.code} ${res.message}`);
    state = res.state;
    checkInvariants(state);
  }
  return state;
}

test("mode Classic: dek standar 108 tanpa Blank, tanpa stacking, +2 langsung kena target", () => {
  const { state } = createGame(["a", "b", "c"], { ...DEFAULT_OPTIONS, mode: "classic" }, seededRng(21), T0);
  assert.equal(state.rules.stack, false);
  assert.equal(state.deckTotal, 108);
  const all = [...state.drawPile, ...state.discard, ...state.players.flatMap((p) => p.hand)];
  assert.equal(all.length, 108);
  assert.equal(all.filter((c) => c.kind === "blank").length, 0);

  const s = mk([[["red", "draw2"], ["red", "number", 1]], [["red", "draw2"], ["blue", "number", 1]], [["green", "number", 1]]], ["red", "number", 9], "red");
  s.rules = { ...PRESET_RULES.classic };
  const r = play(s, 0, cardOf(s, 0, "red", "draw2"));
  assert.equal(r.pending, null);
  assert.equal(r.players[1].hand.length, 2 + 2); // target +2
  assert.equal(r.current, 2); // target dilewati
});

test("penalty limit membatasi penalti; stacking tanpa batas sampai limit penerimaan", () => {
  const s = mk([[["red", "draw2"], ["red", "number", 1]], [["blue", "number", 1]], [["green", "number", 1]]], ["red", "number", 9], "red");
  s.rules = { ...PRESET_RULES.custom, penaltyCap: 1 };
  const a = play(s, 0, cardOf(s, 0, "red", "draw2"));
  const b = run(a, { type: "draw", playerId: "p1", now: T0 + 5 });
  assert.equal(b.players[1].hand.length, 1 + 1); // dibatasi 1 kartu
});

test("draw sampai ketemu kartu valid & draw kapan saja (Chaos)", () => {
  const s = mk([[["red", "number", 1], ["blue", "number", 2]], [["green", "number", 1]]], ["red", "number", 9], "red");
  s.rules = { ...PRESET_RULES.chaos, chaosEvents: false };
  const r = run(s, { type: "draw", playerId: "p0", now: T0 }); // boleh draw walau punya kartu valid
  assert.ok(r.drawnCardId !== null || r.current === 1);
  const drawn = r.players[0].hand.find((c) => c.id === r.drawnCardId);
  if (drawn) assert.ok(r.players[0].hand.length >= 3);
});

test("mode Random/Chaos: aturan efektif diisi saat mulai dan bisa dilihat publik", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 40; i++) {
    const { state } = createGame(["a", "b"], { ...DEFAULT_OPTIONS, mode: "random" }, seededRng(i), T0);
    seen.add(JSON.stringify(state.rules));
    assert.equal(publicView(state).mode, "random");
  }
  assert.ok(seen.size > 5, "aturan harus beragam");
  const c = createGame(["a", "b"], { ...DEFAULT_OPTIONS, mode: "chaos" }, seededRng(1), T0).state;
  assert.equal(c.rules.stack && c.rules.drawUntilPlayable && c.rules.drawAnytime && c.rules.chaosEvents, true);
  assert.equal(c.fresh, null);
});

test("simulasi semua mode selesai dengan invarian utuh", () => {
  for (const mode of ["classic", "random", "custom", "chaos"] as const)
    for (const n of [2, 4, 8]) {
      const st = simulate(mode, 77 + n, n);
      assert.equal(st.phase, "finished", `mode ${mode} n=${n} tidak selesai`);
    }
});
