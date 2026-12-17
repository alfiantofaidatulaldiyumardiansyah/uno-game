"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AnimatePresence, motion } from "motion/react";
import { COLORS, type Card, type Color, type GameEvent, type PublicView } from "../engine/index.ts";
import { ClientApiError, api, ensureSession, prefs } from "../lib/client.ts";
import { setTrack, sfx, type Sfx } from "../lib/audio.ts";
import { t } from "../lib/i18n.ts";
import { MAPS, MAP_LIST } from "../lib/maps.ts";
import type { MemberView, RoomPayload, Snapshot } from "../lib/types.ts";
import { ChatDock, ThrowLayer, ThrowModal, type ChatLine } from "./Social.tsx";
import { itemById, type ChatMsg, type ThrowEvt } from "../lib/throwables.ts";
import { COLOR_NAME, COLOR_SYMBOL, CardBack, CardView } from "./CardView.tsx";
import { CardFan } from "./CardFan.tsx";
import { GameModePicker, modeTitle, rulesSummary } from "./GameModes.tsx";
import { HomeBackdrop } from "./Brand.tsx";

type Hand = { hand: Card[]; drawnCardId: number | null };

function hintPlayable(card: Card, g: PublicView, hand: Hand, myTurn: boolean): boolean {
  if (!myTurn || g.phase !== "playing") return false;
  if (g.pending?.kind === "challenge" || g.pending?.kind === "openingColor") return false;
  if (hand.drawnCardId !== null && card.id !== hand.drawnCardId) return false;
  if (g.pending?.kind === "stack") return (card.kind === "draw2" || card.kind === "wild4");
  if (card.kind === "wild" || card.kind === "wild4" || card.kind === "blank") return true;
  if (card.color && card.color === g.activeColor) return true;
  const top = g.topCard;
  return card.kind === "number" ? top.kind === "number" && top.value === card.value : card.kind === top.kind;
}

