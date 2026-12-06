// Murmur landing page. A scripted dictation sample: no microphone, no network, no clipboard reads.
// The page reads fully without this script; it adds the hold-to-talk demo and the small controls.
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const isMac = /Mac/i.test(navigator.platform || navigator.userAgent || '');
  const now = () => performance.now();

  // Header hairline once the page scrolls.
  const top = $('[data-top]');
  const onScroll = () => top && top.toggleAttribute('data-scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ---------- Settings that the capability pane controls ----------
  const KEYS = {
    ShiftLeft: { glyph: '⇧', name: 'Shift', full: 'Left Shift', web: true },
    AltLeft: { glyph: '⌥', name: 'Option', full: 'Left Option', web: true },
    ControlRight: { glyph: '⌃', name: 'Control', full: 'Right Control', web: true },
    Fn: { glyph: 'fn', name: 'Fn', full: 'Fn', web: false },
    F: { glyph: 'F1', name: 'F-key', full: 'an F-key', web: false },
  };
  const MODE_NOTES = {
    hold: 'Hold the key to record. Let go to stop and transcribe.',
    double: 'Tap the key twice quickly to start, then tap once to stop.',
    both: 'Hold to talk, or double-tap to start and tap once to stop. A press held past 200 ms becomes a hold.',
  };
  const settings = { key: 'AltLeft', mode: 'hold', autopaste: false, dest: 'notes' };

  const SAMPLES = {
    notes: {
      app: 'Notes',
      said: 'um the demo moved to four thirty PM on September seventeenth twenty twenty six',
      typed: 'The demo moved to <mark>4:30 PM</mark> on <mark>September 17, 2026</mark>.',
      plain: 'The demo moved to 4:30 PM on September 17, 2026.',
      mono: false,
    },
    terminal: {
      app: 'Terminal',
      said: 'cargo test dash dash dash test threads equals one',
      typed: 'cargo test <mark>-- --test-threads=1</mark>',
      plain: 'cargo test -- --test-threads=1',
      mono: true,
    },
  };

  // ---------- Resident HUD ----------
  const island = $('[data-island]');
  const islandLabel = $('[data-island-label]');
  const islandWords = $('[data-island-words]');
  let idleText = '';
  let current = null;
  let islandTimer = 0;
  const heroIdleText = () => {
    const k = KEYS[settings.key];
    return isMac && k.web ? `Hold ${k.glyph} to try` : 'Press and hold to try';
  };
  const setIsland = (state, label) => {
    clearTimeout(islandTimer);
    island.dataset.state = state;
    islandLabel.textContent = label ?? idleText;
    if (state !== 'listen') islandWords.textContent = '';
    if (state === 'done' || state === 'cancel') islandTimer = setTimeout(() => setIsland('idle'), 1800);
  };
  const sections = $$('[data-island-text]');
  const sectionText = (el) => (el.id === 'top' ? heroIdleText() : el.dataset.islandText);
  idleText = heroIdleText();
  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        current = e.target;
        idleText = sectionText(e.target);
        if (island.dataset.state === 'idle') islandLabel.textContent = idleText;
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    sections.forEach((s) => io.observe(s));
  }
  setIsland('idle');

  // ---------- The Release Line ----------
  const release = $('[data-release]');
  const said = $('[data-said]');
  const typed = $('[data-typed]');
  const dest = $('[data-dest]');
  const status = $('[data-status]');
  const keycap = $('[data-keycap]');
  const glyph = $('[data-key-glyph]');
  const keyName = $('[data-key-name]');
  const help = $('[data-help]');
  const announce = $('[data-announce]');
  const play = $('[data-play]');
  const WORD_MS = 260;

  let down = false, downAt = 0, downSrc = '', ignoreRelease = false;
  let rec = null;          // { start, toggled, i, words, timer }
  let holdTimer = 0, finishTimer = 0, taps = [];

  const sample = () => SAMPLES[settings.dest];
  const destText = () => (settings.autopaste ? `Pasted into ${sample().app}, and on your clipboard` : 'Copied to clipboard');
  const setStatus = (t) => { status.textContent = t; };
  const renderDone = (fresh) => {
    const s = sample();
    said.textContent = s.said;
    typed.innerHTML = s.typed;
    typed.classList.toggle('is-mono', s.mono);
    dest.lastChild.textContent = destText();
    if (fresh) $$('mark', typed).forEach((m) => m.classList.add('fresh'));
    release.dataset.state = 'done';
  };
  const setPhase = (p) => { release.dataset.state = p; };

  const streamWord = () => {
    if (!rec || rec.i >= rec.words.length) return;
    const w = document.createElement('span');
    w.className = 'w';
    w.textContent = rec.words[rec.i];
    // The space goes between spans: inside an inline-block it would collapse.
    said.append(...(rec.i ? [' ', w] : [w]));
    rec.i += 1;
    const tail = rec.words.slice(Math.max(0, rec.i - 6), rec.i).join(' ');
    islandWords.innerHTML = '';
    const t = document.createElement('span'); t.textContent = tail; islandWords.append(t);
  };

  function startRecording(toggled) {
    clearTimeout(finishTimer);
    const words = sample().said.split(' ');
    rec = { start: now(), toggled, i: 0, words, timer: 0 };
    said.textContent = '';
    setPhase('listen');
    setIsland('listen', '');
    setStatus(toggled ? 'Listening. Tap once to stop' : 'Listening. Let go to stop');
    if (reduce.matches) { while (rec.i < words.length) streamWord(); return; }
    streamWord();
    rec.timer = setInterval(streamWord, WORD_MS);
  }

  function cancel(message) {
    if (rec) clearInterval(rec.timer);
    rec = null;
    clearTimeout(holdTimer);
    setPhase('cancel');
    setIsland('cancel', 'Nothing recorded');
    setStatus(message);
    announce.textContent = message;
  }

  function stopRecording() {
    if (!rec) return;
    const r = rec;
    clearInterval(r.timer);
    if (now() - r.start < 300) { cancel('Under 0.3 s, so it was discarded as a phantom trigger'); return; }
    while (r.i < r.words.length) streamWord();
    rec = null;
    setPhase('busy');
    setIsland('busy', 'Transcribing');
    setStatus('Transcribing');
    finishTimer = setTimeout(() => {
      renderDone(true);
      const verb = settings.autopaste ? 'Pasted' : 'Copied';
      setIsland('done', verb);
      setStatus('Done. Go again any time');
      announce.textContent = `${verb}: ${sample().plain}`;
    }, reduce.matches ? 0 : 520);
  }

  function press(src) {
    if (down) return;
    down = true; downSrc = src; downAt = now();
    keycap.setAttribute('data-down', '');
    if (rec && rec.toggled) { stopRecording(); ignoreRelease = true; return; } // a single tap stops
    if (settings.mode === 'hold') { startRecording(false); return; }
    if (settings.mode === 'both') holdTimer = setTimeout(() => { if (down) startRecording(false); }, 200);
  }

  function release_(src) {
    if (!down) return;
    down = false;
    keycap.removeAttribute('data-down');
    clearTimeout(holdTimer);
    if (ignoreRelease) { ignoreRelease = false; return; }
    const held = now() - downAt;
    if (rec && !rec.toggled) { stopRecording(); return; }
    if (settings.mode === 'hold') return;
    if (held > 200) {
      taps = [];
      if (settings.mode === 'double') setStatus('In Double-tap mode, tap the key twice quickly');
      return;
    }
    const t = now();
    taps = taps.filter((x) => t - x <= 400);
    taps.push(t);
    if (taps.length >= 2) { taps = []; startRecording(true); }
    else setStatus('Tap again to start');
  }

  // Using the trigger as a modifier (another key during the opening of the hold) cancels it.
  function chord() {
    if (!down || downSrc !== 'key') return;
    if (rec && rec.i > 2) return;
    ignoreRelease = true;
    cancel('Used with another key as a shortcut, so nothing was recorded');
  }

  // Physical trigger key (macOS browsers only, where these modifiers behave like Murmur's).
  addEventListener('keydown', (e) => {
    if (e.code === settings.key && KEYS[settings.key].web && isMac) {
      if (!e.repeat) press('key');
      return;
    }
    if (down && downSrc === 'key') chord();
  });
  addEventListener('keyup', (e) => { if (e.code === settings.key && downSrc === 'key') release_('key'); });
  addEventListener('blur', () => { if (down) { down = false; keycap.removeAttribute('data-down'); if (rec && !rec.toggled) cancel('The page lost focus, so the sample stopped'); } });

  // The on-screen key: press and hold with a pointer, or Space/Enter from the keyboard.
  keycap.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    keycap.focus({ preventScroll: true });
    keycap.setPointerCapture?.(e.pointerId);
    press('pointer');
  });
  const up = () => { if (downSrc === 'pointer') release_('pointer'); };
  keycap.addEventListener('pointerup', up);
  keycap.addEventListener('pointercancel', up);
  keycap.addEventListener('contextmenu', (e) => e.preventDefault());
  keycap.addEventListener('keydown', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) press('kbd');
  });
  keycap.addEventListener('keyup', (e) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (downSrc === 'kbd') release_('kbd');
  });

  // Play sample: a scripted press for anyone who can't hold a key.
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let playing = false;
  play.addEventListener('click', async () => {
    if (playing) return;
    playing = true; play.disabled = true;
    const words = sample().said.split(' ').length;
    const talk = reduce.matches ? 400 : words * WORD_MS + 350;
    if (settings.mode === 'double') {
      press('sample'); await sleep(70); release_('sample'); await sleep(120);
      press('sample'); await sleep(70); release_('sample');
      await sleep(talk);
      press('sample'); await sleep(70); release_('sample');
    } else {
      press('sample'); await sleep(talk); release_('sample');
    }
    await sleep(700);
    playing = false; play.disabled = false;
  });

  // ---------- Controls ----------
  const helpText = () => {
    const k = KEYS[settings.key];
    const how = settings.mode === 'double' ? 'Tap {k} twice quickly, then once to stop' : settings.mode === 'both' ? 'Hold {k} or double-tap it' : 'Hold {k}';
    if (!(isMac && k.web)) return `A scripted sample with no microphone. Press and hold the key above${k.web ? '' : `. A web page can't read ${k.full}`}.`;
    return `A scripted sample with no microphone. ${how.replace('{k}', `<kbd>${k.glyph} ${k.name}</kbd>`)}, or use the key above.`;
  };
  const refreshHelp = () => {
    help.innerHTML = helpText();
    glyph.textContent = KEYS[settings.key].glyph;
    keyName.textContent = KEYS[settings.key].name;
    if (!current || current.id === 'top') { idleText = heroIdleText(); if (island.dataset.state === 'idle') islandLabel.textContent = idleText; }
  };

  const radios = (name, fn) => $$(`input[name="${name}"]`).forEach((r) => r.addEventListener('change', () => r.checked && fn(r.value)));
  radios('dest', (v) => { settings.dest = v; if (rec) cancel('Switched apps'); renderDone(false); setStatus('Hold the key, then let go'); });
  radios('key', (v) => { settings.key = v; taps = []; refreshHelp(); });
  radios('mode', (v) => { settings.mode = v; taps = []; $('[data-mode-note]').textContent = MODE_NOTES[v]; refreshHelp(); });
  radios('overlay', (v) => { document.body.dataset.overlay = v; });
  const ap = $('[data-autopaste]');
  ap.addEventListener('click', () => {
    settings.autopaste = ap.getAttribute('aria-checked') !== 'true';
    ap.setAttribute('aria-checked', String(settings.autopaste));
    dest.lastChild.textContent = destText();
  });
  refreshHelp();

  // Text rules inspector.
  const RULES = [
    { said: 'port eight zero eight zero', typed: 'port <mark>8080</mark>', stages: ['numbers'], note: 'Spoken digits join into one number.' },
    { said: 'four thirty PM', typed: '<mark>4:30 PM</mark>', stages: ['numbers'], note: 'Times come out the way you would type them.' },
    { said: 'September seventeenth twenty twenty six', typed: 'September <mark>17, 2026</mark>', stages: ['numbers'], note: 'Dates and years come out in full.' },
    { said: 'version two point seventeen point two', typed: 'version <mark>2.17.2</mark>', stages: ['numbers'], note: 'Dotted versions stay together.' },
    { said: 'cargo test dash dash dash test threads equals one', typed: 'cargo test <mark>-- --test-threads=1</mark>', stages: ['cli'], note: 'Only where you would type a command, such as a terminal.' },
    { said: 'npx create vite at latest my app dash dash template react typescript', typed: 'npx <mark>create-vite@latest</mark> <mark>my-app</mark> <mark>--template react-ts</mark>', stages: ['cli'], note: 'Only where you would type a command, such as a terminal.' },
  ];
  const insSaid = $('[data-ins-said]'), insTyped = $('[data-ins-typed]'), insNote = $('[data-ins-note]');
  radios('utter', (v) => {
    const r = RULES[Number(v)];
    insSaid.textContent = r.said;
    insTyped.innerHTML = r.typed;
    $$('mark', insTyped).forEach((m) => m.classList.add('fresh'));
    insNote.textContent = r.note;
    $$('.stages li').forEach((li) => li.classList.toggle('on', r.stages.includes(li.dataset.stage)));
  });

  // App stage tabs (arrow keys move between tabs).
  const tabs = $$('[role="tab"]');
  const select = (tab, focus) => {
    tabs.forEach((t) => {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      panel.toggleAttribute('data-hidden', !on);
      panel.inert = !on;
    });
    if (focus) tab.focus();
  };
  tabs.forEach((t, i) => {
    t.addEventListener('click', () => select(t));
    t.addEventListener('keydown', (e) => {
      const n = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
      if (n === undefined) return;
      e.preventDefault();
      select(tabs[(n + tabs.length) % tabs.length], true);
    });
  });
  select(tabs[0]);

  // On-your-Mac route.
  const detail = $('[data-route-detail]');
  const stops = $$('[data-route] button');
  stops.forEach((b) => b.addEventListener('click', () => {
    stops.forEach((o) => o.setAttribute('aria-pressed', String(o === b)));
    detail.textContent = b.dataset.detail;
  }));

  // Model filter.
  radios('accel', (v) => $$('[data-models] li').forEach((li) => { li.hidden = v !== 'all' && li.dataset.accel !== v; }));

  // Copy the opt-out variable (only on click).
  const copyBtn = $('[data-copy]'), copySrc = $('[data-copy-src]');
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(copySrc.textContent);
      copyBtn.textContent = 'Copied';
    } catch {
      const range = document.createRange(); range.selectNodeContents(copySrc);
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      copyBtn.textContent = 'Press ⌘C';
    }
    setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500);
  });
})();
