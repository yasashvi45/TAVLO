import {
  SUPPORT_CATEGORIES,
  SUPPORT_CATEGORY_LABELS,
  SUPPORT_PRIORITIES,
  SUPPORT_STATUSES,
  USER_ROLES,
} from '../../../shared/constants.js';
import {apiFetchBlob, apiGet, apiPatch, apiPost} from '../services/apiClient.js';
import {getLocationState} from '../services/locationState.js';
import {escapeHtml, formatDateTime} from '../utils/dom.js';
import {openModal} from './modal.js';
import {showToast} from './toast.js';

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read selected file.'));
    reader.readAsDataURL(file);
  });
}

function renderPriorityTag(priority) {
  const map = {
    LOW: 'status-tag--muted',
    MEDIUM: 'status-tag--muted',
    HIGH: 'status-tag--warning',
    URGENT: 'status-tag--danger',
  };
  return `<span class="status-tag ${map[priority] || 'status-tag--muted'}">${escapeHtml(priority)}</span>`;
}

function renderTicketStatusTag(status) {
  const map = {
    OPEN: 'status-tag--warning',
    IN_PROGRESS: 'status-tag--success',
    WAITING_ON_USER: 'status-tag--danger',
    RESOLVED: 'status-tag--success',
    CLOSED: 'status-tag--muted',
  };
  return `<span class="status-tag ${map[status] || 'status-tag--muted'}">${escapeHtml(String(status || '').replace(/_/g, ' '))}</span>`;
}

