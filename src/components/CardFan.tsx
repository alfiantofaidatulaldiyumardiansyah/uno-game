"use client";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Card } from "../engine/index.ts";
import { CardView, cardLabel } from "./CardView.tsx";

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

interface Props {
  cards: Card[];
  isPlayable: (c: Card) => boolean;
  /** saat giliranmu: kartu yang tidak bisa dimainkan digelapkan */
  dimUnplayable: boolean;
  busy: boolean;
  onPlay: (c: Card) => void;
}

/**
 * Tangan kartu berbentuk kipas (busur). Kartu yang disentuh / dilewati pointer terangkat halus,
 * tetangganya menyingkir (efek "dock"), dan kartu sedikit miring mengikuti posisi pointer.
 *  - Mouse: hover mengangkat, klik memainkan.
 *  - Sentuh: geser jari menyusuri kipas = kartu terangkat mengikuti jari; lepas jari = kartu terpilih,
 *    ketuk kartu terpilih sekali lagi untuk memainkan (mencegah salah main saat menggeser).
 */
export function CardFan({ cards, isPlayable, dimUnplayable, busy, onPlay }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(360);
  const [hover, setHover] = useState<{ id: number; tilt: number } | null>(null);
  const [sel, setSel] = useState<number | null>(null);
  const [nope, setNope] = useState<number | null>(null);
  const drag = useRef<{ x: number; moved: boolean } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(el.clientWidth || 360);
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // ketuk di luar kipas -> batalkan pilihan
  useEffect(() => {
    const off = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setSel(null);
    };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, []);

  // ---- geometri kipas
  const n = cards.length;
  const cw = clamp(Math.round(W * 0.17), 76, 132);
  const ch = Math.round(cw * 1.5);
  const step = n > 1 ? Math.min(cw * 0.66, (W - cw - 12) / (n - 1)) : 0;
  const R = cw * 5.2;
  const lift = Math.round(cw * 0.5);
  const base = cards.map((_, i) => {
    const x = (i - (n - 1) / 2) * step;
    const rot = clamp((x / R) * (180 / Math.PI), -34, 34);
    const y = R * (1 - Math.cos((rot * Math.PI) / 180));
    return { x, rot, y };
  });
  const drop = base.reduce((m, b) => Math.max(m, b.y), 0);
  const height = lift + ch + Math.ceil(drop) + 14;

  const active = hover?.id ?? sel;
  const activeIdx = active === null ? -1 : cards.findIndex((c) => c.id === active);

  function hit(clientX: number): { idx: number; tilt: number } | null {
    const el = ref.current;
    if (!el || n === 0) return null;
    const r = el.getBoundingClientRect();
    const px = clientX - r.left - r.width / 2;
    let best = 0;
    let bd = Infinity;
    base.forEach((b, i) => {
      const d = Math.abs(px - b.x);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (bd > cw * 0.8) return null;
    return { idx: best, tilt: Math.round(clamp((px - base[best].x) / (cw / 2), -1, 1) * 5) };
  }

  function track(clientX: number) {
    const h = hit(clientX);
    const next = h ? { id: cards[h.idx].id, tilt: h.tilt } : null;
    setHover((prev) => (prev?.id === next?.id && prev?.tilt === next?.tilt ? prev : next));
    return h;
  }

  function activate(c: Card) {
    if (isPlayable(c) && !busy) {
      setSel(null);
      setHover(null);
      onPlay(c);
    } else {
      setNope(c.id);
      setTimeout(() => setNope((v) => (v === c.id ? null : v)), 360);
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    if (e.pointerType !== "mouse") {
      try {
        (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      drag.current = { x: e.clientX, moved: false };
    }
    track(e.clientX);
  }
  function onPointerMove(e: React.PointerEvent) {
    if (e.pointerType === "mouse") return void track(e.clientX);
    if (!drag.current) return;
    if (Math.abs(e.clientX - drag.current.x) > 8) drag.current.moved = true;
    track(e.clientX);
  }
  function onPointerUp(e: React.PointerEvent) {
    const h = hit(e.clientX);
    const moved = drag.current?.moved ?? false;
    drag.current = null;
    if (!h) return void setHover(null);
    const c = cards[h.idx];
    if (e.pointerType === "mouse") return activate(c);
    if (!moved && sel === c.id) activate(c);
    else setSel(c.id); // kartu tetap terangkat sampai diketuk lagi
    setHover(null);
  }
  function onPointerLeave(e: React.PointerEvent) {
    if (e.pointerType === "mouse") setHover(null);
  }

  return (
    <div
      ref={ref}
      className="fan"
      style={{ height }}
      role="group"
      aria-label="Kartumu"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = null;
        setHover(null);
      }}
      onPointerLeave={onPointerLeave}
    >
      {cards.map((c, i) => {
        const ok = isPlayable(c);
        const b = base[i];
        const d = activeIdx < 0 ? 0 : i - activeIdx;
        let x = b.x;
        let y = b.y;
        let rot = b.rot;
        let scale = 1;
        let z = i;
        if (activeIdx >= 0) {
          if (d === 0) {
            y = -lift;
            rot = b.rot * 0.2 + (hover ? hover.tilt : 0);
            scale = 1.16;
            z = 200;
          } else {
            const sgn = Math.sign(d);
            x += (sgn * cw * 0.36) / (1 + 0.85 * (Math.abs(d) - 1));
            rot += (sgn * 3) / Math.abs(d);
          }
        } else if (ok && dimUnplayable) {
          y -= cw * 0.07; // kartu yang bisa dimainkan sedikit menonjol
        }
        const style = {
          top: lift,
          width: cw,
          height: ch,
          zIndex: z,
          transform: `translateX(-50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) rotate(${rot.toFixed(2)}deg) scale(${scale})`,
          "--d": `${Math.min(i, 14) * 45}ms`,
        } as React.CSSProperties;
        return (
          <div
            key={c.id}
            role="button"
            tabIndex={0}
            aria-label={cardLabel(c)}
            aria-disabled={!ok}
            className={`fan-card ${nope === c.id ? "fan-nope" : ""}`}
            style={style}
            onFocus={(e) => {
              if (e.currentTarget.matches(":focus-visible")) setHover({ id: c.id, tilt: 0 });
            }}
            onBlur={() => setHover((h) => (h?.id === c.id ? null : h))}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                activate(c);
              }
            }}
          >
            <CardView card={c} cw={cw} playable={ok && dimUnplayable} dim={dimUnplayable && !ok} decorative />
          </div>
        );
      })}
    </div>
  );
}
