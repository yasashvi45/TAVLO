import {MEDIA_ASSETS_SPECS, renderResponsivePicture} from '../data/mediaAssets.js';
import {apiGet} from '../services/apiClient.js';
import {fetchWithCache} from '../services/dataCache.js';
import {loadCityCoverage} from '../services/locationState.js';
import {animateStatCounters, initScrollReveals, observeElementOnce} from '../utils/animations.js';
import {bindImageFallbacks, escapeHtml} from '../utils/dom.js';

const FAQ_ITEMS = [
  {
    id: 'what-is-tavlo',
    question: 'What is TAVLO?',
    answer:
      'TAVLO is a local surplus-food marketplace connecting restaurants, bakeries, sweet shops, dairies, and grocers with nearby customers who want quality unsold food at reduced prices for scheduled in-store pickup.',
  },
  {
    id: 'why-reduced-prices',
    question: 'Why is food offered at reduced prices?',
    answer:
      'Food businesses prepare fresh meals, loaves, snacks, and produce batches each day to keep shelves stocked. When closing time approaches and items remain unsold, offering them at a reduced price helps businesses recover costs while giving customers fair value.',
  },
  {
    id: 'food-safety',
    question: 'Is the food safe?',
    answer:
      'Only suitable, wholesome surplus food within its safe consumption window is eligible. Every listing displays preparation context, ingredients, allergens, dietary labels, storage instructions, and clear pickup hours, and businesses must be reviewed before publishing.',
  },
  {
    id: 'how-reservation-works',
    question: 'How does reservation work?',
    answer:
      'Visit Explore Food, choose a parcel from a local business, select your quantity, and confirm your reservation online. Inventory is held for you during that listing’s active pickup window.',
  },
  {
    id: 'when-customers-pay',
    question: 'When do customers pay?',
    answer:
      'TAVLO uses Pay at Pickup. You reserve your parcel online and pay the partner store directly at the counter when you collect your order.',
  },
  {
    id: 'how-pickup-codes-work',
    question: 'How do pickup codes work?',
    answer:
      'Each confirmed order generates a unique single-use TVL pickup code. Show that code to store staff during the collection window so they can verify your order and hand over your parcel.',
  },
  {
    id: 'how-businesses-join',
    question: 'How can a business join?',
    answer:
      'Select Partner with TAVLO to complete Business Registration with your store details, location coordinates, and compliance documents. Once reviewed and approved, you can publish daily surplus offers and manage pickups from the Business Workspace.',
  },
];

