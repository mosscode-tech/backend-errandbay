import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

let pool;
let server;
let baseUrl;
let createApp;
let hashPassword;

const state = {};

function requireTestDatabaseUrl() {
  const raw = process.env.TEST_DATABASE_URL;
  if (!raw) {
    throw new Error(
      'TEST_DATABASE_URL is required for integration tests (for example postgres://user:pass@localhost:5432/errandbay_test)'
    );
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL connection URL');
  }

  const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/test/i.test(dbName)) {
    throw new Error(
      `Refusing to run integration tests against "${dbName}": the database name must contain "test"`
    );
  }

  return raw;
}

async function api(method, path, { token, body, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (body !== undefined) requestHeaders['Content-Type'] = 'application/json';
  if (token) requestHeaders.Authorization = `Bearer ${token}`;

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  const testUrl = requireTestDatabaseUrl();

  // Set environment BEFORE importing app/pool modules. dotenv does not override
  // variables that are already present in process.env.
  process.env.DATABASE_URL = testUrl;
  process.env.NODE_ENV = 'test';
  if (!process.env.JWT_SECRET) {
    process.env.JWT_SECRET = 'integration-test-jwt-secret-not-for-production';
  }

  const poolModule = await import('../src/db/pool.js');
  pool = poolModule.pool;
  const initModule = await import('../src/db/init.js');
  const authModule = await import('../src/utils/auth.js');
  const appModule = await import('../src/app.js');
  hashPassword = authModule.hashPassword;
  createApp = appModule.createApp;

  await initModule.initDatabase();

  await pool.query(`
    TRUNCATE TABLE
      admin_audit_log,
      shipment_events,
      shipments,
      order_items,
      orders,
      parcels,
      products,
      categories,
      blog_posts,
      pickup_agents,
      users
    RESTART IDENTITY CASCADE
  `);

  const adminHash = hashPassword('AdminPass123!');
  const staffHash = hashPassword('StaffPass123!');
  await pool.query(
    `INSERT INTO users (full_name, email, phone, password_hash, role, is_active)
     VALUES
       ('Test Admin', 'admin@test.local', '+254700000001', $1, 'admin', TRUE),
       ('Test Staff', 'staff@test.local', '+254700000002', $2, 'staff', TRUE)`,
    [adminHash, staffHash]
  );

  const app = createApp({ enableRateLimit: false });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (pool) {
    await pool.end();
  }
});

