"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Maximize2 } from "lucide-react";
import { saveProgressAction } from "@/actions/content";
import { Button } from "@/components/ui";

const YT_ORIGIN = "https://www.youtube-nocookie.com";

/** m:ss for the resume hint. */
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * Unlisted YouTube embed (by video id only) with the viewer's name drifting over it. Controls the app owns:
 * fullscreen is ours (the watermark lives in our container, so YouTube's own fullscreen button is off), related
 * videos are off (rel=0). Position is read from the player's postMessage feed (no third-party script), saved every
 * 10 seconds for students, and used as `start` next time (resume).
 */
export type PlayerLabels = { title: string; resumed: string; saved: string; fullscreen: string };
const EN_LABELS: PlayerLabels = { title: "Lecture video", resumed: "Resumed from {time}.", saved: "Playback position is saved automatically.", fullscreen: "Fullscreen" };

export function VideoPlayer({ itemId, videoId, start, watermark, track, live, labels = EN_LABELS }: { itemId: string; videoId: string; start: number; watermark: string; track: boolean; live?: boolean; labels?: PlayerLabels }) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [reload, setReload] = useState(0);
  const pos = useRef({ t: start, dur: 0, done: false, sent: -1 });
  const src = useMemo(() => {
    const q = new URLSearchParams({ rel: "0", modestbranding: "1", playsinline: "1", fs: "0", enablejsapi: "1", iv_load_policy: "3" });
    if (start > 3) q.set("start", String(Math.floor(start)));
    if (live) { q.set("autoplay", "1"); q.set("mute", "1"); }
    return `${YT_ORIGIN}/embed/${encodeURIComponent(videoId)}?${q.toString()}`;
  }, [videoId, start, live]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== YT_ORIGIN || e.source !== frame.current?.contentWindow) return;
      let d: { event?: string; info?: { currentTime?: number; duration?: number; playerState?: number } };
      try {
        d = typeof e.data === "string" ? JSON.parse(e.data) : e.data;
      } catch {
        return;
      }
      if (d?.event !== "infoDelivery" || !d.info) return;
      const p = pos.current;
      if (typeof d.info.currentTime === "number") p.t = d.info.currentTime;
      if (typeof d.info.duration === "number" && d.info.duration > 0) p.dur = d.info.duration;
      if (d.info.playerState === 0 || (p.dur > 0 && p.t / p.dur >= 0.9)) p.done = true;
    };
    window.addEventListener("message", onMessage);
    const flush = () => {
      const p = pos.current;
      const t = Math.floor(p.t);
      if (!track || t <= 0 || (t === p.sent && !p.done)) return;
      p.sent = t;
      void saveProgressAction(itemId, t, p.done).catch(() => {});
    };
    const timer = window.setInterval(flush, 10_000);
    const onHide = () => document.visibilityState === "hidden" && flush();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("message", onMessage);
      document.removeEventListener("visibilitychange", onHide);
      window.clearInterval(timer);
      flush();
    };
  }, [itemId, track]);

  const listen = () => frame.current?.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1, channel: "widget" }), YT_ORIGIN);

  return (
    <div>
      <div ref={box} className="relative aspect-video min-h-[200px] w-full overflow-hidden rounded-2xl bg-black shadow-card" data-testid="player-box">
        {
          <iframe
            key={reload}
            ref={frame}
            src={src}
            title={labels.title}
            onLoad={listen}
            className="absolute inset-0 size-full border-0"
            allow="autoplay; encrypted-media; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
          />
        }
        {/* Deterrent watermark: the signed-in viewer's name, drifting so it cannot be cropped out of a screen recording. */}
        {track && <div className="pointer-events-none absolute inset-0 select-none overflow-hidden" aria-hidden data-testid="watermark-layer">
          <span className="wm wm-a" data-testid="watermark">
            {watermark}
          </span>
          <span className="wm wm-b">{watermark}</span>
        </div>}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        {!track && <Button type="button" variant="secondary" size="sm" onClick={() => setReload(n => n + 1)}>Reload video</Button>}
        <p className="text-xs text-muted">{live ? "Tap play or unmute to hear the class." : !track ? "YouTube may still be processing the recording." : start > 3 ? labels.resumed.replace("{time}", clock(start)) : labels.saved}</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => box.current?.requestFullscreen?.().catch(() => {})}>
          <Maximize2 className="size-4" aria-hidden /> {labels.fullscreen}
        </Button>
      </div>
    </div>
  );
}
