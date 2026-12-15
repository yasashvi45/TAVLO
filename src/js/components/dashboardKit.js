import {showToast} from './toast.js';
import {apiPost} from '../services/apiClient.js';
import {escapeHtml, formatDateTime} from '../utils/dom.js';
import {validateMinLength} from '../utils/validation.js';
import {renderIcon} from './icons.js';

export function renderKpiCard({label, value, hint = '', tone = 'default', icon = '', href = '', hrefLabel = ''}) {
  const toneClass =
    tone === 'forest' ? 'kpi-card kpi-card--forest' : tone === 'sage' ? 'kpi-card kpi-card--sage' : 'kpi-card';

  return `
    <div class="${toneClass}">
      <div class="kpi-card-top">
        <p class="section-kicker" style="margin:0;">${escapeHtml(label)}</p>
        ${icon ? `<span class="kpi-icon-badge ${tone === 'forest' ? 'kpi-icon-badge--dark' : ''}">${renderIcon(icon, {size: 16})}</span>` : ''}
      </div>
      <p class="stat-value tabular-nums">${escapeHtml(value)}</p>
      ${
        href
          ? `<p class="field-hint" style="margin:0;"><a href="${escapeHtml(href)}" data-link class="text-link" style="min-height: auto; font-size:var(--text-xs);">${escapeHtml(hrefLabel || hint)}</a></p>`
          : hint
            ? `<p class="field-hint tabular-nums" style="margin:0;">${escapeHtml(hint)}</p>`
            : ''
      }
    </div>
  `;
}

export function renderDashboardSkeleton({kpis = 4, panels = 2} = {}) {
  return `
    <div class="form-stack" aria-busy="true" aria-label="Loading workspace data">
      <div class="kpi-grid-4">
        ${Array.from({length: kpis})
          .map(
            () => `
          <div class="kpi-card">
            <div class="skeleton-block" style="width:52%; height:12px;"></div>
            <div class="skeleton-block" style="width:38%; height:28px; margin-top:0.35rem;"></div>
            <div class="skeleton-block" style="width:70%; height:11px; margin-top:0.25rem;"></div>
          </div>
        `,
          )
          .join('')}
      </div>
      <div class="page-grid-2">
        ${Array.from({length: panels})
          .map(
            () => `
          <div class="surface-card panel-pad form-stack">
            <div class="skeleton-block" style="width:40%; height:18px;"></div>
            <div class="skeleton-block" style="width:100%; height:54px;"></div>
            <div class="skeleton-block" style="width:100%; height:54px;"></div>
          </div>
        `,
          )
          .join('')}
      </div>
    </div>
  `;
}

export function renderEmptyState({icon = 'leaf', title, body, actionLabel = '', actionHref = '', actionId = ''}) {
  return `
    <div class="surface-card empty-state-card">
      <div class="empty-state-icon">${renderIcon(icon, {size: 20})}</div>
      <h3 style="margin:0; font-size:var(--text-base);">${escapeHtml(title)}</h3>
      <p class="field-hint" style="margin:0; max-width:44ch;">${escapeHtml(body)}</p>
      ${
        actionLabel && actionHref
          ? `<div style="margin-top:0.25rem;"><a href="${escapeHtml(actionHref)}" data-link class="btn btn-secondary btn-sm">${escapeHtml(actionLabel)}</a></div>`
          : actionLabel && actionId
            ? `<div style="margin-top:0.25rem;"><button type="button" id="${escapeHtml(actionId)}" class="btn btn-secondary btn-sm">${escapeHtml(actionLabel)}</button></div>`
            : ''
      }
    </div>
  `;
}

export function renderErrorState({title = 'Unable to load workspace data', message = 'Please check your connection and try again.', retryId = 'workspace-retry-btn'} = {}) {
  return `
    <div class="surface-card error-state-card">
      <div class="error-state-icon">${renderIcon('alertTriangle', {size: 20})}</div>
      <h3 style="margin:0; font-size:var(--text-base);">${escapeHtml(title)}</h3>
      <p class="field-hint" style="margin:0; max-width:46ch;">${escapeHtml(message)}</p>
      <div style="margin-top:0.25rem;">
        <button type="button" id="${escapeHtml(retryId)}" class="btn btn-secondary btn-sm">
          ${renderIcon('refreshCw', {size: 14})}
          <span>Retry</span>
        </button>
      </div>
    </div>
  `;
}

