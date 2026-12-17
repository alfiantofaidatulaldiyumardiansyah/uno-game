"use client";
import { use } from "react";
import { Gate } from "../../../components/Gate.tsx";
import { RoomScreen } from "../../../components/Room.tsx";

export default function RoomPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  return <Gate>{({ userId }) => <RoomScreen code={code.toUpperCase()} userId={userId} />}</Gate>;
}
