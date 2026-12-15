import {Router} from 'express';
import {USER_ROLES} from '../../shared/constants.js';
import {attachDemoActor, requireDemoRole} from './demo/demoSandboxHelpers.ts';
import {
  demoAddCartItem,
  demoApplyCustomerReferral,
  demoArchiveNotification,
  demoCancelCustomerOrder,
  demoCancelReservation,
  demoCheckoutCart,
  demoClearCart,
  demoCreateReservation,
  demoCreateSupportTicket,
  demoCustomerDashboard,
  demoDeleteNotification,
  demoFollowBusiness,
  demoFoodDetail,
  demoGeoCategories,
  demoGeoCatalogue,
  demoGeoCheckCity,
  demoGeoCoverage,
  demoGeoDirectory,
  demoGeoGeocode,
  demoGeoHierarchy,
  demoGeoNearbyStores,
  demoGeoReverse,
  demoGeoStoreDetail,
  demoGeoWaitlist,
  demoGetCart,
  demoGetCustomerOrderDetail,
  demoGetCustomerPoints,
  demoGetCustomerProfile,
  demoGetNotificationPrefs,
  demoGetReservationDetail,
  demoGetSupportTicketDetail,
  demoListCustomerOrders,
  demoListFollowedBusinesses,
  demoListFood,
  demoListNotifications,
  demoListRecentlyViewed,
  demoListReservations,
  demoListSavedListings,
  demoListSupportTickets,
  demoMarkAllNotificationsRead,
  demoMarkNotificationRead,
  demoPublicImpact,
  demoRecordRecentlyViewed,
  demoRemoveCartItem,
  demoReorderCustomerOrder,
  demoReplySupportTicket,
  demoSaveListing,
  demoSearchSuggestions,
  demoStreamSupportAttachment,
  demoUnfollowBusiness,
  demoUnsaveListing,
  demoUnreadNotificationCount,
  demoUpdateCartItem,
  demoUpdateCustomerProfile,
  demoUpdateNotificationPrefs,
  demoUpdateSupportTicketStatus,
} from './demo/demoPublicAndCustomer.ts';
import {
  demoAdjustBusinessListingStock,
  demoArchiveBusinessListing,
  demoBusinessAnalytics,
  demoBusinessOverview,
  demoCommitBusinessListingsImport,
  demoConfirmBusinessOrder,
  demoConfirmBusinessPickupPin,
  demoCreateBusinessBranch,
  demoCreateBusinessListing,
  demoDeleteBusinessBranch,
  demoDeleteBusinessVerificationDoc,
  demoDuplicateBusinessListing,
  demoExportBusinessListingsCsv,
  demoGetBusinessListingDetail,
  demoGetBusinessOrderDetail,
  demoGetBusinessProfile,
  demoListBusinessBranches,
  demoListBusinessListings,
  demoListBusinessOrders,
  demoListBusinessPickupLogs,
  demoListBusinessReservations,
  demoListBusinessVerificationDocs,
  demoPauseBusinessListing,
  demoReadyBusinessOrder,
  demoRejectBusinessOrder,
  demoStreamBusinessVerificationDoc,
  demoUnpauseBusinessListing,
  demoUpdateBusinessBranch,
  demoUpdateBusinessListing,
  demoUpdateBusinessProfile,
  demoUploadBusinessFoodImage,
  demoUploadBusinessVerificationDoc,
  demoValidateBusinessListingsImport,
  demoVerifyPickupCode,
} from './demo/demoBusinessHandlers.ts';
import {
  demoAddAdminCityArea,
  demoAdjustAdminCustomerPoints,
  demoAdminAnalytics,
  demoAdminOverview,
  demoAdminResetDemoData,
  demoApproveBusiness,
  demoCancelAdminOrder,
  demoCreateAdminAnnouncement,
  demoCreateAdminCategory,
  demoCreateAdminCity,
  demoCreateAdminLocation,
  demoCreateAdminSubcategory,
  demoDeleteAdminCityArea,
  demoDeleteAdminLocation,
  demoGetAdminBusinessDetail,
  demoGetAdminCustomerDetail,
  demoGetAdminPointsOverview,
  demoListAdminAnnouncements,
  demoListAdminBusinessDocuments,
  demoListAdminBusinesses,
  demoListAdminCategories,
  demoListAdminCities,
  demoListAdminCustomers,
  demoListAdminDirectoryEntries,
  demoListAdminListings,
  demoListAdminLocations,
  demoListAdminOrders,
  demoListAdminPickupLogs,
  demoListAdminReservations,
  demoListAdminWaitlistRequests,
  demoModerateListing,
  demoRegeocodeAdminDirectoryEntry,
  demoReinstateBusiness,
  demoRejectBusiness,
  demoReviewAdminVerificationDoc,
  demoSetUserActiveStatus,
  demoStreamAdminVerificationDoc,
  demoSuspendBusiness,
  demoUpdateAdminCategory,
  demoUpdateAdminCity,
  demoUpdateAdminDirectoryEntry,
  demoUpdateAdminLocation,
  demoUpdateAdminPointsConfig,
  demoUpdateAdminSubcategory,
} from './demo/demoAdminHandlers.ts';

