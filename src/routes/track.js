import { Router } from 'express';
import { trackShipmentByCode } from '../controllers/trackController.js';

const router = Router();
router.get('/:code', trackShipmentByCode);
export default router;