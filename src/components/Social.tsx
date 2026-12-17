"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { THROW_ITEMS, itemById, type ThrowEvt } from "../lib/throwables.ts";
import { prefs } from "../lib/client.ts";
import { sfx } from "../lib/audio.ts";

// ------------------------------------------------------------------ item icons

export function ItemIcon({ id, size = 32 }: { id: string; size?: number }) {
  if (id === "durian") {
    const spikes = Array.from({ length: 14 }, (_, i) => {
      const a = (i / 14) * Math.PI * 2;
      const d = 0.16;
      const p = (r: number, ang: number) => `${32 + Math.cos(ang) * r},${34 + Math.sin(ang) * r}`;
      return `${p(19, a - d)} ${p(30, a)} ${p(19, a + d)}`;
    });
    return (
      <svg viewBox="0 0 64 64" width={size} height={size} aria-hidden>
        {spikes.map((pts, i) => (
          <polygon key={i} points={pts} fill="#6f7d21" />
        ))}
        <ellipse cx="32" cy="34" rx="21" ry="20" fill="#b9c548" />
        <ellipse cx="25" cy="27" rx="7" ry="5" fill="#d6e06c" opacity=".7" />
        <path d="M32 14 Q36 8 42 8" stroke="#5a6a1c" strokeWidth="3" fill="none" strokeLinecap="round" />
      </svg>
    );
  }
  const it = itemById(id);
  return (
    <span aria-hidden style={{ fontSize: size * 0.9, lineHeight: 1, display: "inline-block" }}>
      {it?.emoji ?? "❓"}
    </span>
  );
}

// ------------------------------------------------------------------ chat

export interface ChatLine {
  id: string;
  kind: "chat" | "sys";
  name: string;
  text: string;
  mine: boolean;
  at: number;
}

export function ChatDock({
  lines,
  unread,
  open,
  setOpen,
  onSend,
}: {
  lines: ChatLine[];
  unread: number;
  open: boolean;
  setOpen: (v: boolean) => void;
  onSend: (text: string) => Promise<void> | void;
}) {
  const [text, setText] = useState("");
  const box = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (open && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [open, lines]);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const v = text.trim();
    if (!v) return;
    setText("");
    onSend(v);
  }

  return (
    <>
      <button
        type="button"
        className="fixed right-3 top-[148px] z-50 grid h-9 w-9 place-items-center rounded-full bg-black/45 text-base opacity-80 backdrop-blur transition hover:bg-black/60 hover:opacity-100"
        aria-label={open ? "Tutup chat" : "Buka chat"}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        💬
        {unread > 0 && !open && (
          <span className="absolute -right-1 -top-1 grid h-5 min-w-5 place-items-center rounded-full bg-red-500 px-1 text-[11px] font-bold text-white">{unread > 9 ? "9+" : unread}</span>
        )}
      </button>
      {open && (
        <section
          className="fixed right-14 top-14 z-50 flex max-h-[65vh] w-[min(27rem,calc(100vw-4.5rem))] flex-col rounded-2xl border border-white/20 bg-[#12142b]/95 p-2 text-white shadow-2xl backdrop-blur"
          aria-label="Chat room"
        >
          <header className="flex items-center justify-between px-1 pb-1">
            <strong className="text-sm">Chat semua pemain</strong>
            <button type="button" className="px-2 text-lg leading-none opacity-70 hover:opacity-100" aria-label="Tutup chat" onClick={() => setOpen(false)}>
              ×
            </button>
          </header>
          <ul ref={box} className="min-h-28 flex-1 space-y-1 overflow-y-auto px-1 py-1 text-[15px]" aria-live="polite">
            {lines.length === 0 && <li className="opacity-60">Belum ada pesan. Sapa yang lain! 👋</li>}
            {lines.map((l) =>
              l.kind === "sys" ? (
                <li key={l.id} className="text-center text-xs italic opacity-70">
                  {l.text}
                </li>
              ) : (
                <li key={l.id} className={l.mine ? "text-right" : ""}>
                  <span className={`inline-block max-w-[90%] break-words rounded-xl px-2.5 py-1 text-left ${l.mine ? "bg-blue-600" : "bg-white/15"}`}>
                    {!l.mine && <strong className="mr-1 text-xs text-yellow-300">{l.name}</strong>}
                    {l.text}
                  </span>
                </li>
              ),
            )}
          </ul>
          <form onSubmit={submit} className="mt-1 flex gap-1">
            <input
              className="field flex-1"
              value={text}
              maxLength={200}
              placeholder="Ketik pesan…"
              aria-label="Pesan"
              onChange={(e) => setText(e.target.value)}
            />
            <button className="btn btn-primary" disabled={!text.trim()}>
              Kirim
            </button>
          </form>
        </section>
      )}
    </>
  );
}

