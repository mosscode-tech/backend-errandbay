import { Router } from 'express';
import { requireAuth, requireRole } from '../utils/auth.js';
import { imageUploadMiddleware } from '../middleware/uploadMiddleware.js';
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

const router = Router();
router.use(requireAuth, requireRole('staff', 'admin'));

router.get('/shipments', listShipments);
router.get('/shipments/:code/details', getShipmentDetails);
router.patch('/shipments/:code/status', updateShipmentStatus);
router.patch('/shipments/:code/payment', updateShipmentPayment);

router.post('/uploads/image', requireRole('admin'), imageUploadMiddleware, uploadProductImage);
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

export default router;