import {USER_ROLES} from '../../../shared/constants.js';
import {renderDatabaseNotice} from '../components/pageShell.js';
import {MEDIA_ASSETS_SPECS, renderResponsivePicture} from '../data/mediaAssets.js';
import {getAppState} from '../services/authState.js';
import {bindImageFallbacks} from '../utils/dom.js';

export function renderForBusinessesPage(container) {
  const {user} = getAppState();
  const isBusiness = user?.role === USER_ROLES.BUSINESS;

  container.innerHTML = `
    <section class="section page-enter">
      <div class="container form-stack" style="gap: 2rem;">
        <div class="page-header-block" style="margin-bottom: 0;">
          <p class="section-kicker">Partner Onboarding</p>
          <h1>For Food Businesses</h1>
          <p class="section-subtitle">
            Turn safe end-of-day surplus food into recovered revenue while serving your local neighborhood.
          </p>
        </div>

        ${renderDatabaseNotice()}

        <div class="partner-band surface-dark">
          <div class="partner-band-copy">
            <h2>Built for bakeries, grocers, cafes, and kitchens</h2>
            <p>
              Register your business profile with kitchen address and optional FSSAI details. Once reviewed and approved by TAVLO admin, publish daily surplus parcels and verify customer pickup codes at the counter.
            </p>
            <div class="hero-actions">
              ${
                isBusiness
                  ? `<a href="/business/dashboard" data-link class="btn btn-saffron">Open Business Workspace</a>`
                  : `<a href="/register/business" data-link class="btn btn-saffron">Register Business Account</a>
                     <a href="/signin" data-link class="btn btn-ghost-dark">Partner Sign In</a>`
              }
            </div>
          </div>

          <div class="partner-band-media">
            ${renderResponsivePicture(MEDIA_ASSETS_SPECS.partnerCounter, {
              alt: 'Indian tiffin, bakery, and kitchen pickup counter with eco-kraft surplus meal boxes',
              sizes: '(min-width: 960px) 48vw, 100vw',
              priority: false,
              fallbackTitle: 'TAVLO Partner Counter',
            })}
          </div>
        </div>

        <div class="steps-grid">
          <article class="step-block">
            <span class="step-number tabular-nums">01</span>
            <h2 class="step-title">Submit business details</h2>
            <p class="step-text">
              Create a Business account with your kitchen address, food category, contact phone, and optional FSSAI license number.
            </p>
          </article>

          <article class="step-block">
            <span class="step-number tabular-nums">02</span>
            <h2 class="step-title">Admin approval review</h2>
            <p class="step-text">
              TAVLO administrators review every application so customers can reserve with confidence.
            </p>
          </article>

          <article class="step-block">
            <span class="step-number tabular-nums">03</span>
            <h2 class="step-title">Publish &amp; verify pickups</h2>
            <p class="step-text">
              Publish surplus parcels with allergen details, track incoming reservations, and validate single-use pickup codes at handoff.
            </p>
          </article>
        </div>
      </div>
    </section>
  `;

  bindImageFallbacks(container);
}
