"use client";

/** Logo UNO bergaya kartu: oval merah miring + huruf kuning bergaris. */
export function Logo({ compact = false }: { compact?: boolean }) {
  return (
    <div className={`logo-uno ${compact ? "logo-uno-sm" : ""}`} role="img" aria-label="UNO Multiplayer">
      <span className="logo-uno-oval" aria-hidden>
        <span className="logo-uno-text">UNO</span>
      </span>
      <span className="logo-sub" aria-hidden>MULTIPLAYER</span>
    </div>
  );
}

// [x%, y%, lebar px, rotasi deg, warna, durasi detik, delay detik]
const CARDS: [number, number, number, number, string, number, number][] = [
  [4, 8, 64, -18, "#d93025", 7, 0],
  [86, 6, 72, 14, "#1a5fc4", 9, 1.2],
  [14, 62, 80, 10, "#e6b800", 8, 0.6],
  [78, 58, 68, -12, "#25833f", 10, 2],
  [46, 2, 54, 22, "#25833f", 8.5, 3],
  [92, 82, 60, -20, "#d93025", 9.5, 0.4],
  [-1, 36, 58, 24, "#1a5fc4", 11, 1.8],
  [60, 84, 70, -8, "#e6b800", 7.5, 2.6],
];

/** Latar dekoratif: kartu-kartu melayang pelan + cahaya. Hanya hiasan (aria-hidden). */
export function HomeBackdrop() {
  return (
    <div className="home-backdrop" aria-hidden>
      {CARDS.map(([x, y, w, r, c, d, delay], i) => (
        <span
          key={i}
          className="home-card"
          style={{ left: `${x}%`, top: `${y}%`, "--w": `${w}px`, "--r": `${r}deg`, "--c": c, "--dur": `${d}s`, animationDelay: `${delay}s` } as React.CSSProperties}
        />
      ))}
    </div>
  );
}
