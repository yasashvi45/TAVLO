import {escapeHtml} from '../utils/dom.js';

export function showToast(message, type = 'success') {
  const region = document.getElementById('toast-region');
  if (!region) return;

  const toast = document.createElement('div');
  toast.className = `toast-item ${type === 'error' ? 'toast-item--error' : 'toast-item--success'}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  toast.innerHTML = `
    <span>${escapeHtml(message)}</span>
    <button type="button" class="toast-close" aria-label="Dismiss notification">&times;</button>
  `;

  const closeBtn = toast.querySelector('.toast-close');
  const removeToast = () => {
    if (toast.parentElement) {
      toast.parentElement.removeChild(toast);
    }
  };

  if (closeBtn) {
    closeBtn.addEventListener('click', removeToast);
  }

  region.appendChild(toast);
  window.setTimeout(removeToast, 4500);
}
