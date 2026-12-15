import {Router} from 'express';
import {getDatabaseHealthTest, getHealthStatus} from '../controllers/healthController.ts';

const router = Router();

router.get('/', getHealthStatus);
router.get('/db', getDatabaseHealthTest);

export default router;
