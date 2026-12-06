# Landing page design language

The landing page in [`site/`](../../site/) borrows its look from Murmur's own
main window. The window was measured with the `extract-taste` skill
([`.claude/skills/extract-taste`](../../.claude/skills/extract-taste/SKILL.md)),
and where the app's CSS already states a value, that value wins. The measured
canvas is in [`taste/murmur-app-ui/`](../../taste/murmur-app-ui/index.html).
Open it in a browser to see each piece live.

**Feels:** a calm native macOS utility. Ink-dark slate, one icy-blue accent,
small dense type. Motion shows state and is never decoration.

## Colour

| Role | Value | Used for |
|---|---|---|
| Ground | `#0b0f11` | page background |
| Card | `#0f1315` | cards, panels, tables |
| Rail / raised | `#151a1e` / `#1e2529` | key faces, icon tiles, hover |
| Ink | `#dbe4e9` | headings, body |
| Ink soft | `#abb3b9` | supporting copy, captions |
| Hairline | `rgba(171,179,185,.17)` | every border and divider |
| Accent | `#92dbfe`, text `#00394b` | primary button, eyebrows, data highlights |
| Recording / ready | `#fa746f` / `#66d99a` | state only: the pill dot, “Them” |

These are the app's dark tokens from `app/src/styles.css`. The page is
dark-only, the way the app looks in dark appearance. Saturated colour appears
only where it means something.

## Type

- System sans (`-apple-system`, which is SF Pro on a Mac). There are no web
  fonts and no font files.
- App ramp: body 14/20 at 400, labels 13/18 at 500, captions 12/16, titles at 600.
- The page extends the ramp upward, which the app never needs to do. The hero
  is 600 at 44–76 px with −0.025em tracking, and section titles are 600 at
  28–40 px with −0.02em. Text under 18 px keeps 0 tracking, as in the app.
- Monospace (SF Mono, with Menlo as the fallback) is for literal output only:
  the “You get” column and environment variables.

## Shape and depth

- Radius 8 on controls, 12 on cards, 4 on keys, and 999 on pills and tags.
- 1 px hairline borders instead of fills. A shadow appears only under the
  accent button and under the app screenshots, which sit like windows.

## Components

- **Primary button:** the app's talk key, with an accent fill, a 1 px inner
  top highlight and an accent glow. It darkens to `#84cdef` on hover and
  scales to 0.97 on press.
- **Outline button:** a 30 % hairline border that fills with `#1e2529` on hover.
- **Card:** card fill, hairline, radius 12, and 22 px padding.
- **Keycap and HUD pill:** taken from the overlay (`app/src/styles/overlay.css`).
  The pill is `rgb(28 28 30)` with a 16 % white border, and its red dot is the
  only colour in it.

## Layout

- One column up to 1120 px, with a 16 px gutter on phones and 32 px from 720 px.
- Copy and media are split 5:6, or 4:8 when a screenshot needs room to be read.
- Sections are 72 px apart on phones and 112 px on desktop.

## Motion

- Hover is a colour change at 120 ms. Layout moves at 200 ms on
  `cubic-bezier(.2,.86,.24,1)`.
- Sections reveal once with an opacity change and a 4 px rise.
- The hero loops through one dictation: key down, the pill listens with
  waveform bars, Transcribing, Pasted, then the text lands. It pauses off
  screen and has a Pause control.
- `prefers-reduced-motion: reduce` turns off every animation and transition.
  The hero then rests on its finished “Pasted” frame.

## Screenshots

`site/assets/app-*.png` are real renders of the production React UI from
`app/visual-fixtures.html`, which mocks Tauri IPC. Only the Home history text
is replaced with sample dictations. `site/tools/capture-app-shots.mjs`
regenerates them, and `site/tools/check-landing.mjs` checks the page and
writes the screenshots in this folder:

- [Desktop, 1440 wide](landing-desktop-1440.png)
- [Mobile, 390 wide](landing-mobile-390.png)
