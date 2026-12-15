import {Router} from 'express';
import {
  createSupportTicket,
  getSupportTicketDetail,
  listSupportTickets,
  replyToSupportTicket,
  streamSupportAttachment,
  updateSupportTicketStatus,
} from '../controllers/supportController.ts';
import {authenticateRequest, requireDatabaseConfigured} from '../middleware/auth.ts';

const router = Router();

router.use(requireDatabaseConfigured, authenticateRequest);

router.get('/tickets', listSupportTickets);
router.post('/tickets', createSupportTicket);
router.get('/tickets/:id', getSupportTicketDetail);
router.post('/tickets/:id/messages', replyToSupportTicket);
router.patch('/tickets/:id', updateSupportTicketStatus);
router.get('/attachments/:id/file', streamSupportAttachment);

export default router;
