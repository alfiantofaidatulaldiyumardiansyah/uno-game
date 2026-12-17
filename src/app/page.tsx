"use client";
import { Gate } from "../components/Gate.tsx";
import { Menu } from "../components/Menu.tsx";

export default function Home() {
  return <Gate>{(ctx) => <Menu {...ctx} />}</Gate>;
}
