import {Router} from 'express';
import {getPublicImpactStats} from '../controllers/listingsController.ts';
import {runOneTimeMigration} from '../controllers/migrationController.ts';
import healthRoutes from './healthRoutes.ts';
import authRoutes from './authRoutes.ts';
import geoRoutes from './geoRoutes.ts';
import listingsRoutes from './listingsRoutes.ts';
import customerRoutes from './customerRoutes.ts';
import reservationsRoutes from './reservationsRoutes.ts';
import {cartRouter, checkoutRouter, ordersRouter} from './ordersRoutes.ts';
import notificationsRoutes from './notificationsRoutes.ts';
import businessRoutes from './businessRoutes.ts';
import adminRoutes from './adminRoutes.ts';
import supportRoutes from './supportRoutes.ts';
import demoRoutes from './demoRoutes.ts';
import {apiNotFoundHandler} from '../middleware/errorHandler.ts';

const apiRouter = Router();

apiRouter.use('/health', healthRoutes);
apiRouter.get('/public/impact', getPublicImpactStats);
apiRouter.post('/_internal/migrate', runOneTimeMigration);
apiRouter.use('/auth', authRoutes);
apiRouter.use('/geo', geoRoutes);
apiRouter.use('/listings', listingsRoutes);
apiRouter.use('/customer', customerRoutes);
apiRouter.use('/cart', cartRouter);
apiRouter.use('/checkout', checkoutRouter);
apiRouter.use('/orders', ordersRouter);
apiRouter.use('/notifications', notificationsRoutes);
apiRouter.use('/reservations', reservationsRoutes);
apiRouter.use('/business', businessRoutes);
apiRouter.use('/admin', adminRoutes);
apiRouter.use('/support', supportRoutes);
apiRouter.use('/demo', demoRoutes);
apiRouter.use(apiNotFoundHandler);

export default apiRouter;
