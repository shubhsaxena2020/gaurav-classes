# Run the live class checks every minute

1. In your hosting project, save a long random value as **CRON_SECRET**. Keep the value in your password manager. Use the same secret for this site's existing cron jobs.
2. In a scheduler that supports HTTPS headers, create a GET request to `https://YOUR-SCHOOL-DOMAIN/api/cron/jobs`. Choose every minute (`* * * * *`) and a 60-second timeout. Store the request header **Authorization** as `Bearer YOUR_SECRET` using the scheduler's private secret field. Never put the secret in the URL.
3. Run once. HTTP 200 with `ok` true means the job runner answered. A 401 means the secret is missing or different. A 503 means the runner could not finish. Check the host logs and let the next tick retry. Set an alert for repeated failures.

Use a persistent database shared by the site and scheduler. Local demo data disappears when the process stops. No separate URL is needed for WhatsApp retries. Existing daily maintenance also uses this runner.

The runner checks connected YouTube broadcasts in the last 30 minutes and again in the last five. Problems appear in the owner's and host's bell and on the class page. Students and linked parents get a dashboard reminder in the last ten minutes. A missed reminder is skipped after start time. A class still open 30 minutes past its expected end is flagged. After another 210 minutes the runner can close an empty room if nobody has been seen for 15 minutes. It does not stop an external stream. Repeated calls use the same scheduled job for a given room, start time and check.

## Service settings

You can always paste a link and rely on dashboard notices. For automatic setup, set **LIVE_ORIGIN** to the public HTTPS origin. In Google Cloud enable YouTube Data API v3 and Google Meet REST API. Create an OAuth web client with the callback `https://YOUR-SCHOOL-DOMAIN/api/live/google`. Set **GOOGLE_CLIENT_ID**, **GOOGLE_CLIENT_SECRET** and **GOOGLE_TOKEN_KEY** (32 random bytes encoded as base64). Keep this key stable. Changing it requires reconnection.

For WhatsApp Cloud API, set **WHATSAPP_BUSINESS_ID** (the WhatsApp business account), **WHATSAPP_PHONE_ID**, **WHATSAPP_TOKEN** and **WHATSAPP_TEMPLATE**. The token needs management and messaging access. Use an approved English template with three body parameters for title, details and the class address. Record consent for each family separately. Open **Live classes setup** as owner to run the checks. The test message only goes to the mobile number on your owner account. An accepted request does not prove delivery.