const demoProxyRouter = Router();

demoProxyRouter.use(attachDemoActor);

// Public & Geo parity
demoProxyRouter.get('/public/impact', demoPublicImpact);
demoProxyRouter.get('/listings', demoListFood);
demoProxyRouter.get('/listings/suggestions', demoSearchSuggestions);
demoProxyRouter.get('/listings/:id', demoFoodDetail);

demoProxyRouter.get('/geo/coverage', demoGeoCoverage);
demoProxyRouter.get('/geo/check-city', demoGeoCheckCity);
demoProxyRouter.post('/geo/waitlist', demoGeoWaitlist);
demoProxyRouter.get('/geo/hierarchy', demoGeoHierarchy);
demoProxyRouter.get('/geo/categories', demoGeoCategories);
demoProxyRouter.get('/geo/directory', demoGeoDirectory);
demoProxyRouter.get('/geo/catalogue', demoGeoCatalogue);
demoProxyRouter.get('/geo/stores', demoGeoNearbyStores);
demoProxyRouter.get('/geo/stores/:id', demoGeoStoreDetail);
demoProxyRouter.get('/geo/nearby-stores', demoGeoNearbyStores);
demoProxyRouter.post('/geo/geocode', demoGeoGeocode);
demoProxyRouter.post('/geo/reverse', demoGeoReverse);

// Notifications & Support (available to any active demo role)
demoProxyRouter.get('/notifications', demoListNotifications);
demoProxyRouter.get('/notifications/unread-count', demoUnreadNotificationCount);
demoProxyRouter.get('/notifications/preferences', demoGetNotificationPrefs);
demoProxyRouter.put('/notifications/preferences', demoUpdateNotificationPrefs);
demoProxyRouter.post('/notifications/read-all', demoMarkAllNotificationsRead);
demoProxyRouter.patch('/notifications/:id/read', demoMarkNotificationRead);
demoProxyRouter.patch('/notifications/:id/archive', demoArchiveNotification);
demoProxyRouter.delete('/notifications/:id', demoDeleteNotification);

demoProxyRouter.get('/support/tickets', demoListSupportTickets);
demoProxyRouter.post('/support/tickets', demoCreateSupportTicket);
demoProxyRouter.get('/support/tickets/:id', demoGetSupportTicketDetail);
demoProxyRouter.post('/support/tickets/:id/messages', demoReplySupportTicket);
demoProxyRouter.patch('/support/tickets/:id', requireDemoRole(USER_ROLES.ADMIN), demoUpdateSupportTicketStatus);
demoProxyRouter.get('/support/attachments/:id/file', demoStreamSupportAttachment);

