import type { ComponentProps } from "react";
import { Site as IntroSite } from "@/components/intro/site";
import s from "./site.module.css";

export { PhoneLink, Questions } from "@/components/intro/site";

export function Site(props: ComponentProps<typeof IntroSite>) {
  return <div className={s.page}><IntroSite {...props} /></div>;
}
