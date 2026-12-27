import type { DB } from "@/db";
import { UserError } from "@/lib/errors";
import { googleApi } from "./live-google";

const broadcasts = "liveBroadcasts?part=snippet,status,contentDetails";
type Api = Awaited<ReturnType<typeof googleApi>>;
type Broadcast = {
  id: string;
  snippet: { title: string; scheduledStartTime: string; actualStartTime?: string; actualEndTime?: string };
  status: { privacyStatus: string; lifeCycleStatus: string };
  contentDetails: { enableEmbed: boolean; boundStreamId?: string };
};
type Stream = { id: string; cdn: { ingestionInfo: { rtmpsIngestionAddress: string; streamName: string } } };

export class PrivateBroadcast extends UserError {
  constructor(readonly videoId: string) {
    super("Private broadcasts cannot play here. Switching to Unlisted lets anyone with the YouTube link watch and forward it.");
  }
}

export async function listBroadcasts(db: DB, userId: string) {
  const api = await googleApi(db, userId, "youtube");
  const rows = [];
  for (const status of ["active", "upcoming"]) {
    const page = await api<{ items: Broadcast[] }>(broadcasts + "&broadcastType=all&maxResults=50&broadcastStatus=" + status);
    for (const b of page.items) rows.push({ id: b.id, title: b.snippet.title, time: b.snippet.scheduledStartTime,
      live: status === "active", privacy: b.status.privacyStatus, embed: b.contentDetails.enableEmbed });
  }
  return rows;
}

async function findBroadcast(api: Api, id: string) {
  const { items } = await api<{ items: Broadcast[] }>(broadcasts + "&id=" + encodeURIComponent(id));
  if (!items.length) throw new UserError("This broadcast was not found on your channel. Choose another or use a manual link.");
  return items[0];
}

function checkPlayable(b: Broadcast) {
  if (b.status.privacyStatus === "private") throw new PrivateBroadcast(b.id);
  if (!b.contentDetails.enableEmbed) throw new UserError("Allow embedding in YouTube Studio before adding this class.");
}

export async function prepareBroadcast(db: DB, userId: string, title: string, planned: Date, video: string | null, unlist?: string) {
  const api = await googleApi(db, userId, "youtube");
  if (video) {
    let b = await findBroadcast(api, video);
    if (["complete", "revoked"].includes(b.status.lifeCycleStatus)) throw new UserError("Choose an upcoming or live broadcast.");
    if (b.status.privacyStatus === "private" && unlist === b.id) {
      await api("liveBroadcasts?part=status", { id: b.id, status: { privacyStatus: "unlisted" } }, "PUT");
      b = await findBroadcast(api, video);
    }
    checkPlayable(b);
    return { id: b.id, live: b.status.lifeCycleStatus === "live" };
  }
  const b = await api<Broadcast>(broadcasts, {
    snippet: { title, scheduledStartTime: new Date(Math.max(+planned, Date.now() + 60000)).toISOString() },
    status: { privacyStatus: "unlisted" },
    contentDetails: { enableEmbed: true, enableAutoStart: true, enableAutoStop: true, enableDvr: true, recordFromStart: true },
  });
  try {
    checkPlayable(b);
    if (b.status.privacyStatus !== "unlisted") throw new UserError("Check the broadcast visibility in YouTube Studio.");
    const stream = await api<Stream>("liveStreams?part=snippet,cdn,contentDetails", {
      snippet: { title }, cdn: { ingestionType: "rtmp", frameRate: "variable", resolution: "variable" },
      contentDetails: { isReusable: false },
    });
    await api("liveBroadcasts/bind?part=id,contentDetails&id=" + encodeURIComponent(b.id) + "&streamId=" + encodeURIComponent(stream.id), undefined, "POST");
  } catch (error) {
    await discardBroadcast(db, userId, b.id);
    throw error;
  }
  return { id: b.id, live: false };
}

/** Only for a newly created broadcast that this request failed to save. */
export async function discardBroadcast(db: DB, userId: string, id: string) {
  try {
    const api = await googleApi(db, userId, "youtube");
    await api("liveBroadcasts?id=" + encodeURIComponent(id), undefined, "DELETE");
  } catch {
    throw new UserError("Could not remove the unused broadcast. Check YouTube Studio before creating another.");
  }
}

export async function streamDetails(db: DB, userId: string, video: string) {
  const api = await googleApi(db, userId, "youtube");
  const streamId = (await findBroadcast(api, video)).contentDetails.boundStreamId;
  if (!streamId) throw new UserError("This broadcast has no encoder stream. Start it in the YouTube app or Studio.");
  const { items } = await api<{ items: Stream[] }>("liveStreams?part=cdn&id=" + encodeURIComponent(streamId));
  const info = items[0]?.cdn.ingestionInfo;
  if (!info?.streamName) throw new UserError("Check the stream key in YouTube Studio.");
  return { server: info.rtmpsIngestionAddress, key: info.streamName };
}

export async function broadcastState(db: DB, userId: string, video: string, end = false) {
  const api = await googleApi(db, userId, "youtube");
  const b = await findBroadcast(api, video);
  if (end && b.status.lifeCycleStatus !== "complete") {
    await api("liveBroadcasts/transition?part=status&broadcastStatus=complete&id=" + encodeURIComponent(video), undefined, "POST");
    return { state: "complete" };
  }
  if (b.status.lifeCycleStatus === "live") checkPlayable(b);
  return { state: b.status.lifeCycleStatus, start: b.snippet.actualStartTime, end: b.snippet.actualEndTime };
}