// Customer Demo parity
const custGuard = requireDemoRole(USER_ROLES.CUSTOMER);
demoProxyRouter.get('/customer/dashboard', custGuard, demoCustomerDashboard);
demoProxyRouter.get('/customer/profile', custGuard, demoGetCustomerProfile);
demoProxyRouter.put('/customer/profile', custGuard, demoUpdateCustomerProfile);
demoProxyRouter.get('/customer/points', custGuard, demoGetCustomerPoints);
demoProxyRouter.post('/customer/points/referral', custGuard, demoApplyCustomerReferral);
demoProxyRouter.get('/customer/followed-businesses', custGuard, demoListFollowedBusinesses);
demoProxyRouter.post('/customer/followed-businesses/:businessId', custGuard, demoFollowBusiness);
demoProxyRouter.delete('/customer/followed-businesses/:businessId', custGuard, demoUnfollowBusiness);
demoProxyRouter.get('/customer/recently-viewed', custGuard, demoListRecentlyViewed);
demoProxyRouter.post('/customer/recently-viewed/:listingId', custGuard, demoRecordRecentlyViewed);
demoProxyRouter.get('/customer/reservations', custGuard, demoListReservations);
demoProxyRouter.get('/customer/orders', custGuard, demoListCustomerOrders);
demoProxyRouter.get('/customer/orders/:id', custGuard, demoGetCustomerOrderDetail);
demoProxyRouter.post('/customer/orders/:id/cancel', custGuard, demoCancelCustomerOrder);
demoProxyRouter.post('/customer/orders/:id/reorder', custGuard, demoReorderCustomerOrder);
demoProxyRouter.get('/customer/saved', custGuard, demoListSavedListings);
demoProxyRouter.post('/customer/saved/:listingId', custGuard, demoSaveListing);
demoProxyRouter.delete('/customer/saved/:listingId', custGuard, demoUnsaveListing);

demoProxyRouter.get('/cart', custGuard, demoGetCart);
demoProxyRouter.post('/cart/items', custGuard, demoAddCartItem);
demoProxyRouter.patch('/cart/items/:id', custGuard, demoUpdateCartItem);
demoProxyRouter.delete('/cart/items/:id', custGuard, demoRemoveCartItem);
demoProxyRouter.delete('/cart', custGuard, demoClearCart);
demoProxyRouter.post('/checkout', custGuard, demoCheckoutCart);

demoProxyRouter.get('/orders', custGuard, demoListCustomerOrders);
demoProxyRouter.get('/orders/:id', custGuard, demoGetCustomerOrderDetail);
demoProxyRouter.post('/orders/:id/cancel', custGuard, demoCancelCustomerOrder);
demoProxyRouter.post('/orders/:id/reorder', custGuard, demoReorderCustomerOrder);

demoProxyRouter.get('/reservations', custGuard, demoListReservations);
demoProxyRouter.post('/reservations', custGuard, demoCreateReservation);
demoProxyRouter.get(
  '/reservations/:id',
  requireDemoRole(USER_ROLES.CUSTOMER, USER_ROLES.BUSINESS, USER_ROLES.ADMIN),
  demoGetReservationDetail,
);
demoProxyRouter.post('/reservations/:id/cancel', custGuard, demoCancelReservation);

