import { Router } from 'express';
import { requireAuth } from '../utils/auth.js';
import { authLimiter } from '../middleware/rateLimiters.js';
import { getCurrentUser, loginUser, registerUser, updateCurrentUser, changePassword } from '../controllers/authController.js';

const router = Router();
router.post('/register', authLimiter, registerUser);
router.post('/login', authLimiter, loginUser);
router.get('/me', requireAuth, getCurrentUser);
router.patch('/me', requireAuth, updateCurrentUser);
router.patch('/me/password', requireAuth, changePassword);
export default router;
