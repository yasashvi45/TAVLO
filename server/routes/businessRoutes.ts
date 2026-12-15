import {Router} from 'express';
import {
  archiveBusinessListing,
  confirmBusinessPickupPin,
  createBusinessListing,
  getBusinessAnalytics,
  getBusinessListingDetail,
  getBusinessOverview,
  getBusinessProfile,
  listBusinessListings,
  listBusinessPickupLogs,
  listBusinessReservations,
  updateBusinessListing,
  updateBusinessProfile,
  uploadBusinessFoodImage,
  verifyPickupCode,
} from '../controllers/businessController.ts';
import {
  adjustBusinessListingStock,
  commitBusinessListingsImport,
  confirmBusinessOrder,
  createBusinessBranch,
  deleteBusinessBranch,
  deleteBusinessVerificationDoc,
  duplicateBusinessListing,
  exportBusinessListingsCsv,
  getBusinessOrderDetail,
  listBusinessBranches,
  listBusinessOrders,
  listBusinessVerificationDocs,
  pauseBusinessListing,
  readyBusinessOrder,
  rejectBusinessOrder,
  streamBusinessVerificationDoc,
  unpauseBusinessListing,
  updateBusinessBranch,
  uploadBusinessVerificationDoc,
  validateBusinessListingsImport,
} from '../controllers/businessOpsController.ts';
import {
  authenticateRequest,
  requireDatabaseConfigured,
  requireRole,
} from '../middleware/auth.ts';
import {USER_ROLES} from '../../shared/constants.js';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.BUSINESS));

router.get('/dashboard', getBusinessOverview);
router.get('/overview', getBusinessOverview);
router.get('/analytics', getBusinessAnalytics);
router.get('/profile', getBusinessProfile);
router.put('/profile', updateBusinessProfile);
router.post('/profile/confirm-pin', confirmBusinessPickupPin);

// Branches
router.get('/branches', listBusinessBranches);
router.post('/branches', createBusinessBranch);
router.put('/branches/:id', updateBusinessBranch);
router.delete('/branches/:id', deleteBusinessBranch);

// Private verification docs (strictly outside /uploads & /public)
router.get('/verification-docs', listBusinessVerificationDocs);
router.post('/verification-docs', uploadBusinessVerificationDoc);
router.get('/verification-docs/:id/file', streamBusinessVerificationDoc);
router.delete('/verification-docs/:id', deleteBusinessVerificationDoc);

// Catalog, quick actions & CSV bulk import/export
router.get('/listings', listBusinessListings);
router.get('/listings/export.csv', exportBusinessListingsCsv);
router.post('/listings/import/validate', validateBusinessListingsImport);
router.post('/listings/import/commit', commitBusinessListingsImport);
router.get('/listings/:id', getBusinessListingDetail);
router.post('/listings', createBusinessListing);
router.put('/listings/:id', updateBusinessListing);
router.patch('/listings/:id/archive', archiveBusinessListing);
router.patch('/listings/:id/pause', pauseBusinessListing);
router.patch('/listings/:id/unpause', unpauseBusinessListing);
router.patch('/listings/:id/stock', adjustBusinessListingStock);
router.post('/listings/:id/duplicate', duplicateBusinessListing);
router.post('/uploads', uploadBusinessFoodImage);

// Orders & Pickup Verification
router.get('/orders', listBusinessOrders);
router.get('/orders/:id', getBusinessOrderDetail);
router.patch('/orders/:id/confirm', confirmBusinessOrder);
router.patch('/orders/:id/ready', readyBusinessOrder);
router.patch('/orders/:id/reject', rejectBusinessOrder);

router.get('/reservations', listBusinessReservations);
router.post('/pickup/verify', verifyPickupCode);
router.get('/pickup-logs', listBusinessPickupLogs);

export default router;
