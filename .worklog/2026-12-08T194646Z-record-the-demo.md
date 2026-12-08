**Their words:**
Record the demo so I can see it

**What I did:**
- Wrote docs/demo/run-demo.sh: builds a throwaway project and runs every job live in real `claude -p` sessions (Sonnet, plugin on, nothing auto-approved), showing each prompt, Claude's reply and the files kept. Dry-ran it twice and fixed my script's own bugs (branch name, file pattern, demo steps that leaked into each other).
- Tried recording the screen with macOS screencapture, but Warp kept coming to the front and a test frame showed other sessions, so I dropped that and deleted nothing of theirs (I minimised then closed only the Terminal windows I had opened).
- Captured a fresh live run with timestamps, rendered each screen as HTML, screenshotted it with headless Chrome and stitched it with ffmpeg. Long waits while Claude works are shortened and labelled on screen. Result: docs/demo/never-say-it-twice-demo.mp4, 2:37, opened for them.

**Files changed:**
- docs/demo/run-demo.sh (committed)
- docs/demo/never-say-it-twice-demo.mp4 (not committed)

**Where it stands:**
Waiting for them: watch the video, then decide whether to use it or record their own from docs/demo.md, whether to commit the video, and approve the push.