export function renderHomePage(container) {
  container.innerHTML = `
    <div class="landing-root">
      <!-- Section 1: Hero & Brand Story -->
      <section id="our-story" class="landing-hero landing-section--cream editorial-anchor">
        <div class="container">
          <div class="landing-hero-grid">
            <div class="landing-hero-copy">
              <p id="home-coverage-kicker" class="landing-hero-kicker hero-anim-kicker">
                Neighborhood Surplus Food Network
              </p>
              <h1 class="landing-hero-title hero-anim-title">Good food deserves a second chance.</h1>
              <p class="landing-hero-lead hero-anim-lead">
                TAVLO connects local bakeries, restaurants, dairies, and neighborhood grocers with people nearby to reserve quality daily surplus food before closing—honest value for households, recovered revenue for kitchens, and less avoidable waste.
              </p>
              <div class="landing-hero-actions hero-anim-actions">
                <a href="/explore" data-link class="btn btn-primary">Discover Surplus Food</a>
                <a href="/register/business" data-link class="btn btn-secondary">Partner with TAVLO</a>
              </div>
            </div>

            <div class="landing-hero-media hero-media-reveal">
              ${renderResponsivePicture(MEDIA_ASSETS_SPECS.editorialHero, {
                alt: 'Warm South Indian culinary table with copper handi biryani, masala dosa on banana leaf, curries, and artisan loaves in morning light',
                sizes: '(min-width: 960px) 48vw, 100vw',
                priority: true,
                fallbackTitle: 'TAVLO Surplus Food Marketplace',
              })}
            </div>
          </div>

          <div class="landing-hero-pillars" aria-label="Core TAVLO principles">
            <div class="hero-pillar-reveal" style="--stagger-index: 0;">
              <h2 class="landing-pillar-title">Verified local businesses</h2>
              <p class="landing-pillar-desc">
                Every partner kitchen, bakery, and food store is reviewed by TAVLO before publishing offers.
              </p>
            </div>
            <div class="hero-pillar-reveal" style="--stagger-index: 1;">
              <h2 class="landing-pillar-title">Scheduled counter pickup</h2>
              <p class="landing-pillar-desc">
                Clear pickup hours let neighbors collect fresh unsold food directly from local counters.
              </p>
            </div>
            <div class="hero-pillar-reveal" style="--stagger-index: 2;">
              <h2 class="landing-pillar-title">Pay at collection</h2>
              <p class="landing-pillar-desc">
                Reserve online with a single-use TVL pickup code and pay at the store upon handoff.
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 2: The Problem -->
      <section id="the-problem" class="landing-section landing-section--paper editorial-anchor">
        <div class="container">
          <div class="story-split">
            <div class="story-split-media" data-reveal="left">
              <div class="editorial-media-frame">
                ${renderResponsivePicture(MEDIA_ASSETS_SPECS.eveningBakerySurplus, {
                  alt: 'Neighborhood Indian bakery display counter near closing time with trays of freshly baked aloo puffs, milk bread, and savories',
                  sizes: '(min-width: 920px) 45vw, 100vw',
                  priority: false,
                  fallbackTitle: 'Closing-Hour Kitchen Surplus',
                })}
              </div>
              <p class="editorial-caption">
                Freshly baked batches and prepared dishes often remain unsold simply because closing time arrives before walk-in demand finishes.
              </p>
            </div>

            <div class="story-split-copy" data-reveal="right">
              <p class="editorial-kicker">The Problem</p>
              <h2 class="editorial-heading">Good food goes unsold every evening—not because it lacks quality, but because timing is hard to predict.</h2>
              <p class="editorial-prose">
                Local kitchens, bakeries, and grocers must prepare enough inventory early in the day to serve every neighbor who walks in. Yet daily foot traffic shifts with weather, local schedules, and seasons.
              </p>

              <div class="editorial-points" data-reveal-stagger>
                <div class="editorial-point-row">
                  <h3 class="editorial-point-title">Prepared ahead of uncertain demand</h3>
                  <p class="editorial-point-text">
                    Small food businesses have to bake loaves, simmer curries, and stock perishables before knowing exact evening turnout.
                  </p>
                </div>
                <div class="editorial-point-row">
                  <h3 class="editorial-point-title">Wholesome food left at closing</h3>
                  <p class="editorial-point-text">
                    By the final hours of service, perfectly good portions often remain behind the counter with no simple way to notify nearby shoppers.
                  </p>
                </div>
                <div class="editorial-point-row">
                  <h3 class="editorial-point-title">A missed local connection</h3>
                  <p class="editorial-point-text">
                    Neighbors nearby would gladly buy that same food at a reduced price—if they could see what is available before doors close.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 3: The TAVLO Idea -->
      <section id="the-tavlo-idea" class="landing-section landing-section--cream editorial-anchor">
        <div class="container">
          <div class="story-split story-split--media-right">
            <div class="story-split-media" data-reveal="right">
              <div class="editorial-media-pair" data-reveal-stagger>
                <div>
                  <div class="editorial-media-frame">
                    ${renderResponsivePicture(MEDIA_ASSETS_SPECS.andhraMeals, {
                      alt: 'Prepared South Indian biryani, curries, pappu, and crisp dosa served on earthen stone',
                      sizes: '(min-width: 920px) 22vw, 46vw',
                      priority: false,
                      fallbackTitle: 'Prepared Meals & Tiffins',
                    })}
                  </div>
                  <p class="editorial-caption">Prepared meals, tiffins &amp; curries</p>
                </div>
                <div>
                  <div class="editorial-media-frame">
                    ${renderResponsivePicture(MEDIA_ASSETS_SPECS.indianBakery, {
                      alt: 'Fresh Indian bakery aloo puffs, khari, milk bread, sponge pastry, and biscuits',
                      sizes: '(min-width: 920px) 22vw, 46vw',
                      priority: false,
                      fallbackTitle: 'Neighborhood Bakery Bakes',
                    })}
                  </div>
                  <p class="editorial-caption">Bakery loaves, puffs &amp; biscuits</p>
                </div>
              </div>
            </div>

            <div class="story-split-copy" data-reveal="left">
              <p class="editorial-kicker">The TAVLO Idea</p>
              <h2 class="editorial-heading">A practical local marketplace for daily food surplus—fair commerce, not charity.</h2>
              <p class="editorial-prose">
                TAVLO gives independent restaurants, bakeries, dairies, sweet shops, and grocery counters a structured way to offer suitable end-of-day food at reduced prices directly to nearby residents.
              </p>
              <p class="editorial-prose">
                Customers discover trusted neighborhood kitchens at everyday prices, businesses recover value from food they worked hard to prepare, and serviceable food reaches dining tables instead of going to waste.
              </p>
              <div style="padding-top: 0.25rem;">
                <a href="/explore" data-link class="text-link">Browse live marketplace offers</a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 4: How TAVLO Works -->
      <section id="how-it-works" class="landing-section landing-section--paper editorial-anchor">
        <div class="container">
          <div class="section-header" style="margin-bottom: 0;" data-reveal>
            <p class="editorial-kicker">How TAVLO Works</p>
            <h2 class="editorial-heading">Three clear steps from kitchen surplus to counter collection.</h2>
            <p class="editorial-prose">
              Every step is designed around predictable pickup hours, clear pricing, and verified store handoff.
            </p>
          </div>

          <div class="how-steps-connector" aria-hidden="true" data-reveal="line">
            <div class="how-steps-track"><div class="how-steps-track-fill"></div></div>
            <span class="how-steps-node tabular-nums">01</span>
            <span class="how-steps-node tabular-nums">02</span>
            <span class="how-steps-node tabular-nums">03</span>
          </div>

          <div class="how-steps-grid" data-reveal-stagger>
            <article class="how-step-item">
              <div class="how-step-meta">
                <span class="tabular-nums">Step 01</span>
                <span class="how-step-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
                    <path d="M3 9l9-6 9 6v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
                    <path d="M9 22V12h6v10"/>
                  </svg>
                </span>
              </div>
              <h3 class="how-step-title">Businesses list suitable surplus food</h3>
              <p class="how-step-body">
                Approved partners publish available portions with exact quantity, reduced surplus price, dietary notes, allergens, and a scheduled pickup window.
              </p>
            </article>

            <article class="how-step-item">
              <div class="how-step-meta">
                <span class="tabular-nums">Step 02</span>
                <span class="how-step-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
                    <rect x="3" y="4" width="18" height="18" rx="2"/>
                    <line x1="16" y1="2" x2="16" y2="6"/>
                    <line x1="8" y1="2" x2="8" y2="6"/>
                    <line x1="3" y1="10" x2="21" y2="10"/>
                  </svg>
                </span>
              </div>
              <h3 class="how-step-title">Customers discover and reserve offers</h3>
              <p class="how-step-body">
                Neighbors explore nearby stores and available parcels, add items to their pickup reservation, and receive instant confirmation with a unique TVL pickup code.
              </p>
            </article>

            <article class="how-step-item">
              <div class="how-step-meta">
                <span class="tabular-nums">Step 03</span>
                <span class="how-step-icon" aria-hidden="true">
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85">
                    <path d="M20 6L9 17l-5-5"/>
                  </svg>
                </span>
              </div>
              <h3 class="how-step-title">Verify pickup and pay at collection</h3>
              <p class="how-step-body">
                Customers arrive during the collection window, present their single-use TVL code for staff verification, and settle payment directly at the store counter.
              </p>
            </article>
          </div>
        </div>
      </section>

      <!-- Section 5: Why TAVLO -->
      <section id="why-tavlo" class="landing-section landing-section--cream editorial-anchor">
        <div class="container">
          <div class="section-header" style="margin-bottom: 0;" data-reveal>
            <p class="editorial-kicker">Why TAVLO</p>
            <h2 class="editorial-heading">Shared practical value for customers, food businesses, and neighborhoods.</h2>
          </div>

          <div class="why-grid" data-reveal-stagger>
            <article class="why-column">
              <p class="why-audience">For Customers</p>
              <h3 class="why-title">Quality local food at fair prices</h3>
              <ul class="why-list">
                <li>Save meaningfully on fresh bakery boxes, meals, dairy packs, and produce from kitchens in your area.</li>
                <li>See exact pickup hours, ingredients, and allergen disclosures before reserving.</li>
                <li>Pick up directly at the store counter with no surprise delivery markups.</li>
              </ul>
            </article>

            <article class="why-column">
              <p class="why-audience">For Businesses</p>
              <h3 class="why-title">Recover value from unsold inventory</h3>
              <ul class="why-list">
                <li>Convert suitable unsold food into recovered daily revenue instead of end-of-day loss.</li>
                <li>Stay in full control of available quantity, pricing, pack sizes, and pickup windows.</li>
                <li>Introduce new local walk-in customers to your kitchen’s quality and craft.</li>
              </ul>
            </article>

            <article class="why-column">
              <p class="why-audience">For Communities</p>
              <h3 class="why-title">Responsible consumption close to home</h3>
              <ul class="why-list">
                <li>Keep edible, freshly prepared food circulating within the same neighborhood where it was made.</li>
                <li>Support independent local bakeries, sweet shops, and kitchens directly.</li>
                <li>Encourage thoughtful daily habits around valuing prepared food.</li>
              </ul>
            </article>
          </div>
        </div>
      </section>

      <!-- Section 6: Food Safety and Trust -->
      <section id="food-safety" class="landing-section landing-section--paper editorial-anchor">
        <div class="container">
          <div class="story-split">
            <div class="story-split-media" data-reveal="left">
              <div class="editorial-media-frame">
                ${renderResponsivePicture(MEDIA_ASSETS_SPECS.indianProduce, {
                  alt: 'Fresh Indian vegetables, bananas, mangoes, rice, pulses, and spices prepared in a clean local market setting',
                  sizes: '(min-width: 920px) 45vw, 100vw',
                  priority: false,
                  fallbackTitle: 'Food Safety & Transparency',
                })}
              </div>
              <p class="editorial-caption">
                Only suitable, fresh, unspoiled food within safe consumption windows is permitted on TAVLO.
              </p>
            </div>

            <div class="story-split-copy" data-reveal="right">
              <p class="editorial-kicker">Food Safety and Trust</p>
              <h2 class="editorial-heading">Clear food standards built into every listing and pickup.</h2>
              <p class="editorial-prose">
                Surplus never means compromised safety. Expired or spoiled food is strictly prohibited; TAVLO structures every offer around clear handling and verification rules.
              </p>

              <div class="trust-spec-list" data-reveal-stagger>
                <div class="trust-spec-row">
                  <span class="trust-spec-label">Clear pickup windows</span>
                  <span class="trust-spec-detail">Each parcel specifies exact collection start and end times and closes automatically when its window ends.</span>
                </div>
                <div class="trust-spec-row">
                  <span class="trust-spec-label">Use-by &amp; storage info</span>
                  <span class="trust-spec-detail">Businesses declare preparation timing, best-before context, ingredients, dietary labels, and allergen notes upfront.</span>
                </div>
                <div class="trust-spec-row">
                  <span class="trust-spec-label">Verified businesses</span>
                  <span class="trust-spec-detail">Stores submit business identity, address coordinates, and FSSAI or trade verification records for review prior to publishing.</span>
                </div>
                <div class="trust-spec-row">
                  <span class="trust-spec-label">Reservation certainty</span>
                  <span class="trust-spec-detail">Confirmed reservations hold specific inventory quantities so customers do not travel for unavailable stock.</span>
                </div>
                <div class="trust-spec-row">
                  <span class="trust-spec-label">Pickup code verification</span>
                  <span class="trust-spec-detail">A single-use TVL code is checked by store staff at collection so every order is handed to the rightful customer.</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 7: Our Impact -->
      <section id="our-impact" class="landing-section landing-section--cream editorial-anchor">
        <div class="container">
          <div id="impact-surface-box" class="landing-impact-surface" data-reveal="scale">
            <div class="landing-impact-header">
              <p class="editorial-kicker" style="color: var(--color-saffron);">Our Impact</p>
              <h2 id="impact-heading">Measured honestly from real neighborhood pickups.</h2>
              <p id="impact-status-note">
                Checking live platform records for completed pickups, collected portions, and participating verified businesses...
              </p>
            </div>

            <div class="landing-impact-metrics" id="home-impact-stats" data-reveal-stagger>
              <div>
                <p class="landing-impact-value tabular-nums" data-stat="completedPickups" data-count-target="0">&mdash;</p>
                <p class="landing-impact-label">Completed Pickups</p>
                <p class="landing-impact-caption" data-caption="completedPickups">
                  Counted strictly when store staff verify a TVL pickup code at collection.
                </p>
              </div>
              <div>
                <p class="landing-impact-value tabular-nums" data-stat="portionsRescued" data-count-target="0">&mdash;</p>
                <p class="landing-impact-label">Food Portions Collected</p>
                <p class="landing-impact-caption" data-caption="portionsRescued">
                  Total parcels and units actually collected across verified orders.
                </p>
              </div>
              <div>
                <p class="landing-impact-value tabular-nums" data-stat="approvedBusinesses" data-count-target="0">&mdash;</p>
                <p class="landing-impact-label">Participating Verified Businesses</p>
                <p class="landing-impact-caption" data-caption="approvedBusinesses">
                  Approved local food partners onboarded onto TAVLO (excluding sandbox demos).
                </p>
              </div>
            </div>

            <p id="impact-methodology-note" class="landing-impact-footnote">
              TAVLO reports only verified database totals and never inflates metrics with simulated demo orders or estimated environmental claims.
            </p>
          </div>
        </div>
      </section>

      <!-- Section 8: For Businesses -->
      <section id="for-businesses-section" class="landing-section landing-section--paper editorial-anchor">
        <div class="container">
          <div class="story-split story-split--media-right">
            <div class="story-split-media" data-reveal="right">
              <div class="editorial-media-frame">
                ${renderResponsivePicture(MEDIA_ASSETS_SPECS.pickupCounterHandoff, {
                  alt: 'Store owner handing neatly packed kraft takeaway boxes and stainless steel tiffin across a stone pickup counter to a local customer',
                  sizes: '(min-width: 920px) 46vw, 100vw',
                  priority: false,
                  fallbackTitle: 'For Food Businesses on TAVLO',
                })}
              </div>
            </div>

            <div class="story-split-copy" data-reveal="left">
              <p class="editorial-kicker">For Businesses</p>
              <h2 class="editorial-heading">Simple end-of-day surplus management built for busy kitchens.</h2>
              <p class="editorial-prose">
                Whether you run a bakery, sweet shop, restaurant, dairy counter, or grocery store, TAVLO fits smoothly into closing operations without disrupting regular service.
              </p>

              <div class="business-workflow-list" data-reveal-stagger>
                <div class="business-workflow-item">
                  <strong>1. Join &amp; verify once</strong>
                  <span>Create a Business account, pin your pickup address, and upload compliance documents for approval.</span>
                </div>
                <div class="business-workflow-item">
                  <strong>2. List suitable surplus</strong>
                  <span>Publish leftover portions individually or via bulk catalogue import with exact quantities and pickup hours.</span>
                </div>
                <div class="business-workflow-item">
                  <strong>3. Customers reserve</strong>
                  <span>Receive structured pickup orders automatically—no phone calls or manual coordination needed.</span>
                </div>
                <div class="business-workflow-item">
                  <strong>4. Manage pickup &amp; inventory</strong>
                  <span>Verify each customer’s TVL code at handoff while stock counts and order history update automatically.</span>
                </div>
              </div>

              <div class="landing-hero-actions">
                <a href="/register/business" data-link class="btn btn-primary">Partner with TAVLO</a>
                <a href="/for-businesses" data-link class="text-link">View business workflow details</a>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- Section 9: FAQ -->
      <section id="faq" class="landing-section landing-section--cream editorial-anchor">
        <div class="container">
          <div class="faq-layout">
            <div class="story-split-copy" data-reveal="left">
              <p class="editorial-kicker">Frequently Asked Questions</p>
              <h2 class="editorial-heading">Clear answers before your first reservation or listing.</h2>
              <p class="editorial-prose">
                Everything you need to know about surplus food safety, Pay at Pickup reservations, TVL verification codes, and joining as a local partner.
              </p>
              <div>
                <a href="/help" data-link class="text-link">Visit Help and Support</a>
              </div>
            </div>

            <div class="faq-accordion" id="landing-faq-accordion" data-reveal="right">
              ${FAQ_ITEMS.map(
                (item, idx) => `
                <div class="faq-item">
                  <h3>
                    <button
                      type="button"
                      class="faq-trigger"
                      id="faq-trigger-${escapeHtml(item.id)}"
                      aria-expanded="${idx === 0 ? 'true' : 'false'}"
                      aria-controls="faq-panel-${escapeHtml(item.id)}"
                    >
                      <span>${escapeHtml(item.question)}</span>
                      <svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <polyline points="6 9 12 15 18 9"></polyline>
                      </svg>
                    </button>
                  </h3>
                  <div
                    id="faq-panel-${escapeHtml(item.id)}"
                    class="faq-panel"
                    role="region"
                    aria-labelledby="faq-trigger-${escapeHtml(item.id)}"
                    data-open="${idx === 0 ? 'true' : 'false'}"
                    aria-hidden="${idx === 0 ? 'false' : 'true'}"
                    ${idx === 0 ? '' : 'inert'}
                  >
                    <div class="faq-panel-inner">
                      <p>${escapeHtml(item.answer)}</p>
                    </div>
                  </div>
                </div>
              `,
              ).join('')}
            </div>
          </div>
        </div>
      </section>

      <!-- Section 10: Final Brand CTA -->
      <section class="landing-section landing-section--cream" style="padding-top: 0;">
        <div class="container">
          <div class="landing-final-cta" data-reveal="scale">
            <div class="landing-final-copy">
              <p class="editorial-kicker">Start with TAVLO</p>
              <h2>Every meal prepared with care deserves to be enjoyed.</h2>
              <p>
                Explore local surplus food ready for pickup near you, or register your kitchen as a verified TAVLO business partner.
              </p>
            </div>
            <div class="landing-final-actions">
              <a href="/explore" data-link class="btn btn-primary">Discover Surplus Food</a>
              <a href="/register/business" data-link class="btn btn-secondary">Become a Business Partner</a>
            </div>
          </div>
        </div>
      </section>
    </div>
  `;

  bindImageFallbacks(container);
  initScrollReveals(container);
  bindFaqAccordion(container);

  loadHomeCoverage(container);
  loadImpactStats(container);
}

