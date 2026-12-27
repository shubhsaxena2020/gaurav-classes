# Live centre and classrooms

Open **Live dashboard** at `/live` as owner or centre admin. Net collections use the daily ledger, with receipts less refunds grouped by recording hour in India. Seats compare students present with active enrolments. Admissions count today’s requests, orders count today’s order events and viewers count active student connections per room.

Choose **Wall mode** on a large screen for the 1920×1080 display. Each bubble represents 5% of class time. The strip cycles through today’s classes. New activity takes the strip for five seconds before joining the list. The wall shows aggregate collections, first names and batches. Individual amounts and surnames stay on the staff dashboard. Keep the keyboard and mouse with staff since **Exit wall** restores the signed-in dashboard.

## Run a class

1. Choose **Start live class** on today’s timetable or open **Live classes** at `/classes`. Choose a batch, title and source. A blank time starts immediately. A scheduled class waits for a teacher or admin to press **Start class**.
2. Students receive an inbox notification and a **Live now** link when they open or refresh Home. Home stays JavaScript-free. Students and assigned teachers can also open `/classes`. Role, branch and batch membership are checked on each request.
3. Use unlisted YouTube Live, an HTTPS Meet or Zoom link, or the board. Draw on plain or squared paper by mouse, finger or stylus. Tap or drag the laser to point temporarily. Undo removes your last mark. **Clear page** removes everyone’s marks on this page. Under **Chat**, raise a hand or ask a doubt. Under **Poll**, teachers enter a question, four choices and the correct letter. Closing locks votes and reveals the answer in green. **People** lists participants and mute controls.
4. **End class** closes the room. YouTube defaults to the same video. Paste a recording URL at the end or later from Review. A supplied recording is published in the batch’s **Live recordings** chapter. The app does not record camera or meeting media.
5. Review the suggested attendance and confirm. A student defaults to present after at least half the elapsed session. Heartbeats count visible time only and gaps over 12 seconds earn no credit. Correct for external meeting tabs or connection loss. Timetable rooms use their occurrence. A standalone room gets its own historical occurrence at confirmation. Normal attendance and approved-leave rules apply.

## Delivery and limits

- The feed uses an indexed cursor at `/api/live?after=<id>` and displays events by timestamp. Triggers record changes in their original transactions. Personal fee details are limited to owners and scoped centre admins. In the store transaction, call `await emitLive(tx, branchId, "order_placed")` from `src/server/live-events.ts` once per new order and use `"bill_paid"` for payments. Daily retention removes events and chat/board rows after 7 days, signals after one day and presence after 30 days.
- Visible dashboards poll every 3 seconds, so updates usually take up to 3 seconds plus network and rendering time. Idle screens and errors back off. The wall keeps its cadence. The board requests only new strokes and directed signalling every second, with room state about every 3 seconds. Free serverless and database quotas limit concurrent rooms. Cold starts can add delay. In-memory demo instances reset and do not share state across machines.
- Only the starting instructor broadcasts camera and microphone. Allow capture on HTTPS or localhost. Up to eight students can opt in to direct WebRTC video using public STUN. There is no TURN relay. Some networks block direct connections. The board, chat and polls remain available. Chat and poll limits apply per user per server instance.