test('health and public read endpoints work', async () => {
  const health = await api('GET', '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.data.status, 'ok');

  const zones = await api('GET', '/api/parcels/zones');
  assert.equal(zones.status, 200);
  const zoneByCode = new Map(zones.data.zones.map((zone) => [zone.code, zone]));
  assert.ok(zoneByCode.has('NBO_CBD'));
  assert.ok(zoneByCode.has('MOMBASA'));
  for (const zone of zones.data.zones) {
    assert.equal(typeof zone.name, 'string');
    assert.equal(typeof zone.baseKes, 'number');
    assert.equal(typeof zone.perKgKes, 'number');
    assert.equal(typeof zone.fragileFeeKes, 'number');
  }

  const products = await api('GET', '/api/products');
  assert.equal(products.status, 200);
  assert.ok(Array.isArray(products.data.products));

  const blog = await api('GET', '/api/blog');
  assert.equal(blog.status, 200);
  assert.ok(Array.isArray(blog.data.posts));

  const unauthShipments = await api('GET', '/api/admin/shipments');
  assert.equal(unauthShipments.status, 401);

  const unauthAudit = await api('GET', '/api/admin/audit-log');
  assert.equal(unauthAudit.status, 401);

  const unauthUpload = await api('POST', '/api/admin/uploads/image', { body: {} });
  assert.equal(unauthUpload.status, 401);
});

test('registration, login, and auth failures behave correctly', async () => {
  const register = await api('POST', '/api/auth/register', {
    body: {
      fullName: 'Test Client',
      phone: '0722000001',
      email: 'client@test.local',
      password: 'ClientPass123!',
    },
  });
  assert.equal(register.status, 201);
  assert.equal(register.data.user.role, 'client');
  assert.ok(register.data.token);
  state.clientToken = register.data.token;
  state.clientId = register.data.user.id;

  const duplicate = await api('POST', '/api/auth/register', {
    body: {
      fullName: 'Test Client Duplicate',
      phone: '+254722000001',
      password: 'ClientPass123!',
    },
  });
  assert.equal(duplicate.status, 409);

  const badLogin = await api('POST', '/api/auth/login', {
    body: { identifier: 'admin@test.local', password: 'wrong-password' },
  });
  assert.equal(badLogin.status, 401);

  const adminLogin = await api('POST', '/api/auth/login', {
    body: { identifier: 'admin@test.local', password: 'AdminPass123!' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.role, 'admin');
  state.adminToken = adminLogin.data.token;

  const staffLogin = await api('POST', '/api/auth/login', {
    body: { identifier: '0700000002', password: 'StaffPass123!' },
  });
  assert.equal(staffLogin.status, 200);
  assert.equal(staffLogin.data.user.role, 'staff');
  state.staffToken = staffLogin.data.token;

  const me = await api('GET', '/api/auth/me', { token: state.clientToken });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.fullName, 'Test Client');

  const badToken = await api('GET', '/api/auth/me', { token: 'not-a-jwt' });
  assert.equal(badToken.status, 401);
});

test('role-based access control separates clients, staff, and admins', async () => {
  const clientShipments = await api('GET', '/api/admin/shipments', {
    token: state.clientToken,
  });
  assert.equal(clientShipments.status, 403);

  const clientAudit = await api('GET', '/api/admin/audit-log', {
    token: state.clientToken,
  });
  assert.equal(clientAudit.status, 403);

  const staffShipments = await api('GET', '/api/admin/shipments', {
    token: state.staffToken,
  });
  assert.equal(staffShipments.status, 200);

  const staffBlog = await api('GET', '/api/admin/blog', { token: state.staffToken });
  assert.equal(staffBlog.status, 200);

  const staffUsers = await api('GET', '/api/admin/users', { token: state.staffToken });
  assert.equal(staffUsers.status, 403);

  const staffAudit = await api('GET', '/api/admin/audit-log', {
    token: state.staffToken,
  });
  assert.equal(staffAudit.status, 403);

  const staffDeleteBlog = await api(
    'DELETE',
    '/api/admin/blog/00000000-0000-4000-8000-000000000000',
    { token: state.staffToken }
  );
  assert.equal(staffDeleteBlog.status, 403);

  const adminUsers = await api('GET', '/api/admin/users', { token: state.adminToken });
  assert.equal(adminUsers.status, 200);
  assert.ok(adminUsers.data.users.some((user) => user.role === 'admin'));

  const adminAudit = await api('GET', '/api/admin/audit-log', {
    token: state.adminToken,
  });
  assert.equal(adminAudit.status, 200);
  assert.ok(Array.isArray(adminAudit.data.entries));
});

test('admin parcel configuration mutations are validated and audited', async () => {
  const options = await api('GET', '/api/parcels/options');
  assert.equal(options.status, 200);
  const originZone = options.data.zones.find((zone) => zone.code === 'NBO_CBD');
  const destinationZone = options.data.zones.find((zone) => zone.code === 'MOMBASA');
  const size = options.data.sizeTiers.find((tier) => tier.code === 'SMALL');
  assert.ok(originZone && destinationZone && size);

  state.originZone = originZone;
  state.destinationZone = destinationZone;
  state.sizeTier = size;
  state.suffix = `${Date.now().toString(36)}${Math.floor(Math.random() * 10000)}`;

  const dropoffAgent = await api('POST', '/api/admin/agents', {
    token: state.adminToken,
    body: {
      zoneId: originZone.id,
      code: `TST-DROP-${state.suffix}`,
      businessName: 'Test Drop-off Agent',
      contactName: 'Dropoff Contact',
      phone: '0711000001',
      addressLine: 'Test Drop-off Street',
      supportsDropoff: true,
      supportsPickup: false,
    },
  });
  assert.equal(dropoffAgent.status, 201);
  state.dropoffAgentId = dropoffAgent.data.agent.id;

  const pickupAgent = await api('POST', '/api/admin/agents', {
    token: state.adminToken,
    body: {
      zoneId: destinationZone.id,
      code: `TST-PICK-${state.suffix}`,
      businessName: 'Test Pickup Agent',
      contactName: 'Pickup Contact',
      phone: '0711000002',
      addressLine: 'Test Pickup Street',
      supportsDropoff: false,
      supportsPickup: true,
    },
  });
  assert.equal(pickupAgent.status, 201);
  state.pickupAgentId = pickupAgent.data.agent.id;

  const rate = await api('PUT', '/api/admin/parcel-rates', {
    token: state.adminToken,
    body: {
      originZoneId: originZone.id,
      destinationZoneId: destinationZone.id,
      sizeTierId: size.id,
      serviceMode: 'AGENT_TO_AGENT',
      baseFeeKes: 400,
      agentHandlingFeeKes: 50,
      estimatedHours: 24,
      isActive: true,
    },
  });
  assert.equal(rate.status, 200);
  assert.equal(rate.data.saved, true);

  const createdZone = await api('POST', '/api/admin/zones', {
    token: state.adminToken,
    body: {
      code: `TST_ZONE_${state.suffix}`,
      name: 'Test Zone',
      county: 'Nairobi',
    },
  });
  assert.equal(createdZone.status, 201);
  const zoneId = createdZone.data.zone.id;

  const updatedZone = await api('PATCH', `/api/admin/zones/${zoneId}`, {
    token: state.adminToken,
    body: { name: 'Test Zone Updated', county: 'Kiambu' },
  });
  assert.equal(updatedZone.status, 200);
  assert.equal(updatedZone.data.zone.name, 'Test Zone Updated');

  const audit = await api('GET', '/api/admin/audit-log?limit=100', {
    token: state.adminToken,
  });
  assert.equal(audit.status, 200);
  const actions = new Set(audit.data.entries.map((entry) => entry.action));
  for (const action of ['agent.create', 'parcel_rate.upsert', 'zone.create', 'zone.update']) {
    assert.ok(actions.has(action), `expected audit action ${action}`);
  }

  const serialized = JSON.stringify(audit.data.entries);
  assert.ok(!serialized.includes('AdminPass123!'));
  assert.ok(!serialized.includes('0711000001'));
  assert.ok(!serialized.includes('0711000002'));
});

test('parcel quote, booking, tracking timeline, and customer timeline work', async () => {
  const quote = await api('POST', '/api/parcels/quote', {
    body: {
      originZoneId: state.originZone.id,
      destinationZoneId: state.destinationZone.id,
      sizeTierId: state.sizeTier.id,
      serviceMode: 'AGENT_TO_AGENT',
      declaredValueKes: 5000,
      dropoffAgentId: state.dropoffAgentId,
      pickupAgentId: state.pickupAgentId,
    },
  });
  assert.equal(quote.status, 200);
  assert.ok(quote.data.quote.totalFeeKes >= 400);

  const invalidQuote = await api('POST', '/api/parcels/quote', {
    body: {
      originZoneId: 'invalid-zone',
      destinationZoneId: state.destinationZone.id,
      sizeTierId: state.sizeTier.id,
    },
  });
  assert.equal(invalidQuote.status, 400);

  const invalidParcel = await api('POST', '/api/parcels', {
    body: {
      originZoneId: state.originZone.id,
      destinationZoneId: state.destinationZone.id,
      sizeTierId: state.sizeTier.id,
      serviceMode: 'AGENT_TO_AGENT',
      dropoffAgentId: state.dropoffAgentId,
      pickupAgentId: state.pickupAgentId,
      recipientName: 'Bad Phone',
      recipientPhone: 'not-a-phone',
    },
  });
  assert.equal(invalidParcel.status, 400);

  const created = await api('POST', '/api/parcels', {
    token: state.clientToken,
    body: {
      originZoneId: state.originZone.id,
      destinationZoneId: state.destinationZone.id,
      sizeTierId: state.sizeTier.id,
      serviceMode: 'AGENT_TO_AGENT',
      declaredValueKes: 5000,
      dropoffAgentId: state.dropoffAgentId,
      pickupAgentId: state.pickupAgentId,
      recipientName: 'Test Recipient',
      recipientPhone: '0722000002',
      senderPhone: '0722000001',
      pickupNotes: 'Call on arrival',
    },
  });
  assert.equal(created.status, 201);
  assert.equal(created.data.parcel.status, 'PENDING_DROPOFF');
  state.parcelTrackingCode = created.data.parcel.trackingCode;

  const track = await api(
    'GET',
    `/api/track/${state.parcelTrackingCode.toLowerCase()}`
  );
  assert.equal(track.status, 200);
  assert.ok(Array.isArray(track.data.shipment.timeline));
  assert.ok(track.data.shipment.timeline.length >= 1);
  assert.equal(track.data.shipment.timeline[0].status, 'PENDING_DROPOFF');
  assert.equal(track.data.shipment.timeline[0].note, 'Parcel booking created');
  assert.equal('actorName' in track.data.shipment.timeline[0], false);
  assert.equal('actorRole' in track.data.shipment.timeline[0], false);

  const mine = await api('GET', '/api/parcels/mine', { token: state.clientToken });
  assert.equal(mine.status, 200);
  const myParcel = mine.data.parcels.find(
    (parcel) => parcel.trackingCode === state.parcelTrackingCode
  );
  assert.ok(myParcel);
  assert.ok(Array.isArray(myParcel.timeline));
  assert.ok(myParcel.timeline.length >= 1);
});

test('order creation, stock decrement, and order timeline work', async () => {
  const category = await api('POST', '/api/admin/categories', {
    token: state.adminToken,
    body: { name: `Test Category ${state.suffix}` },
  });
  assert.equal(category.status, 201);
  state.categoryId = category.data.category.id;

  const invalidImage = await api('POST', '/api/admin/products', {
    token: state.adminToken,
    body: {
      name: `Bad Image Product ${state.suffix}`,
      categoryId: state.categoryId,
      priceKes: 500,
      stockQty: 5,
      imageUrl: 'javascript:alert(1)',
    },
  });
  assert.equal(invalidImage.status, 400);

  const product = await api('POST', '/api/admin/products', {
    token: state.adminToken,
    body: {
      name: `Test Product ${state.suffix}`,
      categoryId: state.categoryId,
      description: 'Integration test product',
      priceKes: 500,
      stockQty: 5,
      imageUrl: '/images/test-product.png',
    },
  });
  assert.equal(product.status, 201);
  state.productId = product.data.product.id;

  const order = await api('POST', '/api/orders', {
    token: state.clientToken,
    body: {
      customerName: 'Test Client',
      customerPhone: '0722000001',
      zoneCode: 'NBO_CBD',
      weightKg: 1.5,
      items: [{ productId: state.productId, quantity: 2 }],
    },
  });
  assert.equal(order.status, 201);
  assert.equal(order.data.order.status, 'Order Confirmed');
  assert.equal(order.data.order.subtotalKes, 1000);
  state.orderTrackingCode = order.data.order.trackingCode;
  state.orderNumber = order.data.order.orderNumber;

  const publicProduct = await api('GET', `/api/products/${state.productId}`);
  assert.equal(publicProduct.status, 200);
  assert.equal(publicProduct.data.product.stockQty, 3);

  const track = await api('GET', `/api/track/${state.orderTrackingCode}`);
  assert.equal(track.status, 200);
  assert.ok(Array.isArray(track.data.shipment.timeline));
  assert.ok(track.data.shipment.timeline.length >= 1);
  assert.equal(track.data.shipment.timeline[0].status, 'Order Confirmed');
  assert.equal(track.data.shipment.timeline[0].note, 'Order placed');
  assert.equal('actorName' in track.data.shipment.timeline[0], false);

  const mine = await api('GET', '/api/orders/mine', { token: state.clientToken });
  assert.equal(mine.status, 200);
  const myOrder = mine.data.orders.find((entry) => entry.orderNumber === state.orderNumber);
  assert.ok(myOrder);
  assert.ok(Array.isArray(myOrder.timeline));
  assert.ok(myOrder.timeline.length >= 1);
});

test('admin status/payment updates add timeline events and audit entries', async () => {
  const invalidStatus = await api(
    'PATCH',
    `/api/admin/shipments/${state.orderTrackingCode}/status`,
    { token: state.staffToken, body: { status: 'Teleported' } }
  );
  assert.equal(invalidStatus.status, 400);

  const longNote = await api(
    'PATCH',
    `/api/admin/shipments/${state.orderTrackingCode}/status`,
    {
      token: state.staffToken,
      body: { status: 'In Transit', note: 'x'.repeat(501) },
    }
  );
  assert.equal(longNote.status, 400);

  const statusUpdate = await api(
    'PATCH',
    `/api/admin/shipments/${state.orderTrackingCode}/status`,
    {
      token: state.staffToken,
      body: { status: 'In Transit', note: 'Departed Nairobi hub' },
    }
  );
  assert.equal(statusUpdate.status, 200);
  assert.equal(statusUpdate.data.shipment.status, 'In Transit');

  const details = await api(
    'GET',
    `/api/admin/shipments/${state.orderTrackingCode}/details`,
    { token: state.adminToken }
  );
  assert.equal(details.status, 200);
  assert.ok(Array.isArray(details.data.details.timeline));
  assert.equal(details.data.details.timeline.length, 2);
  const latest = details.data.details.timeline[1];
  assert.equal(latest.status, 'In Transit');
  assert.equal(latest.note, 'Departed Nairobi hub');
  assert.equal(latest.actorName, 'Test Staff');
  assert.equal(latest.actorRole, 'staff');
  assert.equal(details.data.details.items.length, 1);

  const publicTrack = await api('GET', `/api/track/${state.orderTrackingCode}`);
  assert.equal(publicTrack.status, 200);
  assert.equal(publicTrack.data.shipment.timeline.length, 2);
  assert.equal('actorName' in publicTrack.data.shipment.timeline[1], false);
  assert.equal('actorRole' in publicTrack.data.shipment.timeline[1], false);

  const invalidPayment = await api(
    'PATCH',
    `/api/admin/shipments/${state.orderTrackingCode}/payment`,
    { token: state.adminToken, body: { paymentStatus: 'crypto' } }
  );
  assert.equal(invalidPayment.status, 400);

  const paymentUpdate = await api(
    'PATCH',
    `/api/admin/shipments/${state.orderTrackingCode}/payment`,
    { token: state.adminToken, body: { paymentStatus: 'paid' } }
  );
  assert.equal(paymentUpdate.status, 200);
  assert.equal(paymentUpdate.data.order.paymentStatus, 'paid');

  const shipmentAudit = await api(
    'GET',
    '/api/admin/audit-log?entityType=shipment&limit=100',
    { token: state.adminToken }
  );
  assert.equal(shipmentAudit.status, 200);
  const entries = shipmentAudit.data.entries;
  assert.ok(entries.every((entry) => entry.entityType === 'shipment'));
  const statusAudit = entries.find(
    (entry) => entry.action === 'shipment.status.update' && entry.entityId === state.orderTrackingCode
  );
  assert.ok(statusAudit);
  assert.equal(statusAudit.actorName, 'Test Staff');
  assert.equal(statusAudit.actorRole, 'staff');
  assert.equal(statusAudit.metadata.fromStatus, 'Order Confirmed');
  assert.equal(statusAudit.metadata.toStatus, 'In Transit');

  const paymentAudit = entries.find(
    (entry) => entry.action === 'shipment.payment.update' && entry.entityId === state.orderTrackingCode
  );
  assert.ok(paymentAudit);
  assert.equal(paymentAudit.actorName, 'Test Admin');
  assert.equal(paymentAudit.actorRole, 'admin');
  assert.equal(paymentAudit.metadata.fromStatus, 'pending');
  assert.equal(paymentAudit.metadata.toStatus, 'paid');
});

test('blog, product, and staff mutations are audited with filters working', async () => {
  const post = await api('POST', '/api/admin/blog', {
    token: state.staffToken,
    body: {
      title: `Test Blog Post ${state.suffix}`,
      contentMarkdown: '# Hello\n\nIntegration test content.',
      excerpt: 'Test excerpt',
      status: 'PUBLISHED',
      category: 'Logistics',
    },
  });
  assert.equal(post.status, 201);
  state.blogPostId = post.data.post.id;
  state.blogPostSlug = post.data.post.slug;

  const publicList = await api('GET', '/api/blog');
  assert.equal(publicList.status, 200);
  assert.ok(publicList.data.posts.some((entry) => entry.id === state.blogPostId));

  const publicPost = await api('GET', `/api/blog/${state.blogPostSlug}`);
  assert.equal(publicPost.status, 200);
  assert.equal(publicPost.data.post.viewsCount, 1);

  const blogUpdate = await api('PATCH', `/api/admin/blog/${state.blogPostId}`, {
    token: state.staffToken,
    body: { title: `Test Blog Post Updated ${state.suffix}` },
  });
  assert.equal(blogUpdate.status, 200);
  assert.equal(blogUpdate.data.post.title, `Test Blog Post Updated ${state.suffix}`);

  const productUpdate = await api('PATCH', `/api/admin/products/${state.productId}`, {
    token: state.adminToken,
    body: { priceKes: 650, stockQty: 8 },
  });
  assert.equal(productUpdate.status, 200);
  assert.equal(productUpdate.data.product.priceKes, 650);
  assert.equal(productUpdate.data.product.stockQty, 8);

  const tempProduct = await api('POST', '/api/admin/products', {
    token: state.adminToken,
    body: {
      name: `Temp Product ${state.suffix}`,
      categoryId: state.categoryId,
      priceKes: 100,
      stockQty: 1,
    },
  });
  assert.equal(tempProduct.status, 201);
  const deleteProduct = await api(
    'DELETE',
    `/api/admin/products/${tempProduct.data.product.id}`,
    { token: state.adminToken }
  );
  assert.equal(deleteProduct.status, 200);
  assert.equal(deleteProduct.data.deleted, true);

  const archivedProduct = await api('DELETE', `/api/admin/products/${state.productId}`, {
    token: state.adminToken,
  });
  assert.equal(archivedProduct.status, 200);
  assert.equal(archivedProduct.data.archived, true);

  const tempStaff = await api('POST', '/api/admin/users', {
    token: state.adminToken,
    body: {
      fullName: 'Temp Staff',
      phone: '0711000003',
      email: `temp-${state.suffix}@test.local`,
      password: 'TempPass123!',
      role: 'staff',
    },
  });
  assert.equal(tempStaff.status, 201);
  const tempStaffId = tempStaff.data.user.id;

  const promote = await api('PATCH', `/api/admin/users/${tempStaffId}/role`, {
    token: state.adminToken,
    body: { role: 'admin' },
  });
  assert.equal(promote.status, 200);

  const deactivate = await api(`PATCH`, `/api/admin/users/${tempStaffId}/status`, {
    token: state.adminToken,
    body: { isActive: false },
  });
  assert.equal(deactivate.status, 200);
  assert.equal(deactivate.data.user.isActive, false);

  const removeUser = await api('DELETE', `/api/admin/users/${tempStaffId}`, {
    token: state.adminToken,
  });
  assert.equal(removeUser.status, 200);
  assert.equal(removeUser.data.deleted, true);

  const deletePost = await api('DELETE', `/api/admin/blog/${state.blogPostId}`, {
    token: state.adminToken,
  });
  assert.equal(deletePost.status, 200);
  assert.equal(deletePost.data.deleted, true);

  const missingPost = await api('GET', `/api/blog/${state.blogPostSlug}`);
  assert.equal(missingPost.status, 404);

  const allAudit = await api('GET', '/api/admin/audit-log?limit=100', {
    token: state.adminToken,
  });
  assert.equal(allAudit.status, 200);
  const actions = new Set(allAudit.data.entries.map((entry) => entry.action));
  for (const action of [
    'category.create',
    'product.create',
    'product.update',
    'product.delete',
    'product.archive',
    'user.create',
    'user.role.update',
    'user.status.update',
    'user.delete',
    'blog.create',
    'blog.update',
    'blog.delete',
  ]) {
    assert.ok(actions.has(action), `expected audit action ${action}`);
  }

  const filtered = await api(
    'GET',
    '/api/admin/audit-log?action=user.create&limit=10',
    { token: state.adminToken }
  );
  assert.equal(filtered.status, 200);
  assert.ok(filtered.data.entries.length >= 1);
  assert.ok(filtered.data.entries.every((entry) => entry.action === 'user.create'));
  assert.ok(
    filtered.data.entries.every(
      (entry) => !JSON.stringify(entry.metadata).includes('TempPass123!')
    )
  );
});
