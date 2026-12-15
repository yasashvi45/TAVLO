import {
  escapeHtml,
  formatCurrencyCents,
  formatPickupWindow,
  sanitizeImageUrl,
} from '../utils/dom.js';

export function renderFoodCard(item, staggerIndex = 0, options = {}) {
  const safeImage = sanitizeImageUrl(item.imageUrl);
  const original = Number(item.originalPriceCents) || 0;
  const surplus = Number(item.surplusPriceCents) || 0;
  const savingsPct =
    original > 0 && surplus < original ? Math.round(((original - surplus) / original) * 100) : 0;
  const pickupText = formatPickupWindow(item.pickupStartAt, item.pickupEndAt);
  const dietaryLabels = Array.isArray(item.dietaryLabels) ? item.dietaryLabels.slice(0, 3) : [];
  const variants = Array.isArray(item.variants) ? item.variants : [];
  const defaultVariant = variants.find((v) => v.isDefault) || variants[0] || null;
  const showQuickAdd = options.showQuickAdd !== false && Number(item.remainingQuantity) > 0;
  const isSaved = Boolean(item.isSaved);
  const distanceLabel =
    item.distanceKm !== null && item.distanceKm !== undefined
      ? `${Number(item.distanceKm).toFixed(1)} km`
      : '';
  const unitLabel = item.unitSize || item.unitOfMeasure || '';

  return `
    <article class="food-card stagger-card" style="--stagger-index: ${Number(staggerIndex) || 0};">
      <div class="food-card-media">
        <a href="/food/${encodeURIComponent(item.id)}" data-link aria-label="View ${escapeHtml(item.title)}" style="display:block; width:100%; height:100%;">
          ${
            safeImage
              ? `<img
                  src="${escapeHtml(safeImage)}"
                  alt="${escapeHtml(item.title)} from ${escapeHtml(item.businessName)}"
                  class="food-card-img"
                  loading="lazy"
                  decoding="async"
                  referrerpolicy="no-referrer"
                  data-fallback-title="${escapeHtml(item.title)}"
                />`
              : `<div class="image-fallback" role="img" aria-label="${escapeHtml(item.title)}">
                  <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
                    <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
                    <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
                  </svg>
                  <span>${escapeHtml(item.title)}</span>
                </div>`
          }
        </a>
        <div class="food-card-badges">
          <div style="display:flex; gap:0.3rem; flex-wrap:wrap;">
            ${options.showDemoBadge && item.isDemo ? '<span class="demo-watermark-pill">DEMO</span>' : ''}
            ${
              savingsPct > 0
                ? `<span class="status-tag status-tag--warning">Save ${savingsPct}%</span>`
                : ''
            }
          </div>
          <button
            type="button"
            class="food-save-btn"
            data-save-listing="${escapeHtml(item.id)}"
            data-saved="${isSaved ? 'true' : 'false'}"
            aria-pressed="${isSaved ? 'true' : 'false'}"
            aria-label="${isSaved ? 'Remove from saved' : 'Save listing'}"
            title="${isSaved ? 'Saved' : 'Save item'}"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="${isSaved ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" aria-hidden="true">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
            </svg>
          </button>
        </div>
      </div>

      <div class="food-card-body">
        <div class="meta-line">
          <span>${escapeHtml(item.category)}</span>
          ${unitLabel ? `<span aria-hidden="true">&middot;</span><span>${escapeHtml(unitLabel)}</span>` : ''}
          <span aria-hidden="true">&middot;</span>
          <span class="tabular-nums">${escapeHtml(item.remainingQuantity)} left</span>
          ${distanceLabel ? `<span aria-hidden="true">&middot;</span><span class="tabular-nums">${escapeHtml(distanceLabel)}</span>` : ''}
        </div>

        <h3 class="food-card-title">
          <a href="/food/${encodeURIComponent(item.id)}" data-link>
            ${escapeHtml(item.title)}
          </a>
        </h3>

        <p class="food-card-vendor">
          ${
            item.businessId
              ? `<a href="/stores/${encodeURIComponent(item.businessId)}" data-link style="text-decoration:underline; text-underline-offset:3px; color:var(--color-forest); font-weight:600;">${escapeHtml(item.businessName)}</a>`
              : escapeHtml(item.businessName)
          } &middot; ${escapeHtml(item.neighborhood)}${item.city ? `, ${escapeHtml(item.city)}` : ''}
        </p>

        <p class="field-hint tabular-nums" style="margin:0;">Pickup: ${escapeHtml(pickupText)}</p>

        ${
          dietaryLabels.length > 0
            ? `<div class="dietary-row">${dietaryLabels.map((d) => `<span class="dietary-tag">${escapeHtml(d)}</span>`).join('')}</div>`
            : ''
        }

        ${
          variants.length > 1
            ? `<p class="field-hint" style="margin:0;">${variants.length} pack sizes available</p>`
            : ''
        }

        <div class="food-card-footer">
          <div class="price-group tabular-nums">
            <span class="price-current">${escapeHtml(formatCurrencyCents(surplus))}</span>
            <span class="price-original">${escapeHtml(formatCurrencyCents(original))}</span>
          </div>
          ${
            showQuickAdd
              ? `<button
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-quick-add-listing="${escapeHtml(item.id)}"
                  ${defaultVariant ? `data-variant-id="${escapeHtml(defaultVariant.id)}"` : ''}
                >+ Add</button>`
              : `<a href="/food/${encodeURIComponent(item.id)}" data-link class="text-link">View</a>`
          }
        </div>
      </div>
    </article>
  `;
}
