import {Router} from 'express';
import {
  exitDemoSession,
  getDemoSessionMe,
  getPublicDemoStatus,
  resetPublicDemo,
  startDemoSession,
} from '../controllers/demoController.ts';
import demoProxyRouter from '../controllers/demoParityController.ts';
import {requireDatabaseConfigured} from '../middleware/auth.ts';

const router = Router();

router.use(requireDatabaseConfigured);

router.get('/me', getDemoSessionMe);
router.post('/session', startDemoSession);
router.post('/exit', exitDemoSession);
router.get('/status', getPublicDemoStatus);
router.post('/reset', resetPublicDemo);
router.use('/proxy', demoProxyRouter);

export default router;
