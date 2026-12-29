import { Router } from 'express';
import { requireAuth } from '../utils/auth.js';
import { authLimiter } from '../middleware/rateLimiters.js';
import { getCurrentUser, loginUser, registerUser } from '../controllers/authController.js';

const router = Router();
router.post('/register', authLimiter, registerUser);
router.post('/login', authLimiter, loginUser);
router.get('/me', requireAuth, getCurrentUser);
export default router;
