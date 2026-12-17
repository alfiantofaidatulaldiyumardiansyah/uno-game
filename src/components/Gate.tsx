
"use client";

import { useEffect, useState } from "react";
import { ensureSession, prefs, validName } from "../lib/client.ts";
import { t } from "../lib/i18n.ts";
import { initAudio, setTrack } from "../lib/audio.ts";
import { HomeBackdrop, Logo } from "./Brand.tsx";
import { AudioDock } from "./AudioDock.tsx";

/** Welcome screen: asks for a name (FR-1), creates the anonymous session, then renders children. */
export function Gate({
  children,
}: {
  children: (ctx: {
    userId: string;
    name: string;
    setName: (n: string) => void;
  }) => React.ReactNode;
}) {
  const [state, setState] = useState<"loading" | "welcome" | "ready">("loading");
  const [name, setNameState] = useState("");
  const [userId, setUserId] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.documentElement.dataset.reduceMotion = String(
      prefs.reduceMotion()
    );
    initAudio();
    setTrack("lobby"); // musik menu; Room mengganti sesuai status

    const saved = prefs.getName();

    if (saved && validName(saved).ok) {
      ensureSession()
        .then((s) => {
          setUserId(s.userId);
          setNameState(saved);
          setState("ready");
        })
        .catch(() => setState("welcome"));
    } else {
      setState("welcome");
    }
  }, []);

  async function go(e: React.FormEvent) {
    e.preventDefault();

    const v = validName(name);

    if (!v.ok) {
      setErr(v.message);
      return;
    }

    setBusy(true);
    setErr("");

    try {
      const s = await ensureSession();

      prefs.setName(v.name);
      setUserId(s.userId);
      setNameState(v.name);
      setState("ready");
    } catch (e2) {
      setErr(e2 instanceof Error ? e2.message : t("err.generic"));
    } finally {
      setBusy(false);
    }
  }

  if (state === "loading") {
    return (
      <main className="arena grid place-items-center">
        <p role="status">Memuat…</p>
      </main>
    );
  }

  if (state === "welcome") {
    return (
      <main className="arena arena-home grid place-items-center p-4">
        <HomeBackdrop />
        <form
          onSubmit={go}
          className="panel-fancy relative z-10 w-full max-w-sm space-y-4"
          noValidate
        >
          <div className="pb-1 text-center"><Logo /></div>

          <p className="text-center opacity-80">{t("app.tagline")}</p>

          <label className="block">
            <span className="mb-1 block text-sm font-semibold">
              {t("welcome.name")}
            </span>

            <input
              className="field"
              value={name}
              onChange={(e) => setNameState(e.target.value)}
              maxLength={40}
              autoComplete="nickname"
              autoFocus
              aria-invalid={!!err}
              aria-describedby="name-err"
            />
          </label>

          <p
            id="name-err"
            role="alert"
            className="min-h-5 text-sm text-red-300"
          >
            {err}
          </p>

          <button className="btn btn-lg btn-primary w-full" disabled={busy}>
            {busy ? "…" : t("welcome.play")}
          </button>
        </form>
      </main>
    );
  }

  return (
    <>
      <AudioDock />
      {children({
        userId,
        name,
        setName: (n) => {
          prefs.setName(n);
          setNameState(n);
        },
      })}
    </>
  );
}
