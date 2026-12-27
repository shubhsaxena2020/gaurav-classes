export type Provider = "meet" | "zoom";
export const meetingNames = { meet: "Google Meet", zoom: "Zoom" };
export type Meeting = { provider: Provider; url: string; meetingId: string; passcode: string };

/** Keep just the joining details, never the invitation, organiser or phone numbers. */
export function parseMeeting(text: string, expected?: Provider): Meeting | null {
  for (const match of text.matchAll(/(?:^|[\s<("'])https:\/\/[^\s<>"']+/gi)) {
    const token = match[0].replace(/^[\s<("']/, "").replace(/[),.;!?]+$/, "");
    if (token.includes("\\")) continue;
    let u: URL;
    try { u = new URL(token); } catch { continue; }
    if (u.username || u.password || u.port || /[%@]/.test(token.split("/")[2])) continue;
    if (u.hostname === "meet.google.com" && expected !== "zoom" && /^\/(?:[a-z]{3}-[a-z]{4}-[a-z]{3}|lookup\/[\w-]+)\/?$/i.test(u.pathname)) {
      return { provider: "meet", url: u.href, meetingId: "", passcode: "" };
    }
    if (expected === "meet" || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*zoom\.(?:us|com)$/.test(u.hostname)) continue;
    const numeric = /^\/(?:j|s|w|wc\/join|wc)\/(\d{9,11})(?:\/join)?\/?$/.exec(u.pathname)?.[1];
    if (!numeric && !/^\/my\/[\w.-]+\/?$/.test(u.pathname)) continue;
    const given = /Meeting\s+ID\s*[:：]\s*([\d -]{9,16})/i.exec(text)?.[1].replace(/\D/g, "");
    const passcode = /(?:Passcode|Password)\s*[:：]\s*(\S{1,64})/i.exec(text)?.[1] ?? "";
    return { provider: "zoom", url: u.href, meetingId: numeric ?? given ?? "", passcode };
  }
  return null;
}