export function RoomScreen({ code, userId }: { code: string; userId: string }) {
  const router = useRouter();
  const [snap, setSnap] = useState<RoomPayload | null>(null);
  const [hand, setHand] = useState<Hand | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const leavingRef = useRef(false);
  const missCount = useRef(0); // not_found beruntun; fatal hanya setelah beberapa kali (bukan sekali gagal)
  const [online, setOnline] = useState(true);
  const [rtOk, setRtOk] = useState(false);
  const [toast, setToast] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<string[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [lines, setLines] = useState<ChatLine[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [flies, setFlies] = useState<ThrowEvt[]>([]);
  const [throwTarget, setThrowTarget] = useState<string | null>(null);
  const chatOpenRef = useRef(false);
  const offset = useRef(0);
  const snapRef = useRef<RoomPayload | null>(null);

  const nameOf = useCallback((id: string) => snapRef.current?.members.find((m) => m.id === id)?.name ?? "Pemain", []);

  const addLines = useCallback((incoming: ChatLine[], fromHistory = false) => {
    setLines((prev) => {
      const seen = new Set(prev.map((l) => l.id));
      const fresh = incoming.filter((l) => !seen.has(l.id));
      if (!fresh.length) return prev;
      if (!fromHistory) {
        const others = fresh.filter((l) => l.kind === "chat" && !l.mine);
        if (others.length) {
          sfx("msg");
          if (!chatOpenRef.current) setUnread((u) => u + others.length);
        }
      }
      return [...prev, ...fresh].sort((a, b) => a.at - b.at).slice(-80);
    });
  }, []);
  const toLine = useCallback((m: ChatMsg): ChatLine => ({ id: m.id, kind: "chat", name: m.name, text: m.text, mine: m.userId === userId, at: m.at }), [userId]);

  const apply = useCallback((p: RoomPayload) => {
    offset.current = p.serverNow - Date.now();
    const prev = snapRef.current;
    // ignore out-of-order state within the same phase (RT-5/RT-6)
    if (prev && prev.room.id === p.room.id && prev.room.status === p.room.status && prev.game && p.game && p.game.version < prev.game.version) return;
    snapRef.current = p;
    setSnap(p);
    if (p.events?.length) {
      setLog((l) => [...p.events.map((e) => eventText(e, nameOf)).filter(Boolean) as string[], ...l].slice(0, 6));
      playEventSfx(p.events, userId);
    }
  }, [nameOf, userId]);

  // Lemparan bisa datang dari SSE maupun snapshot (polling); id yang sama hanya diputar sekali.
  const seenThrows = useRef<Set<string>>(new Set());
  const chatReady = useRef(false);
  const handleThrow = useCallback((th: ThrowEvt) => {
    if (seenThrows.current.has(th.id)) return;
    seenThrows.current.add(th.id);
    setFlies((f) => (f.some((x) => x.id === th.id) ? f : [...f, th]));
    const it = itemById(th.item);
    const nm = (id: string) => (id === userId ? "Kamu" : snapRef.current?.members.find((m) => m.id === id)?.name ?? "Pemain");
    addLines([{ id: `t-${th.id}`, kind: "sys", name: "", text: `${nm(th.fromId)} melempar ${it?.label ?? "sesuatu"} ke ${nm(th.toId)}!`, mine: false, at: Date.now() }], true);
  }, [userId, addLines]);

  const refresh = useCallback(async () => {
    if (leavingRef.current) return;
    try {
      const s = await api<Snapshot>(`/api/rooms/${code}/snapshot`);
      if (leavingRef.current) return;
      missCount.current = 0;
      apply(s);
      setHand(s.hand);
      setOnline(true);
      // chat & lemparan lewat polling (SSE tidak tersedia di hosting serverless)
      if (s.chat) addLines(s.chat.map(toLine), !chatReady.current);
      chatReady.current = true;
      s.throws?.forEach(handleThrow);
    } catch (e) {
      if (leavingRef.current) return;
      if (e instanceof ClientApiError && e.code === "not_found") {
        // Jangan langsung "Room tidak ditemukan": beri beberapa kesempatan dulu (request nyasar / room baru dibuat).
        missCount.current += 1;
        if (missCount.current >= 3) setFatal(e.message);
        else setOnline(false);
      } else if (e instanceof ClientApiError && ["kicked", "not_member"].includes(e.code)) setFatal(e.code === "kicked" ? t("err.kicked") : e.message);
      else setOnline(false);
    }
  }, [code, apply, addLines, toLine, handleThrow]);

  // Keluar dari room: hentikan polling/SSE lebih dulu supaya tidak muncul "Room tidak ditemukan" saat berpindah halaman.
  const leaveRoom = useCallback(async () => {
    if (leavingRef.current) return;
    leavingRef.current = true;
    setLeaving(true);
    try {
      await api(`/api/rooms/${code}/intent`, { body: { type: "leave" } });
    } catch {
      /* server menganggap leave selalu berhasil; abaikan */
    }
    router.replace("/");
  }, [code, router]);

  // initial load + polling (doubles as heartbeat; faster when realtime is down: RT-7)
  useEffect(() => {
    refresh();
    const iv = setInterval(refresh, rtOk ? 5000 : 2000);
    return () => clearInterval(iv);
  }, [refresh, rtOk]);

  // clock tick for countdowns
  useEffect(() => {
    const iv = setInterval(() => setNow(Date.now() + offset.current), 250);
    return () => clearInterval(iv);
  }, []);

  // realtime: Server-Sent Events (state publik + tangan privat) — instan, tanpa database
  useEffect(() => {
    let es: EventSource | null = null;
    let closed = false;
    (async () => {
      let token = "";
      try {
        token = (await ensureSession()).token;
      } catch {
        return;
      }
      if (closed) return;
      es = new EventSource(`/api/rooms/${code}/stream?token=${encodeURIComponent(token)}`);
      es.onopen = () => setRtOk(true);
      es.onerror = () => setRtOk(false); // EventSource menyambung ulang otomatis; polling jadi cadangan
      es.addEventListener("state", (ev) => apply(JSON.parse((ev as MessageEvent).data) as RoomPayload));
      es.addEventListener("hand", (ev) => setHand(JSON.parse((ev as MessageEvent).data) as Hand));
      es.addEventListener("chat_history", (ev) => addLines((JSON.parse((ev as MessageEvent).data) as ChatMsg[]).map(toLine), true));
      es.addEventListener("chat", (ev) => addLines([toLine(JSON.parse((ev as MessageEvent).data) as ChatMsg)]));
      es.addEventListener("throw", (ev) => handleThrow(JSON.parse((ev as MessageEvent).data) as ThrowEvt));
      es.addEventListener("kicked", (ev) => {
        if ((JSON.parse((ev as MessageEvent).data) as { userId: string }).userId === userId) setFatal(t("err.kicked"));
      });
      es.addEventListener("fatal", (ev) => {
        if (leavingRef.current) return;
        const d = JSON.parse((ev as MessageEvent).data) as { code?: string; message: string };
        if (d.code === "not_found") return; // biarkan polling yang memutuskan (dengan toleransi), SSE akan menyambung ulang
        setFatal(d.message);
        es?.close();
      });
    })();
    return () => {
      closed = true;
      es?.close();
    };
  }, [code, userId, apply, addLines, toLine, handleThrow]);

  // duplicate tab: newest tab wins (edge case: tab ganda)
  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const id = Math.random().toString(36).slice(2);
    const bc = new BroadcastChannel(`uno-room-${code}`);
    bc.onmessage = (e) => { if (e.data?.type === "takeover" && e.data.id !== id) setFatal("Sesi dipindahkan ke tab lain."); };
    bc.postMessage({ type: "takeover", id });
    return () => bc.close();
  }, [code]);

  // wake exactly when a deadline / roulette passes so overdue state is enforced promptly (RT-8)
  const wakeAt = snap?.game?.deadline ?? snap?.room.startingUntil ?? null;
  useEffect(() => {
    if (!wakeAt) return;
    const ms = wakeAt - (Date.now() + offset.current) + 400;
    if (ms < 0 || ms > 120_000) return;
    const to = setTimeout(refresh, ms);
    return () => clearTimeout(to);
  }, [wakeAt, refresh]);

  // ---- musik & efek suara berdasarkan keadaan room ----
  const status = snap?.room.status;
  const mapId = snap?.room.map ?? null;
  useEffect(() => {
    if (!status) return;
    // lobby: musik santai; saat bermain: lagu sesuai tema map (Wild West / Medieval / Pirate / Cyberpunk)
    setTrack(status === "playing" ? (mapId && MAPS[mapId] ? mapId : "game") : "lobby");
  }, [status, mapId]);

  const memberCount = snap?.members.length ?? null;
  const readyCount = snap?.members.filter((m) => m.ready).length ?? 0;
  const prevMembers = useRef<{ n: number; ready: number } | null>(null);
  useEffect(() => {
    if (memberCount === null || status !== "waiting") {
      prevMembers.current = memberCount === null ? null : { n: memberCount, ready: readyCount };
      return;
    }
    const p = prevMembers.current;
    if (p) {
      if (memberCount > p.n) sfx("join");
      else if (memberCount < p.n) sfx("leave");
      else if (readyCount > p.ready) sfx("ready");
    }
    prevMembers.current = { n: memberCount, ready: readyCount };
  }, [memberCount, readyCount, status]);

  const myTurnNow = status === "playing" && snap?.game?.currentPlayerId === userId;
  const wasMyTurn = useRef(false);
  useEffect(() => {
    if (myTurnNow && !wasMyTurn.current) sfx("turn");
    wasMyTurn.current = !!myTurnNow;
  }, [myTurnNow]);

  const prevStatus = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevStatus.current === "starting" && status === "playing") sfx("start");
    prevStatus.current = status;
  }, [status]);

  useEffect(() => {
    if (toast) sfx("error");
  }, [toast]);

  const lastThrow = useRef(0);
  async function social(type: "chat" | "throw", extra: Record<string, unknown>) {
    try {
      await api(`/api/rooms/${code}/intent`, { body: { type, ...extra } });
    } catch (e) {
      setToast(e instanceof Error ? e.message : t("err.generic"));
      setTimeout(() => setToast(""), 3000);
    }
  }
  function doThrow(item: string) {
    const target = throwTarget;
    setThrowTarget(null);
    if (!target) return;
    if (Date.now() - lastThrow.current < 1200) return;
    lastThrow.current = Date.now();
    social("throw", { targetId: target, item });
  }

  async function send(type: string, extra: Record<string, unknown> = {}) {
    if (busy || !snapRef.current) return;
    setBusy(true);
    try {
      await api(`/api/rooms/${code}/intent`, {
        body: { type, ...extra, expectedVersion: snapRef.current.game?.version ?? 0, idempotencyKey: globalThis.crypto?.randomUUID
  ? globalThis.crypto.randomUUID()
  : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`, },
      });
      if (!rtOk) await refresh();
    } catch (e) {
      if (e instanceof ClientApiError && e.code === "stale_version") await refresh();
      else setToast(e instanceof Error ? e.message : t("err.generic"));
      setTimeout(() => setToast(""), 3000);
    } finally {
      setBusy(false);
    }
  }

  if (leaving) return <main className="arena grid place-items-center"><p role="status">Keluar dari room…</p></main>;
  if (fatal) return <Fatal message={fatal} />;
  if (!snap) return <main className="arena grid place-items-center"><p role="status">Memuat room…</p></main>;

  const { room, members, game } = snap;
  const me = members.find((m) => m.id === userId);
  const banner = (!online || !rtOk) && <div role="status" className="sticky top-0 z-30 bg-amber-400 px-3 py-2 text-center text-sm font-bold text-black">{t("game.connection")}</div>;
  const toastEl = toast && <div role="alert" className="fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-xl bg-red-600 px-4 py-2 font-semibold shadow-lg">{toast}</div>;

  let body: React.ReactNode;
  if (room.status === "waiting") body = <Lobby snap={snap} me={me} userId={userId} send={send} busy={busy} onThrow={setThrowTarget} onLeave={leaveRoom} />;
  else if (room.status === "starting") body = <Roulette snap={snap} now={now} />;
  else if (room.status === "playing" && game && hand) body = <Table snap={snap} hand={hand} userId={userId} send={send} busy={busy} now={now} log={log} onThrow={setThrowTarget} onLeave={leaveRoom} />;
  else if (room.status === "finished" && game) body = <Result snap={snap} userId={userId} send={send} busy={busy} onExit={leaveRoom} />;
  else body = <main className="arena grid place-items-center"><p role="status">Memuat…</p></main>;

  const targetName = throwTarget ? members.find((m) => m.id === throwTarget)?.name ?? "Pemain" : "";
  return (
    <>
      {banner}
      {body}
      {toastEl}
      <ChatDock
        lines={lines}
        unread={unread}
        open={chatOpen}
        setOpen={(v) => {
          setChatOpen(v);
          chatOpenRef.current = v;
          if (v) setUnread(0);
        }}
        onSend={(text) => social("chat", { text })}
      />
      <ThrowLayer flies={flies} onDone={(id) => setFlies((f) => f.filter((x) => x.id !== id))} />
      {throwTarget && <ThrowModal targetName={targetName} onPick={doThrow} onClose={() => setThrowTarget(null)} />}
    </>
  );
}

function playEventSfx(events: GameEvent[], me: string) {
  let d = 0;
  const q = (n: Sfx, gap = 0.1) => {
    sfx(n, d);
    d += gap;
  };
  for (const e of events) {
    switch (e.type) {
      case "played":
        if (e.card.kind === "wild" || e.card.kind === "wild4") q("wild", 0.2);
        else q(e.playerId === me ? "card" : "cardOther");
        break;
      case "skipped": q("skip"); break;
      case "reversed": q("reverse", 0.25); break;
      case "drew": q(e.count >= 2 ? "penalty" : "draw", 0.15); break;
      case "uno": q("uno", 0.2); break;
      case "caught": q("catch", 0.2); break;
      case "challenge_result": q(e.result === "illegit" ? "catch" : "penalty", 0.2); break;
      case "passed": q("pass"); break;
      case "player_left": q("leave"); break;
      case "win": q(e.playerId === me ? "win" : "lose", 0.3); break;
    }
  }
}

function Fatal({ message }: { message: string }) {
  const router = useRouter();
  return (
    <main className="arena grid place-items-center p-4">
      <div className="panel max-w-sm space-y-4 text-center">
        <p role="alert" className="text-lg font-bold">{message}</p>
        <button className="btn btn-primary" onClick={() => router.push("/")}>Main Menu</button>
      </div>
    </main>
  );
}

function eventText(e: GameEvent, nameOf: (id: string) => string): string | null {
  switch (e.type) {
    case "played": return `${nameOf(e.playerId)} memainkan kartu`;
    case "drew": return `${nameOf(e.playerId)} mengambil ${e.count} kartu`;
    case "skipped": return `${nameOf(e.playerId)} dilewati`;
    case "reversed": return "Arah dibalik";
    case "chaos": return `🔥 Efek acak: ${e.effect === "reverse" ? "arah dibalik" : e.effect === "skip" ? "giliran dilewati" : "+2 kartu"}`;
    case "uno": return `${nameOf(e.playerId)}: UNO!`;
    case "caught": return `${nameOf(e.playerId)} tertangkap lupa UNO (+2)`;
    case "challenge_pending": return `${nameOf(e.targetId)} dikenai Wild Draw Four`;
    case "challenge_result": return e.result === "accepted" ? `${nameOf(e.challengerId)} menerima +4` : e.result === "legit" ? "Challenge gagal: pemakaian sah" : "Challenge berhasil: pemakaian tidak sah";
    case "passed": return `${nameOf(e.playerId)} pass`;
    case "player_left": return `${nameOf(e.playerId)} keluar`;
    case "win": return `${nameOf(e.playerId)} menang!`;
    default: return null;
  }
}

// ------------------------------------------------------------------ Lobby

type Send = (type: string, extra?: Record<string, unknown>) => Promise<void>;

function Lobby({ snap, me, userId, send, busy, onLeave, onThrow }: { snap: RoomPayload; me?: MemberView; userId: string; send: Send; busy: boolean; onLeave: () => void; onThrow: (id: string) => void }) {
  const { room, members } = snap;
  const isHost = room.hostId === userId;
  const [copied, setCopied] = useState(false);
  const [newName, setNewName] = useState(me?.name ?? "");
  const link = typeof window === "undefined" ? "" : `${window.location.origin}/join/${room.code}`;
  const connected = members.filter((m) => m.connected || m.id === userId).length;
  const allReady = members.every((m) => m.isHost || m.ready);
  const reason = connected < 2 ? t("lobby.needTwo") : !allReady ? t("lobby.needReady") : "";

  async function copy() {
    const text = `Ayo main UNO! Kode room: ${room.code}\n${link}`;
    try {
      if (navigator.share && /Mobi|Android/i.test(navigator.userAgent)) await navigator.share({ title: "UNO Multiplayer", text, url: link });
      else await navigator.clipboard.writeText(text);
      setCopied(true); setTimeout(() => setCopied(false), 1500);
    } catch { /* user cancelled */ }
  }

  return (
    <main className="arena arena-home p-4">
      <HomeBackdrop />
      <div className="relative z-10 mx-auto grid max-w-3xl gap-4">
        <header className="panel flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-1">
            <h1 className="text-2xl font-black">{room.name}</h1>
            <p className="flex flex-wrap items-center gap-2 opacity-90"><span className="room-code" aria-label={`Kode room ${room.code}`}>{room.code}</span><span className="text-sm">{room.privacy === "public" ? "🌐 Public" : "🔒 Private"} · {members.length}/{room.capacity} pemain</span></p>
          </div>
          <div className="flex gap-2">
            <button className="btn btn-ghost" onClick={copy}>{copied ? t("lobby.copied") : t("lobby.copy")}</button>
            <button className="btn btn-ghost" onClick={onLeave}>{t("lobby.leave")}</button>
          </div>
        </header>

        <section className="panel" aria-label="Pemain">
          <ul className="grid gap-2 sm:grid-cols-2">
            {members.map((m) => (
              <li key={m.id} data-pid={m.id} className="seat flex items-center justify-between gap-2 p-3">
                <span className="flex items-center gap-2">
                  <span aria-hidden className="grid h-9 w-9 place-items-center rounded-full bg-white/20 font-black">{[...m.name][0]?.toUpperCase()}</span>
                  <span><strong>{m.name}</strong>{m.id === userId && " (kamu)"}<br /><small>{m.isHost ? t("lobby.host") : m.ready ? t("lobby.ready") : t("lobby.notReady")}{!m.connected && " · offline"}</small></span>
                </span>
                {m.id !== userId && (
                  <span className="flex items-center gap-1">
                    <button type="button" className="btn btn-ghost" aria-label={`Lempar ke ${m.name}`} title="Lempar sesuatu!" onClick={() => onThrow(m.id)}>🎯</button>
                    {isHost && <button className="btn btn-danger" disabled={busy} onClick={() => send("kick", { targetId: m.id })}>{t("lobby.kick")}</button>}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>

        <section className="panel grid gap-3 sm:grid-cols-2" aria-label="Opsi room">
          <label className="block"><span className="text-sm font-semibold">Pemain maksimal</span>
            <select className="field" disabled={!isHost} value={room.capacity} onChange={(e) => send("options", { capacity: Number(e.target.value) })}>
              {[2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={n}>{n}</option>)}
            </select></label>
          <label className="block"><span className="text-sm font-semibold">Privacy</span>
            <select className="field" disabled={!isHost} value={room.privacy} onChange={(e) => send("options", { privacy: e.target.value })}>
              <option value="private">Private</option><option value="public">Public</option>
            </select></label>
          <label className="block"><span className="text-sm font-semibold">{t("lobby.timer")}</span>
            <select className="field" disabled={!isHost} value={room.options.turnTimerSec} onChange={(e) => send("options", { turnTimerSec: Number(e.target.value) })}>
              <option value={0}>Off</option><option value={30}>30 detik</option><option value={60}>60 detik</option><option value={90}>90 detik</option>
            </select></label>
        </section>

        <GameModePicker options={room.options} isHost={isHost} send={send} />

        <section className="panel flex flex-wrap items-center gap-3">
          <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); send("rename", { name: newName }); }}>
            <input className="field" value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={40} aria-label="Ganti nama" />
            <button className="btn btn-ghost" disabled={busy}>Ganti</button>
          </form>
          {isHost ? (
            <div className="flex flex-col items-end gap-1">
              <button className="btn btn-primary" disabled={busy || !!reason} onClick={() => send("start")}>{t("lobby.start")}</button>
              {reason && <small role="status">{reason}</small>}
            </div>
          ) : (
            <button className={`btn ${me?.ready ? "btn-ghost" : "btn-primary"}`} disabled={busy} aria-pressed={!!me?.ready} onClick={() => send("ready", { ready: !me?.ready })}>
              {me?.ready ? t("lobby.notReady") : t("lobby.ready")}
            </button>
          )}
        </section>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ Roulette

function Roulette({ snap, now }: { snap: RoomPayload; now: number }) {
  const { room } = snap;
  const done = !room.startingUntil || now >= room.startingUntil;
  const reduce = prefs.reduceMotion();
  const idx = Math.floor(now / 140) % MAP_LIST.length;
  const shown = done || reduce ? ((room.map && MAPS[room.map]) || MAP_LIST[0]) : MAP_LIST[idx];
  const style = Object.fromEntries(Object.entries(shown.vars)) as React.CSSProperties;
  useEffect(() => {
    if (!done) sfx("click");
  }, [idx, done]);
  useEffect(() => {
    if (done) sfx("chime");
  }, [done]);
  return (
    <main className="arena grid place-items-center p-4" style={style} data-map={shown.id}>
      <div className="panel text-center" role="status" aria-live="polite">
        <p className="text-sm uppercase tracking-widest opacity-75">{done ? "Arena terpilih" : "Mengundi arena…"}</p>
        <h1 className="text-4xl font-black">{shown.label}</h1>
      </div>
    </main>
  );
}

// ------------------------------------------------------------------ Table

function Table({ snap, hand, userId, send, busy, now, log, onLeave, onThrow }: { snap: RoomPayload; hand: Hand; userId: string; send: Send; busy: boolean; now: number; log: string[]; onLeave: () => void; onThrow: (id: string) => void }) {
  const g = snap.game!;
  const theme = MAPS[snap.room.map ?? "neon_arcade"] ?? MAP_LIST[0];
  const myTurn = g.currentPlayerId === userId;
  const me = g.players.find((p) => p.id === userId);
  const others = useMemo(() => {
    const i = g.players.findIndex((p) => p.id === userId);
    const order = [...g.players.slice(i + 1), ...g.players.slice(0, Math.max(i, 0))];
    return order;
  }, [g.players, userId]);
  const name = (id: string) => snap.members.find((m) => m.id === id)?.name ?? "Pemain";
  const [pick, setPick] = useState<{ cardId: number } | null>(null);

  const anyPlayable = hand.hand.some((c) => hintPlayable(c, g, hand, myTurn));
  const pend = g.pending;
  const iAmChallengeTarget = pend?.kind === "challenge" && pend.targetId === userId;
  const needOpeningColor = pend?.kind === "openingColor" && myTurn;
  const canDraw = myTurn && !busy && (pend?.kind === "stack" || (hand.drawnCardId === null && (g.rules.drawAnytime || !anyPlayable) && !pend));
  const canPass = myTurn && !busy && hand.drawnCardId !== null && !pend;
  const canUno = !busy && !!me && !me.saidUno && ((myTurn && hand.hand.length === 2 && !pend) || (hand.hand.length === 1 && g.catchWindow?.playerId === userId));
  const catchable = g.catchWindow && g.catchWindow.playerId !== userId && now <= g.catchWindow.expiresAt ? g.players.find((p) => p.id === g.catchWindow!.playerId && !p.saidUno && p.handCount === 1) : undefined;
  const secs = g.deadline ? Math.max(0, Math.ceil((g.deadline - now) / 1000)) : null;

  useEffect(() => {
    if (myTurn && secs !== null && secs > 0 && secs <= 5) sfx("tick");
  }, [myTurn, secs]);

  function playCard(c: Card) {
    if (c.kind === "wild" || c.kind === "wild4") return setPick({ cardId: c.id });
    send("play_card", { cardId: c.id });
  }

  return (
    <main className="arena flex flex-col" style={Object.fromEntries(Object.entries(theme.vars)) as React.CSSProperties} data-map={theme.id}>
      <div className={`ambient ambient-${theme.ambient}`} aria-hidden />
      <header className="relative z-10 flex items-center justify-between gap-2 p-3 text-base sm:text-xl">
        <span className="font-bold">{theme.label} · {snap.room.code}</span>
        <span role="status" aria-live="polite" className="font-bold">{myTurn ? t("game.yourTurn") : `${t("game.turnOf")} ${name(g.currentPlayerId)}`}{secs !== null && ` · ${secs}s`}</span>
        <button className="btn btn-ghost" onClick={onLeave}>{t("lobby.leave")}</button>
      </header>

      <section className="relative z-10 flex flex-wrap justify-center gap-2 px-3" aria-label="Lawan">
        {others.map((p) => (
          <div key={p.id} data-pid={p.id} className={`seat p-3 text-center ${p.id === g.currentPlayerId ? "seat-active" : ""}`} style={{ minWidth: 128 }}>
            <button type="button" className="float-right -mr-1 -mt-1 rounded-full bg-black/30 px-2 py-1 text-sm" aria-label={`Lempar ke ${name(p.id)}`} title="Lempar sesuatu!" onClick={() => onThrow(p.id)}>🎯</button>
            <div className="truncate text-base font-bold">{name(p.id)}{!snap.members.find((m) => m.id === p.id)?.connected && " ⚠"}</div>
            <div className="my-2 flex justify-center"><CardBack small /></div>
            <div className="text-sm font-semibold">{p.handCount} kartu{p.saidUno && " · UNO!"}</div>
            {catchable?.id === p.id && <button className="btn btn-danger mt-1 w-full" disabled={busy} onClick={() => send("catch_uno", { targetId: p.id })}>{t("game.catch")}</button>}
          </div>
        ))}
      </section>

      <section className="relative z-10 mx-auto my-4 grid w-full max-w-3xl flex-1 place-items-center px-3">
        <div className="arena-table flex w-full items-center justify-center gap-5 px-6 py-8 sm:gap-10 sm:px-10 sm:py-12">
          <div className="text-center"><CardBack size="lg" /><div className="mt-1 text-base font-semibold">{g.drawPileCount === null ? "∞" : g.drawPileCount}</div></div>
          <AnimatePresence mode="popLayout">
            <motion.div key={g.topCard.id} initial={{ y: -30, opacity: 0, rotate: -12 }} animate={{ y: 0, opacity: 1, rotate: 0 }} transition={{ duration: prefs.reduceMotion() ? 0 : 0.25 }}>
              <CardView card={g.topCard} size="lg" />
            </motion.div>
          </AnimatePresence>
          <div className="text-center">
            {g.activeColor && <div className={`ucard ucard-${g.activeColor}`} style={{ width: "clamp(52px, 12vw, 76px)", height: "clamp(52px, 12vw, 76px)", borderRadius: 999 }} role="img" aria-label={`Warna aktif ${COLOR_NAME[g.activeColor]}`}><span className="face">{COLOR_SYMBOL[g.activeColor]}</span></div>}
            <div className="mt-1 text-3xl" aria-label={g.direction === 1 ? "Searah jarum jam" : "Berlawanan jarum jam"}>{g.direction === 1 ? "↻" : "↺"}</div>
          </div>
        </div>
        <p className="mt-2 text-center text-xs opacity-70"><strong>Mode {modeTitle(g.mode)}</strong> · {rulesSummary(g.rules)}</p>
        {pend?.kind === "stack" && <p className="mt-3 text-lg font-bold">Penalti tertunda: +{pend.amount} <span className="text-xs font-normal opacity-80">(tumpuk +2 / +4, atau ambil semuanya)</span></p>}
      </section>

      <ul className="relative z-10 mx-auto min-h-12 max-w-xl px-3 text-center text-sm opacity-80" aria-live="polite">{log.slice(0, 3).map((l, i) => <li key={i + l}>{l}</li>)}</ul>

      <section data-pid={userId} className="relative z-10 mt-auto space-y-3 p-3" aria-label="Kartumu">
        {iAmChallengeTarget && (
          <div className="panel flex flex-wrap items-center justify-center gap-3" role="alert">
            <span><strong>{name(pend.byId)}</strong> memainkan Wild Draw Four{secs !== null && ` (${secs}s)`}</span>
            <button className="btn btn-danger" disabled={busy} onClick={() => send("challenge_response", { accept: true })}>{t("game.accept")}</button>
            <button className="btn btn-primary" disabled={busy} onClick={() => send("challenge_response", { accept: false })}>{t("game.challenge")}</button>
          </div>
        )}
        <div className="flex flex-wrap justify-center gap-2">
          <button className="btn btn-lg btn-primary" disabled={!canDraw} onClick={() => send("draw")}>{pend?.kind === "stack" ? `Ambil ${pend.amount}` : t("game.draw")}</button>
          <button className="btn btn-lg btn-ghost" disabled={!canPass} onClick={() => send("pass")}>{t("game.pass")}</button>
          <button className="btn btn-lg btn-danger" disabled={!canUno} onClick={() => send("say_uno")}>{t("game.uno")}</button>
        </div>
        <div className="mx-auto w-full max-w-5xl">
          <CardFan cards={hand.hand} isPlayable={(c) => hintPlayable(c, g, hand, myTurn)} dimUnplayable={myTurn} busy={busy} onPlay={playCard} />
        </div>
      </section>

      {(pick || needOpeningColor) && (
        <div className="fixed inset-0 z-40 grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={t("game.chooseColor")}>
          <div className="panel space-y-3 text-center" style={{ color: "#fff", background: "#1b1f3b" }}>
            <h2 className="text-xl font-black">{t("game.chooseColor")}</h2>
            <div className="grid grid-cols-2 gap-3">
              {COLORS.map((c: Color) => (
                <button key={c} className={`btn ucard-${c}`} style={{ minHeight: 64, minWidth: 96, color: c === "yellow" ? "#1a1400" : "#fff" }} onClick={() => {
                  if (needOpeningColor) send("color", { color: c });
                  else if (pick) send("play_card", { cardId: pick.cardId, color: c });
                  setPick(null);
                }}>{COLOR_SYMBOL[c]} {COLOR_NAME[c]}</button>
              ))}
            </div>
            {!needOpeningColor && <button className="btn btn-ghost" onClick={() => setPick(null)}>Batal</button>}
          </div>
        </div>
      )}
    </main>
  );
}

// ------------------------------------------------------------------ Result

function fmtDuration(ms: number | null): string {
  if (ms === null) return "—";
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

function Result({ snap, userId, send, busy, onExit }: { snap: RoomPayload; userId: string; send: Send; busy: boolean; onExit: () => void }) {
  const { room, members, stats, game } = snap;
  const isHost = room.hostId === userId;
  const name = (id: string) => members.find((m) => m.id === id)?.name ?? "Pemain";
  const mem = (id: string) => members.find((m) => m.id === id);
  return (
    <main className="arena p-4">
      <div className="mx-auto grid max-w-3xl gap-4">
        <section className="panel text-center">
          <p className="text-sm uppercase tracking-widest opacity-75">{t("result.winner")}</p>
          <h1 className="text-4xl font-black">{game?.winnerId ? name(game.winnerId) : "—"}</h1>
          <p className="opacity-80">{t("result.duration")}: {fmtDuration(stats?.durationMs ?? null)}</p>
        </section>
        <section className="panel overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-sm">
            <thead><tr><th className="py-2">Pemain</th><th>{t("result.played")}</th><th>{t("result.drawn")}</th><th>{t("result.left")}</th><th>{t("result.wins")}</th><th>{t("result.games")}</th></tr></thead>
            <tbody>
              {stats?.players.map((p) => (
                <tr key={p.playerId} className="border-t border-white/15">
                  <td className="py-2 font-semibold">{name(p.playerId)}</td><td>{p.played}</td><td>{p.drawn}</td><td>{p.remaining}</td><td>{mem(p.playerId)?.wins ?? 0}</td><td>{mem(p.playerId)?.games ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="panel flex flex-wrap items-center justify-center gap-3">
          {isHost ? (
            <>
              <button className="btn btn-primary" disabled={busy} onClick={() => send("rematch")}>{t("result.rematch")}</button>
              <button className="btn btn-ghost" disabled={busy} onClick={() => send("back_to_lobby")}>{t("result.lobby")}</button>
            </>
          ) : <p role="status">{t("result.waitHost")}…</p>}
          <button className="btn btn-ghost" onClick={onExit}>{t("result.exit")}</button>
        </section>
      </div>
    </main>
  );
}
