import { Router } from 'express';
import { optionalAuth, requireAuth } from '../utils/auth.js';
import { createOrder, listMyOrders } from '../controllers/ordersController.js';

const router = Router();
router.get('/mine', requireAuth, listMyOrders);
router.post('/', optionalAuth, createOrder);
export default router;