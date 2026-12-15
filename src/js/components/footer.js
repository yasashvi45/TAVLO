import {USER_ROLES} from '../../../shared/constants.js';
import {LAYOUT_TYPES, isWorkspaceLayout, resolveRouteLayout} from '../layouts/appLayout.js';
import {getAppState} from '../services/authState.js';

export function unmountFooter(container) {
  if (!container) return;
  container.innerHTML = '';
  container.hidden = true;
}

function renderAuthFooter(container, currentYear) {
  container.hidden = false;
  container.innerHTML = `
    <div class="container">
      <div class="auth-footer-bar">
        <div class="auth-footer-brand">
          <a href="/" data-link class="footer-brand">TAVLO</a>
          <span class="auth-footer-copy">&copy; ${currentYear} TAVLO. Good food deserves a second chance.</span>
        </div>
        <nav class="auth-footer-links" aria-label="Legal and support">
          <a href="/help" data-link class="footer-link">Help and Support</a>
          <a href="/privacy" data-link class="footer-link">Privacy Policy</a>
          <a href="/terms" data-link class="footer-link">Terms and Conditions</a>
        </nav>
      </div>
    </div>
  `;
}

export function renderFooter(container, currentPath = '', {layoutType} = {}) {
  if (!container) return;

  const resolvedLayout = layoutType || resolveRouteLayout(currentPath);
  if (isWorkspaceLayout(resolvedLayout)) {
    unmountFooter(container);
    return;
  }

  const currentYear = new Date().getFullYear();

  if (resolvedLayout === LAYOUT_TYPES.AUTH || resolvedLayout === LAYOUT_TYPES.GET_STARTED) {
    renderAuthFooter(container, currentYear);
    return;
  }

  container.hidden = false;

  if (resolvedLayout === LAYOUT_TYPES.MARKETING) {
    container.innerHTML = `
      <div class="container">
        <div class="footer-grid footer-grid--editorial">
          <div>
            <a href="/" data-link class="footer-brand">TAVLO</a>
            <p class="footer-tagline">Good food deserves a second chance.</p>
            <p class="footer-summary">
              Connecting approved bakeries, restaurants, dairies, and neighborhood grocers with customers for scheduled surplus food pickup.
            </p>
          </div>

          <div>
            <h2 class="footer-heading">TAVLO</h2>
            <ul class="footer-links">
              <li><a href="/#our-story" data-link class="footer-link">About TAVLO</a></li>
              <li><a href="/contact" data-link class="footer-link">Contact</a></li>
              <li><a href="/help" data-link class="footer-link">Help and Support</a></li>
            </ul>
          </div>

          <div>
            <h2 class="footer-heading">Legal</h2>
            <ul class="footer-links">
              <li><a href="/privacy" data-link class="footer-link">Privacy Policy</a></li>
              <li><a href="/terms" data-link class="footer-link">Terms and Conditions</a></li>
            </ul>
          </div>

          <div>
            <h2 class="footer-heading">Get Involved</h2>
            <ul class="footer-links">
              <li><a href="/get-started" data-link class="footer-link">Get Started</a></li>
              <li><a href="/register/business" data-link class="footer-link">Business Registration</a></li>
              <li><a href="/signin" data-link class="footer-link">Sign In</a></li>
            </ul>
          </div>
        </div>

        <div class="footer-bottom">
          <span>&copy; ${currentYear} TAVLO. All rights reserved.</span>
          <span>Local surplus food discovery &amp; verified pickup.</span>
        </div>
      </div>
    `;
    return;
  }

  const {user, demoSession} = getAppState();
  const effectiveRole = demoSession?.isDemo ? demoSession.role : user?.role;

  const thirdColumn =
    effectiveRole === USER_ROLES.CUSTOMER
      ? `
        <div>
          <h2 class="footer-heading">${demoSession?.isDemo ? 'Customer Demo' : 'Customer Portal'}</h2>
          <ul class="footer-links">
            <li><a href="/customer/dashboard" data-link class="footer-link">Dashboard</a></li>
            <li><a href="/customer/orders" data-link class="footer-link">My Orders</a></li>
            <li><a href="/customer/points" data-link class="footer-link">TAVLO Points</a></li>
            <li><a href="/customer/saved" data-link class="footer-link">Saved Items</a></li>
          </ul>
        </div>
      `
      : effectiveRole === USER_ROLES.BUSINESS
        ? `
          <div>
            <h2 class="footer-heading">${demoSession?.isDemo ? 'Business Demo' : 'Business Portal'}</h2>
            <ul class="footer-links">
              <li><a href="/business/dashboard" data-link class="footer-link">Dashboard</a></li>
              <li><a href="/business/food" data-link class="footer-link">Food Listings</a></li>
              <li><a href="/business/orders" data-link class="footer-link">Orders</a></li>
              <li><a href="/business/analytics" data-link class="footer-link">Analytics</a></li>
            </ul>
          </div>
        `
        : effectiveRole === USER_ROLES.ADMIN
          ? `
            <div>
              <h2 class="footer-heading">${demoSession?.isDemo ? 'Admin Demo' : 'Admin Portal'}</h2>
              <ul class="footer-links">
                <li><a href="/admin/dashboard" data-link class="footer-link">Overview</a></li>
                <li><a href="/admin/approvals" data-link class="footer-link">Business Verification</a></li>
                <li><a href="/admin/listings" data-link class="footer-link">Food Listings</a></li>
                <li><a href="/admin/analytics" data-link class="footer-link">Analytics</a></li>
              </ul>
            </div>
          `
          : `
            <div>
              <h2 class="footer-heading">Join TAVLO</h2>
              <ul class="footer-links">
                <li><a href="/get-started" data-link class="footer-link">Get Started</a></li>
                <li><a href="/register/customer" data-link class="footer-link">Customer Sign Up</a></li>
                <li><a href="/register/business" data-link class="footer-link">Business Registration</a></li>
                <li><a href="/signin" data-link class="footer-link">Sign In</a></li>
              </ul>
            </div>
          `;

  container.innerHTML = `
    <div class="container">
      <div class="footer-grid">
        <div>
          <a href="/" data-link class="footer-brand">TAVLO</a>
          <p class="footer-tagline">Good Food. New Value.</p>
          <p class="footer-summary">
            Connecting approved local bakeries, grocers, and kitchens with neighbors to rescue fresh end-of-day surplus food through verified pickup codes.
          </p>
        </div>

        <div>
          <h2 class="footer-heading">Explore &amp; Info</h2>
          <ul class="footer-links">
            <li><a href="/#our-story" data-link class="footer-link">About TAVLO</a></li>
            <li><a href="/explore" data-link class="footer-link">Explore Food</a></li>
            <li><a href="/nearby-stores" data-link class="footer-link">Nearby Stores</a></li>
            <li><a href="/for-businesses" data-link class="footer-link">For Businesses</a></li>
          </ul>
        </div>

        ${thirdColumn}

        <div>
          <h2 class="footer-heading">Support &amp; Legal</h2>
          <ul class="footer-links">
            <li><a href="/contact" data-link class="footer-link">Contact</a></li>
            <li><a href="/help" data-link class="footer-link">Help and Support</a></li>
            <li><a href="/privacy" data-link class="footer-link">Privacy Policy</a></li>
            <li><a href="/terms" data-link class="footer-link">Terms and Conditions</a></li>
          </ul>
        </div>
      </div>

      <div class="footer-bottom">
        <span>&copy; ${currentYear} TAVLO. All rights reserved.</span>
        <span>Surplus food marketplace with verified neighborhood pickup.</span>
      </div>
    </div>
  `;
}
