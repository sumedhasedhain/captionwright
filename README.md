# captionwright

Checks SRT and WebVTT captions against published guidelines and repairs what can be repaired safely, in the browser or on the command line.

![The editor with a lecture open: captions on the left, video, caption text and timing on the right, timeline below](docs/screenshots/main.png)

Speech recognition gives you captions that exist but are hard to read: one 90-character line, half a second on screen, running into the next caption. captionwright finds those problems, fixes the ones a program can fix without guessing, and shows you each caption before and after. The rest it lists, with what to do about them.

It is for teachers, video teams and accessibility staff who start from automatic captions, and for developers who want a caption check in CI.

Your files stay on your computer. The page has no server side, and its content security policy blocks it from making network connections.

## Quick start

You need Node.js 22.18 or later.

```sh
git clone https://github.com/sumedhasedhain/captionwright.git
cd captionwright
npm ci
npm run build
npm run preview
```

Open <http://localhost:4102> and choose **Open the sample lecture**, or drop in your own `.srt` or `.vtt` file and a video. The built app in `dist/` is static files, so any web server can host it.

## In the browser

1. Pick a guideline. The verdict and every row update.
2. Press **Fix safe problems**. The **Before and after** tab lists every change; revert any of them, or undo the lot with Ctrl+Z.
3. Press F8 to walk through what is left. Edit text against the line-length ruler, drag edges on the timeline, split, merge.
4. Save. Lines you did not change are written back exactly as they were.

![Before and after view: each changed caption with its old and new text and times](docs/screenshots/before-after.png)

The strip above the timeline shows the whole file, one bar per caption, as tall as its reading speed. Red bars are over the limit; click one to go there.

Also there: find and replace that leaves tags alone, a shift for all captions or all after a point, drift correction from two known times, adjustable limits, and playback without a video. Press `?` in the caption list for the keyboard shortcuts.

![Drift correction dialog](docs/screenshots/timing.png)

It works on a phone too: [screenshot](docs/screenshots/phone.png).

## On the command line

```sh
node dist-cli/cli.js check talk.srt                     # report problems
node dist-cli/cli.js check "*.vtt" --preset dcmp-upper --fail-on warning
node dist-cli/cli.js fix talk.srt                       # show before and after, write nothing
node dist-cli/cli.js fix talk.srt -o talk.fixed.srt
node dist-cli/cli.js fix talk.srt --in-place --set maxCps=17
```

Patterns such as `*.vtt` also work where the shell does not expand them, as in PowerShell. `npm link` makes it available as `captionwright`. Exit codes: 0 when nothing reaches the `--fail-on` level (default `error`), 1 when something does, 2 for wrong usage or an unreadable file. `--json` gives machine-readable output. Real output is in [docs/evidence/cli.txt](docs/evidence/cli.txt).

## What it checks

| Check                                                                                                                                                        | Safe automatic fix                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Reading speed (characters per second or words per minute)                                                                                                    | Keeps the caption up longer, if there is free time after it                  |
| Too short on screen                                                                                                                                          | Same                                                                         |
| Too long on screen                                                                                                                                           | None; trim or split it yourself                                              |
| Overlap, gap too small, gap that should be closed                                                                                                            | Moves the out time, unless the text would then be too fast to read           |
| Line too long, too many lines, a word alone on a line                                                                                                        | Chooses new line breaks, if the text fits and no speakers would share a line |
| Blank line inside an SRT caption, badly written times or arrows (`->`), doubled line breaks, captions out of order, wrong numbering, missing `WEBVTT` header | Rewrites them                                                                |
| Unreadable timing line, text outside any caption                                                                                                             | None; kept in the file and reported                                          |
| Times that start again part way, as in joined files                                                                                                          | None; sort order is kept and the place is reported                           |
| No speakers, no sounds, long stretches without captions                                                                                                      | None; these are hints based on heuristics                                    |

Fixes never change a word, never move an in time, never create an overlap and never cause a new error. Saving the result, opening it and fixing it again changes nothing. Property tests hold them to that, on generated files with notes, styles, unreadable blocks and odd line endings.

Presets: Netflix English (adult and children), DCMP Captioning Key (three levels) and BBC (unconfirmed). [docs/rules.md](docs/rules.md) has every figure and its source. The BBC figures come from published summaries, because the BBC page could not be read while the preset was made.

## Limits

- Fixes know nothing about the sound. A caption kept up longer may outlast the speech, and the time where a caption is split is an estimate from text length. Check against the video.
- Line-break choices use a short list of English words. Other languages are wrapped by length and punctuation only. Captions with a line break inside text written without spaces, such as Japanese or Thai, or after a hyphen, are not rewrapped.
- Rolling captions, as in automatic captions downloaded from YouTube, repeat each line in the next caption. They are pointed out, not cleaned up, so expect many reading-speed errors.
- Length is counted in characters, not measured in pixels.
- Playback supports the formats your browser supports. There is no waveform.
- Files that are not UTF-8 are read as Windows-1252 or UTF-16 and saved as UTF-8, with a notice.
- It does not transcribe, translate, convert between formats, or judge whether captions are accurate.

[docs/production-readiness.md](docs/production-readiness.md) says plainly what has and has not been tested.

## Alternatives

Read on 22 December 2026.

- [caption-checker](https://github.com/markksantos/caption-checker) is the closest. Its command line checks against the same three guidelines and also fixes, retimes and converts files, and it offers an MCP server and a browser version. If you only need a command line, look at it first. captionwright differs in being an editor: timeline, video preview, undo, and a before and after you can revert caption by caption.
- [Subtitle Edit](https://github.com/SubtitleEdit/subtitleedit) and [Aegisub](https://aegisub.org/) are full desktop subtitling programs. Choose them for professional subtitling, styling or many formats.
- [subfixer](https://github.com/chetan-prime/subfixer) adjusts, splits and joins SRT captions from the command line. It does not read WebVTT and has no interface.
- [subtitle-editor](https://github.com/laubonghaudoi/subtitle-editor) is a browser editor with a waveform. Its page mentions no guideline checks or automatic fixes.
- [said-check](https://github.com/ryanab00/said-check) reports problems in SRT and WebVTT files and does not fix them yet.

## Development

```sh
npm run dev           # http://localhost:4102
npm test              # unit, property and command-line tests
npm run test:e2e      # builds, then drives the app in Chrome, with accessibility checks
npm run screenshots   # regenerates docs/screenshots
```

[docs/architecture.md](docs/architecture.md) explains how it is put together. See also [CONTRIBUTING](CONTRIBUTING.md), [ROADMAP](ROADMAP.md) and [SECURITY](SECURITY.md).

MIT licence. The sample lecture and its video are synthetic.
