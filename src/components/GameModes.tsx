"use client";

import type { GameMode, GameOptions, Rules } from "../engine/index.ts";
import { PRESET_RULES, MAX_PENALTY_CAP } from "../engine/index.ts";

export const MODES: { id: GameMode; title: string; desc: string; icon: string; rules: string[] }[] = [
  {
    id: "classic",
    title: "Classic",
    desc: "Aturan UNO standar.",
    icon: "🎴",
    rules: [
      "Dek standar 108 kartu.",
      "+2 dan +4 tidak bisa ditumpuk: target langsung mengambil kartu dan dilewati.",
      "Draw hanya jika tidak punya kartu yang cocok, lalu boleh memainkan kartu yang baru diambil.",
      "Lupa UNO lalu tertangkap: ambil 2 kartu. Yang pertama menghabiskan kartu menang.",
    ],
  },
  {
    id: "random",
    title: "Random",
    desc: "Aturan diacak setiap permainan.",
    icon: "🎲",
    rules: [
      "Kombinasi aturan diacak oleh server saat permainan dimulai.",
      "Stacking, draw sampai cocok, draw kapan saja, batas penalti, jumlah kartu dek, dan efek acak bisa aktif atau nonaktif.",
      "Pemain baru tahu aturannya setelah permainan dimulai.",
    ],
  },
  {
    id: "custom",
    title: "Custom",
    desc: "Buat aturan sendiri.",
    icon: "🛠️",
    rules: ["Host mengatur sendiri aturan di bawah ini."],
  },
  {
    id: "chaos",
    title: "Chaos",
    desc: "Efek ekstrem dan kombinasi aturan bebas.",
    icon: "🔥",
    rules: [
      "Semua kartu penalti bisa ditumpuk, +2 dan +4 bisa dicampur, tanpa batas tumpukan.",
      "Pemain boleh draw sampai menemukan kartu yang bisa dimainkan, dan boleh draw kapan saja.",
      "Batas penalti diacak (tanpa batas, 100, 200, atau 300 kartu) tiap permainan.",
      "Efek acak bisa mengubah permainan kapan saja: arah dibalik, giliran dilewati, atau +2 kartu.",
      "Lupa UNO: ambil 2 kartu. Yang pertama menghabiskan kartu menang.",
    ],
  },
];

export const modeTitle = (m: GameMode | undefined) => MODES.find((x) => x.id === (m ?? "custom"))?.title ?? "Custom";

/** Ringkasan aturan efektif (dipakai di layar permainan). */
export function rulesSummary(r: Rules): string {
  const on = (b: boolean) => (b ? "aktif" : "nonaktif");
  return [
    `Stacking ${on(r.stack)}`,
    `Draw sampai cocok ${on(r.drawUntilPlayable)}`,
    `Draw kapan saja ${on(r.drawAnytime)}`,
    `Batas penalti ${r.penaltyCap > 0 ? r.penaltyCap + " kartu" : "tanpa batas"}`,
    `Efek acak ${on(r.chaosEvents)}`,
  ].join(" · ");
}

type Send = (type: string, extra?: Record<string, unknown>) => unknown;

