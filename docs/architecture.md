# Architecture

```
src/core/   parse, text, profiles, rules, edit   pure functions, no DOM, no Node
src/cli.ts  command line over the core
src/ui/     Preact interface over the core
```

The web app and the command line share the core, so they cannot disagree. The built CLI has no runtime dependencies; Preact is bundled into the web app.

## The document

`parse` turns a file into an ordered list of blocks: cues, and raw blocks for everything else (header, notes, styles, regions, unreadable timings, stray text). A cue keeps its original label, timing line, text and trailing line breaks. `serialize` reuses every line that was not edited, so an untouched file is written back byte for byte, mixed line endings and odd spacing included. Only an edited time rewrites a timing line; only edited text rewrites text.

SRT is split at timing lines rather than blank lines, because blank lines inside captions and missing ones between captions are common. WebVTT is split the way the specification says browsers do it, except that a timing line with a mistyped arrow also starts a cue. A line that holds times but cannot be read (`looksTimed`) always ends the caption above it.

A double-spaced file (CR CR LF, or an empty line after every line) is read with each pair as one line break and written back unchanged. Fixing or editing it writes ordinary line breaks.

`serialize` makes sure of a blank line between any two blocks that were not neighbours in the opened file, whatever kind they are.

`safePayload` is the only way edited text enters a document. It removes blank lines, arrows and anything else that would read as a timing line, which would otherwise end the cue or start another.

## Checking and fixing

`check(doc, profile)` returns issues. `applyFixes(doc, profile, cue?)` returns a new document and the list of changes. Four decisions make the fixes safe to press without reading:

- Only out times move. In times are what is synchronised to speech, and since they stay put, each cue can be fixed on its own in one pass.
- The new out time never passes the next cue's start less the minimum gap, so no fix can create an overlap.
- A fix that would push a caption over the reading speed is not made.
- Text changes are line breaks only, chosen by a small dynamic program over break quality and balance.

An issue is marked fixable only if applying the fix to that cue actually improves it, so after one run nothing fixable remains.

## Speed

Documents and cues are immutable. Text measurements and issues are cached per cue in a `WeakMap`, so an edit re-inspects the changed cue and its neighbour. Undo keeps references to earlier documents, not copies. The list renders only the rows in view.

## Interface

`store.ts` holds the state and the undo history; `clock.ts` holds playback time, which changes every frame and so stays out of the store. State listeners are attached in layout effects: with ordinary effects, a key pressed right after a file opened could be lost or sent to the wrong place.

## Security

Caption text is untrusted. `caption.tsx` turns it into text nodes and `i`, `b`, `u` elements and nothing else, and the linter rejects `innerHTML` and its relatives. The production page carries a content security policy with `connect-src 'none'`. Videos are opened as local object URLs. The CLI replaces control characters before printing caption text, and writes in place through a temporary file and a rename.