// Business Demo parity
const bizGuard = requireDemoRole(USER_ROLES.BUSINESS);
demoProxyRouter.get('/business/dashboard', bizGuard, demoBusinessOverview);
demoProxyRouter.get('/business/overview', bizGuard, demoBusinessOverview);
demoProxyRouter.get('/business/analytics', bizGuard, demoBusinessAnalytics);
demoProxyRouter.get('/business/profile', bizGuard, demoGetBusinessProfile);
demoProxyRouter.put('/business/profile', bizGuard, demoUpdateBusinessProfile);
demoProxyRouter.post('/business/profile/confirm-pin', bizGuard, demoConfirmBusinessPickupPin);
demoProxyRouter.get('/business/branches', bizGuard, demoListBusinessBranches);
demoProxyRouter.post('/business/branches', bizGuard, demoCreateBusinessBranch);
demoProxyRouter.put('/business/branches/:id', bizGuard, demoUpdateBusinessBranch);
demoProxyRouter.delete('/business/branches/:id', bizGuard, demoDeleteBusinessBranch);
demoProxyRouter.get('/business/verification-docs', bizGuard, demoListBusinessVerificationDocs);
demoProxyRouter.post('/business/verification-docs', bizGuard, demoUploadBusinessVerificationDoc);
demoProxyRouter.get('/business/verification-docs/:id/file', bizGuard, demoStreamBusinessVerificationDoc);
demoProxyRouter.delete('/business/verification-docs/:id', bizGuard, demoDeleteBusinessVerificationDoc);
demoProxyRouter.get('/business/listings', bizGuard, demoListBusinessListings);
demoProxyRouter.get('/business/listings/export.csv', bizGuard, demoExportBusinessListingsCsv);
demoProxyRouter.post('/business/listings/import/validate', bizGuard, demoValidateBusinessListingsImport);
demoProxyRouter.post('/business/listings/import/commit', bizGuard, demoCommitBusinessListingsImport);
demoProxyRouter.get('/business/listings/:id', bizGuard, demoGetBusinessListingDetail);
demoProxyRouter.post('/business/listings', bizGuard, demoCreateBusinessListing);
demoProxyRouter.put('/business/listings/:id', bizGuard, demoUpdateBusinessListing);
demoProxyRouter.patch('/business/listings/:id/archive', bizGuard, demoArchiveBusinessListing);
demoProxyRouter.patch('/business/listings/:id/pause', bizGuard, demoPauseBusinessListing);
demoProxyRouter.patch('/business/listings/:id/unpause', bizGuard, demoUnpauseBusinessListing);
demoProxyRouter.patch('/business/listings/:id/stock', bizGuard, demoAdjustBusinessListingStock);
demoProxyRouter.post('/business/listings/:id/duplicate', bizGuard, demoDuplicateBusinessListing);
demoProxyRouter.post('/business/uploads', bizGuard, demoUploadBusinessFoodImage);
demoProxyRouter.get('/business/orders', bizGuard, demoListBusinessOrders);
demoProxyRouter.get('/business/orders/:id', bizGuard, demoGetBusinessOrderDetail);
demoProxyRouter.patch('/business/orders/:id/confirm', bizGuard, demoConfirmBusinessOrder);
demoProxyRouter.patch('/business/orders/:id/ready', bizGuard, demoReadyBusinessOrder);
demoProxyRouter.patch('/business/orders/:id/reject', bizGuard, demoRejectBusinessOrder);
demoProxyRouter.get('/business/reservations', bizGuard, demoListBusinessReservations);
demoProxyRouter.post('/business/pickup/verify', bizGuard, demoVerifyPickupCode);
demoProxyRouter.get('/business/pickup-logs', bizGuard, demoListBusinessPickupLogs);

