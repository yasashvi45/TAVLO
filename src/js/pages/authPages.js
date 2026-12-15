import {DEFAULT_LAUNCH_CITY, USER_ROLES} from '../../../shared/constants.js';
import {renderDatabaseNotice} from '../components/pageShell.js';
import {showToast} from '../components/toast.js';
import {apiGet, apiPost, exitDemoSessionApi, startDemoSessionApi} from '../services/apiClient.js';
import {clearDemoSession, getAppState, setDemoSession, setSession} from '../services/authState.js';
import {escapeHtml} from '../utils/dom.js';
import {isValidEmailFormat, validateMinLength} from '../utils/validation.js';

const BUSINESS_CATEGORIES = [
  'Bakery & Desserts',
  'Meals & Ready to Eat',
  'Groceries & Essentials',
  'Sweets & Confectionery',
  'Snacks & Savouries',
  'Beverages',
  'Vegetables',
  'Fruits',
  'Dairy & Eggs',
  'Surplus Combos & Food Boxes',
];

const EYE_OPEN_SVG = `
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
    <circle cx="12" cy="12" r="3"></circle>
  </svg>
`;

const EYE_OFF_SVG = `
  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true">
    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"></path>
    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"></path>
    <path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"></path>
    <line x1="1" y1="1" x2="23" y2="23"></line>
  </svg>
`;

function getPostAuthPath(role) {
  if (role === USER_ROLES.CUSTOMER) return '/customer/dashboard';
  if (role === USER_ROLES.BUSINESS) return '/business/dashboard';
  if (role === USER_ROLES.ADMIN) return '/admin/dashboard';
  return '/';
}

function formatAuthErrorMessage(err, fallbackMessage) {
  if (err?.code === 'DATABASE_SCHEMA_NOT_INITIALIZED') {
    return 'Account service is temporarily unavailable because the Neon database tables have not been initialized yet. Your entered details have been kept.';
  }
  return err?.message || fallbackMessage;
}

function redirectIfAuthenticated(navigate) {
  const {user} = getAppState();
  if (user && navigate) {
    navigate(getPostAuthPath(user.role), {replace: true});
    return true;
  }
  return false;
}

function renderPasswordField({
  id,
  name,
  label,
  autocomplete = 'current-password',
  required = true,
  hint = '',
  errorId = '',
}) {
  return `
    <div class="field-group">
      <label for="${escapeHtml(id)}" class="field-label">${escapeHtml(label)}</label>
      <div class="password-input-wrap">
        <input
          id="${escapeHtml(id)}"
          name="${escapeHtml(name)}"
          type="password"
          class="field-input field-input--password"
          autocomplete="${escapeHtml(autocomplete)}"
          ${required ? 'required' : ''}
        />
        <button
          type="button"
          class="password-toggle-btn"
          data-toggle-password="${escapeHtml(id)}"
          aria-pressed="false"
          aria-label="Show password"
          title="Show password"
        >
          ${EYE_OPEN_SVG}
        </button>
      </div>
      ${hint ? `<span class="field-hint">${escapeHtml(hint)}</span>` : ''}
      ${errorId ? `<p id="${escapeHtml(errorId)}" class="field-error" aria-live="polite"></p>` : ''}
    </div>
  `;
}

function bindPasswordToggles(root) {
  if (!root) return;
  root.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetId = btn.getAttribute('data-toggle-password');
      const input = targetId ? root.querySelector(`#${targetId}`) : null;
      if (!input) return;
      const isShowing = input.getAttribute('type') === 'text';
      const nextShow = !isShowing;
      input.setAttribute('type', nextShow ? 'text' : 'password');
      btn.setAttribute('aria-pressed', nextShow ? 'true' : 'false');
      btn.setAttribute('aria-label', nextShow ? 'Hide password' : 'Show password');
      btn.setAttribute('title', nextShow ? 'Hide password' : 'Show password');
      btn.innerHTML = nextShow ? EYE_OFF_SVG : EYE_OPEN_SVG;
    });
  });
}

function renderStepIndicator(steps, activeStep) {
  return `
    <ol class="auth-step-bar" aria-label="Registration progress">
      ${steps
        .map((label, idx) => {
          const stepNumber = idx + 1;
          const state =
            stepNumber < activeStep
              ? 'complete'
              : stepNumber === activeStep
                ? 'current'
                : 'upcoming';
          return `
            <li class="auth-step-item" data-step-state="${state}" data-step-indicator="${stepNumber}">
              <span class="auth-step-dot tabular-nums">${stepNumber < activeStep ? '&check;' : stepNumber}</span>
              <span class="auth-step-label">${escapeHtml(label)}</span>
            </li>
          `;
        })
        .join('')}
    </ol>
  `;
}

function updateStepIndicator(root, totalSteps, activeStep) {
  for (let i = 1; i <= totalSteps; i += 1) {
    const item = root.querySelector(`[data-step-indicator="${i}"]`);
    const dot = item?.querySelector('.auth-step-dot');
    const panel = root.querySelector(`[data-step-panel="${i}"]`);
    const state = i < activeStep ? 'complete' : i === activeStep ? 'current' : 'upcoming';
    if (item) item.setAttribute('data-step-state', state);
    if (dot) dot.innerHTML = i < activeStep ? '&check;' : String(i);
    if (panel) {
      if (i === activeStep) panel.removeAttribute('hidden');
      else panel.setAttribute('hidden', '');
    }
  }
}