// ------------------------------------------------------------------ throwing

export function ThrowModal({ targetName, onPick, onClose }: { targetName: string; onPick: (item: string) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[70] grid place-items-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label={`Lempar ke ${targetName}`} onClick={onClose}>
      <div className="panel w-full max-w-xs space-y-3 text-center" style={{ color: "#fff", background: "#1b1f3b" }} onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-black">
          Lempar ke <span className="text-yellow-300">{targetName}</span>!
        </h2>
        <div className="grid grid-cols-3 gap-2">
          {THROW_ITEMS.map((it) => (
            <button key={it.id} type="button" className="btn btn-ghost flex flex-col items-center gap-1 py-2" onClick={() => onPick(it.id)}>
              <ItemIcon id={it.id} size={34} />
              <span className="text-xs">{it.label}</span>
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          Batal
        </button>
      </div>
    </div>
  );
}

const BURST: Record<string, string> = { splat: "💦", bonk: "💥", thud: "💢", slip: "💫" };

function Flier({ fly, onDone }: { fly: ThrowEvt; onDone: (id: string) => void }) {
  const [pos, setPos] = useState<{ sx: number; sy: number; ex: number; ey: number; el: Element | null } | null>(null);
  const [landed, setLanded] = useState(false);
  const it = itemById(fly.item);

  useLayoutEffect(() => {
    const find = (pid: string, fy: number) => {
      const el = document.querySelector(`[data-pid="${pid}"]`);
      if (el) {
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, el };
      }
      return { x: window.innerWidth / 2, y: fy, el: null };
    };
    const a = find(fly.fromId, window.innerHeight - 40);
    const b = find(fly.toId, window.innerHeight - 100);
    setPos({ sx: a.x, sy: a.y, ex: b.x, ey: b.y, el: b.el });
    sfx("throw");
  }, [fly.fromId, fly.toId]);

  useEffect(() => {
    if (!landed) return;
    const to = setTimeout(() => onDone(fly.id), 1300);
    return () => clearTimeout(to);
  }, [landed, fly.id, onDone]);

  if (!pos || !it) return null;
  const { sx, sy, ex, ey } = pos;

  if (landed) {
    return (
      <motion.div
        className="pointer-events-none fixed z-[65] text-center"
        style={{ left: ex, top: ey, translateX: "-50%", translateY: "-50%" }}
        initial={{ scale: 0.4, opacity: 1 }}
        animate={{ scale: [0.4, 1.6, 1.3], opacity: [1, 1, 0] }}
        transition={{ duration: 1.2 }}
      >
        <div className="text-5xl">{BURST[it.impact]}</div>
        <div className="text-lg font-black text-yellow-300 drop-shadow-[0_2px_2px_rgba(0,0,0,.9)]">{it.shout}</div>
      </motion.div>
    );
  }

  const dur = prefs.reduceMotion() ? 0.05 : 0.75;
  return (
    <motion.div
      className="pointer-events-none fixed left-0 top-0 z-[65]"
      initial={{ x: sx - 18, y: sy - 18, scale: 0.7, rotate: 0 }}
      animate={{ x: [sx - 18, (sx + ex) / 2 - 18, ex - 18], y: [sy - 18, Math.min(sy, ey) - 150, ey - 18], scale: [0.7, 1.5, 1], rotate: [0, 360, 720] }}
      transition={{ duration: dur, ease: "easeIn", times: [0, 0.5, 1] }}
      onAnimationComplete={() => {
        sfx(it.impact as "bonk" | "splat" | "thud" | "slip");
        if (pos.el) {
          pos.el.classList.add("hit");
          setTimeout(() => pos.el?.classList.remove("hit"), 700);
        }
        setLanded(true);
      }}
    >
      <ItemIcon id={it.id} size={40} />
    </motion.div>
  );
}

export function ThrowLayer({ flies, onDone }: { flies: ThrowEvt[]; onDone: (id: string) => void }) {
  return (
    <>
      {flies.map((f) => (
        <Flier key={f.id} fly={f} onDone={onDone} />
      ))}
    </>
  );
}
