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

The first version used a generic kit of icon cards, a table and a CTA card. It
was reworked after one design round with Sol (`gpt-6.2-sol`) and Neon
(`gemini-4-neon`). Each component now shows the product instead of describing it.

- **Resident HUD.** A dark island hangs from the top of the viewport, the way
  Murmur's notch overlay does. While idle it names the current section. During
  the hero sample it listens with a red dot, live words and a waveform, then
  shows Transcribing and Copied. The capability pane can switch it to the
  floating pill, which uses the Bezel material above the "Dock" at the bottom
  of the viewport.
- **Release Line (hero).** The spoken phrase sits above a rule and the typed
  result below it, with a tactile keycap seated on the rule. You can press and
  hold the keycap, hold Space while it has focus, or hold the real ⌥ key on a
  Mac. A "Play sample" button covers anyone who can't hold a key. The sample
  follows the real rules:
  - A press shorter than 0.3 s is discarded as a phantom trigger.
  - A chord during the hold cancels it.
  - Double-tap is two taps of up to 200 ms each, within 400 ms of each other.
  - "Both" promotes a press to a hold after 200 ms.
- **Rule inspector.** Native radios list the README's six utterances. The
  inspector shows the spoken text, the seven text-rule stages in pipeline order
  with the deciding stage lit, and the typed result with the changed spans
  marked.
- **Capability pane.** A 1 px hairline grid that reads like a Settings window.
  It holds the trigger keycaps, the recording mode, the overlay (with a
  miniature screen), auto-paste (off by default, like the app), and "Teach it
  your words". Its controls drive the hero sample and the HUD.
- **App stage.** One tablist (Home, Notetaker, Insights) over full-width real
  renders, stacked so switching tabs never shifts the layout. Notetaker adds a
  Me/Them transcript on two coloured rails.
- **On your Mac.** A dashed boundary holds the six-stop route, with a
  "the model loads while you talk" track alongside. The network ledger sits
  outside the boundary and lists all three network uses and the opt-out. The
  model list filters by hardware and draws each size as a bar.
- **Install band.** A full-bleed rail band with the drag-to-Applications cue,
  the three setup steps and the Download button. There is no centred gradient
  card.

## Layout

- One column up to 1120 px, with a 16 px gutter on phones and 32 px from 720 px.
- Sections are separated by hairlines, 72 px apart on phones and 104 px on
  desktop.

## Motion

- Nothing moves until you interact. There is no autoplay and no scroll
  reveal.
- Hover is a colour change at 120 ms. Layout moves at 200 ms on
  `cubic-bezier(.2,.86,.24,1)`. The key goes down 4 px in 90 ms.
- Words stream in at 260 ms each with a 3 px rise. Changed text flashes the
  accent wash for 520 ms when it lands.
- `prefers-reduced-motion: reduce` turns off every animation and transition.
  The words appear all at once and every state change is instant.

## Screenshots

`site/assets/app-*.png` are real renders of the production React UI from
`app/visual-fixtures.html`, which mocks Tauri IPC. Only the Home history text
is replaced with sample dictations. `site/tools/capture-app-shots.mjs`
regenerates them, and `site/tools/check-landing.mjs` checks the page and
writes the screenshots in this folder:

- [Desktop, 1440 wide](landing-desktop-1440.png)
- [Mobile, 390 wide](landing-mobile-390.png)
