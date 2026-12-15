import {Router} from 'express';
import {
  cancelCustomerOrder,
  getCustomerOrderDetail,
  listCustomerOrders,
  listSavedListings,
  reorderCustomerOrder,
  saveListing,
  unsaveListing,
} from '../controllers/cartOrdersController.ts';
import {
  applyCustomerReferral,
  followBusiness,
  getCustomerDashboard,
  getCustomerPoints,
  getCustomerProfile,
  listFollowedBusinesses,
  listRecentlyViewed,
  recordRecentlyViewed,
  unfollowBusiness,
  updateCustomerProfile,
} from '../controllers/customerController.ts';
import {listCustomerReservations} from '../controllers/reservationsController.ts';
import {
  authenticateRequest,
  requireDatabaseConfigured,
  requireRole,
} from '../middleware/auth.ts';
import {USER_ROLES} from '../../shared/constants.js';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));

router.get('/dashboard', getCustomerDashboard);
router.get('/profile', getCustomerProfile);
router.put('/profile', updateCustomerProfile);
router.get('/points', getCustomerPoints);
router.post('/points/referral', applyCustomerReferral);
router.get('/followed-businesses', listFollowedBusinesses);
router.post('/followed-businesses/:businessId', followBusiness);
router.delete('/followed-businesses/:businessId', unfollowBusiness);
router.get('/recently-viewed', listRecentlyViewed);
router.post('/recently-viewed/:listingId', recordRecentlyViewed);
router.get('/reservations', listCustomerReservations);
router.get('/orders', listCustomerOrders);
router.get('/orders/:id', getCustomerOrderDetail);
router.post('/orders/:id/cancel', cancelCustomerOrder);
router.post('/orders/:id/reorder', reorderCustomerOrder);
router.get('/saved', listSavedListings);
router.post('/saved/:listingId', saveListing);
router.delete('/saved/:listingId', unsaveListing);

export default router;
