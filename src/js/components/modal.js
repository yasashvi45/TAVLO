import {escapeHtml} from '../utils/dom.js';

export function openModal({
  title,
  subtitle = '',
  bodyNode = null,
  bodyHtml = '',
  wide = false,
  size = '',
  onBound = null,
  onClose,
} = {}) {
  const root = document.getElementById('modal-root');
  if (!root) return {close() {}};

  const isWide = Boolean(wide || size === 'lg');

  root.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="generic-modal-title">
      <div class="modal-panel ${isWide ? 'modal-panel--wide' : ''} form-stack">
        <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:1rem; border-bottom:1px solid var(--color-border); padding-bottom:0.75rem;">
          <div>
            <h2 id="generic-modal-title" style="margin:0;">${escapeHtml(title || '')}</h2>
            ${subtitle ? `<p class="field-hint" style="margin:0.2rem 0 0;">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button type="button" id="generic-modal-close" class="btn btn-secondary btn-sm">Close</button>
        </div>
        <div id="generic-modal-body" class="form-stack"></div>
      </div>
    </div>
  `;

  const bodyEl = root.querySelector('#generic-modal-body');
  if (bodyEl) {
    if (bodyNode) {
      bodyEl.appendChild(bodyNode);
    } else if (bodyHtml) {
      bodyEl.innerHTML = bodyHtml;
    }
  }

  let closed = false;
  const handleKeyDown = (event) => {
    if (event.key === 'Escape') close();
  };

  const close = () => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', handleKeyDown);
    root.innerHTML = '';
    if (typeof onClose === 'function') onClose();
  };

  root.querySelector('#generic-modal-close')?.addEventListener('click', close);
  const backdrop = root.querySelector('.modal-backdrop');
  backdrop?.addEventListener('click', (event) => {
    if (event.target === backdrop) close();
  });
  document.addEventListener('keydown', handleKeyDown);

  if (typeof onBound === 'function' && bodyEl) {
    onBound(bodyEl, close);
  }

  return {close, bodyEl};
}

export function openConfirmModal({
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  requireInput = false,
  inputLabel = 'Reason',
  inputPlaceholder = '',
  onConfirm,
}) {
  const root = document.getElementById('modal-root');
  if (!root) return;

  root.innerHTML = `
    <div class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="modal-title">
      <div class="modal-panel">
        <h2 id="modal-title">${escapeHtml(title)}</h2>
        <p class="section-subtitle" style="margin-top: 0.625rem;">${escapeHtml(message)}</p>
        ${
          requireInput
            ? `
              <div class="field-group" style="margin-top: 1rem;">
                <label for="modal-reason-input" class="field-label">${escapeHtml(inputLabel)}</label>
                <input
                  id="modal-reason-input"
                  type="text"
                  class="field-input"
                  placeholder="${escapeHtml(inputPlaceholder)}"
                  required
                />
                <p id="modal-error" class="field-error" aria-live="polite"></p>
              </div>
            `
            : ''
        }
        <div class="modal-actions">
          <button type="button" id="modal-cancel-btn" class="btn btn-secondary">${escapeHtml(cancelLabel)}</button>
          <button type="button" id="modal-confirm-btn" class="btn btn-primary">${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    </div>
  `;

  const close = () => {
    root.innerHTML = '';
  };

  const cancelBtn = root.querySelector('#modal-cancel-btn');
  const confirmBtn = root.querySelector('#modal-confirm-btn');
  const inputEl = root.querySelector('#modal-reason-input');
  const errorEl = root.querySelector('#modal-error');

  if (cancelBtn) {
    cancelBtn.addEventListener('click', close);
  }

  if (confirmBtn) {
    confirmBtn.addEventListener('click', async () => {
      const value = inputEl ? inputEl.value.trim() : '';
      if (requireInput && !value) {
        if (errorEl) errorEl.textContent = 'Please enter a reason to continue.';
        return;
      }

      confirmBtn.setAttribute('disabled', 'true');
      try {
        await onConfirm(value);
        close();
      } catch (err) {
        confirmBtn.removeAttribute('disabled');
        if (errorEl) {
          errorEl.textContent = err instanceof Error ? err.message : 'Action failed.';
        }
      }
    });
  }

  const backdrop = root.querySelector('.modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
        close();
      }
    });
  }

  if (inputEl) {
    inputEl.focus();
  } else if (confirmBtn) {
    confirmBtn.focus();
  }
}
