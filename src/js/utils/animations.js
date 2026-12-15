export function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function initScrollReveals(root = document) {
  const revealEls = Array.from(root.querySelectorAll('[data-reveal]'));
  const staggerContainers = Array.from(root.querySelectorAll('[data-reveal-stagger]'));

  staggerContainers.forEach((container) => {
    Array.from(container.children).forEach((child, index) => {
      child.style.setProperty('--stagger-i', String(index));
    });
  });

  if (revealEls.length === 0 && staggerContainers.length === 0) return () => {};

  const hostEl = root.querySelector('.landing-root') || root;

  if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
    revealEls.forEach((el) => el.setAttribute('data-reveal', 'visible'));
    staggerContainers.forEach((el) => el.setAttribute('data-reveal-stagger', 'visible'));
    return () => {};
  }

  hostEl.classList.add('reveal-enabled');

  const isMobile = typeof window !== 'undefined' && window.innerWidth < 768;
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const target = entry.target;
        if (target.hasAttribute('data-reveal')) {
          target.setAttribute('data-reveal', 'visible');
        }
        if (target.hasAttribute('data-reveal-stagger')) {
          target.setAttribute('data-reveal-stagger', 'visible');
        }
        observer.unobserve(target);
      });
    },
    {
      threshold: isMobile ? 0.05 : 0.12,
      rootMargin: isMobile ? '0px 0px -12px 0px' : '0px 0px -36px 0px',
    },
  );

  revealEls.forEach((el) => observer.observe(el));
  staggerContainers.forEach((el) => observer.observe(el));

  return () => observer.disconnect();
}

export function observeElementOnce(el, onEnter, options = {}) {
  if (!el || typeof onEnter !== 'function') return () => {};

  if (prefersReducedMotion() || typeof IntersectionObserver === 'undefined') {
    onEnter();
    return () => {};
  }

  let triggered = false;
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting && !triggered) {
          triggered = true;
          observer.disconnect();
          onEnter();
          break;
        }
      }
    },
    {
      threshold: options.threshold ?? 0.2,
      rootMargin: options.rootMargin ?? '0px 0px -24px 0px',
    },
  );

  observer.observe(el);
  return () => observer.disconnect();
}

export function animateStatCounters(root = document) {
  const counters = Array.from(root.querySelectorAll('[data-count-target]'));
  if (counters.length === 0) return;

  const reduced = prefersReducedMotion();

  counters.forEach((el) => {
    if (el.dataset.counted === 'true') return;
    const target = Number(el.getAttribute('data-count-target')) || 0;
    const prefix = el.getAttribute('data-count-prefix') || '';
    const suffix = el.getAttribute('data-count-suffix') || '';
    const decimals = Number(el.getAttribute('data-count-decimals') || 0);

    const formatNum = (val) => {
      const formatted =
        decimals > 0
          ? val.toFixed(decimals)
          : Math.round(val).toLocaleString('en-US');
      return `${prefix}${formatted}${suffix}`;
    };

    el.dataset.counted = 'true';

    if (reduced || target === 0) {
      el.textContent = formatNum(target);
      return;
    }

    const duration = 680;
    const start = performance.now();

    function tick(now) {
      if (!el.isConnected) return;
      const elapsed = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - elapsed, 3);
      el.textContent = formatNum(target * eased);
      if (elapsed < 1) {
        requestAnimationFrame(tick);
      } else {
        el.textContent = formatNum(target);
      }
    }

    requestAnimationFrame(tick);
  });
}

export function renderSkeletonCards(count = 3) {
  return Array.from({length: count}, () => `
    <div class="skeleton-card" aria-hidden="true">
      <div class="skeleton skeleton-media"></div>
      <div class="skeleton skeleton-line skeleton-line--short"></div>
      <div class="skeleton skeleton-line skeleton-line--title"></div>
      <div class="skeleton skeleton-line"></div>
    </div>
  `).join('');
}