// Admin Demo parity
const adminGuard = requireDemoRole(USER_ROLES.ADMIN);
demoProxyRouter.get('/admin/dashboard', adminGuard, demoAdminOverview);
demoProxyRouter.get('/admin/overview', adminGuard, demoAdminOverview);
demoProxyRouter.get('/admin/analytics', adminGuard, demoAdminAnalytics);
demoProxyRouter.get('/admin/businesses', adminGuard, demoListAdminBusinesses);
demoProxyRouter.get('/admin/businesses/:id', adminGuard, demoGetAdminBusinessDetail);
demoProxyRouter.get('/admin/businesses/:id/documents', adminGuard, demoListAdminBusinessDocuments);
demoProxyRouter.patch('/admin/businesses/:id/approve', adminGuard, demoApproveBusiness);
demoProxyRouter.patch('/admin/businesses/:id/reject', adminGuard, demoRejectBusiness);
demoProxyRouter.patch('/admin/businesses/:id/suspend', adminGuard, demoSuspendBusiness);
demoProxyRouter.patch('/admin/businesses/:id/reinstate', adminGuard, demoReinstateBusiness);
demoProxyRouter.get('/admin/directory', adminGuard, demoListAdminDirectoryEntries);
demoProxyRouter.patch('/admin/directory/:id', adminGuard, demoUpdateAdminDirectoryEntry);
demoProxyRouter.post('/admin/directory/:id/geocode', adminGuard, demoRegeocodeAdminDirectoryEntry);
demoProxyRouter.post('/admin/demo/reset', adminGuard, demoAdminResetDemoData);
demoProxyRouter.get('/admin/verification-docs/:id/file', adminGuard, demoStreamAdminVerificationDoc);
demoProxyRouter.patch('/admin/verification-docs/:id/review', adminGuard, demoReviewAdminVerificationDoc);
demoProxyRouter.get('/admin/customers', adminGuard, demoListAdminCustomers);
demoProxyRouter.get('/admin/customers/:id', adminGuard, demoGetAdminCustomerDetail);
demoProxyRouter.patch('/admin/users/:id/status', adminGuard, demoSetUserActiveStatus);
demoProxyRouter.get('/admin/listings', adminGuard, demoListAdminListings);
demoProxyRouter.patch('/admin/listings/:id/moderate', adminGuard, demoModerateListing);
demoProxyRouter.get('/admin/orders', adminGuard, demoListAdminOrders);
demoProxyRouter.patch('/admin/orders/:id/cancel', adminGuard, demoCancelAdminOrder);
demoProxyRouter.get('/admin/categories', adminGuard, demoListAdminCategories);
demoProxyRouter.post('/admin/categories', adminGuard, demoCreateAdminCategory);
demoProxyRouter.put('/admin/categories/:id', adminGuard, demoUpdateAdminCategory);
demoProxyRouter.post('/admin/subcategories', adminGuard, demoCreateAdminSubcategory);
demoProxyRouter.put('/admin/subcategories/:id', adminGuard, demoUpdateAdminSubcategory);
demoProxyRouter.get('/admin/locations', adminGuard, demoListAdminLocations);
demoProxyRouter.post('/admin/locations', adminGuard, demoCreateAdminLocation);
demoProxyRouter.put('/admin/locations/:id', adminGuard, demoUpdateAdminLocation);
demoProxyRouter.delete('/admin/locations/:id', adminGuard, demoDeleteAdminLocation);
demoProxyRouter.get('/admin/cities', adminGuard, demoListAdminCities);
demoProxyRouter.post('/admin/cities', adminGuard, demoCreateAdminCity);
demoProxyRouter.patch('/admin/cities/:id', adminGuard, demoUpdateAdminCity);
demoProxyRouter.post('/admin/cities/:id/areas', adminGuard, demoAddAdminCityArea);
demoProxyRouter.delete('/admin/areas/:id', adminGuard, demoDeleteAdminCityArea);
demoProxyRouter.get('/admin/waitlist', adminGuard, demoListAdminWaitlistRequests);
demoProxyRouter.get('/admin/points', adminGuard, demoGetAdminPointsOverview);
demoProxyRouter.put('/admin/points/config', adminGuard, demoUpdateAdminPointsConfig);
demoProxyRouter.post('/admin/points/adjust', adminGuard, demoAdjustAdminCustomerPoints);
demoProxyRouter.get('/admin/announcements', adminGuard, demoListAdminAnnouncements);
demoProxyRouter.post('/admin/announcements', adminGuard, demoCreateAdminAnnouncement);
demoProxyRouter.get('/admin/reservations', adminGuard, demoListAdminReservations);
demoProxyRouter.get('/admin/pickup-logs', adminGuard, demoListAdminPickupLogs);

export default demoProxyRouter;