export function renderSignInPage(container, {navigate, searchParams, initialRole}) {
  if (redirectIfAuthenticated(navigate)) return;

  const {demoSession} = getAppState();
  const queryRole = searchParams?.get('role')?.toUpperCase();
  const showDemoInitially = searchParams?.get('view') === 'demo';
  let selectedRole =
    initialRole === USER_ROLES.BUSINESS || queryRole === USER_ROLES.BUSINESS
      ? USER_ROLES.BUSINESS
      : USER_ROLES.CUSTOMER;

  container.innerHTML = `
    <section class="section page-enter auth-page-section">
      <div class="container auth-container form-stack" style="gap: 1.5rem;">
        <div class="auth-heading-block">
          <p class="section-kicker">Account Access</p>
          <h1>Sign In to TAVLO</h1>
          <p class="section-subtitle">
            Access your Customer or Business workspace, or expand View Demo to explore any role inside the live sandbox.
          </p>
        </div>

        ${renderDatabaseNotice()}

        ${
          demoSession?.isDemo
            ? `
            <div class="demo-mode-banner" role="status">
              <div>
                <span class="demo-watermark-pill">ACTIVE DEMO &middot; ${escapeHtml(demoSession.role)}</span>
                <p class="field-hint" style="margin:0.25rem 0 0; color:#78350f;">
                  An isolated demo session is active in this tab. Return to your demo dashboard or exit demo below.
                </p>
              </div>
              <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                <a href="${escapeHtml(getPostAuthPath(demoSession.role))}" data-link class="btn btn-primary btn-sm">Open Demo Dashboard</a>
                <button type="button" id="signin-exit-active-demo" class="btn btn-secondary btn-sm">Exit Demo</button>
              </div>
            </div>
          `
            : ''
        }

        <form id="signin-form" class="surface-card panel-pad form-stack auth-card" novalidate>
          <div class="field-group">
            <span class="field-label">Account type</span>
            <div class="segmented-bar auth-segmented-bar" id="signin-role-tabs" role="group" aria-label="Account type">
              <button
                type="button"
                class="segmented-btn"
                data-signin-role="${USER_ROLES.CUSTOMER}"
                aria-pressed="${selectedRole === USER_ROLES.CUSTOMER ? 'true' : 'false'}"
              >
                Customer Sign In
              </button>
              <button
                type="button"
                class="segmented-btn"
                data-signin-role="${USER_ROLES.BUSINESS}"
                aria-pressed="${selectedRole === USER_ROLES.BUSINESS ? 'true' : 'false'}"
              >
                Business Sign In
              </button>
            </div>
            <span id="signin-role-hint" class="field-hint">
              ${
                selectedRole === USER_ROLES.BUSINESS
                  ? 'Manage surplus listings, store inventory, orders, and pickup code verification.'
                  : 'Browse nearby food offers, manage reservations, and access your TVL pickup codes.'
              }
            </span>
          </div>

          <div class="field-group">
            <label for="signin-email" class="field-label">Email address</label>
            <input
              id="signin-email"
              name="email"
              type="email"
              class="field-input"
              autocomplete="email"
              placeholder="name@example.com"
              required
            />
            <p id="signin-email-error" class="field-error" aria-live="polite"></p>
          </div>

          ${renderPasswordField({
            id: 'signin-password',
            name: 'password',
            label: 'Password',
            autocomplete: 'current-password',
            required: true,
            errorId: 'signin-password-error',
          })}

          <p id="signin-feedback" class="field-error" aria-live="polite"></p>

          <button type="submit" id="signin-submit" class="btn btn-primary" style="width: 100%;">
            ${selectedRole === USER_ROLES.BUSINESS ? 'Sign In as Business' : 'Sign In as Customer'}
          </button>

          <div class="auth-card-footer">
            <span class="field-hint">
              New to TAVLO? <a href="/register" data-link class="text-link" style="min-height: auto;">Create Account</a>
            </span>
            <div class="auth-footer-utility-links">
              <button
                type="button"
                id="signin-view-demo-btn"
                class="btn btn-secondary btn-sm"
                aria-expanded="${showDemoInitially ? 'true' : 'false'}"
                aria-controls="signin-view-demo-panel"
              >
                View Demo
              </button>
              <a href="/get-started" data-link class="text-link" style="min-height: auto;">Get Started</a>
              <a href="/admin/login" data-link class="text-link" style="min-height: auto;">Administrator Sign In</a>
            </div>
          </div>
        </form>

        <section id="signin-view-demo-panel" class="surface-card panel-pad form-stack" ${showDemoInitially ? '' : 'hidden'}>
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.5rem;">
            <div>
              <span class="demo-watermark-pill">INTERACTIVE SANDBOX</span>
              <h2 style="margin:0.35rem 0 0; font-size:var(--text-lg);">Explore TAVLO Demo Workspaces</h2>
            </div>
            <a href="/get-started#demo-in-action" data-link class="text-link" style="min-height:auto; font-size:var(--text-xs);">Full Demo Overview</a>
          </div>
          <p class="field-hint" style="margin:0;">
            Launch an isolated interactive demo across Customer, Business, or Admin roles. Real accounts, stores, and platform metrics remain strictly protected.
          </p>

          <div class="demo-role-tabs" role="group" aria-label="Choose a Demo Role">
            <button type="button" class="surface-card panel-pad form-stack demo-quick-card" data-start-demo="CUSTOMER">
              <strong style="color:var(--color-forest);">Customer Demo</strong>
              <span class="field-hint">Browse offers, add to cart, place Pay at Pickup orders, and track points.</span>
              <span class="text-link" style="min-height:auto; font-size:var(--text-xs);">Open Customer Dashboard &rarr;</span>
            </button>
            <button type="button" class="surface-card panel-pad form-stack demo-quick-card" data-start-demo="BUSINESS">
              <strong style="color:var(--color-forest);">Business Demo</strong>
              <span class="field-hint">Create listings, manage kitchen stock, process orders, and verify TVL codes.</span>
              <span class="text-link" style="min-height:auto; font-size:var(--text-xs);">Open Business Dashboard &rarr;</span>
            </button>
            <button type="button" class="surface-card panel-pad form-stack demo-quick-card" data-start-demo="ADMIN">
              <strong style="color:var(--color-forest);">Admin Demo</strong>
              <span class="field-hint">Review demo businesses, moderate listings, and adjust sandbox platform rules.</span>
              <span class="text-link" style="min-height:auto; font-size:var(--text-xs);">Open Admin Dashboard &rarr;</span>
            </button>
          </div>

          <p id="demo-launch-feedback" class="field-error" aria-live="polite" style="margin:0;"></p>
        </section>
      </div>
    </section>
  `;

  bindPasswordToggles(container);

  const form = container.querySelector('#signin-form');
  const emailInput = container.querySelector('#signin-email');
  const passwordInput = container.querySelector('#signin-password');
  const emailErrEl = container.querySelector('#signin-email-error');
  const passwordErrEl = container.querySelector('#signin-password-error');
  const feedback = container.querySelector('#signin-feedback');
  const submitBtn = container.querySelector('#signin-submit');
  const roleHint = container.querySelector('#signin-role-hint');
  const roleButtons = container.querySelectorAll('[data-signin-role]');
  const viewDemoBtn = container.querySelector('#signin-view-demo-btn');
  const viewDemoPanel = container.querySelector('#signin-view-demo-panel');
  const demoLaunchFeedback = container.querySelector('#demo-launch-feedback');
  const startDemoBtns = container.querySelectorAll('[data-start-demo]');

  emailInput?.addEventListener('blur', () => {
    const val = emailInput.value.trim();
    if (val && !isValidEmailFormat(val)) {
      if (emailErrEl) emailErrEl.textContent = 'Enter a valid email address.';
    } else if (emailErrEl) {
      emailErrEl.textContent = '';
    }
  });

  emailInput?.addEventListener('input', () => {
    if (emailErrEl && emailErrEl.textContent && isValidEmailFormat(emailInput.value.trim())) {
      emailErrEl.textContent = '';
    }
  });

  passwordInput?.addEventListener('input', () => {
    if (passwordErrEl && passwordErrEl.textContent && passwordInput.value) {
      passwordErrEl.textContent = '';
    }
  });

  container.querySelector('#signin-exit-active-demo')?.addEventListener('click', async () => {
    try {
      await exitDemoSessionApi();
    } catch {
      // ignore
    }
    clearDemoSession();
    showToast('Exited Demo Mode.');
    renderSignInPage(container, {navigate, searchParams, initialRole});
  });

  viewDemoBtn?.addEventListener('click', () => {
    if (!viewDemoPanel) return;
    const nextHidden = !viewDemoPanel.hidden;
    viewDemoPanel.hidden = nextHidden;
    viewDemoBtn.setAttribute('aria-expanded', nextHidden ? 'false' : 'true');
    if (!nextHidden) {
      viewDemoPanel.scrollIntoView({behavior: 'smooth', block: 'nearest'});
    }
  });

  startDemoBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const role = btn.getAttribute('data-start-demo');
      if (!role) return;
      if (demoLaunchFeedback) demoLaunchFeedback.textContent = '';
      startDemoBtns.forEach((b) => b.setAttribute('disabled', 'true'));
      try {
        const res = await startDemoSessionApi(role);
        setDemoSession({
          demoToken: res.demoToken,
          demoSession: res.demoSession,
        });
        showToast(`Entered ${role.charAt(0) + role.slice(1).toLowerCase()} Demo Mode.`);
        navigate(getPostAuthPath(role), {replace: true});
      } catch (err) {
        if (demoLaunchFeedback) {
          demoLaunchFeedback.textContent = formatAuthErrorMessage(err, 'Unable to start demo session.');
        }
        startDemoBtns.forEach((b) => b.removeAttribute('disabled'));
      }
    });
  });

  roleButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextRole = btn.getAttribute('data-signin-role');
      if (nextRole !== USER_ROLES.CUSTOMER && nextRole !== USER_ROLES.BUSINESS) return;
      selectedRole = nextRole;
      if (feedback) feedback.textContent = '';

      roleButtons.forEach((other) => {
        other.setAttribute('aria-pressed', other === btn ? 'true' : 'false');
      });

      if (roleHint) {
        roleHint.textContent =
          selectedRole === USER_ROLES.BUSINESS
            ? 'Manage surplus listings, store inventory, orders, and pickup code verification.'
            : 'Browse nearby food offers, manage reservations, and access your TVL pickup codes.';
      }
      if (submitBtn) {
        submitBtn.textContent =
          selectedRole === USER_ROLES.BUSINESS ? 'Sign In as Business' : 'Sign In as Customer';
      }
    });
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (feedback) feedback.textContent = '';
    if (emailErrEl) emailErrEl.textContent = '';
    if (passwordErrEl) passwordErrEl.textContent = '';

    const email = form.email.value.trim();
    const password = form.password.value;

    let hasError = false;
    if (!isValidEmailFormat(email)) {
      if (emailErrEl) emailErrEl.textContent = 'Enter a valid email address.';
      if (feedback) feedback.textContent = 'Enter a valid email address.';
      hasError = true;
    }
    if (!password) {
      if (passwordErrEl) passwordErrEl.textContent = 'Enter your password.';
      if (feedback && !feedback.textContent) feedback.textContent = 'Enter your password.';
      hasError = true;
    }
    if (hasError) return;

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Signing in...';

    try {
      const data = await apiPost(
        '/api/auth/login',
        {email, password, expectedRole: selectedRole},
        {skipAuthClear: true},
      );
      setSession({
        token: data.token,
        user: data.user,
        business: data.business || null,
      });
      showToast(`Welcome back, ${data.user.fullName}.`);
      navigate(getPostAuthPath(data.user.role), {replace: true});
    } catch (err) {
      if (feedback) feedback.textContent = formatAuthErrorMessage(err, 'Sign in failed.');
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) {
        submitBtn.textContent =
          selectedRole === USER_ROLES.BUSINESS ? 'Sign In as Business' : 'Sign In as Customer';
      }
    }
  });
}

