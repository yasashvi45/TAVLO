import {Router} from 'express';
import {
  checkCityCoverageEndpoint,
  geocodeAddressEndpoint,
  getCityCoverageEndpoint,
  getGeoHierarchy,
  getPublicCategories,
  getPublicStoreDetail,
  listPublicDirectory,
  listPublicNearbyStores,
  listPublicProductCatalogue,
  reverseGeocodeEndpoint,
  submitCityWaitlistRequest,
} from '../controllers/geoController.ts';
import {authenticateRequest, optionalAuthenticate} from '../middleware/auth.ts';

const router = Router();

router.get('/coverage', getCityCoverageEndpoint);
router.get('/check-city', checkCityCoverageEndpoint);
router.post('/waitlist', optionalAuthenticate, submitCityWaitlistRequest);
router.get('/hierarchy', getGeoHierarchy);
router.get('/categories', getPublicCategories);
router.get('/directory', listPublicDirectory);
router.get('/catalogue', listPublicProductCatalogue);
router.get('/stores', listPublicNearbyStores);
router.get('/stores/:id', optionalAuthenticate, getPublicStoreDetail);
router.get('/nearby-stores', listPublicNearbyStores);
router.post('/geocode', authenticateRequest, geocodeAddressEndpoint);
router.post('/reverse', authenticateRequest, reverseGeocodeEndpoint);

export default router;
