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

## Filming yourself (v0.7)
For lifters on their own; the screen faces away during the lift, so everything is spoken.
1. Load the bar, prop the phone up, tap the near plate, then the far plate (or Skip if it's hidden behind).
   The plates (known size) give the distance, whether a lifter of the profile height fits with the bar
   overhead, and the camera angle (the bar rebuilt in 3D from the two plates, against the line of sight).
2. Tap Start and walk to the bar. The body tracker watches for you; a problem that lasts 2 s is spoken
   ("your feet are out of the picture…").
3. When you're at the bar and fully in frame: beep, recording starts, "Ready. 3, 2, 1, lift."
   After 15 s at the bar it starts anyway, so a lift is never blocked.
4. It stops by itself 4 s after you leave the picture (or at 3 minutes): low beep, "Saved".

## v0.8
- Film myself finds the bar by itself: the plate detector (34 MB, int8 head) runs on the phone every 1.5 s during
  set-up; the biggest plate low in the picture is the near one, a smaller plate level with it the far one.
  If the far plate is hidden behind the near one the camera is taken as side-on. Tapping a plate still overrides.
- Body tracker gets a canvas copy of each frame (long side 640): some phones gave it black frames ("no lifter").
  The tracker's checks per second show under the camera.
- Countdown in whole seconds: "Ready", then 3, 2, 1, LIFT one second apart, each with a beep and big on screen.
- Level check: forward/back tilt up to 12°, sideways roll up to 5°.
