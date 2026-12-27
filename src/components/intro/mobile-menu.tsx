"use client";

import { useRef, type ReactNode } from "react";
import { Menu, X } from "lucide-react";
import s from "./intro.module.css";

export function MobileMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button className={s.menu} aria-label="Open menu" aria-haspopup="dialog"
        onClick={() => menu.current?.showModal()}><Menu /></button>
      <dialog ref={menu} aria-label="Menu" className={s.drawer}>
        <button onClick={() => menu.current?.close()} aria-label="Close menu"><X /></button>
        <nav aria-label="Mobile" onClick={event => {
          if ((event.target as Element).closest("a")) menu.current?.close();
        }}>{children}</nav>
      </dialog>
    </>
  );
}
