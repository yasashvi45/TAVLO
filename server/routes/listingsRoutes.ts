import {Router} from 'express';
import {
  getPublicFoodDetail,
  getPublicSearchSuggestions,
  listPublicFood,
} from '../controllers/listingsController.ts';
import {optionalAuthenticate} from '../middleware/auth.ts';

const router = Router();

router.get('/', optionalAuthenticate, listPublicFood);
router.get('/suggestions', getPublicSearchSuggestions);
router.get('/:id', optionalAuthenticate, getPublicFoodDetail);

export default router;
