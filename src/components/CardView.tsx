"use client";
import type { Card, Color } from "../engine/index.ts";

/** Color is conveyed by symbol as well as hue (accessibility, PRD §10/§15). */
export const COLOR_SYMBOL: Record<Color, string> = { red: "▲", blue: "■", green: "●", yellow: "◆" };
export const COLOR_NAME: Record<Color, string> = { red: "Red", blue: "Blue", green: "Green", yellow: "Yellow" };

function face(c: Card): string {
  switch (c.kind) {
    case "number": return String(c.value);
    case "skip": return "⦸";
    case "reverse": return "⇄";
    case "draw2": return "+2";
    case "wild": return "★";
    case "wild4": return "+4";
    case "blank": return "∅";
  }
}
export function cardLabel(c: Card): string {
  const col = c.color ? COLOR_NAME[c.color] + " " : "";
  const k = c.kind === "number" ? String(c.value) : c.kind === "draw2" ? "Draw Two" : c.kind === "wild4" ? "Wild Draw Four" : c.kind === "blank" ? "Blank" : c.kind[0].toUpperCase() + c.kind.slice(1);
  return col + k;
}

export function CardView({ card, onClick, playable, dim, small, size, cw, decorative }: { card: Card; onClick?: () => void; playable?: boolean; dim?: boolean; small?: boolean; size?: "sm" | "lg"; cw?: number; decorative?: boolean }) {
  const sz = size ?? (small ? "sm" : undefined);
  const cls = `ucard ${card.color ? `ucard-${card.color}` : "ucard-wild"} ${sz ? `ucard-${sz}` : ""} ${playable ? "ucard-playable" : ""} ${dim ? "ucard-dim" : ""}`;
  const style = cw ? ({ "--cw": `${cw}px` } as React.CSSProperties) : undefined;
  const sym = card.color ? COLOR_SYMBOL[card.color] : "";
  const inner = (
    <>
      <span className="sym">{sym}</span>
      <span className="face">{face(card)}</span>
      <span className="sym2">{sym}</span>
    </>
  );
  if (decorative) return <div className={cls} style={style} aria-hidden>{inner}</div>;
  if (!onClick) return <div className={cls} style={style} role="img" aria-label={cardLabel(card)}>{inner}</div>;
  return (
    <button type="button" className={cls} style={{ ...style, minWidth: 44 }} onClick={onClick} aria-label={cardLabel(card)}>
      {inner}
    </button>
  );
}

export function CardBack({ small, size }: { small?: boolean; size?: "sm" | "lg" }) {
  const sz = size ?? (small ? "sm" : undefined);
  return (
    <div className={`ucard ucard-back ${sz ? `ucard-${sz}` : ""}`} aria-hidden>
      <span className="face">UNO</span>
    </div>
  );
}
