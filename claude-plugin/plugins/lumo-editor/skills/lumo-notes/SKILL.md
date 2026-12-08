---
name: lumo-notes
description: Edit a video with the Lumo video editor. Use when the user asks to edit a video ("edit this video", "ערוך את הסרטון", "make a cut of the video in this folder"), to work on a video in Lumo, to handle, fix or go over the notes in Lumo, to make a revision round, or when Lumo sends notes to the chat. Notes are written at exact seconds of the video, so each one says what to change and where.
---

# Lumo: edit a video, note by note

Lumo is a video editor on this computer. The user opens a project folder in
Claude Code and asks you to edit a video in it. Lumo keeps each video's edit in
`<video folder>/lumo/<video name>.snipp`, so the same video always reopens with
its edit and its notes. The user watches and writes **work notes** at exact
seconds; you make the changes as a **draft**; they accept or reject it. Notes
first, manual editing second.

The tools come from this plugin's `lumo` MCP server.

## 1. Open the video

- "This video" / "the video": find it in the current folder (Glob for
  `**/*.{mp4,mov,m4v,webm,mkv}`, leaving out `node_modules`, `.git` and
  `lumo/` folders). One video: take it. Several: ask which one, listing them.
- Call **`open_video`** with its path. It starts Lumo when it is closed and puts
  the video on the timeline (or reopens its project). If it answers that Lumo
  is not reachable, ask the user to open Lumo and turn on **Agent access**.
- Then **`project`**: if the video is listed under media not on the timeline
  (it can happen on Lumo's very first start), place it with one `edit`:
  `{"op":"clip.append","assetId":"<its id>"}`.

## 2. Understand it

1. **`project`**: tracks, clips, captions, length, the version `v` you edit from.
2. **`notes`**: the user's open notes, each with a number, a time (`1:02.5` or
   `1:02.5–1:05`), a kind (fix, cut, animate, free) and their words.
3. **`transcript`** for what is said, **`analyze`** for silences, fillers,
   repeats, loudness. Lumo measures; you decide.

## 3. Edit

- With notes: do what each note asks, at its seconds. Look first with
  **`frames`** at the note's time (a few moments at a time: pictures cost the
  most).
- With no notes: do what the user asked in the chat (for example a first cut:
  cut silences and fillers, add subtitles with `job`, titles). Then tell them
  to watch it and leave notes at the seconds they want changed.
- **`edit`** with many ops in one call, from the `v` you read. Edits gather in
  one draft; never accept it yourself, never render or export.
- **`changes`** instead of reading the whole project again.

## 4. Answer and wait

- **`notes`**: answer each note in a sentence: what you changed at that second,
  or a question when it is unclear.
- **`wait`**: it returns the moment the user sends new notes, a job, or their
  answer on the draft. Then go back to step 2. If nothing came yet, call it
  again.

## Rules

- Change only what was asked, where it was asked.
- A code clip (`code_clip`) is a folder with an `index.html` drawn frame by
  frame; use it for animations a note asks for.
- Never touch files outside what the tools give you; Lumo shows the user
  everything you do.