export function renderRegisterChoicePage(container, {navigate} = {}) {
  if (redirectIfAuthenticated(navigate)) return;
  container.innerHTML = `
    <section class="section page-enter auth-page-section">
      <div class="container form-stack" style="max-width: 880px; gap: 1.75rem;">
        <div class="auth-heading-block">
          <p class="section-kicker">Create Account</p>
          <h1>Join TAVLO</h1>
          <p class="section-subtitle">
            Choose Customer Registration to reserve surplus parcels near you, or Business Registration to list daily food surplus in ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}.
          </p>
        </div>

        ${renderDatabaseNotice()}

        <div class="page-grid-2">
          <article class="surface-card panel-pad form-stack register-choice-card">
            <p class="section-kicker">For Residents &amp; Families</p>
            <h2>Customer Account</h2>
            <p class="section-subtitle">
              Browse active surplus food parcels near you, reserve quantities before closing time, and collect with a unique TVL pickup code.
            </p>
            <ul class="demo-role-highlights">
              <li>Quick 2-step sign up</li>
              <li>Pay directly at pickup counters</li>
              <li>Save favorite bakeries &amp; kitchens</li>
            </ul>
            <div style="margin-top: auto; padding-top: 0.5rem;">
              <a href="/register/customer" data-link class="btn btn-primary btn-cta-arrow" style="width: 100%;">
                <span>Customer Registration</span>
                <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </a>
            </div>
          </article>

          <article class="surface-card panel-pad form-stack register-choice-card">
            <p class="section-kicker">For Bakeries, Grocers &amp; Kitchens</p>
            <h2>Business Account</h2>
            <p class="section-subtitle">
              Submit your store application for administrator verification, publish daily surplus food listings, and verify customer pickup codes.
            </p>
            <ul class="demo-role-highlights">
              <li>Guided 3-step onboarding with GPS pin</li>
              <li>Full inventory, branch &amp; pickup controls</li>
              <li>Recover value from daily unsold batches</li>
            </ul>
            <div style="margin-top: auto; padding-top: 0.5rem;">
              <a href="/register/business" data-link class="btn btn-saffron btn-cta-arrow" style="width: 100%;">
                <span>Business Registration</span>
                <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </a>
            </div>
          </article>
        </div>

        <div class="auth-card-footer">
          <span class="field-hint">
            Already have an account? <a href="/signin" data-link class="text-link" style="min-height: auto;">Sign In</a>
          </span>
          <a href="/get-started" data-link class="text-link" style="min-height: auto;">Back to Get Started</a>
        </div>
      </div>
    </section>
  `;
}

