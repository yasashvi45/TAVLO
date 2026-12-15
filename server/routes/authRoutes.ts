import {Router} from 'express';
import {
  changePassword,
  getAdminBootstrapStatus,
  getCurrentUser,
  getOptionalSession,
  loginUser,
  logoutUser,
  registerUser,
  setupInitialAdmin,
} from '../controllers/authController.ts';
import {
  authenticateRequest,
  optionalAuthenticate,
  requireDatabaseConfigured,
} from '../middleware/auth.ts';
import {createRateLimiter} from '../middleware/rateLimiter.ts';

const router = Router();

const registerRateLimiter = createRateLimiter({
  keyPrefix: 'auth_register',
  windowMs: 15 * 60 * 1000,
  maxRequests: 40,
  message: 'Too many registration attempts. Please try again in a few minutes.',
});

const loginRateLimiter = createRateLimiter({
  keyPrefix: 'auth_login',
  windowMs: 15 * 60 * 1000,
  maxRequests: 60,
  keyFn: (req) => String(req.body?.email || '').trim().toLowerCase(),
  message: 'Too many sign-in attempts. Please wait a moment and try again.',
});

const adminSetupRateLimiter = createRateLimiter({
  keyPrefix: 'auth_admin_setup',
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  message: 'Too many admin bootstrap attempts. Please wait before retrying.',
});

router.post('/register', requireDatabaseConfigured, registerRateLimiter, registerUser);
router.post('/login', requireDatabaseConfigured, loginRateLimiter, loginUser);
router.post('/signin', requireDatabaseConfigured, loginRateLimiter, loginUser);
router.post('/logout', requireDatabaseConfigured, authenticateRequest, logoutUser);
router.post('/change-password', requireDatabaseConfigured, authenticateRequest, changePassword);
router.get('/me', requireDatabaseConfigured, authenticateRequest, getCurrentUser);
router.get('/session', requireDatabaseConfigured, optionalAuthenticate, getOptionalSession);
router.get('/admin/status', requireDatabaseConfigured, getAdminBootstrapStatus);
router.post('/admin/setup', requireDatabaseConfigured, adminSetupRateLimiter, setupInitialAdmin);

export default router;
