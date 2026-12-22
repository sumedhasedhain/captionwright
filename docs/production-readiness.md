# Production readiness

Version 0.1.0. An honest assessment, not a sales sheet.

**Suitable for** checking and repairing SRT and WebVTT files, with a person reviewing the result against the video; and for a caption check in CI.

**Not suitable for** unattended publishing. Fixes satisfy the numbers in a guideline. They cannot tell whether captions are accurate or in sync.

## Tested

- Round trips: 3,000 generated files, assembled from awkward fragments, are written back byte for byte (or refused, when they hold no captions) in every test run.
- Fixes: 1,500 generated documents per run confirm that fixes are idempotent, add no overlap, cause no new error, and never change a word or an in time.
- Damaged files: 2,000 more per run, with notes, styles, unreadable blocks, bad arrows, missing or doubled line breaks and no final newline, are fixed, saved and reopened. Every caption must still be whole, nothing hidden may appear in one, a caption that cannot be shown must be an error, and a second fix must change nothing. Another 2,000 go through random edits in the same way.
- Limits: each Netflix and DCMP figure, and each BBC figure, is tested exactly at and just past its value.
- Hostile input: files with megabytes of unclosed tags, brackets, blank lines and the like are read, checked and fixed within seconds. An early version hung on these.
- The interface is driven in Chrome: keyboard, dragging, undo, dialogs, error messages, a 390 px screen, and axe accessibility checks.
- With 5,000 captions, a text edit reached the next painted frame in 17 ms (median, one Windows 11 desktop, a 60 Hz display, so the display was the limit).

## Not tested

- Firefox and Safari.
- Screen readers. The roles and names pass axe, but nobody has yet listened to it.
- Files beyond 10 MB, which are refused, and more than 5,000 captions.
- Real captions from many different tools. The samples are synthetic.
- Right-to-left text beyond its direction on screen. The ruler assumes left to right.

## Known gaps

- The BBC preset rests on secondary sources. See [rules.md](rules.md).
- Work is not saved automatically. The browser warns before you close a tab with unsaved changes.
- The list, preview and timeline show the first 1,000 characters of a caption, and a text box over 10,000 characters does not mark long lines.
- Undo keeps the last 500 steps.
- In WebVTT, a bare `<` in text hides what follows it in browsers. The editor shows it as typed and does not warn.
