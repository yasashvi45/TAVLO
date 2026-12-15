import {
  archiveNotification,
  deleteNotification,
  fetchNotificationPreferences,
  fetchNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  saveNotificationPreferences,
} from '../services/notificationsState.js';
import {escapeHtml, formatDateTime} from '../utils/dom.js';
import {getNotificationCategoryIcon, renderIcon} from './icons.js';
import {showToast} from './toast.js';

const CATEGORY_OPTIONS = [
  {id: 'ALL', label: 'All categories'},
  {id: 'ORDERS', label: 'Orders'},
  {id: 'PICKUPS', label: 'Pickups'},
  {id: 'VERIFICATION', label: 'Verification'},
  {id: 'STOCK', label: 'Stock & Expiry'},
  {id: 'SUPPORT', label: 'Support'},
  {id: 'POINTS', label: 'Points'},
  {id: 'SYSTEM', label: 'System'},
];

const CATEGORY_LABELS = {
  ORDERS: 'Order',
  PICKUPS: 'Pickup',
  VERIFICATION: 'Verification',
  STOCK: 'Inventory',
  SUPPORT: 'Support',
  POINTS: 'Points',
  SYSTEM: 'System',
};

function renderLoadingSkeleton() {
  return `
    <div class="surface-card panel-pad form-stack" aria-busy="true" aria-label="Loading notifications">
      ${[1, 2, 3, 4]
        .map(
          () => `
        <div class="skeleton-row">
          <div class="skeleton-block" style="width:36px; height:36px; border-radius:var(--radius-sm); flex-shrink:0;"></div>
          <div style="flex:1; display:grid; gap:0.45rem;">
            <div class="skeleton-block" style="width:45%; height:14px;"></div>
            <div class="skeleton-block" style="width:82%; height:12px;"></div>
          </div>
        </div>
      `,
        )
        .join('')}
    </div>
  `;
}

