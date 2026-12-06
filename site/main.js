// Murmur landing page: reveal-on-scroll, header hairline, and the hero dictation loop.
// Everything here is decoration; the page reads fully without it.
(() => {
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');

  // Header gets its hairline once the page scrolls.
  const top = document.querySelector('[data-top]');
  const onScroll = () => top && top.toggleAttribute('data-scrolled', scrollY > 8);
  addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // Reveal sections as they enter the viewport.
  const items = document.querySelectorAll('.reveal');
  if (reduce.matches || !('IntersectionObserver' in window)) {
    items.forEach((el) => el.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    items.forEach((el) => io.observe(el));
  }

  // Hero loop: idle → hold the key (listening) → transcribing → pasted → text stays → repeat.
  const desk = document.querySelector('[data-stage]');
  const label = document.querySelector('[data-pill-label]');
  const toggle = document.querySelector('[data-stage-toggle]');
  if (!desk || !label) return;

  const STEPS = [
    [0, 'idle', ''],
    [900, 'listen', 'Listening'],
    [4300, 'busy', 'Transcribing'],
    [5000, 'pasted', 'Pasted'],
    [6600, 'done', ''],
  ];
  const LOOP = 9600;
  let timers = [];
  let paused = false;
  let visible = true;

  const set = (phase, text) => { desk.dataset.phase = phase; if (text) label.textContent = text; };
  const clear = () => { timers.forEach(clearTimeout); timers = []; };
  const run = () => {
    clear();
    if (paused || !visible || reduce.matches) { set('pasted', 'Pasted'); return; }
    STEPS.forEach(([t, phase, text]) => timers.push(setTimeout(() => set(phase, text), t)));
    timers.push(setTimeout(run, LOOP));
  };

  if (reduce.matches) { set('pasted', 'Pasted'); return; }

  if (toggle) {
    toggle.hidden = false;
    toggle.addEventListener('click', () => {
      paused = !paused;
      toggle.textContent = paused ? 'Play' : 'Pause';
      run();
    });
  }

  // Only animate while the stage is on screen and the tab is visible.
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([e]) => {
      const was = visible;
      visible = e.isIntersecting && !document.hidden;
      if (visible !== was) run();
    }).observe(desk);
  }
  document.addEventListener('visibilitychange', () => { visible = !document.hidden; run(); });
  reduce.addEventListener?.('change', run);
  run();
})();