function bindFaqAccordion(container) {
  const accordion = container.querySelector('#landing-faq-accordion');
  if (!accordion) return;
  const triggers = Array.from(accordion.querySelectorAll('.faq-trigger'));

  triggers.forEach((btn) => {
    btn.addEventListener('click', () => {
      const panelId = btn.getAttribute('aria-controls');
      const panel = panelId ? accordion.querySelector(`#${panelId}`) : null;
      const isExpanded = btn.getAttribute('aria-expanded') === 'true';

      triggers.forEach((other) => {
        const otherPanelId = other.getAttribute('aria-controls');
        const otherPanel = otherPanelId ? accordion.querySelector(`#${otherPanelId}`) : null;
        other.setAttribute('aria-expanded', 'false');
        if (otherPanel) {
          otherPanel.setAttribute('data-open', 'false');
          otherPanel.setAttribute('aria-hidden', 'true');
          otherPanel.setAttribute('inert', '');
        }
      });

      if (!isExpanded && panel) {
        btn.setAttribute('aria-expanded', 'true');
        panel.setAttribute('data-open', 'true');
        panel.setAttribute('aria-hidden', 'false');
        panel.removeAttribute('inert');
      }
    });
  });
}

async function loadHomeCoverage(container) {
  const kicker = container.querySelector('#home-coverage-kicker');
  if (!kicker) return;
  try {
    const coverage = await loadCityCoverage();
    if (!kicker.isConnected) return;
    const operational = Array.isArray(coverage?.operationalCities) ? coverage.operationalCities : [];
    if (operational.length > 0) {
      const names = operational.slice(0, 3).map((c) => c.cityName).join(', ');
      const suffix = operational.length > 3 ? ` +${operational.length - 3} more` : '';
      kicker.textContent = `Active in ${names}${suffix} · Neighborhood Surplus Food Network`;
    } else {
      kicker.textContent = 'Neighborhood Surplus Food Network · Local Kitchen Onboarding';
    }
  } catch {
    // Keep neutral editorial kicker
  }
}

