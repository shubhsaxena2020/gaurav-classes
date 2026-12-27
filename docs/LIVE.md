# Live centre and classrooms

Open **Live dashboard** at `/live` as owner or centre admin. Wall mode uses the browser’s full screen where available and hides student names. It still shows financial totals, so use a staff-facing display. Net collections come from the fee ledger’s daily summary. Admissions count today’s requests, orders count today’s order events and viewers count active student connections per room. All dates use India time.

## Run a class

1. Choose **Start live class** on today’s timetable or open **Live classes** at `/classes`. Choose a batch, title and source. A blank time starts immediately. A scheduled class waits for a teacher or admin to press **Start class**.
2. Students receive an inbox notification and a **Live now** link when they open or refresh Home. Home stays JavaScript-free. Students and assigned teachers can also open `/classes`. Role, branch and batch membership are checked on each request.
3. Use an unlisted YouTube Live URL, an HTTPS Meet or Zoom link, or the in-app board. For the board, draw by mouse, finger or stylus. Select Text, type a formula and tap to place it. Students can raise a hand, send a doubt or vote A–D. Teachers can answer, mute, clear chat or replace the current poll.
4. **End class** closes the room. YouTube defaults to the same video. Paste a recording URL at the end or later from Review. A supplied recording is published in the batch’s **Live recordings** chapter. The app does not record camera or meeting media.
5. Review the suggested attendance and confirm. A student defaults to present after at least half the elapsed session. Heartbeats count visible time only and gaps over 12 seconds earn no credit. Correct for external meeting tabs or connection loss. Timetable rooms use their occurrence. A standalone room gets its own historical occurrence at confirmation. Normal attendance and approved-leave rules apply.

## Delivery and limits

- The centre feed uses an indexed cursor at `/api/live?after=<id>`. Database triggers cover existing writes in their original transactions. Class writes use `emitLive` in `src/server/live-events.ts`. In the store transaction, call `await emitLive(tx, branchId, "order_placed")` once per new order and use `"bill_paid"` for payments. Events contain labels and IDs only. The daily retention job removes feed and chat/board rows after 7 days, signals after one day and presence after 30 days.
- Visible dashboards poll every 3 seconds, so updates usually take up to 3 seconds plus network and rendering time. Idle screens and errors back off. The wall keeps its cadence. The board requests only new strokes and directed signalling every second, with room state about every 3 seconds. Free serverless and database quotas limit concurrent rooms. Cold starts can add delay. In-memory demo instances reset and do not share state across machines.
- Only the starting instructor broadcasts camera and microphone. Allow capture on HTTPS or localhost. Up to eight students can opt in to direct WebRTC video using public STUN. There is no TURN relay. Some networks block direct connections. The board, chat and polls remain available. Chat and poll limits apply per user per server instance.
