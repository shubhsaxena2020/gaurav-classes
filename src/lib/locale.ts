import { cookies } from "next/headers";
import { cache } from "react";
import { getUser } from "./auth";
import { LOCALE_COOKIE, resolveLocale, translator, type Locale, type Translate } from "./i18n";

/** The language for this request: the saved choice, else Hindi for students and parents and English for staff. */
export const getLocale = cache(async (): Promise<Locale> => {
  const saved = (await cookies()).get(LOCALE_COOKIE)?.value;
  if (saved === "hi" || saved === "en") return saved;
  const u = await getUser();
  return resolveLocale(null, u?.role);
});

/** `const { t, locale } = await getT();` in any server component. */
export async function getT(): Promise<{ t: Translate; locale: Locale }> {
  const locale = await getLocale();
  return { t: translator(locale), locale };
}
