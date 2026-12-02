import { normalizePhone } from "./phone";

/** Click-to-chat link (no API, no cost): a person presses it and sends the message themselves. Null for an invalid number. */
export function waLink(phone: string, text: string): string | null {
  const p = normalizePhone(phone);
  return p ? `https://wa.me/91${p}?text=${encodeURIComponent(text)}` : null;
}
