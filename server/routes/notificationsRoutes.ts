import {Router} from 'express';
import {
  archiveNotification,
  deleteNotification,
  getNotificationPreferences,
  getUnreadNotificationCount,
  listNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  streamNotifications,
  updateNotificationPreferences,
} from '../controllers/notificationsController.ts';
import {authenticateRequest, requireDatabaseConfigured} from '../middleware/auth.ts';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest);

router.get('/', listNotifications);
router.get('/stream', streamNotifications);
router.get('/unread-count', getUnreadNotificationCount);
router.get('/preferences', getNotificationPreferences);
router.put('/preferences', updateNotificationPreferences);
router.post('/read-all', markAllNotificationsRead);
router.patch('/:id/read', markNotificationRead);
router.patch('/:id/archive', archiveNotification);
router.delete('/:id', deleteNotification);

export default router;
