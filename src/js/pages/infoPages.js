import {USER_ROLES} from '../../../shared/constants.js';
import {getAppState} from '../services/authState.js';
import {escapeHtml} from '../utils/dom.js';

export function renderInfoPage(container, {page}) {
  const {user, demoSession} = getAppState();
  const isDemo = Boolean(demoSession?.isDemo);
  const effectiveRole = isDemo ? demoSession.role : user?.role;
  const hasSupportAccess = Boolean(user || isDemo);
  const supportHref =
    effectiveRole === USER_ROLES.BUSINESS
      ? '/business/support'
      : effectiveRole === USER_ROLES.CUSTOMER
        ? '/customer/support'
        : effectiveRole === USER_ROLES.ADMIN
          ? '/admin/support'
          : '/signin';

  const pages = {
    contact: {
      kicker: 'Get in Touch',
      title: 'Contact TAVLO',
      lead: 'Reach our operations team for marketplace inquiries, local store onboarding, or pickup support.',
      sections: [
        {
          heading: 'Partner & Merchant Onboarding',
          body: 'Bakeries, restaurants, sweet shops, dairies, and grocery counters interested in listing daily surplus food can apply directly through our online Business Registration flow.',
          link: {href: '/register/business', label: 'Start Business Registration'},
        },
        {
          heading: 'Customer & Order Assistance',
          body: 'Signed-in customers and approved businesses can open and track support tickets directly inside their TAVLO workspace so order numbers and pickup codes are linked automatically.',
          link: {
            href: supportHref,
            label: hasSupportAccess ? 'Open In-App Support Desk' : 'Sign In for Support Desk',
          },
        },
        {
          heading: 'General Correspondence',
          body: 'TAVLO operates in launched service areas starting with Rajahmundry, Andhra Pradesh. Use the built-in Support Desk or Business Onboarding workflow for verified response tracking.',
        },
      ],
    },
    help: {
      kicker: 'Help & Support',
      title: 'How TAVLO Pickup & Support Work',
      lead: 'Guidance on reserving surplus parcels, verifying TVL pickup codes, and resolving order questions.',
      sections: [
        {
          heading: '1. Reserving & Paying at Pickup',
          body: 'Browse available parcels on Explore Food, reserve your chosen portions, and receive a unique TVL pickup code. Orders are paid at the partner store counter upon verification and collection.',
        },
        {
          heading: '2. Inside Pickup Windows',
          body: 'Each listing defines a clear pickup window. Please arrive within the stated collection hours and share your TVL pickup code with store staff so they can complete your order.',
        },
        {
          heading: '3. Account Support Tickets',
          body: 'If an item is unavailable or a pickup window changes, signed-in users can file a support ticket linked directly to their order ID inside their Customer or Business Support tab.',
          link: {
            href: supportHref,
            label: hasSupportAccess ? 'Go to Support Tickets' : 'Sign In to Open Support',
          },
        },
      ],
    },
    privacy: {
      kicker: 'Legal & Data',
      title: 'Privacy Policy',
      lead: 'How TAVLO handles account credentials, location selection, and pickup records.',
      sections: [
        {
          heading: 'Information Collected',
          body: 'When you register a Customer or Business account, TAVLO stores your name, email address, phone number, city/area preference, and—for businesses—kitchen location coordinates and submitted verification records.',
        },
        {
          heading: 'How Information Is Used',
          body: 'Account and reservation details are used strictly to display nearby eligible offers, generate single-use TVL pickup codes, coordinate store fulfillment, and handle support tickets.',
        },
        {
          heading: 'Session Cookies & Access Control',
          body: 'Authentication relies on signed HttpOnly session cookies and role-based access rules separating Customer, Business, and Administrator workspaces.',
        },
      ],
    },
    terms: {
      kicker: 'Marketplace Guidelines',
      title: 'Terms and Conditions',
      lead: 'Core terms governing surplus food listings, reservations, and counter pickup on TAVLO.',
      sections: [
        {
          heading: 'Suitable Surplus Listings Only',
          body: 'Participating food businesses must list only wholesome, safe, unspoiled surplus food with accurate preparation notes, allergen declarations, quantities, and pickup windows.',
        },
        {
          heading: 'Reservations & Collection',
          body: 'Reservations hold inventory for the stated pickup window and must be collected by presenting the matching TVL pickup code and settling payment at the counter.',
        },
        {
          heading: 'Partner Verification',
          body: 'Business accounts undergo TAVLO administrative review prior to publishing live offers. TAVLO reserves the right to pause listings or suspend non-compliant accounts.',
        },
      ],
    },
  };

  const doc = pages[page] || pages.help;

  container.innerHTML = `
    <section class="section page-enter">
      <div class="container form-stack" style="max-width: 820px; gap: 2rem;">
        <div class="page-header-block" style="margin-bottom: 0;">
          <p class="section-kicker">${escapeHtml(doc.kicker)}</p>
          <h1>${escapeHtml(doc.title)}</h1>
          <p class="section-subtitle">${escapeHtml(doc.lead)}</p>
        </div>

        <div class="info-doc-list">
          ${doc.sections
            .map(
              (sec) => `
                <article class="info-doc-item">
                  <h2>${escapeHtml(sec.heading)}</h2>
                  <p>${escapeHtml(sec.body)}</p>
                  ${
                    sec.link
                      ? `<div><a href="${escapeHtml(sec.link.href)}" data-link class="text-link">${escapeHtml(sec.link.label)}</a></div>`
                      : ''
                  }
                </article>
              `,
            )
            .join('')}
        </div>

        <div style="display:flex; flex-wrap:wrap; gap:1rem; padding-top:0.5rem;">
          <a href="/" data-link class="btn btn-secondary">Back to Home</a>
          <a href="/explore" data-link class="btn btn-primary">Discover Surplus Food</a>
        </div>
      </div>
    </section>
  `;
}