export function renderCustomerRegisterPage(container, {navigate}) {
  if (redirectIfAuthenticated(navigate)) return;
  let currentStep = 1;

  container.innerHTML = `
    <section class="section page-enter auth-page-section">
      <div class="container auth-container form-stack" style="gap: 1.5rem;">
        <div class="auth-heading-block">
          <p class="section-kicker">Customer Registration</p>
          <h1>Create Customer Account</h1>
          <p class="section-subtitle">
            Reserve surplus parcels from approved neighborhood kitchens in ${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}.
          </p>
        </div>

        ${renderDatabaseNotice()}

        <form id="customer-register-form" class="surface-card panel-pad form-stack auth-card" novalidate>
          ${renderStepIndicator(['Your Details', 'City & Password'], 1)}

          <div class="form-stack auth-step-panel" data-step-panel="1">
            <div class="field-group">
              <label for="cust-reg-name" class="field-label">Full name</label>
              <input id="cust-reg-name" name="fullName" type="text" class="field-input" autocomplete="name" required />
            </div>

            <div class="field-group">
              <label for="cust-reg-email" class="field-label">Email address</label>
              <input id="cust-reg-email" name="email" type="email" class="field-input" autocomplete="email" required />
            </div>

            <div class="field-group">
              <label for="cust-reg-phone" class="field-label">Phone number (optional)</label>
              <input id="cust-reg-phone" name="phone" type="tel" class="field-input" autocomplete="tel" />
            </div>

            <p id="cust-step1-feedback" class="field-error" aria-live="polite"></p>

            <div class="auth-step-actions">
              <a href="/register" data-link class="btn btn-secondary">All Options</a>
              <button type="button" id="cust-step-next" class="btn btn-primary btn-cta-arrow">
                <span>Continue</span>
                <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                  <line x1="5" y1="12" x2="19" y2="12"></line>
                  <polyline points="12 5 19 12 12 19"></polyline>
                </svg>
              </button>
            </div>
          </div>

          <div class="form-stack auth-step-panel" data-step-panel="2" hidden>
            <div class="page-grid-2">
              <div class="field-group">
                <label for="cust-reg-city" class="field-label">City</label>
                <input id="cust-reg-city" name="city" type="text" class="field-input" value="${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}" required />
              </div>
              <div class="field-group">
                <label for="cust-reg-neighborhood" class="field-label">Preferred area (optional)</label>
                <input id="cust-reg-neighborhood" name="preferredNeighborhood" type="text" class="field-input" placeholder="e.g. Balajipeta, Danavaipeta" />
              </div>
            </div>

            <div class="page-grid-2">
              ${renderPasswordField({
                id: 'cust-reg-password',
                name: 'password',
                label: 'Password',
                autocomplete: 'new-password',
                required: true,
                hint: 'Minimum 8 characters.',
              })}
              ${renderPasswordField({
                id: 'cust-reg-confirm-password',
                name: 'confirmPassword',
                label: 'Confirm password',
                autocomplete: 'new-password',
                required: true,
              })}
            </div>

            <p id="cust-reg-feedback" class="field-error" aria-live="polite"></p>

            <div class="auth-step-actions">
              <button type="button" id="cust-step-back" class="btn btn-secondary">Back</button>
              <button type="submit" id="cust-reg-submit" class="btn btn-primary">Create Customer Account</button>
            </div>
          </div>

          <div class="auth-card-footer">
            <span class="field-hint">
              Already have an account? <a href="/signin/customer" data-link class="text-link" style="min-height: auto;">Sign In</a>
            </span>
            <span class="field-hint">
              Registering a food business? <a href="/register/business" data-link class="text-link" style="min-height: auto;">Business Sign Up</a>
            </span>
          </div>
        </form>
      </div>
    </section>
  `;

  bindPasswordToggles(container);

  const form = container.querySelector('#customer-register-form');
  const step1Feedback = container.querySelector('#cust-step1-feedback');
  const feedback = container.querySelector('#cust-reg-feedback');
  const submitBtn = container.querySelector('#cust-reg-submit');

  function goToStep(step) {
    currentStep = step;
    updateStepIndicator(form, 2, step);
    if (step === 1) {
      form.querySelector('#cust-reg-name')?.focus();
    } else {
      form.querySelector('#cust-reg-city')?.focus();
    }
  }

  function validateStep1() {
    if (step1Feedback) step1Feedback.textContent = '';
    const fullName = form.fullName.value.trim();
    const email = form.email.value.trim();

    if (!validateMinLength(fullName, 2)) {
      if (step1Feedback) step1Feedback.textContent = 'Full name must be at least 2 characters.';
      return false;
    }
    if (!isValidEmailFormat(email)) {
      if (step1Feedback) step1Feedback.textContent = 'Enter a valid email address.';
      return false;
    }
    return true;
  }

  container.querySelector('#cust-step-next')?.addEventListener('click', () => {
    if (validateStep1()) goToStep(2);
  });

  container.querySelector('#cust-step-back')?.addEventListener('click', () => {
    if (feedback) feedback.textContent = '';
    goToStep(1);
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (currentStep === 1) {
      if (validateStep1()) goToStep(2);
      return;
    }

    if (feedback) feedback.textContent = '';

    const fullName = form.fullName.value.trim();
    const email = form.email.value.trim();
    const phone = form.phone.value.trim();
    const city = form.city.value.trim() || DEFAULT_LAUNCH_CITY.cityName;
    const preferredNeighborhood = form.preferredNeighborhood.value.trim();
    const password = form.password.value;
    const confirmPassword = form.confirmPassword.value;

    if (!validateMinLength(fullName, 2) || !isValidEmailFormat(email)) {
      goToStep(1);
      validateStep1();
      return;
    }
    if (!validateMinLength(password, 8)) {
      if (feedback) feedback.textContent = 'Password must be at least 8 characters.';
      return;
    }
    if (password !== confirmPassword) {
      if (feedback) feedback.textContent = 'Password and confirmation password must match.';
      return;
    }

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Creating account...';

    try {
      const data = await apiPost(
        '/api/auth/register',
        {
          role: USER_ROLES.CUSTOMER,
          fullName,
          email,
          phone: phone || null,
          city,
          state: DEFAULT_LAUNCH_CITY.state,
          country: DEFAULT_LAUNCH_CITY.country,
          preferredNeighborhood: preferredNeighborhood || null,
          password,
          confirmPassword,
        },
        {skipAuthClear: true},
      );
      setSession({token: data.token, user: data.user, business: null});
      showToast('Customer account created.');
      navigate('/customer/dashboard', {replace: true});
    } catch (err) {
      if (feedback) feedback.textContent = formatAuthErrorMessage(err, 'Registration failed.');
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Create Customer Account';
    }
  });
}