async function loadThreadInto(threadRoot, ticketId, {isAdmin = false, onTicketMutated} = {}) {
  if (!threadRoot || !threadRoot.isConnected) return;
  threadRoot.innerHTML = '<div class="skeleton-block" style="height:220px;"></div>';

  try {
    const data = await apiGet(`/api/support/tickets/${encodeURIComponent(ticketId)}`);
    if (!threadRoot.isConnected) return;
    const t = data?.ticket;
    const messages = Array.isArray(data?.messages) ? data.messages : [];
    if (!t) {
      threadRoot.innerHTML = '<p class="field-hint">Ticket details unavailable.</p>';
      return;
    }

    threadRoot.innerHTML = `
      <div class="surface-card panel-pad form-stack" style="gap:1rem;">
        <div style="display:flex; flex-wrap:wrap; justify-content:space-between; gap:0.5rem; align-items:flex-start;">
          <div>
            <span class="mono-code">${escapeHtml(t.ticketNumber)}</span>
            <h2 style="font-size:var(--text-lg); margin:0.25rem 0 0;">${escapeHtml(t.subject)}</h2>
            <p class="field-hint" style="margin:0.2rem 0 0;">
              ${escapeHtml(SUPPORT_CATEGORY_LABELS[t.category] || t.category)}
              ${t.city ? ` &middot; ${escapeHtml(t.city)}` : ''}
              ${t.orderNumber ? ` &middot; Order <span class="mono-code">${escapeHtml(t.orderNumber)}</span>` : ''}
            </p>
            ${
              isAdmin
                ? `<p class="field-hint" style="margin:0.15rem 0 0;">From ${escapeHtml(t.creatorName)} (${escapeHtml(t.creatorRole)}) &middot; ${escapeHtml(t.creatorEmail)}</p>`
                : ''
            }
          </div>
          <div style="display:flex; flex-wrap:wrap; gap:0.4rem; align-items:center;">
            ${renderPriorityTag(t.priority)}
            ${renderTicketStatusTag(t.status)}
          </div>
        </div>

        ${
          isAdmin
            ? `
            <div style="display:flex; flex-wrap:wrap; gap:0.5rem; align-items:end; padding:0.75rem; background:var(--color-cream-elevated); border:1px solid var(--color-border); border-radius:var(--radius-sm);">
              <div class="field-group" style="min-width:150px;">
                <label class="field-label" style="font-size:var(--text-xs);" for="admin-sup-status">Update Status</label>
                <select id="admin-sup-status" class="field-select" style="min-height:36px;">
                  ${SUPPORT_STATUSES.map((s) => `<option value="${s}" ${t.status === s ? 'selected' : ''}>${s.replace(/_/g, ' ')}</option>`).join('')}
                </select>
              </div>
              <div class="field-group" style="min-width:130px;">
                <label class="field-label" style="font-size:var(--text-xs);" for="admin-sup-priority">Priority</label>
                <select id="admin-sup-priority" class="field-select" style="min-height:36px;">
                  ${SUPPORT_PRIORITIES.map((p) => `<option value="${p}" ${t.priority === p ? 'selected' : ''}>${p}</option>`).join('')}
                </select>
              </div>
              <button type="button" id="admin-sup-assign-me" class="btn btn-secondary btn-sm">${t.assignedAdminName ? `Assigned: ${escapeHtml(t.assignedAdminName)}` : 'Assign to Me'}</button>
              <button type="button" id="admin-sup-save-meta" class="btn btn-primary btn-sm">Save Status</button>
            </div>
          `
            : ''
        }

        <div class="support-thread-list" id="support-thread-scroll">
          ${messages
            .map((m) => {
              const cls = m.isInternalNote
                ? 'support-msg support-msg--internal'
                : m.senderRole === USER_ROLES.ADMIN
                  ? 'support-msg support-msg--admin'
                  : 'support-msg';
              return `
                <article class="${cls}">
                  <div style="display:flex; justify-content:space-between; gap:0.5rem; font-size:var(--text-xs);">
                    <strong>
                      ${escapeHtml(m.senderName)} (${escapeHtml(m.senderRole)})
                      ${m.isInternalNote ? ' &middot; Internal Note' : ''}
                    </strong>
                    <span class="field-hint">${escapeHtml(formatDateTime(m.createdAt))}</span>
                  </div>
                  <p style="margin:0; white-space:pre-wrap; font-size:var(--text-sm);">${escapeHtml(m.message)}</p>
                  ${
                    Array.isArray(m.attachments) && m.attachments.length > 0
                      ? `<div style="display:flex; flex-wrap:wrap; gap:0.5rem; margin-top:0.25rem;">
                          ${m.attachments
                            .map(
                              (att) =>
                                `<button type="button" class="btn btn-secondary btn-sm" data-view-support-att="${escapeHtml(att.id)}" data-att-name="${escapeHtml(att.originalFilename)}">View Attachment (${escapeHtml(att.originalFilename)})</button>`,
                            )
                            .join('')}
                        </div>`
                      : ''
                  }
                </article>
              `;
            })
            .join('')}
        </div>

        <form id="support-reply-form" class="form-stack" style="gap:0.625rem;" novalidate>
          <div class="field-group">
            <label for="support-reply-text" class="field-label">Reply</label>
            <textarea id="support-reply-text" name="message" rows="3" class="field-textarea" placeholder="Write a message..." required></textarea>
          </div>
          <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:0.75rem;">
            <div style="display:flex; flex-wrap:wrap; align-items:center; gap:0.75rem;">
              <input id="support-reply-file" type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" class="field-input" style="min-height:36px; padding:0.3rem; max-width:250px;" />
              ${
                isAdmin
                  ? `<label style="display:inline-flex; align-items:center; gap:0.4rem; font-size:var(--text-xs); cursor:pointer;">
                      <input type="checkbox" id="support-reply-internal" />
                      <span>Internal admin note (hidden from user)</span>
                    </label>`
                  : ''
              }
            </div>
            <button type="submit" id="support-reply-submit" class="btn btn-primary btn-sm">Send Reply</button>
          </div>
        </form>
      </div>
    `;

    const scrollEl = threadRoot.querySelector('#support-thread-scroll');
    if (scrollEl) scrollEl.scrollTop = scrollEl.scrollHeight;

    threadRoot.querySelectorAll('[data-view-support-att]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const attId = btn.getAttribute('data-view-support-att');
        const attName = btn.getAttribute('data-att-name') || 'Attachment';
        if (!attId) return;
        const origLabel = btn.textContent;
        btn.setAttribute('disabled', 'true');
        btn.textContent = 'Opening...';
        try {
          const {blob, contentType} = await apiFetchBlob(
            `/api/support/attachments/${encodeURIComponent(attId)}/file`,
          );
          const objUrl = URL.createObjectURL(blob);
          const isPdf = String(contentType || '').toLowerCase().includes('pdf');
          const previewHtml = isPdf
            ? `<iframe src="${objUrl}" title="${escapeHtml(attName)}" style="width:100%; height:65vh; border:1px solid var(--color-border); border-radius:var(--radius-sm);"></iframe>`
            : `<img src="${objUrl}" alt="${escapeHtml(attName)}" style="max-width:100%; max-height:65vh; object-fit:contain; border-radius:var(--radius-sm); display:block; margin-inline:auto;" />`;
          openModal({
            title: attName,
            size: 'lg',
            bodyHtml: `
              <div class="form-stack">
                ${previewHtml}
                <div class="modal-actions">
                  <a href="${objUrl}" download="${escapeHtml(attName)}" class="btn btn-primary btn-sm">Download File</a>
                </div>
              </div>
            `,
            onClose: () => URL.revokeObjectURL(objUrl),
          });
        } catch (err) {
          showToast(err.message || 'Could not open attachment.', 'error');
        } finally {
          btn.removeAttribute('disabled');
          btn.textContent = origLabel;
        }
      });
    });

    if (isAdmin) {
      threadRoot.querySelector('#admin-sup-save-meta')?.addEventListener('click', async () => {
        const status = threadRoot.querySelector('#admin-sup-status')?.value;
        const priority = threadRoot.querySelector('#admin-sup-priority')?.value;
        try {
          await apiPatch(`/api/support/tickets/${encodeURIComponent(ticketId)}`, {status, priority});
          showToast('Ticket status updated.', 'success');
          if (onTicketMutated) onTicketMutated();
          loadThreadInto(threadRoot, ticketId, {isAdmin, onTicketMutated});
        } catch (err) {
          showToast(err.message || 'Could not update ticket.', 'error');
        }
      });

      threadRoot.querySelector('#admin-sup-assign-me')?.addEventListener('click', async () => {
        try {
          await apiPatch(`/api/support/tickets/${encodeURIComponent(ticketId)}`, {assignToMe: true});
          showToast('Ticket assigned to you.', 'success');
          if (onTicketMutated) onTicketMutated();
          loadThreadInto(threadRoot, ticketId, {isAdmin, onTicketMutated});
        } catch (err) {
          showToast(err.message || 'Could not assign ticket.', 'error');
        }
      });
    }

    const replyForm = threadRoot.querySelector('#support-reply-form');
    replyForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const message = replyForm.message.value.trim();
      if (!message) {
        showToast('Enter a reply message.', 'error');
        return;
      }

      const fileInput = threadRoot.querySelector('#support-reply-file');
      const internalChk = threadRoot.querySelector('#support-reply-internal');
      const submitBtn = threadRoot.querySelector('#support-reply-submit');
      let attachmentDataUrl = null;
      let attachmentFilename = null;

      const file = fileInput?.files?.[0];
      if (file) {
        if (file.size > 3.5 * 1024 * 1024) {
          showToast('Attachment must be under 3.5 MB.', 'error');
          return;
        }
        attachmentDataUrl = await readFileAsDataUrl(file);
        attachmentFilename = file.name;
      }

      submitBtn?.setAttribute('disabled', 'true');
      try {
        await apiPost(`/api/support/tickets/${encodeURIComponent(ticketId)}/messages`, {
          message,
          isInternalNote: Boolean(internalChk?.checked),
          attachmentDataUrl,
          attachmentFilename,
        });
        showToast('Reply sent.', 'success');
        if (onTicketMutated) onTicketMutated();
        loadThreadInto(threadRoot, ticketId, {isAdmin, onTicketMutated});
      } catch (err) {
        showToast(err.message || 'Failed to send reply.', 'error');
        submitBtn?.removeAttribute('disabled');
      }
    });
  } catch (err) {
    if (!threadRoot.isConnected) return;
    threadRoot.innerHTML = `<div class="surface-card panel-pad"><p class="field-error">${escapeHtml(err.message || 'Failed to load ticket.')}</p></div>`;
  }
}

