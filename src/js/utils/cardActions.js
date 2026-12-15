import {USER_ROLES} from '../../../shared/constants.js';
import {openCartDrawer} from '../components/cartDrawer.js';
import {showToast} from '../components/toast.js';
import {navigate} from '../router/router.js';
import {apiDelete, apiPost} from '../services/apiClient.js';
import {getAppState} from '../services/authState.js';
import {addToCart} from '../services/cartState.js';

export function bindFoodCardActions(rootEl) {
  if (!rootEl) return;

  rootEl.querySelectorAll('[data-quick-add-listing]').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const {user, demoSession} = getAppState();
      const isDemo = Boolean(demoSession?.isDemo);
      const effectiveRole = isDemo ? demoSession.role : user?.role;
      if (!isDemo && !user) {
        showToast('Sign in as a Customer to add surplus items to your cart.', 'error');
        navigate('/signin/customer');
        return;
      }
      if (effectiveRole !== USER_ROLES.CUSTOMER) {
        showToast(
          isDemo
            ? 'Switch to Customer Demo to reserve surplus food.'
            : 'Switch to a Customer account to reserve surplus food.',
          'error',
        );
        return;
      }

      const listingId = btn.getAttribute('data-quick-add-listing');
      const variantId = btn.getAttribute('data-variant-id') || null;
      const origText = btn.textContent;
      btn.setAttribute('disabled', 'true');
      btn.textContent = 'Adding...';

      try {
        await addToCart({listingId, variantId, quantity: 1});
        showToast('Added to pickup cart.', 'success');
        openCartDrawer();
      } catch (err) {
        showToast(err.message || 'Could not add item to cart.', 'error');
      } finally {
        btn.removeAttribute('disabled');
        btn.textContent = origText;
      }
    });
  });

  rootEl.querySelectorAll('[data-save-listing]').forEach((btn) => {
    btn.addEventListener('click', async (event) => {
      event.preventDefault();
      event.stopPropagation();

      const {user, demoSession} = getAppState();
      const isDemo = Boolean(demoSession?.isDemo);
      const effectiveRole = isDemo ? demoSession.role : user?.role;
      if (!isDemo && !user) {
        showToast('Sign in to save favorite surplus parcels.', 'error');
        navigate('/signin/customer');
        return;
      }
      if (effectiveRole !== USER_ROLES.CUSTOMER) {
        showToast(
          isDemo
            ? 'Saving items is available in Customer Demo.'
            : 'Saving items is available on Customer accounts.',
          'error',
        );
        return;
      }

      const listingId = btn.getAttribute('data-save-listing');
      const currentlySaved = btn.getAttribute('data-saved') === 'true';

      try {
        if (currentlySaved) {
          await apiDelete(`/api/customer/saved/${encodeURIComponent(listingId)}`);
          btn.setAttribute('data-saved', 'false');
          btn.setAttribute('aria-pressed', 'false');
          btn.querySelector('svg')?.setAttribute('fill', 'none');
          showToast('Removed from Saved items.', 'success');
        } else {
          await apiPost(`/api/customer/saved/${encodeURIComponent(listingId)}`, {});
          btn.setAttribute('data-saved', 'true');
          btn.setAttribute('aria-pressed', 'true');
          btn.querySelector('svg')?.setAttribute('fill', 'currentColor');
          showToast('Saved to your Customer favorites.', 'success');
        }
      } catch (err) {
        showToast(err.message || 'Could not update saved state.', 'error');
      }
    });
  });
}