export function renderBusinessRegisterPage(container, {navigate}) {
  if (redirectIfAuthenticated(navigate)) return;
  let currentStep = 1;

  container.innerHTML = `
    <section class="section page-enter auth-page-section">
      <div class="container" style="max-width: 740px; margin-inline: auto;">
        <div class="form-stack" style="gap: 1.5rem;">
          <div class="auth-heading-block">
            <p class="section-kicker">Partner Application</p>
            <h1>Register Food Business</h1>
            <p class="section-subtitle">
              Complete the 3-step onboarding form to submit your kitchen for administrator verification.
            </p>
          </div>

          ${renderDatabaseNotice()}

          <form id="business-register-form" class="surface-card panel-pad form-stack auth-card" novalidate>
            ${renderStepIndicator(['Business Identity', 'Store Location', 'Details & Security'], 1)}

            <div class="form-stack auth-step-panel" data-step-panel="1">
              <div class="page-grid-2">
                <div class="field-group">
                  <label for="biz-reg-owner" class="field-label">Owner / Manager full name</label>
                  <input id="biz-reg-owner" name="fullName" type="text" class="field-input" required />
                </div>
                <div class="field-group">
                  <label for="biz-reg-name" class="field-label">Business / Kitchen name</label>
                  <input id="biz-reg-name" name="businessName" type="text" class="field-input" required />
                </div>
              </div>

              <div class="page-grid-2">
                <div class="field-group">
                  <label for="biz-reg-email" class="field-label">Business email address</label>
                  <input id="biz-reg-email" name="email" type="email" class="field-input" autocomplete="email" required />
                </div>
                <div class="field-group">
                  <label for="biz-reg-phone" class="field-label">Contact phone</label>
                  <input id="biz-reg-phone" name="contactPhone" type="tel" class="field-input" required />
                </div>
              </div>

              <div class="page-grid-2">
                <div class="field-group">
                  <label for="biz-reg-category" class="field-label">Primary category</label>
                  <select id="biz-reg-category" name="category" class="field-select" required>
                    ${BUSINESS_CATEGORIES.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('')}
                  </select>
                </div>
                <div class="field-group">
                  <label for="biz-reg-fssai" class="field-label">FSSAI registration number (optional)</label>
                  <input
                    id="biz-reg-fssai"
                    name="fssaiLicenseNumber"
                    type="text"
                    inputmode="numeric"
                    maxlength="14"
                    class="field-input tabular-nums"
                    placeholder="14-digit license number if applicable"
                  />
                </div>
              </div>

              <p id="biz-step1-feedback" class="field-error" aria-live="polite"></p>

              <div class="auth-step-actions">
                <a href="/register" data-link class="btn btn-secondary">All Options</a>
                <button type="button" id="biz-step-1-next" class="btn btn-primary btn-cta-arrow">
                  <span>Continue to Location</span>
                  <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                    <polyline points="12 5 19 12 12 19"></polyline>
                  </svg>
                </button>
              </div>
            </div>

            <div class="form-stack auth-step-panel" data-step-panel="2" hidden>
              <div class="field-group">
                <label for="biz-reg-street" class="field-label">Street address</label>
                <input id="biz-reg-street" name="streetAddress" type="text" class="field-input" placeholder="Shop / Building / Main Road" required />
              </div>

              <div class="page-grid-3">
                <div class="field-group">
                  <label for="biz-reg-neighborhood" class="field-label">Area / Neighborhood</label>
                  <input id="biz-reg-neighborhood" name="neighborhood" type="text" class="field-input" placeholder="e.g. Balajipeta" required />
                </div>
                <div class="field-group">
                  <label for="biz-reg-city" class="field-label">City</label>
                  <input id="biz-reg-city" name="city" type="text" class="field-input" value="${escapeHtml(DEFAULT_LAUNCH_CITY.cityName)}" required />
                </div>
                <div class="field-group">
                  <label for="biz-reg-postal" class="field-label">PIN Code</label>
                  <input id="biz-reg-postal" name="postalCode" type="text" class="field-input" placeholder="533101" />
                </div>
              </div>

              <div class="page-grid-3">
                <div class="field-group">
                  <label for="biz-reg-state" class="field-label">State</label>
                  <input id="biz-reg-state" name="state" type="text" class="field-input" value="${escapeHtml(DEFAULT_LAUNCH_CITY.state)}" />
                </div>
                <div class="field-group">
                  <label for="biz-reg-lat" class="field-label">Store Latitude (optional)</label>
                  <input id="biz-reg-lat" name="latitude" type="number" step="0.000001" class="field-input tabular-nums" placeholder="${DEFAULT_LAUNCH_CITY.latitude}" />
                </div>
                <div class="field-group">
                  <label for="biz-reg-lng" class="field-label">Store Longitude (optional)</label>
                  <input id="biz-reg-lng" name="longitude" type="number" step="0.000001" class="field-input tabular-nums" placeholder="${DEFAULT_LAUNCH_CITY.longitude}" />
                </div>
              </div>

              <div>
                <button type="button" id="biz-reg-detect-gps" class="btn btn-secondary btn-sm">Detect Current Store GPS Coordinates</button>
              </div>

              <p id="biz-step2-feedback" class="field-error" aria-live="polite"></p>

              <div class="auth-step-actions">
                <button type="button" id="biz-step-2-back" class="btn btn-secondary">Back</button>
                <button type="button" id="biz-step-2-next" class="btn btn-primary btn-cta-arrow">
                  <span>Continue to Security</span>
                  <svg class="btn-cta-arrow-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" aria-hidden="true">
                    <line x1="5" y1="12" x2="19" y2="12"></line>
                    <polyline points="12 5 19 12 12 19"></polyline>
                  </svg>
                </button>
              </div>
            </div>

            <div class="form-stack auth-step-panel" data-step-panel="3" hidden>
              <div class="field-group">
                <label for="biz-reg-desc" class="field-label">About your kitchen &amp; typical surplus (optional)</label>
                <textarea id="biz-reg-desc" name="description" rows="3" class="field-textarea" placeholder="Tell neighbors what daily items you bake or prepare..."></textarea>
              </div>

              <div class="page-grid-2">
                ${renderPasswordField({
                  id: 'biz-reg-password',
                  name: 'password',
                  label: 'Account password',
                  autocomplete: 'new-password',
                  required: true,
                  hint: 'Minimum 8 characters.',
                })}
                ${renderPasswordField({
                  id: 'biz-reg-confirm-password',
                  name: 'confirmPassword',
                  label: 'Confirm password',
                  autocomplete: 'new-password',
                  required: true,
                })}
              </div>

              <p id="biz-reg-feedback" class="field-error" aria-live="polite"></p>

              <div class="auth-step-actions">
                <button type="button" id="biz-step-3-back" class="btn btn-secondary">Back</button>
                <button type="submit" id="biz-reg-submit" class="btn btn-primary">Submit Business Application</button>
              </div>
            </div>

            <div class="auth-card-footer">
              <span class="field-hint">
                Already have an account? <a href="/signin/business" data-link class="text-link" style="min-height: auto;">Sign In</a>
              </span>
              <span class="field-hint">
                Reserving food as a customer? <a href="/register/customer" data-link class="text-link" style="min-height: auto;">Customer Sign Up</a>
              </span>
            </div>
          </form>
        </div>
      </div>
    </section>
  `;

  bindPasswordToggles(container);

  const form = container.querySelector('#business-register-form');
  const step1Feedback = container.querySelector('#biz-step1-feedback');
  const step2Feedback = container.querySelector('#biz-step2-feedback');
  const feedback = container.querySelector('#biz-reg-feedback');
  const submitBtn = container.querySelector('#biz-reg-submit');

  function goToStep(step) {
    currentStep = step;
    updateStepIndicator(form, 3, step);
    if (step === 1) form.querySelector('#biz-reg-owner')?.focus();
    else if (step === 2) form.querySelector('#biz-reg-street')?.focus();
    else form.querySelector('#biz-reg-desc')?.focus();
  }

  function validateStep1() {
    if (step1Feedback) step1Feedback.textContent = '';
    const fullName = form.fullName.value.trim();
    const businessName = form.businessName.value.trim();
    const email = form.email.value.trim();
    const contactPhone = form.contactPhone.value.trim();
    const fssai = form.fssaiLicenseNumber.value.trim();

    if (!validateMinLength(fullName, 2) || !validateMinLength(businessName, 2)) {
      if (step1Feedback) step1Feedback.textContent = 'Owner name and business name are required.';
      return false;
    }
    if (!isValidEmailFormat(email)) {
      if (step1Feedback) step1Feedback.textContent = 'Enter a valid business email address.';
      return false;
    }
    if (!contactPhone || contactPhone.length < 7) {
      if (step1Feedback) step1Feedback.textContent = 'Enter a valid business contact phone number.';
      return false;
    }
    if (fssai && !/^\d{14}$/.test(fssai)) {
      if (step1Feedback) step1Feedback.textContent = 'FSSAI number must be exactly 14 digits when provided.';
      return false;
    }
    return true;
  }

  function validateStep2() {
    if (step2Feedback) step2Feedback.textContent = '';
    const streetAddress = form.streetAddress.value.trim();
    const neighborhood = form.neighborhood.value.trim();
    const city = form.city.value.trim();

    if (!streetAddress || !neighborhood || !city) {
      if (step2Feedback) step2Feedback.textContent = 'Street address, neighborhood, and city are required.';
      return false;
    }
    return true;
  }

  container.querySelector('#biz-step-1-next')?.addEventListener('click', () => {
    if (validateStep1()) goToStep(2);
  });
  container.querySelector('#biz-step-2-back')?.addEventListener('click', () => goToStep(1));
  container.querySelector('#biz-step-2-next')?.addEventListener('click', () => {
    if (validateStep2()) goToStep(3);
  });
  container.querySelector('#biz-step-3-back')?.addEventListener('click', () => goToStep(2));

  container.querySelector('#biz-reg-detect-gps')?.addEventListener('click', () => {
    if (!navigator.geolocation) {
      showToast('Browser geolocation is unavailable.', 'error');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (form.latitude) form.latitude.value = pos.coords.latitude.toFixed(6);
        if (form.longitude) form.longitude.value = pos.coords.longitude.toFixed(6);
        showToast('Store coordinates captured.', 'success');
      },
      () => {
        showToast('Unable to access GPS. You can set map pin later in Business Profile.', 'error');
      },
      {enableHighAccuracy: true, timeout: 8000},
    );
  });

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (currentStep === 1) {
      if (validateStep1()) goToStep(2);
      return;
    }
    if (currentStep === 2) {
      if (validateStep2()) goToStep(3);
      return;
    }

    if (feedback) feedback.textContent = '';

    const confirmPassword = form.confirmPassword.value;
    const latVal = form.latitude?.value?.trim();
    const lngVal = form.longitude?.value?.trim();
    const payload = {
      role: USER_ROLES.BUSINESS,
      fullName: form.fullName.value.trim(),
      businessName: form.businessName.value.trim(),
      email: form.email.value.trim(),
      contactPhone: form.contactPhone.value.trim(),
      category: form.category.value,
      fssaiLicenseNumber: form.fssaiLicenseNumber.value.trim() || null,
      streetAddress: form.streetAddress.value.trim(),
      neighborhood: form.neighborhood.value.trim(),
      city: form.city.value.trim(),
      state: form.state?.value?.trim() || DEFAULT_LAUNCH_CITY.state,
      country: DEFAULT_LAUNCH_CITY.country,
      postalCode: form.postalCode.value.trim() || null,
      latitude: latVal ? Number(latVal) : null,
      longitude: lngVal ? Number(lngVal) : null,
      description: form.description.value.trim() || null,
      password: form.password.value,
      confirmPassword,
    };

    if (!validateStep1()) {
      goToStep(1);
      return;
    }
    if (!validateStep2()) {
      goToStep(2);
      return;
    }
    if (!validateMinLength(payload.password, 8)) {
      if (feedback) feedback.textContent = 'Password must be at least 8 characters.';
      return;
    }
    if (payload.password !== confirmPassword) {
      if (feedback) feedback.textContent = 'Password and confirmation password must match.';
      return;
    }

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Submitting application...';

    try {
      const data = await apiPost('/api/auth/register', payload, {skipAuthClear: true});
      setSession({token: data.token, user: data.user, business: data.business || null});
      showToast('Business application submitted for admin review.');
      navigate('/business/dashboard', {replace: true});
    } catch (err) {
      if (feedback) feedback.textContent = formatAuthErrorMessage(err, 'Business registration failed.');
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Submit Business Application';
    }
  });
}

