import { Router } from 'express';
import { requireAuth, requireRole } from '../utils/auth.js';
import { imageUploadMiddleware } from '../middleware/uploadMiddleware.js';
import { imageUploadLimiter } from '../middleware/rateLimiters.js';
import {
  listShipments,
  getShipmentDetails,
  updateShipmentStatus,
  updateShipmentPayment,
} from '../controllers/shipmentsController.js';
import {
  uploadProductImage,
  listCategories,
  createCategory,
  listProducts,
  createProduct,
  updateProduct,
  deleteProduct,
} from '../controllers/productsController.js';
import {
  listStaffUsers,
  createStaffUser,
  updateUserStatus,
  updateUserRole,
  deleteStaffUser,
} from '../controllers/usersController.js';
import {
  createAgent,
  createZone,
  listAgents,
  listParcelRates,
  updateAgent,
  updateParcelRate,
  updateZone,
  upsertParcelRate,
} from '../controllers/adminParcelController.js';
import {
  createPost,
  deletePost,
  listAdminPosts,
  updatePost,
} from '../controllers/blogController.js';
import { listAuditLog } from '../controllers/auditLogController.js';

const router = Router();
router.use(requireAuth, requireRole('staff', 'admin'));

router.get('/shipments', listShipments);
router.get('/shipments/:code/details', getShipmentDetails);
router.patch('/shipments/:code/status', updateShipmentStatus);
router.patch('/shipments/:code/payment', updateShipmentPayment);

router.get('/audit-log', requireRole('admin'), listAuditLog);

router.post(
  '/uploads/image',
  requireRole('admin'),
  imageUploadLimiter,
  imageUploadMiddleware,
  uploadProductImage
);
router.get('/categories', requireRole('admin'), listCategories);
router.post('/categories', requireRole('admin'), createCategory);
router.get('/products', requireRole('admin'), listProducts);
router.post('/products', requireRole('admin'), createProduct);
router.patch('/products/:id', requireRole('admin'), updateProduct);
router.delete('/products/:id', requireRole('admin'), deleteProduct);

router.get('/users', requireRole('admin'), listStaffUsers);
router.post('/users', requireRole('admin'), createStaffUser);
router.patch('/users/:id/status', requireRole('admin'), updateUserStatus);
router.patch('/users/:id/role', requireRole('admin'), updateUserRole);
router.delete('/users/:id', requireRole('admin'), deleteStaffUser);

router.get('/parcel-rates', requireRole('admin'), listParcelRates);
router.put('/parcel-rates', requireRole('admin'), upsertParcelRate);
router.patch('/parcel-rates/:id', requireRole('admin'), updateParcelRate);

router.get('/agents', requireRole('admin'), listAgents);
router.post('/agents', requireRole('admin'), createAgent);
router.patch('/agents/:id', requireRole('admin'), updateAgent);

router.post('/zones', requireRole('admin'), createZone);
router.patch('/zones/:id', requireRole('admin'), updateZone);

router.get('/blog', listAdminPosts);
router.post('/blog', createPost);
router.patch('/blog/:id', updatePost);
router.delete('/blog/:id', requireRole('admin'), deletePost);

export default router;