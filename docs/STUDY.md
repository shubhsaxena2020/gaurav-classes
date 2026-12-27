# Study material and live classes

## What changed after the walkthrough

| What got in the way | What to do now |
| --- | --- |
| Different names for files from a teacher and a student's own uploads made it hard to tell who could see them. | Open **My study material** for files from class. **My notes** explains that personal uploads stay private until the student requests sharing and a teacher approves. |
| Teachers had to enter a class and set up a chapter before they could start an upload. | Choose **Add material** on **Study material**, pick files or paste a link, then select a class and chapter. New chapters can include a subject. The browser remembers the last successful destination for that account. |
| File names had to be retyped. Pictures, multiple files and mobile PDF viewing were awkward. | Titles come from file names. Choose, drop or photograph files. The 3 MB limit and allowed formats appear before selection. Students can zoom and page through PDFs and pictures inside the app. Download appears above the preview when allowed. |
| A bad file, lost connection or duplicate click gave little indication of what was saved. | Each item has progress, an error and a retry when applicable. Completed entries stay saved. The server recognizes a retry of a saved upload. Back within the app keeps the unfinished selection in memory. Closing or reloading the tab can discard it. |
| It was difficult to tell who could see an item or correct an accidental share. | **Save for later** keeps work private. **Share now** reports the enrolled audience, with a preview and Undo. Search or filter the list and use **Edit** to rename, move, replace, schedule or remove. Undo reverses a removal. |
| Students had to reopen classes to look for new work and find their place. | Search titles, subjects and chapters. **New** marks unopened work. **Continue where you stopped** uses recent access, saved video time and the PDF page on this browser. |
| Requests cleared typed details on rejection. DPP, UTR and document requirements were unclear. | With JavaScript, invalid requests keep the text and show the error in the form. The standard POST still works without JavaScript. Homework and test wording, fee and order references, and document size guidance use plainer language. |
| External classes were hidden. A teacher could start overlapping rooms and opening a companion was a poor indication of joining a call. | Choose a provider first. A pasted invitation supplies the link and Zoom details. The batch can keep one reusable link. A second live start points to the existing room. **Join** opens the provider separately and records a suggested attendance mark for staff review. See [Live classes](LIVE.md). |

## Local checks and limits

- Exercise the two browser journeys in `tests/e2e/study.spec.ts` against a local sample database. The upload test drops a completed response, retries and checks for duplicates. The Zoom test uses a simulated provider destination, checks the companion and confirms attendance. Use a fresh demo when rerunning the board suite, since these tests end the seeded room.
- The teacher, reception and student walkthrough covered file validation, offline retry, Back, draft sharing, undo, replacement, moving, removal, download permission, reading on a phone and invalid leave dates. The 390 px and 1440 px screenshots use sample accounts.
- Provider sign-in, real meeting participation, physical camera capture and external video playback are outside the local checks. The join count measures presses of Join. A teacher can correct attendance before confirming. Companion notes are private to the tab.
- Automatic meeting creation needs the centre's connected account. The app uses pasted links. There is no existing offline material store. Download permission controls the app's download action and cannot prevent screenshots or copying a displayed file.
- Migration `0034_study.sql` adds the optional subject, reusable meeting details and the explicit join flag. The embedded migration list is updated.
