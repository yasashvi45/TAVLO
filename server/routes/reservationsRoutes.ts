import {Router} from 'express';
import {
  cancelReservation,
  createReservation,
  getReservationDetail,
  listCustomerReservations,
} from '../controllers/reservationsController.ts';
import {
  authenticateRequest,
  requireDatabaseConfigured,
  requireRole,
} from '../middleware/auth.ts';
import {USER_ROLES} from '../../shared/constants.js';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest);

router.get('/', requireRole(USER_ROLES.CUSTOMER), listCustomerReservations);
router.post('/', requireRole(USER_ROLES.CUSTOMER), createReservation);
router.get(
  '/:id',
  requireRole(USER_ROLES.CUSTOMER, USER_ROLES.BUSINESS, USER_ROLES.ADMIN),
  getReservationDetail,
);
router.post('/:id/cancel', requireRole(USER_ROLES.CUSTOMER), cancelReservation);

export default router;