export async function renderUserSupportPane(bodyEl, {role, ordersList = []} = {}) {
  if (!bodyEl || !bodyEl.isConnected) return;

  const loc = getLocationState();
  let selectedTicketId = null;

  bodyEl.innerHTML = `
    <div id="user-support-kpis" class="kpi-grid-4">
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
    </div>

    <div class="support-split">
      <div class="form-stack">
        <form id="support-create-form" class="surface-card panel-pad form-stack" novalidate>
          <h2 style="font-size:var(--text-lg); margin:0;">Open Support Ticket</h2>
          <p class="field-hint" style="margin:0;">Reach TAVLO Operations directly for order, pickup, or account help.</p>

          <div class="form-grid-2">
            <div class="field-group">
              <label for="sup-category" class="field-label">Topic</label>
              <select id="sup-category" name="category" class="field-select">
                ${SUPPORT_CATEGORIES.map((c) => `<option value="${c}">${escapeHtml(SUPPORT_CATEGORY_LABELS[c] || c)}</option>`).join('')}
              </select>
            </div>
            <div class="field-group">
              <label for="sup-priority" class="field-label">Urgency</label>
              <select id="sup-priority" name="priority" class="field-select">
                <option value="LOW">Low</option>
                <option value="MEDIUM" selected>Medium</option>
                <option value="HIGH">High</option>
                <option value="URGENT">Urgent</option>
              </select>
            </div>
          </div>

          ${
            ordersList.length > 0
              ? `
              <div class="field-group">
                <label for="sup-order" class="field-label">Related Order (optional)</label>
                <select id="sup-order" name="orderId" class="field-select">
                  <option value="">No specific order</option>
                  ${ordersList
                    .slice(0, 20)
                    .map(
                      (o) =>
                        `<option value="${escapeHtml(o.id)}">${escapeHtml(o.orderNumber)} — ${escapeHtml(o.businessName || o.customerName || '')} (${escapeHtml(o.status)})</option>`,
                    )
                    .join('')}
                </select>
              </div>
            `
              : ''
          }

          <div class="field-group">
            <label for="sup-subject" class="field-label">Subject</label>
            <input id="sup-subject" name="subject" type="text" maxlength="160" class="field-input" placeholder="e.g. Pickup window verification question" required />
          </div>

          <div class="field-group">
            <label for="sup-message" class="field-label">Details</label>
            <textarea id="sup-message" name="message" rows="3" class="field-textarea" placeholder="Describe the issue clearly..." required></textarea>
          </div>

          <div class="field-group">
            <label for="sup-attachment" class="field-label">Screenshot or Document (optional, PNG/JPG/PDF)</label>
            <input id="sup-attachment" type="file" accept=".png,.jpg,.jpeg,.webp,.pdf" class="field-input" style="padding:0.4rem;" />
          </div>

          <p id="sup-create-error" class="field-error" aria-live="polite"></p>
          <button type="submit" id="sup-create-submit" class="btn btn-primary">Submit Support Ticket</button>
        </form>

        <div class="surface-card panel-pad form-stack">
          <div style="display:flex; justify-content:space-between; align-items:center;">
            <h2 style="font-size:var(--text-lg); margin:0;">Your Tickets</h2>
            <select id="sup-filter-status" class="field-select" style="min-height:36px; width:auto;">
              <option value="ALL">All Statuses</option>
              <option value="ACTIVE_QUEUE">Active</option>
              <option value="RESOLVED">Resolved</option>
            </select>
          </div>
          <div id="user-support-list" class="form-stack" style="gap:0.5rem;">
            <p class="field-hint">Loading tickets...</p>
          </div>
        </div>
      </div>

      <div id="user-support-thread">
        <div class="surface-card panel-pad">
          <p class="field-hint">Select any ticket on the left to inspect replies and respond.</p>
        </div>
      </div>
    </div>
  `;

  const kpisEl = bodyEl.querySelector('#user-support-kpis');
  const listEl = bodyEl.querySelector('#user-support-list');
  const threadEl = bodyEl.querySelector('#user-support-thread');
  const statusSelect = bodyEl.querySelector('#sup-filter-status');

  const refreshTickets = async () => {
    try {
      const status = statusSelect?.value || 'ALL';
      const data = await apiGet(`/api/support/tickets?status=${encodeURIComponent(status)}`);
      if (!listEl || !listEl.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const sum = data?.summary || {};

      if (kpisEl) {
        kpisEl.innerHTML = `
          <div class="kpi-card"><span class="section-kicker">Open</span><p class="stat-value tabular-nums">${sum.open || 0}</p></div>
          <div class="kpi-card"><span class="section-kicker">In Progress</span><p class="stat-value tabular-nums">${sum.inProgress || 0}</p></div>
          <div class="kpi-card"><span class="section-kicker">Needs Reply</span><p class="stat-value tabular-nums">${sum.waitingOnUser || 0}</p></div>
          <div class="kpi-card kpi-card--sage"><span class="section-kicker">Resolved</span><p class="stat-value tabular-nums">${sum.resolved || 0}</p></div>
        `;
      }

      if (items.length === 0) {
        listEl.innerHTML = '<p class="field-hint">No support tickets submitted yet.</p>';
        return;
      }

      if (!selectedTicketId || !items.some((t) => t.id === selectedTicketId)) {
        selectedTicketId = items[0].id;
        loadThreadInto(threadEl, selectedTicketId, {isAdmin: false, onTicketMutated: refreshTickets});
      }

      listEl.innerHTML = items
        .map(
          (t) => `
        <button
          type="button"
          class="store-mini-card ${selectedTicketId === t.id ? 'store-mini-card--active' : ''}"
          style="text-align:left; cursor:pointer; width:100%;"
          data-open-ticket="${escapeHtml(t.id)}"
        >
          <div style="display:flex; justify-content:space-between; gap:0.5rem; align-items:center;">
            <span class="mono-code">${escapeHtml(t.ticketNumber)}</span>
            ${renderTicketStatusTag(t.status)}
          </div>
          <strong style="font-size:var(--text-sm);">${escapeHtml(t.subject)}</strong>
          <span class="field-hint">${escapeHtml(SUPPORT_CATEGORY_LABELS[t.category] || t.category)} &middot; ${t.messageCount} msg(s) &middot; ${escapeHtml(formatDateTime(t.lastReplyAt))}</span>
        </button>
      `,
        )
        .join('');

      listEl.querySelectorAll('[data-open-ticket]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedTicketId = btn.getAttribute('data-open-ticket');
          listEl.querySelectorAll('[data-open-ticket]').forEach((b) => {
            b.classList.toggle('store-mini-card--active', b === btn);
          });
          loadThreadInto(threadEl, selectedTicketId, {isAdmin: false, onTicketMutated: refreshTickets});
        });
      });
    } catch (err) {
      if (listEl) listEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Unable to load tickets.')}</p>`;
    }
  };

  statusSelect?.addEventListener('change', refreshTickets);

  const createForm = bodyEl.querySelector('#support-create-form');
  const errEl = bodyEl.querySelector('#sup-create-error');
  const submitBtn = bodyEl.querySelector('#sup-create-submit');

  createForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (errEl) errEl.textContent = '';

    const subject = createForm.subject.value.trim();
    const message = createForm.message.value.trim();
    if (subject.length < 3 || message.length < 5) {
      if (errEl) errEl.textContent = 'Please provide a clear subject and description.';
      return;
    }

    const fileInput = bodyEl.querySelector('#sup-attachment');
    let attachmentDataUrl = null;
    let attachmentFilename = null;
    const file = fileInput?.files?.[0];
    if (file) {
      if (file.size > 3.5 * 1024 * 1024) {
        if (errEl) errEl.textContent = 'Attachment must be under 3.5 MB.';
        return;
      }
      attachmentDataUrl = await readFileAsDataUrl(file);
      attachmentFilename = file.name;
    }

    submitBtn?.setAttribute('disabled', 'true');
    if (submitBtn) submitBtn.textContent = 'Submitting...';
    try {
      const created = await apiPost('/api/support/tickets', {
        category: createForm.category.value,
        priority: createForm.priority.value,
        orderId: createForm.orderId?.value || null,
        city: role === USER_ROLES.CUSTOMER ? loc.city : undefined,
        subject,
        message,
        attachmentDataUrl,
        attachmentFilename,
      });
      showToast(`Support ticket ${created?.ticket?.ticketNumber || ''} created.`, 'success');
      createForm.reset();
      selectedTicketId = created?.ticket?.id || null;
      await refreshTickets();
      if (selectedTicketId) {
        loadThreadInto(threadEl, selectedTicketId, {isAdmin: false, onTicketMutated: refreshTickets});
      }
    } catch (err) {
      if (errEl) errEl.textContent = err.message || 'Unable to submit ticket.';
    } finally {
      submitBtn?.removeAttribute('disabled');
      if (submitBtn) submitBtn.textContent = 'Submit Support Ticket';
    }
  });

  await refreshTickets();
}

