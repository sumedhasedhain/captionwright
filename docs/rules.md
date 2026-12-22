# Rules and where they come from

Pages were read on 22 December 2026. "Severity" is the level the check reports; wording that a guideline gives as a preference is reported as a warning.

## Netflix English (`netflix`, `netflix-children`)

| Limit                | Value                                                  | Source                                                                                                                                                        |
| -------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reading speed        | 20 characters per second (adult), 17 (children)        | [English (USA) Timed Text Style Guide](https://partnerhelp.netflixstudios.com/hc/en-us/articles/217350977-English-USA-Timed-Text-Style-Guide), I.14 and II.17 |
| Characters per line  | 42                                                     | same, I.2 and II.3                                                                                                                                            |
| Lines                | 2                                                      | same, I.10 and II.13                                                                                                                                          |
| Time on screen       | at least 5/6 second, at most 7 seconds                 | [General Requirements](https://partnerhelp.netflixstudios.com/hc/en-us/articles/215758617-Timed-Text-Style-Guide-General-Requirements)                        |
| Gap between captions | at least 2 frames                                      | [Subtitle Timing Guidelines](https://partnerhelp.netflixstudios.com/hc/en-us/articles/360051554394-Timed-Text-Style-Guide-Subtitle-Timing-Guidelines)         |
| Gaps to close        | 3 to 11 frames at 24 fps, that is, under half a second | same                                                                                                                                                          |

The timing page also gives a minimum of 20 frames "or 4/5 sec"; the preset uses the 5/6 second of the General Requirements. The shot-change rules on that page need the picture and are not checked. Frames are converted at 24 fps unless you change `fps`.

Line breaks prefer the end of a sentence, then other punctuation, then before a conjunction or preposition, and avoid separating an article, pronoun or auxiliary from what follows. That is the "line treatment" advice in the General Requirements, applied with a short English word list, so it is a heuristic.

## DCMP Captioning Key (`dcmp-lower`, `dcmp-middle`, `dcmp-upper`)

| Limit          | Value                                                                     | Source                                                        |
| -------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Reading speed  | 130, 140, 160 words per minute                                            | [Presentation Rate](https://dcmp.org/learn/captioningkey/601) |
| Time on screen | at least 40 frames (1 second and 10 frames, so 30 fps), at most 6 seconds | [Captioning Key](https://dcmp.org/learn/597)                  |
| Lines          | 2 preferred, reported as a warning                                        | same                                                          |

The pages read name no line length and no minimum gap, so neither is checked. Rewrapping to two lines then uses 42 characters, a figure of this project. The Key exempts verbatim quotations, song lyrics and music notation from some limits; the program cannot recognise those.

## BBC, unconfirmed (`bbc`)

| Limit               | Value                                                       | Source                                                                       |
| ------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Reading speed       | 180 words per minute, the top of the recommended 160 to 180 | [Clevercast's summary](https://www.clevercast.com/bbc-subtitling-guidelines) |
| Lines               | 2 recommended                                               | same                                                                         |
| Characters per line | 37, for broadcast                                           | [caption-checker's table](https://github.com/markksantos/caption-checker)    |

**These are second-hand.** The [BBC guidelines](https://www.bbc.co.uk/accessibility/forproducts/guides/subtitles/) could not be read by the tools used to build this version. Because the figures are recommendations and unconfirmed, all three are warnings. According to the first summary, the BBC states online line length as 68% of a 16:9 picture, which a character count cannot check, and asks that a gap left for a pause be about a second and a half; that is not checked.

## How things are counted

- **Characters** are grapheme clusters, spaces included, without markup and without line breaks. The guidelines do not say how to count a line break.
- **Words** are runs of non-space characters that contain a letter or digit.
- Limits given in frames allow for files that rounded down to a millisecond. Fixes round up.

## Rules of this project (heuristics)

- _Word left alone_: a line holding one word of at most 10 characters, in a caption of four words or more, beside a line at least 2.5 times as long.
- _Long stretch without captions_: 10 seconds.
- _No speakers, no sounds_: in files of 20 captions or more, no text looks like `NAME:`, `<v Name>`, a leading dash or `>>`; or nothing is in brackets or between notes.
- Where a guideline has no minimum time, an overlap is never trimmed to less than half a second.
- A caption is not trimmed for a gap or an overlap if that would make it too fast to read; the problem is left to a person. A caption that was already too fast gives up its overlap and nothing more, and the change list says how fast it became.
- _Times start again_: a caption goes back over at least half of the captions above it (three or more) and at least three captions continue from there. The parts are then checked separately and never sorted into each other. A file with more than 50 backward jumps is sorted as a whole.
- _Rolling captions_: at least five captions, and a third of the file, begin with the last line of the caption before.
- A line holding two times, or a time beside an arrow, is a broken timing line and never caption text. If you type such a line into a caption, its separators are removed so that the file stays readable.
- A caption whose lines begin with a dash, `>>`, `<v Name>` or `NAME:` keeps its line breaks, because each may be a different speaker.
- Overlapping WebVTT captions with different positions (or SRT captions with different `{\an}` tags) are taken as deliberate.

## File formats

WebVTT parsing follows the [W3C specification](https://www.w3.org/TR/webvtt1/#file-parsing): block collection, `NOTE`, `STYLE`, `REGION`, identifiers, settings and timestamps. SRT has no specification; the four-part structure is as [Matroska describes it](https://www.matroska.org/technical/subtitles.html), and the reader is tolerant. In both formats a timing line with a near-miss arrow (`->`, `-- >`, `→`) or spaces inside the times is read and can be repaired. In WebVTT a line holding only spaces is allowed inside a caption; in SRT it is treated as a blank line.