export function renderActivityTimeline({items = [], emptyText = 'No recent activity recorded yet.'} = {}) {
  if (!Array.isArray(items) || items.length === 0) {
    return `<p class="field-hint">${escapeHtml(emptyText)}</p>`;
  }

  return `
    <div class="activity-feed">
      ${items
        .map(
          (item) => `
        <div class="activity-feed-item">
          <span class="activity-feed-icon">${renderIcon(item.icon || 'clock', {size: 14})}</span>
          <div style="min-width:0; flex:1;">
            <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap; align-items:baseline;">
              <strong style="font-size:var(--text-sm); color:var(--color-ink);">${escapeHtml(item.title)}</strong>
              <span class="field-hint">${escapeHtml(formatDateTime(item.timestamp))}</span>
            </div>
            ${item.detail ? `<p class="field-hint" style="margin:0.15rem 0 0;">${escapeHtml(item.detail)}</p>` : ''}
          </div>
        </div>
      `,
        )
        .join('')}
    </div>
  `;
}

export function renderPaginationHtml(pagination, idPrefix) {
  if (!pagination || pagination.totalPages <= 1) return '';
  const page = Number(pagination.page || 1);
  const totalPages = Number(pagination.totalPages || 1);
  const total = Number(pagination.total || 0);

  return `
    <div class="pagination-row">
      <span class="field-hint tabular-nums">Page ${escapeHtml(page)} of ${escapeHtml(totalPages)} &middot; ${escapeHtml(total)} total</span>
      <div class="table-actions">
        <button type="button" id="${escapeHtml(idPrefix)}-prev" class="btn btn-secondary btn-sm" ${page <= 1 ? 'disabled' : ''}>Previous</button>
        <button type="button" id="${escapeHtml(idPrefix)}-next" class="btn btn-secondary btn-sm" ${page >= totalPages ? 'disabled' : ''}>Next</button>
      </div>
    </div>
  `;
}

export function bindPaginationEvents(rootEl, idPrefix, pagination, onPageChange) {
  if (!rootEl || !pagination || pagination.totalPages <= 1) return;
  const page = Number(pagination.page || 1);
  const totalPages = Number(pagination.totalPages || 1);

  rootEl.querySelector(`#${idPrefix}-prev`)?.addEventListener('click', () => {
    if (page > 1) onPageChange(page - 1);
  });
  rootEl.querySelector(`#${idPrefix}-next`)?.addEventListener('click', () => {
    if (page < totalPages) onPageChange(page + 1);
  });
}

