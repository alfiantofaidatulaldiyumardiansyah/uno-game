"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ClientApiError, api, prefs, validName } from "../lib/client.ts";
import { refreshAudioPrefs, setTrack, sfx } from "../lib/audio.ts";
import { t } from "../lib/i18n.ts";
import { ROOM_CODE_RE, normalizeCode } from "../lib/validation.ts";
import { HomeBackdrop, Logo } from "./Brand.tsx";

type View = "menu" | "create" | "join" | "name" | "settings" | "howto" | "report";
interface PublicRoom { code: string; name: string; host: string; players: number; capacity: number }

export function Menu({ userId, name, setName }: { userId: string; name: string; setName: (n: string) => void }) {
  const [view, setView] = useState<View>("menu");
  const [resetState, setResetState] = useState<"idle" | "busy" | "done" | "error">("idle");
  const router = useRouter();

  // Keluar dari room apa pun yang masih tercatat untuk pemain ini.
  async function resetRoom() {
    setResetState("busy");
    try {
      await api("/api/session", { method: "DELETE" });
      setResetState("done");
    } catch {
      setResetState("error");
    }
  }

  useEffect(() => {
    setTrack("lobby");
  }, [userId]);

  if (view === "create") return <CreateRoom name={name} back={() => setView("menu")} onDone={(c) => router.push(`/room/${c}`)} />;
  if (view === "join") return <JoinRoom name={name} back={() => setView("menu")} onDone={(c) => router.push(`/room/${c}`)} />;
  if (view === "name") return <ChangeName name={name} setName={setName} back={() => setView("menu")} />;
  if (view === "settings") return <Settings back={() => setView("menu")} />;
  if (view === "howto") return <HowTo back={() => setView("menu")} />;
  if (view === "report") return <Report name={name} back={() => setView("menu")} />;

  return (
    <main className="arena arena-home grid place-items-center p-4">
      <HomeBackdrop />
      <div className="relative z-10 w-full max-w-md space-y-5">
        <div className="text-center"><Logo /></div>
        <div className="panel-fancy space-y-3">
          <div className="flex items-center gap-3">
            <span className="avatar" aria-hidden>{[...name][0]?.toUpperCase()}</span>
            <div><small className="opacity-70">Halo,</small><div className="text-lg font-black leading-tight">{name}</div></div>
          </div>
          <button className="menu-big menu-big-create" onClick={() => setView("create")}>
            <span className="menu-ico" aria-hidden>➕</span>
            <span>{t("menu.create")}<small>Buat meja baru &amp; ajak teman</small></span>
          </button>
          <button className="btn btn-ghost w-full" disabled={resetState === "busy"} onClick={resetRoom}>{resetState === "busy" ? "…" : `↩ ${t("menu.reset")}`}</button>
          {resetState === "done" && <p role="status" className="text-center text-sm text-green-300">Kamu sudah keluar dari room.</p>}
          {resetState === "error" && <p role="alert" className="text-center text-sm text-red-300">Gagal reset room. Coba lagi.</p>}
          <button className="menu-big menu-big-join" onClick={() => setView("join")}>
            <span className="menu-ico" aria-hidden>🎮</span>
            <span>{t("menu.join")}<small>Masukkan kode atau pilih room public</small></span>
          </button>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <button className="menu-tile" onClick={() => setView("name")}><span aria-hidden>✏️</span><span>{t("menu.changeName")}</span></button>
            <button className="menu-tile" onClick={() => setView("settings")}><span aria-hidden>⚙️</span><span>{t("menu.settings")}</span></button>
            <button className="menu-tile" onClick={() => setView("howto")}><span aria-hidden>📖</span><span>{t("menu.howTo")}</span></button>
            <button className="menu-tile" onClick={() => setView("report")}><span aria-hidden>🐞</span><span>Lapor Bug / Saran</span></button>
          </div>
        </div>
      </div>
    </main>
  );
}

