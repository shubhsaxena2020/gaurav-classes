# One filled circle

The signed-out home uses native scroll. Its HTML and poster arrive first. Only Stage loads Three.js, with one perspective camera and one WebGL canvas. The two neighbouring groups share a stencil during travel. The same aperture clips the incoming paper or sky behind them. At rest the renderer sleeps until input, resize, a timer change or a texture upload.

1. Land the hexagonal pencil over red A–D marks. Lift off the sheet, hold the graphite wordmark and enter the G.
2. Turn the perforated cards on OMR red. Drag to coast, use arrow keys or select an exam. Flip to read the reverse.
3. Move through the bevelled Anton numerals. Run the long calculation, substitute a and b and cancel the common factor. Timings illustrate the shortcut.
4. Dive through the 2 into a sixty-second round. Each choice inks the watch. Misses open a worked review after the round.
5. Follow the pencil shadow over five sample batches. The last class sits in lamplight.
6. Open the laptop and peel through four student views. Pull back from the weekly timetable on a phone.
7. Gather the sheet into the red portrait. The only source is a perspective-corrected, contrast-adjusted crop of the supplied banner.
8. Print the draft name and land the stamp. Client navigation hands the name alone to the admission form. Nothing is submitted by the preview.

## Replacing content

Edit centre.ts for the teacher, city, phone numbers, exams, sample batches and screen names. The screen pairs in public/site/screens are dashboard, live, bill and timetable. Each has a landscape .webp (1280 × 800) and a -phone.webp (390 × 844). Use fictional demo data only. The initial bill slot shows the local fee statement. With the local demo running, `node src/site/capture.mjs student 3311 /calendar/week` captures both timetable sizes in the review folder. Check the images before replacing files.

The small Anton outline subset used by maths.ts comes from the same display typeface as the page. Its licence is in anton-OFL.txt. Keep ink #101f45, red #d92032, paper #faf9f4, graphite #292932 and correct marks #136449. No audio.

## Local checks

Run on port 3311 without external database credentials. The browser scripts use the installed Chrome and write review images to ../gc-logs/shots-site/. Use a production build for byte counts and frame timing.

- Run `npx vitest run --config src/site/vitest.config.mts --maxWorkers=2` and `npx playwright test -c src/site/playwright.config.ts`.
- Run `node src/site/shots.mjs review both "0,0-.9,1,2-.5,3,4-.75,5-.38,6-.8,7-1-name"`. Indices start at zero. Fractions above one sample the following camera move. Use reduce or off as the optional fourth argument for reduced motion or WebGL failure. Use poster-only to inspect the server-rendered page before scripts run.
- Regenerate still sundials after batch edits with `node src/site/shots.mjs sundial both "4-0,4-.25,4-.5,4-.75,4-1"`.
- Run `node src/site/measure.mjs desktop` and then `node src/site/measure.mjs phone`. Each records two full scrolls. The phone run uses Chrome CPU throttling at 4× and a 390 × 844 viewport. It is a simulation.
