"use client";
import { use, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Gate } from "../../../components/Gate.tsx";
import { ClientApiError, api } from "../../../lib/client.ts";

/** Invite link: asks for a name if needed, then runs the same join validation as a typed code (AC-15). */
export default function JoinByLink({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return <Gate>{({ name }) => <Joiner code={code} name={name} />}</Gate>;
}

function Joiner({ code, name }: { code: string; name: string }) {
  const router = useRouter();
  const [err, setErr] = useState("");
  useEffect(() => {
    api(`/api/rooms/${code}/join`, { body: { name } })
      .then(() => router.replace(`/room/${code.toUpperCase()}`))
      .catch((e) => {
        if (e instanceof ClientApiError && e.code === "already_in_room") return setErr("Kamu masih tercatat di room lain. Kembali ke menu dan tekan Reset Room dulu.");
        setErr(e instanceof Error ? e.message : "Gagal bergabung");
      });
  }, [code, name, router]);
  return (
    <main className="arena grid place-items-center p-4">
      <div className="panel max-w-sm text-center">
        {err ? (<><p role="alert" className="mb-4">{err}</p><button className="btn btn-primary" onClick={() => router.push("/")}>Main Menu</button></>) : <p role="status">Bergabung ke room {code.toUpperCase()}…</p>}
      </div>
    </main>
  );
}