function Shell({ title, back, children }: { title: string; back: () => void; children: React.ReactNode }) {
  return (
    <main className="arena arena-home grid place-items-center p-4">
      <HomeBackdrop />
      <div className="panel-fancy relative z-10 w-full max-w-md space-y-4">
        <div className="shell-head">
          <button className="shell-back" onClick={back} aria-label="Kembali">←</button>
          <h2 className="text-2xl font-black">{title}</h2>
        </div>
        {children}
      </div>
    </main>
  );
}

const ALREADY_MSG = "Kamu masih tercatat di room lain. Kembali ke menu dan tekan Reset Room dulu.";
const errMsg = (e: unknown) => (e instanceof ClientApiError || e instanceof Error ? e.message : t("err.generic"));

function CreateRoom({ name, back, onDone }: { name: string; back: () => void; onDone: (code: string) => void }) {
  const [roomName, setRoomName] = useState("");
  const [capacity, setCapacity] = useState(8);
  const [privacy, setPrivacy] = useState<"public" | "private">("private"); // K-1 default
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true); setErr("");
    try {
      const r = await api<{ code: string }>("/api/rooms", { body: { name, roomName, capacity, privacy } });
      onDone(r.code);
    } catch (e) {
      if (e instanceof ClientApiError && e.code === "already_in_room") return setErr(ALREADY_MSG);
      setErr(errMsg(e));
    } finally { setBusy(false); }
  }
  return (
    <Shell title={t("menu.create")} back={back}>
      <label className="block"><span className="mb-1 block text-sm font-semibold">{t("create.roomName")}</span>
        <input className="field" value={roomName} maxLength={40} placeholder={`Room ${name}`} onChange={(e) => setRoomName(e.target.value)} /></label>
      <div>
        <span className="mb-1 block text-sm font-semibold">{t("create.capacity")}</span>
        <div className="stepper">
          <button type="button" className="stepper-btn" aria-label="Kurangi pemain" disabled={capacity <= 2} onClick={() => setCapacity((c) => Math.max(2, c - 1))}>−</button>
          <div className="text-center" role="status" aria-live="polite">
            <div className="text-4xl font-black leading-none">{capacity}</div>
            <div className="text-xs opacity-70">pemain maksimal</div>
            <div className="seat-dots" aria-hidden>{Array.from({ length: 8 }, (_, i) => <i key={i} className={i < capacity ? "on" : ""} />)}</div>
          </div>
          <button type="button" className="stepper-btn" aria-label="Tambah pemain" disabled={capacity >= 8} onClick={() => setCapacity((c) => Math.min(8, c + 1))}>+</button>
        </div>
      </div>
      <fieldset><legend className="mb-1 text-sm font-semibold">{t("create.privacy")}</legend>
        <div className="flex gap-3">
          {([["private", "🔒", "Private", "Hanya yang punya kode"], ["public", "🌐", "Public", "Tampil di daftar Join Room"]] as const).map(([p, ico, label, hint]) => (
            <button key={p} type="button" className={`choice ${privacy === p ? "choice-on" : ""}`} aria-pressed={privacy === p} onClick={() => setPrivacy(p)}>
              <span className="text-2xl" aria-hidden>{ico}</span><b>{label}</b><small>{hint}</small>
            </button>
          ))}
        </div>
      </fieldset>
      <p role="alert" className="min-h-5 text-sm text-red-300">{err}</p>
      <button className="btn btn-lg btn-primary w-full" disabled={busy} onClick={go}>{busy ? "…" : t("create.go")}</button>
    </Shell>
  );
}

