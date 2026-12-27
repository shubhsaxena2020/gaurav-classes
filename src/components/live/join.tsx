import { meetingNames, type Provider } from "@/lib/meeting";
import { buttonClass } from "@/components/ui/button-class";

/** A POST works on the script-free Home page too. The meeting opens in its own tab. */
export function JoinMeeting({ id, provider }: { id: string; provider: Provider }) {
  return <form action={"/api/live/" + id + "/join"} method="post" target="_blank" rel="opener" className="max-sm:w-full">
    <button className={buttonClass("primary", "lg", "w-full")} type="submit">Join on {meetingNames[provider]}</button>
  </form>;
}
