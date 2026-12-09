'use strict';

document.querySelectorAll('[data-auth-slideshow]').forEach((carousel) => {
  const slides = Array.from(carousel.querySelectorAll('.auth-learner-image'));
  const toggle = carousel.querySelector('[data-auth-slideshow-toggle]');
  if (slides.length < 2 || !toggle) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let activeIndex = 0;
  let paused = reducedMotion.matches;
  let timer;

  slides.forEach((slide) => { slide.hidden = false; });

  function showSlide(index) {
    slides.forEach((slide, slideIndex) => {
      const active = slideIndex === index;
      slide.classList.toggle('is-active', active);
      slide.setAttribute('aria-hidden', String(!active));
    });
    activeIndex = index;
  }

  function stop() {
    window.clearInterval(timer);
    timer = undefined;
  }

  function start() {
    stop();
    if (paused || document.hidden || reducedMotion.matches) return;
    timer = window.setInterval(() => showSlide((activeIndex + 1) % slides.length), 7000);
  }

  if (reducedMotion.matches) return;
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    paused = !paused;
    toggle.setAttribute('aria-pressed', String(paused));
    toggle.textContent = paused ? 'Play slides' : 'Pause slides';
    start();
  });
  document.addEventListener('visibilitychange', start);
  start();
});