export function renderBarChartSvg({
  title,
  subtitle,
  points,
  valueKey = 'value',
  secondaryKey = '',
  labelKey = 'label',
  primaryLabel = 'Primary',
  secondaryLabel = 'Secondary',
  emptyText = 'No activity recorded in this period yet.',
}) {
  const rows = Array.isArray(points) ? points : [];
  const hasAnyValue = rows.some(
    (row) => Number(row[valueKey] || 0) > 0 || (secondaryKey && Number(row[secondaryKey] || 0) > 0),
  );

  if (rows.length === 0 || !hasAnyValue) {
    return `
      <div class="surface-card panel-pad form-stack">
        <div>
          <h3>${escapeHtml(title)}</h3>
          ${subtitle ? `<p class="field-hint">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        <div class="surface-sage" style="padding: 1.5rem; text-align: center;">
          <p class="section-subtitle" style="margin-inline: auto;">${escapeHtml(emptyText)}</p>
        </div>
      </div>
    `;
  }

  const maxVal = Math.max(
    1,
    ...rows.map((row) =>
      Math.max(Number(row[valueKey] || 0), secondaryKey ? Number(row[secondaryKey] || 0) : 0),
    ),
  );

  const width = 640;
  const height = 210;
  const padLeft = 34;
  const padRight = 14;
  const padTop = 18;
  const padBottom = 36;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const step = plotW / rows.length;

  const gridLines = [0, 0.5, 1]
    .map((ratio) => {
      const y = padTop + plotH - ratio * plotH;
      const tickVal = Math.round(ratio * maxVal);
      return `
        <line x1="${padLeft}" y1="${y}" x2="${width - padRight}" y2="${y}" stroke="#E4E5DD" stroke-dasharray="${ratio === 0 ? 'none' : '3 3'}" />
        <text x="${padLeft - 6}" y="${y + 4}" text-anchor="end" font-size="10" fill="#65736C">${tickVal}</text>
      `;
    })
    .join('');

  const bars = rows
    .map((row, idx) => {
      const xCenter = padLeft + idx * step + step / 2;
      const v1 = Number(row[valueKey] || 0);
      const h1 = (v1 / maxVal) * plotH;
      const barW = secondaryKey ? Math.max(8, Math.min(16, step * 0.34)) : Math.max(10, Math.min(24, step * 0.55));
      const x1 = secondaryKey ? xCenter - barW - 1 : xCenter - barW / 2;
      const y1 = padTop + plotH - h1;
      const rawLabel = String(row[labelKey] || '');
      const shortLabel = rawLabel.length >= 10 ? rawLabel.slice(5) : rawLabel;

      let secondarySvg = '';
      if (secondaryKey) {
        const v2 = Number(row[secondaryKey] || 0);
        const h2 = (v2 / maxVal) * plotH;
        const x2 = xCenter + 1;
        const y2 = padTop + plotH - h2;
        secondarySvg = `<rect x="${x2}" y="${y2}" width="${barW}" height="${Math.max(0, h2)}" rx="3" fill="#E6AC45"><title>${escapeHtml(rawLabel)} ${escapeHtml(secondaryLabel)}: ${v2}</title></rect>`;
      }

      const showTick = rows.length <= 10 || idx % 2 === 0 || idx === rows.length - 1;
      return `
        <g>
          <rect x="${x1}" y="${y1}" width="${barW}" height="${Math.max(0, h1)}" rx="3" fill="#173F35">
            <title>${escapeHtml(rawLabel)} ${escapeHtml(primaryLabel)}: ${v1}</title>
          </rect>
          ${secondarySvg}
          ${
            showTick
              ? `<text x="${xCenter}" y="${height - 12}" text-anchor="middle" font-size="10" fill="#65736C">${escapeHtml(shortLabel)}</text>`
              : ''
          }
        </g>
      `;
    })
    .join('');

  return `
    <div class="surface-card panel-pad form-stack">
      <div style="display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 0.75rem;">
        <div>
          <h3>${escapeHtml(title)}</h3>
          ${subtitle ? `<p class="field-hint">${escapeHtml(subtitle)}</p>` : ''}
        </div>
        <div class="meta-line">
          <span style="display: inline-flex; align-items: center; gap: 0.35rem;">
            <span style="width: 10px; height: 10px; border-radius: 2px; background: #173F35; display: inline-block;"></span>
            ${escapeHtml(primaryLabel)}
          </span>
          ${
            secondaryKey
              ? `<span style="display: inline-flex; align-items: center; gap: 0.35rem;">
                  <span style="width: 10px; height: 10px; border-radius: 2px; background: #E6AC45; display: inline-block;"></span>
                  ${escapeHtml(secondaryLabel)}
                </span>`
              : ''
          }
        </div>
      </div>
      <div class="chart-surface">
        <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
          ${gridLines}
          ${bars}
        </svg>
      </div>
    </div>
  `;
}

export function renderHorizontalBarsHtml({title, subtitle, rows, emptyText = 'No breakdown data available yet.'}) {
  const items = Array.isArray(rows) ? rows : [];
  const maxVal = Math.max(1, ...items.map((r) => Number(r.value || 0)));

  return `
    <div class="surface-card panel-pad form-stack">
      <div>
        <h3>${escapeHtml(title)}</h3>
        ${subtitle ? `<p class="field-hint">${escapeHtml(subtitle)}</p>` : ''}
      </div>
      ${
        items.length === 0
          ? `<p class="section-subtitle">${escapeHtml(emptyText)}</p>`
          : `
            <div class="hbar-list">
              ${items
                .map((row) => {
                  const val = Number(row.value || 0);
                  const pct = Math.max(val > 0 ? 4 : 0, Math.round((val / maxVal) * 100));
                  return `
                    <div class="hbar-row">
                      <div class="hbar-meta">
                        <strong>${escapeHtml(row.label)}</strong>
                        <span class="tabular-nums" style="color: var(--color-ink-muted);">${escapeHtml(row.displayValue ?? val)}</span>
                      </div>
                      <div class="hbar-track">
                        <div class="hbar-fill" style="width: ${pct}%;"></div>
                      </div>
                    </div>
                  `;
                })
                .join('')}
            </div>
          `
      }
    </div>
  `;
}

export function renderPasswordChangeCard({minLength = 8, roleLabel = 'Account'} = {}) {
  return `
    <form id="change-password-form" class="surface-card panel-pad form-stack" novalidate>
      <div>
        <h2>Change Password</h2>
        <p class="field-hint">Updating your ${escapeHtml(roleLabel.toLowerCase())} password revokes all other active sessions immediately.</p>
      </div>

      <div class="field-group">
        <label for="cp-current" class="field-label">Current password</label>
        <input id="cp-current" name="currentPassword" type="password" class="field-input" autocomplete="current-password" required />
      </div>

      <div class="page-grid-2">
        <div class="field-group">
          <label for="cp-new" class="field-label">New password</label>
          <input id="cp-new" name="newPassword" type="password" class="field-input" autocomplete="new-password" required />
          <span class="field-hint">Minimum ${escapeHtml(minLength)} characters.</span>
        </div>
        <div class="field-group">
          <label for="cp-confirm" class="field-label">Confirm new password</label>
          <input id="cp-confirm" name="confirmPassword" type="password" class="field-input" autocomplete="new-password" required />
        </div>
      </div>

      <p id="cp-error" class="field-error" aria-live="polite"></p>
      <p id="cp-success" class="field-hint" style="color: var(--color-success); font-weight: 600;" aria-live="polite"></p>

      <div>
        <button type="submit" id="cp-submit" class="btn btn-primary">Update Password</button>
      </div>
    </form>
  `;
}

export function bindPasswordChangeForm(rootEl, {minLength = 8} = {}) {
  if (!rootEl) return;
  const form = rootEl.querySelector('#change-password-form');
  const errorEl = rootEl.querySelector('#cp-error');
  const successEl = rootEl.querySelector('#cp-success');
  const submitBtn = rootEl.querySelector('#cp-submit');

  form?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (errorEl) errorEl.textContent = '';
    if (successEl) successEl.textContent = '';

    const currentPassword = form.currentPassword.value;
    const newPassword = form.newPassword.value;
    const confirmPassword = form.confirmPassword.value;

    if (!currentPassword) {
      if (errorEl) errorEl.textContent = 'Enter your current password.';
      return;
    }
    if (!validateMinLength(newPassword, minLength)) {
      if (errorEl) errorEl.textContent = `New password must be at least ${minLength} characters.`;
      return;
    }
    if (newPassword !== confirmPassword) {
      if (errorEl) errorEl.textContent = 'New password and confirmation do not match.';
      return;
    }

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Updating...';

    try {
      const res = await apiPost('/api/auth/change-password', {
        currentPassword,
        newPassword,
        confirmPassword,
      });
      form.reset();
      if (successEl) successEl.textContent = res?.message || 'Password updated successfully.';
      showToast('Password updated. Other sessions revoked.');
    } catch (err) {
      if (errorEl) errorEl.textContent = err.message || 'Unable to update password.';
    } finally {
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Update Password';
    }
  });
}

export function openDetailModal({title, subtitle = '', bodyHtml, onBound}) {
  const root = document.getElementById('modal-root');
  if (!root) return;

  root.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="detail-modal-title">
      <div class="modal-panel modal-panel--wide form-stack">
        <div style="display: flex; justify-content: space-between; align-items: start; gap: 1rem; border-bottom: 1px solid var(--color-border); padding-bottom: 0.75rem;">
          <div>
            <h2 id="detail-modal-title">${escapeHtml(title)}</h2>
            ${subtitle ? `<p class="field-hint" style="margin-top: 0.25rem;">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button type="button" id="detail-modal-close" class="btn btn-secondary btn-sm">Close</button>
        </div>
        <div id="detail-modal-content" class="form-stack">
          ${bodyHtml}
        </div>
      </div>
    </div>
  `;

  const close = () => {
    root.innerHTML = '';
  };

  root.querySelector('#detail-modal-close')?.addEventListener('click', close);
  const backdrop = root.querySelector('.modal-backdrop');
  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });

  if (typeof onBound === 'function') {
    onBound(root.querySelector('#detail-modal-content'), close);
  }
}
