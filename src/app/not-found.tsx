import Image from "next/image";
import { ArrowUpRight } from "lucide-react";
import { Site } from "@/components/pages/site";
import Link from "@/components/ui/link";
import intro from "@/components/intro/intro.module.css";
import s from "@/components/pages/detour.module.css";

export default function NotFound() {
  return (
    <Site course>
      <div className={s.lost}>
        <div aria-hidden>4<Image src="/brand/kanpur-auto-small.webp" alt="" width={540} height={540} unoptimized loading="eager" />4</div>
        <h1><span className="sr-only">404. </span>Wrong turn!</h1>
        <p>We could not find that page.</p>
        <Link href="/" className={intro.action}>Back to home <ArrowUpRight /></Link>
      </div>
    </Site>
  );
}
