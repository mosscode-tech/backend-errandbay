import { Router } from 'express';
import {
  listPublicCategories,
  listPublicProducts,
  getPublicProduct,
} from '../controllers/storefrontController.js';

const router = Router();

router.get('/', listPublicProducts);
router.get('/categories', listPublicCategories);
router.get('/:idOrSlug', getPublicProduct);

export default router;