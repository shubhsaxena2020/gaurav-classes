# What a month of live classes costs

Prices checked 28 December 2026, in USD before tax. For a coaching business running reminders every minute, **none of these schedules fits both free plans**. [Vercel pricing](https://vercel.com/pricing) reserves Hobby for personal use. Even a quiet [Neon Free](https://neon.com/pricing) database kept awake all month exceeds its compute allowance.

The last column gives the lowest monthly infrastructure price among the two arrangements below that meets the stated memory budget. These are sizing estimates. No cloud machine was provisioned or benchmarked.

## One teacher, one room at a time

Each YouTube class lasts 90 minutes. Classes run on 26 days of a 30-day month. Students stream directly from YouTube. The teacher uses a separate dashboard. All figures are monthly. The hosting column flags estimated Hobby limits crossed by the class and scheduler alone. The two database figures show lessons only and continuous scheduling.

| Classes/day | Students | Requests | Student wait hours | Host GB-hours | CPU hours | JSON GB | DB CU-hours | Hosting limits crossed | Lowest commercial estimate |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| 1 | 50 | 194,182 | 1,907 | 78 | 0.5 | 2.16 | 9.75 / 180 | within model | 2 GB · $12 |
| 1 | 100 | 291,240 | 3,813 | 156 | 0.8 | 2.75 | 9.75 / 180 | within model | 2 GB · $12 |
| 1 | 200 | 485,356 | 7,627 | 312 | 1.3 | 3.93 | 9.75 / 180 | within model | 4 GB · $24 |
| 3 | 50 | 496,146 | 5,720 | 234 | 1.4 | 6.48 | 29.25 / 180 | within model | 2 GB · $12 |
| 3 | 100 | 787,320 | 11,440 | 468 | 2.2 | 8.25 | 29.25 / 180 | memory | 2 GB · $12 |
| 3 | 200 | 1,369,668 | 22,880 | 936 | 3.8 | 11.80 | 29.25 / 180 | requests, memory, origin | 4 GB · $24 |
| 8 | 50 | 1,251,056 | 15,253 | 624 | 3.5 | 17.29 | 78.00 / 180 | requests, memory, origin | 2 GB · $12 |
| 8 | 100 | 2,027,520 | 30,507 | 1248 | 5.6 | 22.01 | 78.00 / 180 | requests, memory, origin, CPU | 2 GB · $12 |
| 8 | 200 | 3,580,448 | 61,013 | 2496 | 9.9 | 31.46 | 78.00 / 180 | requests, memory, origin, CPU | 4 GB · $24 |

## Measured hour with 100 students

On 28 December 2026 the local classroom ran for 3,601.6 seconds. One teacher and 100 students used loopback HTTP, the classroom handlers and an in-memory PGlite database. The class had 20 questions, one poll with 100 votes and a two-minute outage for all students. All 100 returned and each accumulated over 30 minutes of attendance. There were no server errors or transport retries.

| One 60-minute class | Simulation | Measured |
| --- | ---: | ---: |
| Student waits started | 5,493 | 4,574 |
| Initial, reconnect and follow-up reads | 440 | 440 |
| Student writes | 120 | 120 |
| Teacher requests including notifications | 1,384 | 1,313 |
| Total requests | 7,437 | 6,447 |
| Student wait hours | 96.67 | 92.05 |

The comparison uses the clock model in `tests/unit/live-load.test.ts` with 100 arrivals 300 ms apart, one question every three seconds from minute 10, the poll open from minute 20 to 21, and the outage from minute 30 to 32. The 58-minute connected window is an upper bound on time held. Arrivals, processing and gaps between reads reduce it. Multiple changes can reach a student in one response. The measured total was 13.3% below the simulated request count. Keep the longer 90-minute budget above for busier lessons.

At peak, 100 student requests were open together. The 310 waits cancelled by clients during writes, the outage and shutdown are already included. The responses carried 34.65 MB of uncompressed JSON, including 18.05 MB for the teacher. The whole local process used 485 MiB at the start, 433 MiB on average and 557 MiB at its sampled peak. Its 140.25 CPU seconds include the clients, database and test runner. These figures exclude video, sign-in, page assets and hosting overhead.

For one such hour on each of 26 days, budget **210,822 requests** including 43,200 timer calls, **2,393 student wait hours** and **0.90 GB** of classroom JSON. The sharing assumption below gives 104 allocated GB-hours. Teacher reads kept the database active throughout the outage. At 0.25 CU, that is 6.50 CU-hours of teaching, or about 7.04 with five idle minutes after each session. A continuous minute timer still implies 180 CU-hours. These are projections, not a hosted usage meter.

To reproduce in PowerShell with no database URL configured, set `$env:LIVE_HOUR="1"` and run `npx vitest run tests/unit/live-hour.test.ts --maxWorkers=1 --reporter=verbose`. The last `LIVE_HOUR_RESULT` line contains timings, request counts, response bytes and memory samples.

## How to check the estimate

- **Requests.** The local 200-student simulation counted 13,812 long waits, 400 initial and reconnect reads, 240 writes, 480 follow-up reads and 2,074 teacher requests. That gives 17,006 requests per lesson. For smaller rooms use 2,074 plus 74.66 per student. Add 43,200 calls to the jobs endpoint per month. A busy discussion, retries, logins, page assets, uploads and other school activity need extra headroom.
- **Holds.** Budget 88 connected minutes per student after two minutes offline. A quiet wait returns after 116–128 seconds. A 200-person room has up to 200 outstanding student waits even if almost nobody speaks. Assume 50 simultaneous waits per shared 2 GB function instance for the full lesson. Multiply teaching hours by twice the number of instances, rounded up to whole instances. At only 25 waits per instance, one daily 200-student lesson rises from 312 to 624 GB-hours. With no sharing it could use 15,600 GB-hours. Teacher and scheduler work on separate instances can add more.
- **CPU and transfer.** Budget 10 ms active CPU per request for illustration. Waiting still occupies memory. The local JSON estimate is 60.43 MB for the teacher and 0.454 MB per student per lesson. Holding teacher traffic constant is conservative for small rooms. The origin flag compares uncompressed JSON with the allowance. Compression, headers and unrelated routes change actual usage. Neither CPU nor database egress was measured on the provider.
- **Free hosting.** [Hobby allowances](https://vercel.com/docs/plans/hobby) include one million CDN requests, one million invocations, 360 GB-hours, four active CPU hours, 10 GB origin and 100 GB client transfer. A dynamic read consumes both a request and an invocation. [Function limits](https://vercel.com/docs/functions/limitations) allow 2 GB on Hobby and 300 seconds with Fluid compute, enough for the 155-second route. [Hobby cron pricing](https://vercel.com/docs/cron-jobs/usage-and-pricing) allows daily scheduling only. A personal trial needs an external timer for minute checks.
- **Database.** [Neon pricing](https://neon.com/pricing) includes 100 CU-hours, 1 GB storage and 5 GB egress per free project. Multiply lesson hours by 0.25 CU for the lower bound. A database read every minute prevents suspension after five minutes of inactivity. At 0.25 CU for 720 hours that costs 180 CU-hours. At 0.5 CU it doubles. Restricting the scheduler to class windows saves compute but delays work outside those windows. Include warm-up, five minutes after each block and all other database use. Check actual Postgres transfer separately from browser JSON.

## Two commercial options

1. **Run Next.js, Postgres and the minute timer on one Linux VM.** [Lightsail public IPv4 bundles](https://aws.amazon.com/lightsail/pricing/) include 2 vCPUs with 2 GB RAM and 60 GB disk for $12, or 4 GB and 80 GB for $24. Mumbai includes half of the listed 3 or 4 TB transfer, still well above classroom JSON. For initial sizing reserve 1.5 GB for the OS, reverse proxy, production Node process, Postgres and background work, plus 4 MB per active student as a planning margin. That gives 1.7, 1.9 and 2.3 GB respectively. Build elsewhere. Check peak memory, CPU burst credits, database connections and reconnect spikes under load before launch. Use the larger size if the smaller one swaps or slows down. Duration affects monthly traffic, while simultaneous rooms affect peak capacity. This option needs an operator, off-machine backups and maintenance. It has one point of failure.
2. **Managed services.** [Vercel Pro](https://vercel.com/pricing) starts at $20 for one seat with $20 usage credit. [Mumbai function pricing](https://vercel.com/docs/functions/usage-and-pricing) is $0.0116 per GB-hour and $0.14 per active CPU-hour. The largest row uses about $28.95 of memory alone before credit. [Neon Launch](https://neon.com/pricing) at $0.106 per CU-hour and $0.35 per GB-month adds $19.43 for 180 CU-hours and 1 GB. Budget at least $39.43 monthly before usage above included credit, extra storage, transfer and backups.

These estimates exclude domains, support, tax, AI and optional messaging. [WhatsApp pricing](https://business.whatsapp.com/products/platform-pricing/) depends on country, template category and delivery. A resend can incur another charge. A free [Google Meet](https://workspace.google.com/products/meet/) group call ends after an hour and allows 100 people including the teacher. It cannot cover an uninterrupted 90-minute group lesson.