export function GameModePicker({ options, isHost, send }: { options: GameOptions; isHost: boolean; send: Send }) {
  const mode: GameMode = options.mode ?? "custom";
  const rules: Rules = options.rules ?? PRESET_RULES.custom;
  const info = MODES.find((m) => m.id === mode)!;
  const capChoice = [0, 100, 200, 300].includes(rules.penaltyCap) ? String(rules.penaltyCap) : "custom";
  const setRules = (patch: Partial<Rules>) => send("options", { rules: patch });

  const toggles: { key: "stack" | "drawUntilPlayable" | "drawAnytime" | "chaosEvents"; label: string; hint: string }[] = [
    { key: "stack", label: "Stacking +2 / +4", hint: "Bisa ditumpuk dan dicampur sampai ada pemain tanpa kartu +." },
    { key: "drawUntilPlayable", label: "Draw sampai cocok", hint: "Ambil kartu sampai menemukan yang bisa dimainkan." },
    { key: "drawAnytime", label: "Draw kapan saja", hint: "Boleh draw walau punya kartu yang cocok." },
    { key: "chaosEvents", label: "Efek acak", hint: "Kadang arah dibalik, giliran dilewati, atau +2 kartu." },
  ];

  return (
    <section className="panel" aria-label="Mode permainan">
      <h2 className="mb-3 text-xl font-black">Choose Your Game Mode</h2>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="radiogroup" aria-label="Mode permainan">
        {MODES.map((m) => {
          const active = m.id === mode;
          return (
            <button
              key={m.id}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={!isHost}
              onClick={() => send("options", { mode: m.id })}
              className={`rounded-2xl border p-3 text-left transition ${active ? "border-yellow-300 bg-yellow-300/20 shadow-lg" : "border-white/20 bg-white/5 hover:bg-white/10"} ${!isHost ? "cursor-default opacity-80" : ""}`}
            >
              <div className="text-2xl" aria-hidden>{m.icon}</div>
              <div className="text-lg font-black">{m.title}</div>
              <div className="text-sm opacity-80">{m.desc}</div>
            </button>
          );
        })}
      </div>

      <div className="mt-3 rounded-xl bg-black/20 p-3">
        <div className="font-bold">{info.title}{mode === "chaos" && <span className="ml-2 rounded bg-red-600 px-2 py-0.5 text-xs">EXTREME</span>}</div>
        <ul className="mt-1 list-disc space-y-1 pl-5 text-sm opacity-90">
          {info.rules.map((r) => <li key={r}>{r}</li>)}
        </ul>
        {mode === "chaos" && <p className="mt-2 text-sm font-semibold">No limits. No mercy. Anything can happen.</p>}
      </div>

      {mode === "custom" && (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {toggles.map((t) => (
            <label key={t.key} className="flex items-start gap-3 rounded-xl bg-white/5 p-3">
              <input type="checkbox" className="mt-1 h-5 w-5" disabled={!isHost} checked={rules[t.key]} onChange={(e) => setRules({ [t.key]: e.target.checked })} />
              <span><span className="block font-semibold">{t.label}</span><span className="block text-sm opacity-80">{t.hint}</span></span>
            </label>
          ))}
          <label className="block rounded-xl bg-white/5 p-3">
            <span className="block font-semibold">Batas penalti</span>
            <span className="mb-2 block text-sm opacity-80">Maks kartu yang diterima dari satu penalti.</span>
            <select className="field" disabled={!isHost} value={capChoice} onChange={(e) => setRules({ penaltyCap: e.target.value === "custom" ? 500 : Number(e.target.value) })}>
              <option value="0">Tanpa batas</option><option value="100">100 kartu</option><option value="200">200 kartu</option><option value="300">300 kartu</option><option value="custom">Custom…</option>
            </select>
            {capChoice === "custom" && (
              <input className="field mt-2" type="number" min={1} max={MAX_PENALTY_CAP} disabled={!isHost} value={rules.penaltyCap}
                onChange={(e) => { const n = Math.max(1, Math.min(MAX_PENALTY_CAP, Math.floor(Number(e.target.value) || 1))); setRules({ penaltyCap: n }); }} aria-label="Batas penalti custom" />
            )}
          </label>
          <label className="block rounded-xl bg-white/5 p-3">
            <span className="block font-semibold">Jumlah kartu (dek)</span>
            <span className="mb-2 block text-sm opacity-80">Kartu diambil acak. Jika dek berbatas habis, kartu buangan dikocok lagi.</span>
            <select className="field" disabled={!isHost} value={options.deckLimit ?? 0} onChange={(e) => send("options", { deckLimit: Number(e.target.value) })}>
              <option value={0}>Tanpa batas ∞</option><option value={100}>100 kartu</option><option value={200}>200 kartu</option><option value={300}>300 kartu</option>
            </select>
          </label>
        </div>
      )}
    </section>
  );
}