async function loadImpactStats(container) {
  const statsGrid = container.querySelector('#home-impact-stats');
  const impactSection = container.querySelector('#our-impact');
  const noteEl = container.querySelector('#impact-status-note');
  const headingEl = container.querySelector('#impact-heading');
  const methodologyEl = container.querySelector('#impact-methodology-note');
  if (!statsGrid || !impactSection) return;

  let statsReadyForAnimation = false;
  let impactInViewport = false;
  let counterTriggered = false;

  const tryAnimateCounters = () => {
    if (!counterTriggered && statsReadyForAnimation && impactInViewport && statsGrid.isConnected) {
      counterTriggered = true;
      animateStatCounters(statsGrid);
    }
  };

  observeElementOnce(
    impactSection,
    () => {
      impactInViewport = true;
      tryAnimateCounters();
    },
    {threshold: 0.2},
  );

  try {
    const data = await fetchWithCache(
      'public:impact',
      () => apiGet('/api/public/impact', {skipAuthClear: true}),
      {ttlMs: 30000},
    );
    if (!statsGrid.isConnected) return;

    const stats = data?.stats || {};
    const completedPickups = Number(stats.completedPickups || 0);
    const portionsRescued = Number(stats.portionsRescued || 0);
    const approvedBusinesses = Number(stats.approvedBusinesses || 0);
    const hasVerifiedPickupData = Boolean(data?.schemaReady) && (completedPickups > 0 || portionsRescued > 0);

    const pickupEl = statsGrid.querySelector('[data-stat="completedPickups"]');
    const portionsEl = statsGrid.querySelector('[data-stat="portionsRescued"]');
    const bizEl = statsGrid.querySelector('[data-stat="approvedBusinesses"]');

    if (hasVerifiedPickupData) {
      if (headingEl) {
        headingEl.textContent = 'Real impact recorded in the TAVLO marketplace ledger.';
      }
      if (noteEl) {
        noteEl.textContent =
          'Every figure below reflects completed customer pickups verified at partner counters and approved real food businesses.';
      }
      if (pickupEl) {
        pickupEl.setAttribute('data-count-target', String(completedPickups));
        pickupEl.textContent = '0';
      }
      if (portionsEl) {
        portionsEl.setAttribute('data-count-target', String(portionsRescued));
        portionsEl.textContent = '0';
      }
      if (bizEl) {
        bizEl.setAttribute('data-count-target', String(approvedBusinesses));
        bizEl.textContent = '0';
      }
      statsReadyForAnimation = true;
      tryAnimateCounters();
    } else {
      if (headingEl) {
        headingEl.textContent = 'Built to measure every rescued parcel transparently—without guesswork.';
      }
      if (noteEl) {
        noteEl.textContent =
          'Real-world impact counters populate automatically as verified local stores onboard and customers complete counter pickups.';
      }
      if (pickupEl) {
        pickupEl.removeAttribute('data-count-target');
        pickupEl.textContent = 'Tracked live';
      }
      if (portionsEl) {
        portionsEl.removeAttribute('data-count-target');
        portionsEl.textContent = 'Per verified order';
      }
      if (bizEl) {
        if (approvedBusinesses > 0) {
          bizEl.setAttribute('data-count-target', String(approvedBusinesses));
          bizEl.textContent = '0';
          statsReadyForAnimation = true;
          tryAnimateCounters();
        } else {
          bizEl.removeAttribute('data-count-target');
          bizEl.textContent = 'Onboarding open';
        }
      }
      if (methodologyEl) {
        methodologyEl.textContent =
          'How we measure impact: TAVLO counts only confirmed, code-verified store pickups, exact quantities collected, and approved local businesses—never estimated environmental figures or demo transactions.';
      }
    }
  } catch {
    if (noteEl && noteEl.isConnected) {
      noteEl.textContent =
        'TAVLO tracks verified completed pickups, food quantities collected, and approved businesses directly from platform records.';
    }
  }
}
