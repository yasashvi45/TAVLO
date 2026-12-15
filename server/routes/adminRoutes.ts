import {Router} from 'express';
import {
  approveBusiness,
  getAdminAnalytics,
  getAdminBusinessDetail,
  getAdminCustomerDetail,
  getAdminOverview,
  listAdminBusinesses,
  listAdminCustomers,
  listAdminListings,
  listAdminPickupLogs,
  listAdminReservations,
  moderateListing,
  reinstateBusiness,
  rejectBusiness,
  setUserActiveStatus,
  suspendBusiness,
} from '../controllers/adminController.ts';
import {
  addAdminCityArea,
  adjustAdminCustomerPoints,
  adminResetDemoData,
  cancelAdminOrder,
  createAdminAnnouncement,
  createAdminCategory,
  createAdminCity,
  createAdminLocation,
  createAdminSubcategory,
  deleteAdminCityArea,
  deleteAdminLocation,
  getAdminPointsOverview,
  listAdminAnnouncements,
  listAdminBusinessDocuments,
  listAdminCategories,
  listAdminCities,
  listAdminDirectoryEntries,
  listAdminLocations,
  listAdminOrders,
  listAdminWaitlistRequests,
  regeocodeAdminDirectoryEntry,
  reviewAdminVerificationDoc,
  streamAdminVerificationDoc,
  updateAdminCategory,
  updateAdminCity,
  updateAdminDirectoryEntry,
  updateAdminLocation,
  updateAdminPointsConfig,
  updateAdminSubcategory,
} from '../controllers/adminOpsController.ts';
import {
  authenticateRequest,
  requireDatabaseConfigured,
  requireRole,
} from '../middleware/auth.ts';
import {USER_ROLES} from '../../shared/constants.js';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.ADMIN));

router.get('/dashboard', getAdminOverview);
router.get('/overview', getAdminOverview);
router.get('/analytics', getAdminAnalytics);
router.get('/businesses', listAdminBusinesses);
router.get('/businesses/:id', getAdminBusinessDetail);
router.get('/businesses/:id/documents', listAdminBusinessDocuments);
router.patch('/businesses/:id/approve', approveBusiness);
router.patch('/businesses/:id/reject', rejectBusiness);
router.patch('/businesses/:id/suspend', suspendBusiness);
router.patch('/businesses/:id/reinstate', reinstateBusiness);

router.get('/directory', listAdminDirectoryEntries);
router.patch('/directory/:id', updateAdminDirectoryEntry);
router.post('/directory/:id/geocode', regeocodeAdminDirectoryEntry);

router.post('/demo/reset', adminResetDemoData);

router.get('/verification-docs/:id/file', streamAdminVerificationDoc);
router.patch('/verification-docs/:id/review', reviewAdminVerificationDoc);

router.get('/customers', listAdminCustomers);
router.get('/customers/:id', getAdminCustomerDetail);
router.patch('/users/:id/status', setUserActiveStatus);

router.get('/listings', listAdminListings);
router.patch('/listings/:id/moderate', moderateListing);

router.get('/orders', listAdminOrders);
router.patch('/orders/:id/cancel', cancelAdminOrder);

router.get('/categories', listAdminCategories);
router.post('/categories', createAdminCategory);
router.put('/categories/:id', updateAdminCategory);
router.post('/subcategories', createAdminSubcategory);
router.put('/subcategories/:id', updateAdminSubcategory);

router.get('/locations', listAdminLocations);
router.post('/locations', createAdminLocation);
router.put('/locations/:id', updateAdminLocation);
router.delete('/locations/:id', deleteAdminLocation);

router.get('/cities', listAdminCities);
router.post('/cities', createAdminCity);
router.patch('/cities/:id', updateAdminCity);
router.post('/cities/:id/areas', addAdminCityArea);
router.delete('/areas/:id', deleteAdminCityArea);
router.get('/waitlist', listAdminWaitlistRequests);

router.get('/points', getAdminPointsOverview);
router.put('/points/config', updateAdminPointsConfig);
router.post('/points/adjust', adjustAdminCustomerPoints);

router.get('/announcements', listAdminAnnouncements);
router.post('/announcements', createAdminAnnouncement);

router.get('/reservations', listAdminReservations);
router.get('/pickup-logs', listAdminPickupLogs);

export default router;
