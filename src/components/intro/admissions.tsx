"use client";

import dynamic from "next/dynamic";
import { useRef, useState } from "react";
import { MessageCircleMore, X } from "lucide-react";
import Link from "@/components/ui/link";
import { centre } from "./centre";
import s from "./intro.module.css";

const SiteAgent = dynamic(() => import("@/components/site-agent"), {
  loading: () => <p role="status">Opening the admissions assistant…</p>,
});

export function Admissions() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [started, start] = useState(false);
  return (
    <>
      <button type="button" className={s.ask} aria-haspopup="dialog" onClick={() => {
        start(true);
        dialog.current?.showModal();
      }}>
        <MessageCircleMore aria-hidden /> Ask about admission
      </button>
      <dialog className={s.assistant} ref={dialog} aria-label="Admissions help">
        <button type="button" aria-label="Close assistant" className={s.close} onClick={() => dialog.current?.close()}><X /></button>
        {started && <SiteAgent />}
        <div className={s.direct}>
          <Link href="/register">Admission form</Link>
          <a href={`tel:+91${centre.phones[0]}`}>Call {centre.phones[0]}</a>
        </div>
      </dialog>
    </>
  );
}
