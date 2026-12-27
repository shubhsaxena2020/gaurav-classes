import Image from "next/image";
import type { ReactNode } from "react";
import type { Product } from "@/server/store-products";
import { exams } from "@/components/intro/centre";
import intro from "@/components/intro/intro.module.css";
import s from "./store.module.css";

export function StoreTitle({ demo, children }: { demo: boolean; children: ReactNode }) {
  return (
    <div className={s.title}>
      <h1>Study store</h1>
      <div className={s.stack} aria-hidden>
        <span>Maths</span><span>Reasoning</span><span>English</span>
      </div>
      <div className={s.track}>
        {demo && <span className={intro.sample}>Sample prices</span>}
        {children}
      </div>
    </div>
  );
}

export function BookCover({ product }: { product: Product }) {
  const exam = exams.find(name => product.name.toLowerCase().startsWith(name.toLowerCase() + " "));
  return (
    <span className={s.art} data-kind={product.batchId ? "digital" : product.kind} aria-hidden>
      <span className={s.book}>
        <span>Gaurav Classes</span>
        <strong>{exam ?? "GC"}</strong>
        <Image unoptimized src={exam ? `/brand/${exam.toLowerCase()}.webp` : "/brand/kanpur-auto-small.webp"} width={100} height={100} alt="" />
        <span>{exam ? product.name.slice(exam.length + 1) : product.name}</span>
      </span>
    </span>
  );
}
