import { Router } from 'express';
import { optionalAuth, requireAuth } from '../utils/auth.js';
import {
  createParcel,
  getParcelOptions,
  listMyParcels,
  listZones,
  quoteParcel,
} from '../controllers/parcelsController.js';

const router = Router();

router.get('/mine', requireAuth, listMyParcels);
router.get('/zones', listZones);
router.get('/options', getParcelOptions);
router.post('/quote', quoteParcel);
router.post('/', optionalAuth, createParcel);

export default router;