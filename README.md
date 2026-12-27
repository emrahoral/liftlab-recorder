# LiftLab recorder

Phone web app for recording Olympic lifts for LiftLab. Lifters fill in their details once (name, height,
consent), enter the lift and optionally the weight, film side-on with a guided camera (framing box, floor line,
phone-level check) or the phone's own camera app, and save the video plus a details file (`.json`) to the
team's "LiftLab uploads" Google Drive folder through the share sheet.

Nothing is uploaded anywhere by this site: videos go only where the lifter shares them. Details are kept on the
phone (localStorage) between sessions.

Files: `index.html` (the whole app), `manifest.webmanifest` + icons (add to home screen), `sw.js` (offline shell).
Hosted with GitHub Pages from the `main` branch.
