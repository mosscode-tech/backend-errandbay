import { Router } from 'express';
import { optionalAuth, requireAuth } from '../utils/auth.js';
import { createParcel, listMyParcels, listZones, quoteParcel } from '../controllers/parcelsController.js';

const router = Router();
router.get('/mine', requireAuth, listMyParcels);
router.get('/zones', listZones);
router.post('/quote', quoteParcel);
router.post('/', optionalAuth, createParcel);
export default router;