export function renderNotificationCenterWorkspace(
  container,
  {title = 'Notifications & Alerts', navigate} = {},
) {
  let activeFilter = 'ALL';
  let activeCategory = 'ALL';
  let currentPage = 1;

  const wrapper = document.createElement('div');
  wrapper.className = 'form-stack';

  const headerNode = document.createElement('div');
  headerNode.className = 'workspace-panel-header';
  headerNode.innerHTML = `
    <div>
      <p class="section-kicker">Inbox &amp; Preferences</p>
      <h2 style="margin:0;">${escapeHtml(title)}</h2>
      <p class="section-subtitle" style="margin:0.25rem 0 0;">
        Live updates across orders, pickups, approvals, inventory alerts, and support replies.
      </p>
    </div>
    <div class="table-toolbar-controls">
      <button type="button" id="notif-refresh-btn" class="btn btn-secondary btn-sm">
        ${renderIcon('refreshCw', {size: 14})}
        <span>Refresh</span>
      </button>
      <button type="button" id="notif-mark-all-btn" class="btn btn-primary btn-sm">
        ${renderIcon('checkCircle', {size: 14})}
        <span>Mark all read</span>
      </button>
    </div>
  `;
  wrapper.appendChild(headerNode);

  const controlsRow = document.createElement('div');
  controlsRow.className = 'table-toolbar surface-card panel-pad-sm';
  controlsRow.innerHTML = `
    <div class="segmented-bar" role="group" aria-label="Filter notifications by read state">
      <button type="button" class="segmented-btn" data-notif-filter="ALL" aria-pressed="true">All</button>
      <button type="button" class="segmented-btn" data-notif-filter="UNREAD" aria-pressed="false">Unread</button>
      <button type="button" class="segmented-btn" data-notif-filter="READ" aria-pressed="false">Read</button>
      <button type="button" class="segmented-btn" data-notif-filter="ARCHIVED" aria-pressed="false">Archived</button>
    </div>
    <div class="table-toolbar-controls">
      <label class="field-hint" for="notif-category-select" style="white-space:nowrap;">Category:</label>
      <select id="notif-category-select" class="input input-sm" style="min-width:160px;">
        ${CATEGORY_OPTIONS.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.label)}</option>`).join('')}
      </select>
    </div>
  `;
  wrapper.appendChild(controlsRow);

  const announcementsHost = document.createElement('div');
  const listHost = document.createElement('div');
  const prefsHost = document.createElement('div');

  wrapper.appendChild(announcementsHost);
  wrapper.appendChild(listHost);
  wrapper.appendChild(prefsHost);
  container.appendChild(wrapper);

  async function loadList() {
    listHost.innerHTML = renderLoadingSkeleton();
    try {
      const res = await fetchNotifications({
        filter: activeFilter,
        category: activeCategory,
        page: currentPage,
        limit: 20,
      });
      const announcements = Array.isArray(res?.announcements) ? res.announcements : [];
      const items = Array.isArray(res?.items) ? res.items : [];
      const pagination = res?.pagination || {page: 1, totalPages: 1, total: items.length};

      if (announcements.length > 0 && activeFilter !== 'ARCHIVED') {
        announcementsHost.innerHTML = `
          <div class="surface-card panel-pad form-stack" style="gap:0.65rem;">
            <div style="display:flex; align-items:center; gap:0.5rem;">
              <span class="kpi-icon-badge">${renderIcon('bell', {size: 15})}</span>
              <strong style="font-size:var(--text-sm); color:var(--color-forest);">Platform Announcements</strong>
            </div>
            ${announcements
              .slice(0, 3)
              .map(
                (a) => `
              <div style="padding-top:0.5rem; border-top:1px solid var(--color-border);">
                <div style="display:flex; justify-content:space-between; gap:0.5rem; flex-wrap:wrap;">
                  <strong style="font-size:var(--text-sm);">${escapeHtml(a.title)}</strong>
                  <span class="field-hint">${escapeHtml(formatDateTime(a.createdAt))}</span>
                </div>
                <p class="field-hint" style="margin:0.2rem 0 0;">${escapeHtml(a.body)}</p>
              </div>
            `,
              )
              .join('')}
          </div>
        `;
      } else {
        announcementsHost.innerHTML = '';
      }

      if (items.length === 0) {
        listHost.innerHTML = `
          <div class="surface-card empty-state-card">
            <div class="empty-state-icon">${renderIcon('bell', {size: 20})}</div>
            <h3 style="margin:0; font-size:var(--text-base);">No notifications match this filter</h3>
            <p class="field-hint" style="margin:0;">
              ${
                activeFilter === 'UNREAD'
                  ? 'You are completely caught up with all unread alerts.'
                  : 'New order updates, pickup reminders, approvals, and stock alerts will appear here.'
              }
            </p>
          </div>
        `;
        return;
      }

      listHost.innerHTML = `
        <div class="surface-card" style="overflow:hidden;">
          ${items
            .map((n) => {
              const cat = (n.category || 'SYSTEM').toUpperCase();
              const catLabel = CATEGORY_LABELS[cat] || cat;
              return `
                <article class="notif-row ${n.isRead ? '' : 'notif-row--unread'}">
                  <div class="notif-row-main">
                    <span class="notif-cat-icon ${n.isRead ? '' : 'notif-cat-icon--unread'}">
                      ${getNotificationCategoryIcon(cat, {size: 16})}
                    </span>
                    <div class="notif-row-content">
                      <div class="notif-row-top">
                        <div style="display:flex; align-items:center; gap:0.45rem; flex-wrap:wrap;">
                          ${!n.isRead ? '<span class="notif-unread-dot" aria-label="Unread"></span>' : ''}
                          <strong style="font-size:var(--text-sm); color:var(--color-ink);">${escapeHtml(n.title)}</strong>
                          <span class="status-tag ${n.isRead ? 'status-tag--muted' : 'status-tag--success'}">${escapeHtml(catLabel)}</span>
                        </div>
                        <span class="field-hint">${escapeHtml(formatDateTime(n.createdAt))}</span>
                      </div>
                      <p style="font-size:var(--text-sm); color:var(--color-ink-muted); margin:0.2rem 0 0;">${escapeHtml(n.body)}</p>
                      <div class="table-actions" style="margin-top:0.45rem;">
                        ${
                          n.linkPath
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-open-id="${escapeHtml(n.id)}" data-open-link="${escapeHtml(n.linkPath)}">View details</button>`
                            : ''
                        }
                        ${
                          !n.isRead
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-read-id="${escapeHtml(n.id)}">Mark read</button>`
                            : ''
                        }
                        ${
                          !n.isArchived
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-archive-id="${escapeHtml(n.id)}">Archive</button>`
                            : ''
                        }
                        <button type="button" class="btn btn-secondary btn-sm" data-delete-id="${escapeHtml(n.id)}">Delete</button>
                      </div>
                    </div>
                  </div>
                </article>
              `;
            })
            .join('')}
        </div>
        ${
          pagination.totalPages > 1
            ? `
          <div class="pagination-row">
            <span class="field-hint">Page ${pagination.page} of ${pagination.totalPages} (${pagination.total || items.length} total)</span>
            <div style="display:flex; gap:0.5rem;">
              <button type="button" class="btn btn-secondary btn-sm" id="notif-prev" ${pagination.page <= 1 ? 'disabled' : ''}>Previous</button>
              <button type="button" class="btn btn-secondary btn-sm" id="notif-next" ${pagination.page >= pagination.totalPages ? 'disabled' : ''}>Next</button>
            </div>
          </div>
        `
            : ''
        }
      `;

      listHost.querySelectorAll('[data-open-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-open-id');
          const linkPath = btn.getAttribute('data-open-link');
          try {
            await markNotificationRead(id);
          } catch {
            // allow navigation even if already read
          }
          if (linkPath) {
            if (navigate) navigate(linkPath);
            else {
              window.history.pushState({}, '', linkPath);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }
          }
        });
      });

      listHost.querySelectorAll('[data-read-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.setAttribute('disabled', 'disabled');
          try {
            await markNotificationRead(btn.getAttribute('data-read-id'));
            await loadList();
          } catch (err) {
            btn.removeAttribute('disabled');
            showToast(err?.message || 'Could not update notification.', 'error');
          }
        });
      });

      listHost.querySelectorAll('[data-archive-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.setAttribute('disabled', 'disabled');
          try {
            await archiveNotification(btn.getAttribute('data-archive-id'));
            showToast('Notification archived.', 'success');
            await loadList();
          } catch (err) {
            btn.removeAttribute('disabled');
            showToast(err?.message || 'Could not archive notification.', 'error');
          }
        });
      });

      listHost.querySelectorAll('[data-delete-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          btn.setAttribute('disabled', 'disabled');
          try {
            await deleteNotification(btn.getAttribute('data-delete-id'));
            showToast('Notification deleted.', 'success');
            await loadList();
          } catch (err) {
            btn.removeAttribute('disabled');
            showToast(err?.message || 'Could not delete notification.', 'error');
          }
        });
      });

      listHost.querySelector('#notif-prev')?.addEventListener('click', () => {
        currentPage -= 1;
        loadList();
      });
      listHost.querySelector('#notif-next')?.addEventListener('click', () => {
        currentPage += 1;
        loadList();
      });
    } catch (err) {
      listHost.innerHTML = `
        <div class="surface-card error-state-card">
          <div class="error-state-icon">${renderIcon('alertTriangle', {size: 20})}</div>
          <h3 style="margin:0; font-size:var(--text-base);">Unable to load notifications</h3>
          <p class="field-hint" style="margin:0;">${escapeHtml(err?.message || 'Please check your connection and try again.')}</p>
          <div>
            <button type="button" id="notif-center-retry" class="btn btn-secondary btn-sm">Retry</button>
          </div>
        </div>
      `;
      listHost.querySelector('#notif-center-retry')?.addEventListener('click', loadList);
    }
  }

  async function loadPreferences() {
    try {
      const res = await fetchNotificationPreferences();
      const prefs = res?.preferences || {};
      prefsHost.innerHTML = `
        <form id="notif-prefs-form" class="surface-card panel-pad form-stack">
          <div>
            <h3 style="font-size:var(--text-base); margin:0;">Notification Preferences</h3>
            <p class="field-hint" style="margin:0.2rem 0 0;">Control which alert categories trigger notifications for your account.</p>
          </div>
          <div class="page-grid-2" style="gap:0.75rem;">
            <label class="pref-toggle-item">
              <input type="checkbox" name="orderUpdates" ${prefs.orderUpdates !== false ? 'checked' : ''} />
              <span>Order status updates</span>
            </label>
            <label class="pref-toggle-item">
              <input type="checkbox" name="pickupReminders" ${prefs.pickupReminders !== false ? 'checked' : ''} />
              <span>Pickup window reminders</span>
            </label>
            <label class="pref-toggle-item">
              <input type="checkbox" name="approvalUpdates" ${prefs.approvalUpdates !== false ? 'checked' : ''} />
              <span>Verification &amp; approval updates</span>
            </label>
            <label class="pref-toggle-item">
              <input type="checkbox" name="stockAlerts" ${prefs.stockAlerts !== false ? 'checked' : ''} />
              <span>Low-stock &amp; expiry alerts</span>
            </label>
            <label class="pref-toggle-item">
              <input type="checkbox" name="announcements" ${prefs.announcements !== false ? 'checked' : ''} />
              <span>Regional announcements</span>
            </label>
          </div>
          <div>
            <button type="submit" class="btn btn-primary btn-sm">Save Preferences</button>
          </div>
        </form>
      `;

      prefsHost.querySelector('#notif-prefs-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(e.currentTarget);
        try {
          await saveNotificationPreferences({
            orderUpdates: fd.has('orderUpdates'),
            pickupReminders: fd.has('pickupReminders'),
            approvalUpdates: fd.has('approvalUpdates'),
            stockAlerts: fd.has('stockAlerts'),
            announcements: fd.has('announcements'),
          });
          showToast('Notification preferences saved.', 'success');
        } catch (err) {
          showToast(err?.message || 'Could not save preferences.', 'error');
        }
      });
    } catch {
      prefsHost.innerHTML = '';
    }
  }

  controlsRow.querySelectorAll('[data-notif-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeFilter = btn.getAttribute('data-notif-filter');
      currentPage = 1;
      controlsRow.querySelectorAll('[data-notif-filter]').forEach((b) => {
        b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
      });
      loadList();
    });
  });

  controlsRow.querySelector('#notif-category-select')?.addEventListener('change', (e) => {
    activeCategory = e.target.value || 'ALL';
    currentPage = 1;
    loadList();
  });

  headerNode.querySelector('#notif-refresh-btn')?.addEventListener('click', loadList);

  headerNode.querySelector('#notif-mark-all-btn')?.addEventListener('click', async () => {
    try {
      await markAllNotificationsRead();
      showToast('All notifications marked read.', 'success');
      loadList();
    } catch (err) {
      showToast(err?.message || 'Could not mark notifications read.', 'error');
    }
  });

  loadList();
  loadPreferences();
}

export const renderNotificationCenter = renderNotificationCenterWorkspace;
