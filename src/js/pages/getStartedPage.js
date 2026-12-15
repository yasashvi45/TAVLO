import {USER_ROLES} from '../../../shared/constants.js';
import {renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {MEDIA_ASSETS_SPECS, renderResponsivePicture} from '../data/mediaAssets.js';
import {exitDemoSessionApi, startDemoSessionApi} from '../services/apiClient.js';
import {clearDemoSession, getAppState, setDemoSession} from '../services/authState.js';
import {initScrollReveals} from '../utils/animations.js';
import {bindImageFallbacks, escapeHtml} from '../utils/dom.js';

const DEMO_ROLES = [
  {
    role: USER_ROLES.CUSTOMER,
    kicker: 'For Residents',
    title: 'Customer Demo',
    description:
      'Browse local surplus food listings, add parcels to your cart, place Pay at Pickup reservations, and earn points.',
    highlights: [
      'Explore live sandbox deals & nearby stores map',
      'Reserve items & view single-use TVL pickup codes',
      'Save favorite kitchens & manage support tickets',
    ],
    ctaLabel: 'Launch Customer Demo',
    badgeClass: 'status-tag--success',
  },
  {
    role: USER_ROLES.BUSINESS,
    kicker: 'For Food Partners',
    title: 'Business Demo',
    description:
      'Step inside a verified partner kitchen to publish daily surplus, manage stock counts, and verify customer pickups.',
    highlights: [
      'Create, pause & update food listings and stock',
      'Process incoming orders & verify TVL pickup codes',
      'View store analytics, branches & verification profile',
    ],
    ctaLabel: 'Launch Business Demo',
    badgeClass: 'status-tag--warning',
  },
  {
    role: USER_ROLES.ADMIN,
    kicker: 'For Operations',
    title: 'Admin Demo',
    description:
      'Operate TAVLO marketplace controls in an isolated sandbox—approve partner kitchens, moderate listings, and tune rules.',
    highlights: [
      'Approve or reject pending sandbox businesses',
      'Moderate listings, orders & city service zones',
      'Configure points rules, announcements & support',
    ],
    ctaLabel: 'Launch Admin Demo',
    badgeClass: 'status-tag--muted',
  },
];

function getDashboardPathByRole(role) {
  if (role === USER_ROLES.BUSINESS) return '/business/dashboard';
  if (role === USER_ROLES.ADMIN) return '/admin/dashboard';
  return '/customer/dashboard';
}

export function renderGetStartedPage(container, {navigate} = {}) {
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);

  const activeSessionBanner = user
    ? `
      <div class="notice-banner notice-banner--sage" role="status">
        <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:0.75rem;">
          <div>
            <p class="notice-title">Signed in as ${escapeHtml(user.fullName)}</p>
            <p class="notice-body">Your ${escapeHtml(user.role.toLowerCase())} workspace is ready whenever you want to return.</p>
          </div>
          <a href="${escapeHtml(getDashboardPathByRole(user.role))}" data-link class="btn btn-primary btn-sm">Open My Workspace</a>
        </div>
      </div>
    `
    : isDemo
      ? `
        <div class="demo-mode-banner" role="status">
          <div>
            <span class="demo-watermark-pill">ACTIVE DEMO &middot; ${escapeHtml(demoSession.role)}</span>
            <p class="field-hint" style="margin:0.25rem 0 0; color:#78350f;">
              An isolated sandbox session is active in this tab. Return to your demo dashboard or exit demo below.
            </p>
          </div>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
            <a href="${escapeHtml(getDashboardPathByRole(demoSession.role))}" data-link class="btn btn-primary btn-sm">Open Demo Dashboard</a>
            <button type="button" id="get-started-exit-demo" class="btn btn-secondary btn-sm">Exit Demo</button>
          </div>
        </div>
      `
      : '';

  container.innerHTML = `
    <div class="get-started-root page-enter">
      <section class="get-started-hero">
        <div class="container">
          ${activeSessionBanner ? `<div style="margin-bottom: 1.5rem;">${activeSessionBanner}</div>` : ''}
          ${renderDatabaseNotice()}

          <div class="get-started-hero-grid">
            <div class="get-started-hero-copy">
              <p class="landing-hero-kicker hero-anim-kicker">Get Started with TAVLO</p>
              <h1 class="get-started-title hero-anim-title">Good food. Better possibilities.</h1>
              <p class="get-started-lead hero-anim-lead">
                Discover local surplus food, support neighbourhood businesses and make every pickup count.
              </p>

              <div class="get-started-actions hero-anim-actions">
                <a href="/signin" data-link class="btn btn-primary btn-cta-arrow">
                  <span>Sign In</span>
                  <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                    <polyline points="12 5 19 12 12 19"></polyline>
                  </svg>
                </a>
                <a href="/register" data-link class="btn btn-secondary">Create Account</a>
              </div>

              <div class="get-started-meta-links hero-anim-actions">
                <a href="/" data-link class="get-started-back-link">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                    <line x1="19" y1="12" x2="5" y2="12"></line>
                    <polyline points="12 19 5 12 12 5"></polyline>
                  </svg>
                  <span>Back to Home</span>
                </a>
                <a href="/explore" data-link class="get-started-back-link">Browse Public Marketplace</a>
              </div>
            </div>

            <div class="get-started-hero-media hero-media-reveal">
              ${renderResponsivePicture(MEDIA_ASSETS_SPECS.editorialHero, {
                alt: 'Warm South Indian surplus spread featuring copper handi biryani, crisp masala dosa on banana leaf, curries, and bakery loaves',
                sizes: '(min-width: 960px) 46vw, 100vw',
                priority: true,
                fallbackTitle: 'TAVLO Local Food Network',
              })}
            </div>
          </div>
        </div>
      </section>

      <div class="container">
        <div class="get-started-divider" role="separator" aria-hidden="true">
          <span>Or preview the live platform without registering</span>
        </div>
      </div>

      <section id="demo-in-action" class="get-started-demo-section">
        <div class="container">
          <div class="get-started-demo-header" data-reveal>
            <div>
              <p class="editorial-kicker">Interactive Sandbox</p>
              <h2 class="editorial-heading">Explore TAVLO in Action</h2>
            </div>
            <p class="editorial-prose">
              Step directly into a full-featured Customer, Business, or Admin workspace backed by isolated demo data. Every action works end-to-end and can be reset anytime without touching real stores or orders.
            </p>
          </div>

          <div class="demo-showcase-grid" data-reveal-stagger>
            ${DEMO_ROLES.map(
              (item) => `
              <article class="surface-card demo-role-card">
                <div class="demo-role-card-top">
                  <span class="status-tag ${item.badgeClass}">${escapeHtml(item.kicker)}</span>
                  <span class="demo-sandbox-tag">Interactive Demo</span>
                </div>
                <h3 class="demo-role-card-title">${escapeHtml(item.title)}</h3>
                <p class="demo-role-card-desc">${escapeHtml(item.description)}</p>
                <ul class="demo-role-highlights">
                  ${item.highlights.map((pt) => `<li>${escapeHtml(pt)}</li>`).join('')}
                </ul>
                <div class="demo-role-card-footer">
                  <button
                    type="button"
                    class="btn btn-primary btn-cta-arrow"
                    style="width: 100%;"
                    data-launch-demo="${escapeHtml(item.role)}"
                  >
                    <span>${escapeHtml(item.ctaLabel)}</span>
                    <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                      <line x1="5" y1="12" x2="19" y2="12"></line>
                      <polyline points="12 5 19 12 12 19"></polyline>
                    </svg>
                  </button>
                </div>
              </article>
            `,
            ).join('')}
          </div>

          <p id="get-started-demo-feedback" class="field-error" aria-live="polite" style="margin-top: 1rem;"></p>
        </div>
      </section>
    </div>
  `;

  bindImageFallbacks(container);
  initScrollReveals(container);

  container.querySelector('#get-started-exit-demo')?.addEventListener('click', async () => {
    try {
      await exitDemoSessionApi();
    } catch {
      // Clear local demo state even if token expired
    }
    clearDemoSession();
    showToast('Exited Demo Mode.');
    renderGetStartedPage(container, {navigate});
  });

  const feedbackEl = container.querySelector('#get-started-demo-feedback');
  const launchBtns = Array.from(container.querySelectorAll('[data-launch-demo]'));

  launchBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const role = btn.getAttribute('data-launch-demo');
      if (!role) return;
      if (feedbackEl) feedbackEl.textContent = '';

      const originalHtml = btn.innerHTML;
      launchBtns.forEach((other) => other.setAttribute('disabled', 'true'));
      btn.textContent = 'Launching Sandbox...';

      try {
        const res = await startDemoSessionApi(role);
        setDemoSession({
          demoToken: res.demoToken,
          demoSession: res.demoSession,
        });
        const prettyRole = role.charAt(0) + role.slice(1).toLowerCase();
        showToast(`Entered ${prettyRole} Demo Mode.`);
        if (navigate) {
          navigate(getDashboardPathByRole(role), {replace: true});
        }
      } catch (err) {
        if (feedbackEl) {
          feedbackEl.textContent =
            err?.code === 'DATABASE_SCHEMA_NOT_INITIALIZED'
              ? 'Demo sandbox is unavailable because database tables are not initialized yet.'
              : err?.message || 'Unable to launch interactive demo right now.';
        }
        launchBtns.forEach((other) => other.removeAttribute('disabled'));
        btn.innerHTML = originalHtml;
      }
    });
  });
}