export function JoinRoom({ name, back, onDone }: { name: string; back: () => void; onDone: (code: string) => void }) {
  const [code, setCode] = useState("");
  const [rooms, setRooms] = useState<PublicRoom[] | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => api<{ rooms: PublicRoom[] }>("/api/rooms/public").then((r) => alive && setRooms(r.rooms)).catch(() => alive && setRooms([]));
    load();
    const iv = setInterval(load, 4000);
    return () => { alive = false; clearInterval(iv); };
  }, []);

  async function join(raw: string) {
    const c = normalizeCode(raw);
    if (!ROOM_CODE_RE.test(c)) return setErr("Kode room harus 6 karakter");
    setBusy(true); setErr("");
    try {
      await api(`/api/rooms/${c}/join`, { body: { name } });
      onDone(c);
    } catch (e) {
      if (e instanceof ClientApiError && e.code === "already_in_room") return setErr(ALREADY_MSG);
      setErr(errMsg(e));
    } finally { setBusy(false); }
  }
  return (
    <Shell title={t("menu.join")} back={back}>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); join(code); }}>
        <input className="field uppercase tracking-widest" value={code} onChange={(e) => setCode(e.target.value)} maxLength={6} placeholder="ABC234" aria-label={t("join.code")} />
        <button className="btn btn-primary" disabled={busy}>Join</button>
      </form>
      <p role="alert" className="min-h-5 text-sm text-red-300">{err}</p>
      <h3 className="font-bold">{t("join.public")}</h3>
      {rooms === null ? <p role="status">Memuat…</p> : rooms.length === 0 ? <p className="opacity-70">{t("join.empty")}</p> : (
        <ul className="space-y-2">
          {rooms.map((r) => (
            <li key={r.code} className="seat flex items-center justify-between gap-2 p-3">
              <span><strong>{r.name}</strong><br /><small>Host {r.host} · {r.players}/{r.capacity}</small></span>
              <button className="btn btn-primary" disabled={busy} onClick={() => join(r.code)}>Join</button>
            </li>
          ))}
        </ul>
      )}
    </Shell>
  );
}

function ChangeName({ name, setName, back }: { name: string; setName: (n: string) => void; back: () => void }) {
  const [v, setV] = useState(name);
  const [err, setErr] = useState("");
  return (
    <Shell title={t("menu.changeName")} back={back}>
      <input className="field" value={v} onChange={(e) => setV(e.target.value)} maxLength={40} aria-label="Nama" />
      <p role="alert" className="min-h-5 text-sm text-red-300">{err}</p>
      <button className="btn btn-primary w-full" onClick={() => { const c = validName(v); if (!c.ok) return setErr(c.message); setName(c.name); back(); }}>Simpan</button>
    </Shell>
  );
}

function Settings({ back }: { back: () => void }) {
  const [sound, setSound] = useState(prefs.sound());
  const [music, setMusic] = useState(prefs.music());
  const [mv, setMv] = useState(prefs.musicVol());
  const [sv, setSv] = useState(prefs.sfxVol());
  const [reduce, setReduce] = useState(prefs.reduceMotion());
  const box = { width: 24, height: 24 };
  return (
    <Shell title={t("menu.settings")} back={back}>
      <label className="flex min-h-11 items-center justify-between"><span>Musik</span>
        <input type="checkbox" checked={music} onChange={(e) => { setMusic(e.target.checked); prefs.setMusic(e.target.checked); refreshAudioPrefs(); }} style={box} /></label>
      <label className="block"><span className="text-sm font-semibold">Volume musik</span>
        <input type="range" min={0} max={1} step={0.05} value={mv} disabled={!music} className="w-full" style={{ minHeight: 44 }}
          onChange={(e) => { const v = Number(e.target.value); setMv(v); prefs.setMusicVol(v); refreshAudioPrefs(); }} /></label>
      <label className="flex min-h-11 items-center justify-between"><span>Efek suara</span>
        <input type="checkbox" checked={sound} onChange={(e) => { setSound(e.target.checked); prefs.setSound(e.target.checked); refreshAudioPrefs(); }} style={box} /></label>
      <label className="block"><span className="text-sm font-semibold">Volume efek</span>
        <input type="range" min={0} max={1} step={0.05} value={sv} disabled={!sound} className="w-full" style={{ minHeight: 44 }}
          onChange={(e) => { const v = Number(e.target.value); setSv(v); prefs.setSfxVol(v); refreshAudioPrefs(); }}
          onPointerUp={() => sfx("card")} onKeyUp={() => sfx("card")} /></label>
      <label className="flex min-h-11 items-center justify-between"><span>Kurangi animasi</span>
        <input type="checkbox" checked={reduce} onChange={(e) => { setReduce(e.target.checked); prefs.setReduceMotion(e.target.checked); document.documentElement.dataset.reduceMotion = String(e.target.checked); }} style={box} /></label>
    </Shell>
  );
}

