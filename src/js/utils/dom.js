export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sanitizeImageUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/assets/') || trimmed.startsWith('/src/assets/') || trimmed.startsWith('/uploads/')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

export function formatCurrencyCents(cents) {
  const numeric = Number(cents);
  if (!Number.isFinite(numeric)) return '₹0';
  const amount = numeric / 100;
  const hasPaise = Math.round(numeric) % 100 !== 0;
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: hasPaise ? 2 : 0,
    maximumFractionDigits: 2,
  }).format(amount);
}

export function formatDateTime(isoString) {
  if (!isoString) return '—';
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('en-IN', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function formatPickupWindow(startIso, endIso) {
  if (!startIso || !endIso) return '—';
  const start = new Date(startIso);
  const end = new Date(endIso);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return '—';

  const datePart = new Intl.DateTimeFormat('en-IN', {
    month: 'short',
    day: 'numeric',
  }).format(start);

  const timeFmt = new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
  });

  return `${datePart}, ${timeFmt.format(start)} – ${timeFmt.format(end)}`;
}

export function toLocalDateTimeInput(isoString) {
  if (!isoString) return '';
  const d = new Date(isoString);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function renderStatusTag(status) {
  const value = String(status || '').toUpperCase();
  let cls = 'status-tag--muted';
  if (
    ['APPROVED', 'ACTIVE', 'COMPLETED', 'VERIFIED', 'OPERATIONAL', 'RESOLVED', 'COLLECTED', 'CONFIRMED', 'READY_FOR_PICKUP'].includes(
      value,
    )
  ) {
    cls = 'status-tag--success';
  } else if (['PENDING', 'RESERVED', 'PLACED', 'OPEN', 'IN_PROGRESS', 'WAITING_ON_USER', 'DUE_AT_PICKUP'].includes(value)) {
    cls = 'status-tag--warning';
  } else if (
    ['REJECTED', 'SUSPENDED', 'MODERATED', 'CANCELLED', 'INVALID_CODE', 'ALREADY_USED', 'EXPIRED', 'URGENT'].includes(
      value,
    )
  ) {
    cls = 'status-tag--danger';
  }
  return `<span class="status-tag ${cls}">${escapeHtml(value.replaceAll('_', ' '))}</span>`;
}

export function renderListingThumbHtml(imageUrl, title) {
  const safe = sanitizeImageUrl(imageUrl);
  if (safe) {
    return `
      <div class="listing-thumb-media">
        <img
          src="${escapeHtml(safe)}"
          alt="${escapeHtml(title)}"
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          data-fallback-title="${escapeHtml(title)}"
          data-fallback-compact="true"
        />
      </div>
    `;
  }
  return `
    <div class="listing-thumb-media" aria-label="No photo uploaded">
      <div class="image-fallback image-fallback--thumb" role="img" aria-label="${escapeHtml(title)}">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
          <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
          <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
        </svg>
      </div>
    </div>
  `;
}

export function bindImageFallbacks(rootElement) {
  if (!rootElement) return;
  const applyFallback = (img) => {
    const pictureEl = img.closest('picture');
    const container = pictureEl ? pictureEl.parentElement : img.parentElement;
    if (!container || container.querySelector('.image-fallback')) return;
    const fallbackTitle = img.getAttribute('data-fallback-title') || 'TAVLO Surplus Parcel';
    const isCompact = img.getAttribute('data-fallback-compact') === 'true';
    container.innerHTML = isCompact
      ? `
        <div class="image-fallback image-fallback--thumb" role="img" aria-label="${escapeHtml(fallbackTitle)}">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
            <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
            <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
          </svg>
        </div>
      `
      : `
        <div class="image-fallback" role="img" aria-label="${escapeHtml(fallbackTitle)}">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" aria-hidden="true">
            <path d="M4 10h16v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-9Z"/>
            <path d="M8 10V7a4 4 0 0 1 8 0v3"/>
          </svg>
          <span>${escapeHtml(fallbackTitle)}</span>
        </div>
      `;
  };

  const images = rootElement.querySelectorAll('img[data-fallback-title]');
  images.forEach((img) => {
    if (img.complete && img.naturalWidth === 0) {
      applyFallback(img);
    } else {
      img.addEventListener('error', () => applyFallback(img), {once: true});
    }
  });
}
