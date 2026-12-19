import { Router } from 'express';
import { requireAuth } from '../utils/auth.js';
import { getCurrentUser, loginUser, registerUser } from '../controllers/authController.js';

const router = Router();
router.post('/register', registerUser);
router.post('/login', loginUser);
router.get('/me', requireAuth, getCurrentUser);
export default router;