import { cache } from "react";
import { translator, type Locale, type Translate } from "./i18n";

/** The app is English only; getT() stays the one way server components get their strings. */
export const getLocale = cache(async (): Promise<Locale> => "en");

export async function getT(): Promise<{ t: Translate; locale: Locale }> {
  return { t: translator("en"), locale: "en" };
}
