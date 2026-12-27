"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import type { Command, Signal, Snapshot } from "@/lib/live";

const failure = "Direct camera connection failed. The board, chat and polls still work.";

// A complete SDP includes the gathered ICE candidates. No per-candidate database writes.
async function describe(pc: RTCPeerConnection, description: RTCSessionDescriptionInit) {
  await pc.setLocalDescription(description);
  if (pc.iceGatheringState !== "complete") await new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 4500);
    pc.onicegatheringstatechange = () => {
      if (pc.iceGatheringState === "complete") { clearTimeout(timer); resolve(); }
    };
  });
  return pc.localDescription!.sdp;
}

export function Camera({ host, student, userId, state, send }: {
  host: boolean; student: boolean; userId: string; state: Snapshot; send: (cmd: Command) => Promise<boolean>;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const peers = useRef(new Map<string, RTCPeerConnection>());
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const mine = state.people.find(p => p.id === userId)?.peer;
  // A viewer mounted with a lease has reloaded and lost the old peer connection.
  const [inherited] = useState(student ? mine : null);
  const renewed = useRef(false);
  useEffect(() => {
    const connections = peers.current;
    return () => {
      stream.current?.getTracks().forEach(t => t.stop());
      for (const pc of connections.values()) pc.close();
      connections.clear();
    };
  }, []);

  useEffect(() => {
    const camera = state.camera;
    const connections = peers.current;
    const viewers = state.people.filter(p => p.peer && p.student).slice(0, 8);
    for (const [key, pc] of connections) {
      if (!camera || !viewers.some(v => v.peer === key)) { pc.close(); connections.delete(key); }
    }
    if (!camera || (!host && !student)) return;
    if (inherited && mine === inherited) {
      if (!renewed.current) {
        renewed.current = true;
        void send({ type: "watch", on: true });
      }
      return;
    }
    function connect(peer: string) {
      const pc = new RTCPeerConnection({ iceServers: [{ urls: "stun:stun.l.google.com:19302" }] });
      connections.set(peer, pc);
      pc.onconnectionstatechange = () => {
        if (pc.connectionState === "failed") setError(failure);
        if (pc.connectionState === "connected") setError("");
      };
      const timer = window.setTimeout(() => {
        if (connections.get(peer) === pc && pc.connectionState !== "connected") setError(failure);
      }, 18000);
      pc.onsignalingstatechange = () => { if (pc.signalingState === "closed") clearTimeout(timer); };
      return pc;
    }
    async function offer(peer: string, to: string, media: MediaStream, camera: string) {
      const pc = connect(peer);
      media.getTracks().forEach(t => pc.addTrack(t, media));
      const sdp = await describe(pc, await pc.createOffer());
      if (!pc.localDescription || !await send({ type: "signal", peer, camera, to, sdp })) setError(failure);
    }
    async function handle({ camera, peer, sdp }: Signal, to: string) {
      if (host) {
        const pc = connections.get(peer);
        if (pc?.signalingState === "have-local-offer") await pc.setRemoteDescription({ type: "answer", sdp });
      } else if (mine === peer && !connections.has(peer)) {
        const pc = connect(peer);
        pc.ontrack = e => { if (video.current) video.current.srcObject = e.streams[0]; };
        await pc.setRemoteDescription({ type: "offer", sdp });
        const answer = await describe(pc, await pc.createAnswer());
        if (!await send({ type: "signal", camera, peer, to, sdp: answer })) setError(failure);
      }
    }
    if (host && stream.current) for (const v of viewers) {
      if (v.peer && !connections.has(v.peer)) void offer(v.peer, v.id, stream.current, camera).catch(() => setError(failure));
    }
    for (const u of state.updates) if (u.kind === "signal" && (u.body as Signal).camera === camera) {
      void handle(u.body as Signal, u.userId).catch(() => setError(failure));
    }
  }, [host, student, mine, inherited, state, send]);

  useEffect(() => {
    if (!mine || host) return;
    const timer = setTimeout(() => {
      if (!peers.current.has(mine)) setError(failure);
    }, 16000);
    return () => clearTimeout(timer);
  }, [mine, host]);

  async function toggle() {
    setError("");
    setBusy(true);
    try {
      if (student) { await send({ type: "watch", on: !mine }); return; }
      if (sharing) {
        stream.current?.getTracks().forEach(t => t.stop());
        stream.current = null;
        setSharing(false);
        await send({ type: "camera", on: false });
      } else {
        const media = await navigator.mediaDevices.getUserMedia({ audio: true, video: { width: 640, height: 360 } });
        if (!video.current || !await send({ type: "camera", on: true })) {
          media.getTracks().forEach(t => t.stop());
          return;
        }
        stream.current = media;
        video.current.srcObject = media;
        setSharing(true);
      }
    } catch {
      setError("Camera or microphone unavailable. Check browser permissions. The board still works.");
    } finally { setBusy(false); }
  }
  if (!host && !student) return null;
  return <div className="flex flex-wrap items-center gap-2 border-t border-line p-2 text-sm">
    <video ref={video} autoPlay muted={host} playsInline controls={!host} className={sharing || mine ? "aspect-video w-64 max-w-full rounded-xl bg-surface-2" : "hidden"} />
    <Button size="sm" loading={busy} variant="secondary" onClick={toggle}>
      {host ? sharing ? "Stop camera and mic" : "Start camera and mic" : mine ? "Leave camera" : "Watch camera"}
    </Button>
    {host && <span className="text-xs text-muted">Up to 8 students on video</span>}
    {error && <p role="status" className="text-warn">{error}</p>}
  </div>;
}