const WA_NUMBER = "6283846886943"; // 0838-4688-6943 dalam format internasional untuk wa.me

function Report({ name, back }: { name: string; back: () => void }) {
  const [kind, setKind] = useState<"Bug" | "Saran">("Bug");
  const [text, setText] = useState("");
  const [err, setErr] = useState("");

  function send() {
    const body = text.trim();
    if (body.length < 5) return setErr("Tulis minimal beberapa kata dulu ya.");
    const device = typeof navigator === "undefined" ? "" : navigator.userAgent.slice(0, 140);
    const msg = `*[${kind}] UNO Multiplayer*\nDari: ${name}\n\n${body}\n\n_Perangkat: ${device}_`;
    window.open(`https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(msg)}`, "_blank", "noopener,noreferrer");
  }

  return (
    <Shell title="Lapor Bug / Saran" back={back}>
      <fieldset className="flex gap-2"><legend className="mb-1 text-sm font-semibold">Jenis</legend>
        {(["Bug", "Saran"] as const).map((k) => (
          <button key={k} type="button" className={`btn flex-1 ${kind === k ? "btn-primary" : "btn-ghost"}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{k === "Bug" ? "🐞 Bug" : "💡 Saran"}</button>
        ))}
      </fieldset>
      <label className="block"><span className="text-sm font-semibold">{kind === "Bug" ? "Apa yang bermasalah? (kapan terjadi, di layar mana)" : "Apa saranmu?"}</span>
        <textarea className="field min-h-32" value={text} maxLength={800} onChange={(e) => setText(e.target.value)} /></label>
      <p role="alert" className="min-h-5 text-sm text-red-300">{err}</p>
      <button className="btn btn-primary w-full" onClick={send}>Kirim lewat WhatsApp</button>
      <p className="text-xs opacity-70">Kamu akan diarahkan ke WhatsApp dengan pesan yang sudah terisi.</p>
    </Shell>
  );
}

function HowTo({ back }: { back: () => void }) {
  return (
    <Shell title={t("menu.howTo")} back={back}>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        <li>Mainkan kartu dengan warna, angka, atau simbol yang sama dengan kartu teratas. Wild bisa dimainkan kapan saja.</li>
        <li>Tidak punya kartu valid? Tekan Draw. Jika kartu yang diambil valid, boleh langsung dimainkan atau Pass.</li>
        <li><strong>Skip</strong> melewati pemain berikutnya. <strong>Reverse</strong> membalik arah (pada 2 pemain = Skip). <strong>Draw Two (+2)</strong>: pemain berikutnya ambil 2 kartu atau menumpuk +2/+4.</li>
        <li><strong>Wild Draw Four (+4)</strong>: pilih warna, pemain berikutnya ambil 4 kecuali ia menumpuk +2 atau +4. Tumpukan <strong>+2 dan +4 tidak ada batasnya</strong> (boleh dicampur); yang tak bisa menumpuk ambil semuanya.</li>
        <li><strong>Blank</strong>: bisa dimainkan kapan saja, warna tidak berubah, tanpa efek. Tidak bisa dipakai saat ada tumpukan.</li>
        <li><strong>Chat 💬</strong> untuk ngobrol dengan semua pemain, dan <strong>🎯</strong> untuk melempar sandal, telur, durian, dkk ke pemain lain (hanya seru-seruan, tidak mengubah game).</li>
        <li>Tersisa 1 kartu? Tekan <strong>UNO</strong>. Pemain lain bisa menekan <strong>Catch</strong> dalam 3 detik jika kamu lupa (penalti 2 kartu).</li>
        <li>Pemenang adalah yang pertama kehabisan kartu.</li>
      </ul>
    </Shell>
  );
}