export async function renderAdminSupportPane(bodyEl) {
  if (!bodyEl || !bodyEl.isConnected) return;

  let selectedTicketId = null;

  bodyEl.innerHTML = `
    <div id="admin-sup-kpis" class="kpi-grid-4">
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
      <div class="skeleton-block" style="height:84px;"></div>
    </div>

    <div class="surface-card panel-pad">
      <div class="table-toolbar">
        <div class="table-toolbar-controls">
          <input id="admin-sup-search" type="search" class="field-input table-search-input" placeholder="Search ticket #, user, store..." />
          <select id="admin-sup-filter-status" class="field-select" style="min-height:40px; width:auto;">
            <option value="ACTIVE_QUEUE">Active Queue</option>
            <option value="ALL">All Statuses</option>
            ${SUPPORT_STATUSES.map((s) => `<option value="${s}">${s.replace(/_/g, ' ')}</option>`).join('')}
          </select>
          <select id="admin-sup-filter-priority" class="field-select" style="min-height:40px; width:auto;">
            <option value="ALL">All Priorities</option>
            ${SUPPORT_PRIORITIES.map((p) => `<option value="${p}">${p}</option>`).join('')}
          </select>
          <select id="admin-sup-filter-role" class="field-select" style="min-height:40px; width:auto;">
            <option value="ALL">Customer &amp; Business</option>
            <option value="CUSTOMER">Customers Only</option>
            <option value="BUSINESS">Businesses Only</option>
          </select>
        </div>
        <button type="button" id="admin-sup-refresh" class="btn btn-secondary btn-sm">Refresh Queue</button>
      </div>
    </div>

    <div class="support-split">
      <div id="admin-sup-queue" class="surface-card panel-pad form-stack" style="gap:0.55rem;">
        <p class="field-hint">Loading support queue...</p>
      </div>
      <div id="admin-sup-thread">
        <div class="surface-card panel-pad">
          <p class="field-hint">Select a ticket from the queue to review attachments, assign ownership, reply, or close.</p>
        </div>
      </div>
    </div>
  `;

  const kpisEl = bodyEl.querySelector('#admin-sup-kpis');
  const queueEl = bodyEl.querySelector('#admin-sup-queue');
  const threadEl = bodyEl.querySelector('#admin-sup-thread');
  const searchInput = bodyEl.querySelector('#admin-sup-search');
  const statusSelect = bodyEl.querySelector('#admin-sup-filter-status');
  const prioritySelect = bodyEl.querySelector('#admin-sup-filter-priority');
  const roleSelect = bodyEl.querySelector('#admin-sup-filter-role');

  let debounceTimer = null;

  const loadQueue = async () => {
    const params = new URLSearchParams({
      status: statusSelect?.value || 'ACTIVE_QUEUE',
      priority: prioritySelect?.value || 'ALL',
      role: roleSelect?.value || 'ALL',
      limit: '35',
    });
    if (searchInput?.value.trim()) params.set('q', searchInput.value.trim());

    try {
      const data = await apiGet(`/api/support/tickets?${params.toString()}`);
      if (!queueEl || !queueEl.isConnected) return;
      const items = Array.isArray(data?.items) ? data.items : [];
      const sum = data?.summary || {};

      if (kpisEl) {
        kpisEl.innerHTML = `
          <div class="kpi-card"><span class="section-kicker">Open Tickets</span><p class="stat-value tabular-nums">${sum.open || 0}</p></div>
          <div class="kpi-card"><span class="section-kicker">In Progress</span><p class="stat-value tabular-nums">${sum.inProgress || 0}</p></div>
          <div class="kpi-card kpi-card--forest"><span class="section-kicker">High / Urgent Open</span><p class="stat-value tabular-nums">${sum.urgentOpen || 0}</p></div>
          <div class="kpi-card kpi-card--sage"><span class="section-kicker">Resolved</span><p class="stat-value tabular-nums">${sum.resolved || 0}</p></div>
        `;
      }

      if (items.length === 0) {
        queueEl.innerHTML = '<p class="field-hint">No tickets match the current queue filters.</p>';
        return;
      }

      if (!selectedTicketId || !items.some((t) => t.id === selectedTicketId)) {
        selectedTicketId = items[0].id;
        loadThreadInto(threadEl, selectedTicketId, {isAdmin: true, onTicketMutated: loadQueue});
      }

      queueEl.innerHTML = items
        .map(
          (t) => `
        <button
          type="button"
          class="store-mini-card ${selectedTicketId === t.id ? 'store-mini-card--active' : ''}"
          style="text-align:left; cursor:pointer; width:100%;"
          data-admin-ticket="${escapeHtml(t.id)}"
        >
          <div style="display:flex; justify-content:space-between; gap:0.5rem; align-items:center;">
            <span class="mono-code">${escapeHtml(t.ticketNumber)}</span>
            <div style="display:flex; gap:0.35rem;">
              ${renderPriorityTag(t.priority)}
              ${renderTicketStatusTag(t.status)}
            </div>
          </div>
          <strong style="font-size:var(--text-sm);">${escapeHtml(t.subject)}</strong>
          <span class="field-hint">
            ${escapeHtml(t.creatorName)} (${escapeHtml(t.creatorRole)})
            ${t.businessName ? ` &middot; ${escapeHtml(t.businessName)}` : ''}
            ${t.city ? ` &middot; ${escapeHtml(t.city)}` : ''}
          </span>
        </button>
      `,
        )
        .join('');

      queueEl.querySelectorAll('[data-admin-ticket]').forEach((btn) => {
        btn.addEventListener('click', () => {
          selectedTicketId = btn.getAttribute('data-admin-ticket');
          queueEl.querySelectorAll('[data-admin-ticket]').forEach((b) => {
            b.classList.toggle('store-mini-card--active', b === btn);
          });
          loadThreadInto(threadEl, selectedTicketId, {isAdmin: true, onTicketMutated: loadQueue});
        });
      });
    } catch (err) {
      if (queueEl) queueEl.innerHTML = `<p class="field-error">${escapeHtml(err.message || 'Queue load failed.')}</p>`;
    }
  };

  searchInput?.addEventListener('input', () => {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(loadQueue, 240);
  });
  statusSelect?.addEventListener('change', loadQueue);
  prioritySelect?.addEventListener('change', loadQueue);
  roleSelect?.addEventListener('change', loadQueue);
  bodyEl.querySelector('#admin-sup-refresh')?.addEventListener('click', loadQueue);

  await loadQueue();
}
