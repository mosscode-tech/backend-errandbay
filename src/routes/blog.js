import { Router } from 'express';
import {
  getPublishedPostBySlug,
  listPublishedPosts,
} from '../controllers/blogController.js';

const router = Router();

router.get('/', listPublishedPosts);
router.get('/:slug', getPublishedPostBySlug);

export default router;