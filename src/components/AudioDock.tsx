"use client";
import { useState } from "react";
import { prefs } from "../lib/client.ts";
import { refreshAudioPrefs } from "../lib/audio.ts";

/** Tombol kecil untuk mute musik / efek suara kapan saja. */
export function AudioDock() {
  const [music, setMusic] = useState(prefs.music());
  const [sound, setSound] = useState(prefs.sound());
  const btn = "grid h-9 w-9 place-items-center rounded-full bg-black/45 text-base backdrop-blur transition hover:bg-black/60";
  return (
    <div className="fixed right-3 top-14 z-50 flex flex-col gap-2 opacity-80 hover:opacity-100">
      <button
        type="button"
        className={btn}
        aria-label={music ? "Matikan musik" : "Nyalakan musik"}
        aria-pressed={music}
        onClick={() => {
          const v = !music;
          prefs.setMusic(v);
          setMusic(v);
          refreshAudioPrefs();
        }}
      >
        {music ? "🎵" : "🔇"}
      </button>
      <button
        type="button"
        className={btn}
        aria-label={sound ? "Matikan efek suara" : "Nyalakan efek suara"}
        aria-pressed={sound}
        onClick={() => {
          const v = !sound;
          prefs.setSound(v);
          setSound(v);
          refreshAudioPrefs();
        }}
      >
        {sound ? "🔊" : "🔈"}
      </button>
    </div>
  );
}
