import {Router} from 'express';
import {
  addCartItem,
  cancelCustomerOrder,
  checkoutCart,
  clearCart,
  getCart,
  getCustomerOrderDetail,
  listCustomerOrders,
  removeCartItem,
  reorderCustomerOrder,
  updateCartItem,
} from '../controllers/cartOrdersController.ts';
import {
  authenticateRequest,
  requireDatabaseConfigured,
  requireRole,
} from '../middleware/auth.ts';
import {USER_ROLES} from '../../shared/constants.js';

export const cartRouter = Router();
cartRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
cartRouter.get('/', getCart);
cartRouter.post('/items', addCartItem);
cartRouter.patch('/items/:id', updateCartItem);
cartRouter.delete('/items/:id', removeCartItem);
cartRouter.delete('/', clearCart);

export const checkoutRouter = Router();
checkoutRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
checkoutRouter.post('/', checkoutCart);

export const ordersRouter = Router();
ordersRouter.use(requireDatabaseConfigured, authenticateRequest, requireRole(USER_ROLES.CUSTOMER));
ordersRouter.get('/', listCustomerOrders);
ordersRouter.get('/:id', getCustomerOrderDetail);
ordersRouter.post('/:id/cancel', cancelCustomerOrder);
ordersRouter.post('/:id/reorder', reorderCustomerOrder);
