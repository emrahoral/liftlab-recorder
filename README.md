# LiftLab recorder

Phone web app for recording Olympic lifts for LiftLab. Lifters fill in their details once (name, height,
consent), enter the lift and optionally the weight, film side-on with a guided camera (framing box, floor line,
phone-level check) or the phone's own camera app, and save the video plus a details file (`.json`) to the
team's "LiftLab uploads" Google Drive folder through the share sheet.

Nothing is uploaded anywhere by this site: videos go only where the lifter shares them. Details are kept on the
phone (localStorage) between sessions.

Files: `index.html` (the whole app), `manifest.webmanifest` + icons (add to home screen), `sw.js` (offline shell).
Hosted with GitHub Pages from the `main` branch.

## Live framing checks (v0.5)
The guided camera runs a small body tracker on the phone (MediaPipe Pose Landmarker full on the CPU, `models/pose_landmarker_full.task`, smoothed with a One Euro filter; nothing is uploaded) and checks, about 12 times a second:
- the whole body is inside the box, with room above the head for the bar overhead
- distance (lifter about half to three quarters of the box height)
- feet on the green floor line
- camera angle versus the position chosen in setup (side-on, 45° or front), estimated from how far the two shoulders and hips spread apart, with a hint on which way to move the phone
- phone level (tilt sensor)

When every check stays green for 1.5 s the countdown can start by itself. The angle and the check results go into the details file under `framing`. Plates are not detected live; the full analysis does that.