export function renderAdminLoginPage(container, {navigate}) {
  if (redirectIfAuthenticated(navigate)) return;
  container.innerHTML = `
    <section class="section page-enter auth-page-section">
      <div class="container auth-container form-stack" style="gap: 1.5rem;">
        <div class="auth-heading-block">
          <p class="section-kicker">Restricted Administration</p>
          <h1>Admin Portal Access</h1>
          <p class="section-subtitle">
            Authorized administrator sign-in for business approvals, city operations, support, and marketplace audits.
          </p>
        </div>

        ${renderDatabaseNotice()}

        <div id="admin-auth-card" class="surface-card panel-pad auth-card">
          <p class="section-subtitle">Checking administrator initialization status...</p>
        </div>
      </div>
    </section>
  `;

  loadAdminAuthMode(container.querySelector('#admin-auth-card'), navigate);
}

async function loadAdminAuthMode(cardEl, navigate) {
  if (!cardEl || !cardEl.isConnected) return;

  try {
    const status = await apiGet('/api/auth/admin/status', {skipAuthClear: true});
    if (!cardEl.isConnected) return;

    if (!status.adminExists) {
      if (!status.bootstrapKeyConfigured) {
        cardEl.innerHTML = `
          <div class="form-stack">
            <div class="notice-banner notice-banner--saffron" role="status">
              <h2 class="notice-title">Administrator Setup Key Required</h2>
              <p class="notice-body">
                No administrator account exists yet. Configure <code>ADMIN_BOOTSTRAP_KEY</code> in your server environment secrets and restart the server.
              </p>
            </div>
            <div>
              <a href="/" data-link class="btn btn-secondary">Return Home</a>
            </div>
          </div>
        `;
        return;
      }

      cardEl.innerHTML = `
        <form id="admin-setup-form" class="form-stack" novalidate>
          <div class="notice-banner notice-banner--sage">
            <h2 class="notice-title">Initial Administrator Setup</h2>
            <p class="notice-body">
              No administrator account exists yet. Complete this one-time setup with your server bootstrap key.
            </p>
          </div>

          <div class="field-group">
            <label for="admin-setup-name" class="field-label">Administrator full name</label>
            <input id="admin-setup-name" name="fullName" type="text" class="field-input" required />
          </div>

          <div class="field-group">
            <label for="admin-setup-email" class="field-label">Administrator email</label>
            <input id="admin-setup-email" name="email" type="email" class="field-input" required />
          </div>

          ${renderPasswordField({
            id: 'admin-setup-password',
            name: 'password',
            label: 'Password (minimum 10 characters)',
            autocomplete: 'new-password',
            required: true,
          })}

          ${renderPasswordField({
            id: 'admin-setup-key',
            name: 'bootstrapKey',
            label: 'Admin Bootstrap Key',
            autocomplete: 'off',
            required: true,
          })}

          <p id="admin-setup-error" class="field-error" aria-live="polite"></p>
          <button type="submit" id="admin-setup-submit" class="btn btn-primary">Create Initial Admin Account</button>
        </form>
      `;

      bindPasswordToggles(cardEl);

      const form = cardEl.querySelector('#admin-setup-form');
      const errorEl = cardEl.querySelector('#admin-setup-error');
      const submitBtn = cardEl.querySelector('#admin-setup-submit');

      form?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (errorEl) errorEl.textContent = '';
        const payload = {
          fullName: form.fullName.value.trim(),
          email: form.email.value.trim(),
          password: form.password.value,
          bootstrapKey: form.bootstrapKey ? form.bootstrapKey.value.trim() : '',
        };

        if (!validateMinLength(payload.fullName, 2) || !isValidEmailFormat(payload.email)) {
          if (errorEl) errorEl.textContent = 'Enter a valid full name and email.';
          return;
        }
        if (!validateMinLength(payload.password, 10)) {
          if (errorEl) errorEl.textContent = 'Admin password must be at least 10 characters.';
          return;
        }
        if (!payload.bootstrapKey) {
          if (errorEl) errorEl.textContent = 'Enter your server Admin Bootstrap Key.';
          return;
        }

        submitBtn?.setAttribute('disabled', 'true');
        if (submitBtn) submitBtn.textContent = 'Creating Admin...';
        try {
          const res = await apiPost('/api/auth/admin/setup', payload, {skipAuthClear: true});
          setSession({token: res.token, user: res.user, business: null});
          showToast('Administrator account created.');
          navigate('/admin/dashboard', {replace: true});
        } catch (err) {
          if (errorEl) errorEl.textContent = formatAuthErrorMessage(err, 'Admin setup failed.');
          submitBtn?.removeAttribute('disabled');
          if (submitBtn) submitBtn.textContent = 'Create Initial Admin Account';
        }
      });
      return;
    }

    cardEl.innerHTML = `
      <form id="admin-login-form" class="form-stack" novalidate>
        <div class="field-group">
          <label for="admin-email" class="field-label">Administrator email</label>
          <input id="admin-email" name="email" type="email" class="field-input" autocomplete="email" required />
        </div>

        ${renderPasswordField({
          id: 'admin-password',
          name: 'password',
          label: 'Password',
          autocomplete: 'current-password',
          required: true,
        })}

        <p id="admin-login-error" class="field-error" aria-live="polite"></p>
        <button type="submit" id="admin-login-submit" class="btn btn-primary" style="width: 100%;">Sign In to Admin Portal</button>
        <div class="auth-card-footer">
          <span class="field-hint">
            Customer or Business user? <a href="/signin" data-link class="text-link" style="min-height: auto;">Standard Sign In</a>
          </span>
          <a href="/get-started" data-link class="text-link" style="min-height: auto;">Get Started</a>
        </div>
      </form>
    `;

    bindPasswordToggles(cardEl);

    const form = cardEl.querySelector('#admin-login-form');
    const errorEl = cardEl.querySelector('#admin-login-error');
    const submitBtn = cardEl.querySelector('#admin-login-submit');

    form?.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (errorEl) errorEl.textContent = '';

      const email = form.email.value.trim();
      const password = form.password.value;

      if (!isValidEmailFormat(email) || !password) {
        if (errorEl) errorEl.textContent = 'Email and password are required.';
        return;
      }

      submitBtn?.setAttribute('disabled', 'true');
      if (submitBtn) submitBtn.textContent = 'Signing in...';
      try {
        const res = await apiPost(
          '/api/auth/login',
          {email, password, expectedRole: USER_ROLES.ADMIN},
          {skipAuthClear: true},
        );
        setSession({token: res.token, user: res.user, business: null});
        showToast('Signed in as Administrator.');
        navigate('/admin/dashboard', {replace: true});
      } catch (err) {
        if (errorEl) errorEl.textContent = formatAuthErrorMessage(err, 'Admin sign in failed.');
        submitBtn?.removeAttribute('disabled');
        if (submitBtn) submitBtn.textContent = 'Sign In to Admin Portal';
      }
    });
  } catch (err) {
    if (!cardEl.isConnected) return;
    cardEl.innerHTML = `
      <div class="form-stack">
        <p class="field-error">${escapeHtml(formatAuthErrorMessage(err, 'Unable to verify admin status right now.'))}</p>
      </div>
    `;
  }
}
