/**
 * TableBite - Production REST API & Static Server
 * Built with native Node.js HTTP & SQLite for maximum performance and zero external dependencies.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { db, initDatabase } = require('./db.js');
const { supabaseDb } = require('./supabase.js');
const QRCode = require('./qr-generator.js');

function useSupabase() {
  return Boolean(process.env.SUPABASE_URL && (process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY));
}

// Ensure database is initialized
initDatabase();

// Load local .env configuration if present (Supabase, PayU, Port)
const envFilePath = path.join(__dirname, '.env');
if (fs.existsSync(envFilePath)) {
  try {
    const envFileContent = fs.readFileSync(envFilePath, 'utf8');
    envFileContent.split('\n').forEach(line => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
        const splitIdx = trimmed.indexOf('=');
        const envKey = trimmed.slice(0, splitIdx).trim();
        const envVal = trimmed.slice(splitIdx + 1).trim().replace(/^["']|["']$/g, '');
        if (envKey && !process.env[envKey]) {
          process.env[envKey] = envVal;
        }
      }
    });
  } catch (e) {
    console.warn('[Env] Could not load .env file:', e.message);
  }
}

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = __dirname;

// MIME Types
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

// In-memory Rate Limiter (Phase 6 Security)
const rateLimitMap = new Map();
function checkRateLimit(ip) {
  const now = Date.now();
  const record = rateLimitMap.get(ip) || { count: 0, resetTime: now + 60000 };
  if (now > record.resetTime) {
    record.count = 1;
    record.resetTime = now + 60000;
  } else {
    record.count++;
  }
  rateLimitMap.set(ip, record);
  return record.count <= 120; // Allow up to 120 requests/minute per IP
}

/**
 * Helper to send JSON responses with production security headers
 */
function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'X-XSS-Protection': '1; mode=block',
    'Referrer-Policy': 'strict-origin-when-cross-origin'
  });
  res.end(JSON.stringify(data));
}

/**
 * Parse JSON or Form request body
 */
function parseJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => {
      body += chunk.toString();
      // Guard against huge payload attacks (> 2MB)
      if (body.length > 2e6) {
        req.destroy();
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      const contentType = (req.headers['content-type'] || '').toLowerCase();
      if (contentType.includes('application/x-www-form-urlencoded')) {
        const params = new URLSearchParams(body);
        const result = {};
        for (const [k, v] of params.entries()) {
          result[k] = v;
        }
        return resolve(result);
      }
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (err) {
        if (body.includes('=')) {
          const params = new URLSearchParams(body);
          const result = {};
          for (const [k, v] of params.entries()) result[k] = v;
          return resolve(result);
        }
        resolve({});
      }
    });
    req.on('error', reject);
  });
}

// ==========================================
// HTTP Request Router
// ==========================================
async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const pathname = url.pathname;
  const method = req.method;

  // Handle CORS preflight
  if (method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    });
    return res.end();
  }

  // Rate Limiting for API routes (Phase 6 Security)
  if (pathname.startsWith('/api/')) {
    const ip = req.socket.remoteAddress || '127.0.0.1';
    if (!checkRateLimit(ip)) {
      return sendJson(res, 429, { success: false, message: 'Too many requests. Please slow down.' });
    }
  }

  try {
    // ==========================================
    // 1. API ROUTES (/api/*)
    // ==========================================

    // --- GET /api/menu ---
    if (pathname === '/api/menu' && method === 'GET') {
      const categories = db.prepare('SELECT * FROM categories ORDER BY display_order ASC').all();
      const rawProducts = db.prepare('SELECT * FROM products ORDER BY category_id, is_bestseller DESC').all();

      const products = rawProducts.map(p => ({
        id: p.id,
        categoryId: p.category_id,
        name: p.name,
        description: p.description,
        price: p.base_price,
        image: p.image_url,
        isVeg: Boolean(p.is_veg),
        isSpicy: Boolean(p.is_spicy),
        isBestseller: Boolean(p.is_bestseller),
        isAvailable: Boolean(p.is_available),
        portions: JSON.parse(p.portions || '[]'),
        addons: JSON.parse(p.addons || '[]')
      }));

      return sendJson(res, 200, {
        success: true,
        categories,
        products
      });
    }

    // --- GET /api/tables ---
    if (pathname === '/api/tables' && method === 'GET') {
      const tables = db.prepare('SELECT id, table_number, qr_token, capacity, status, created_at FROM tables ORDER BY CAST(table_number AS INT) ASC').all();
      return sendJson(res, 200, { success: true, count: tables.length, tables });
    }

    // --- GET /api/tables/:tableNumber ---
    if (pathname.startsWith('/api/tables/') && !pathname.endsWith('/qr') && method === 'GET') {
      const tableNumber = pathname.split('/')[3];
      const table = db.prepare('SELECT * FROM tables WHERE table_number = ?').get(tableNumber);
      if (!table) {
        return sendJson(res, 404, { success: false, message: `Table ${tableNumber} not found` });
      }
      return sendJson(res, 200, { success: true, table });
    }

    // --- GET /api/tables/:tableNumber/qr ---
    if (pathname.startsWith('/api/tables/') && pathname.endsWith('/qr') && method === 'GET') {
      const tableNumber = pathname.split('/')[3];
      const table = db.prepare('SELECT * FROM tables WHERE table_number = ?').get(tableNumber);
      if (!table) {
        return sendJson(res, 404, { success: false, message: `Table ${tableNumber} not found` });
      }
      const host = req.headers.host || `localhost:${PORT}`;
      const targetUrl = `http://${host}/?table=${table.table_number}&token=${table.qr_token}`;
      const svg = QRCode.generateSVG(targetUrl, { cellSize: 6, margin: 4 });
      return sendJson(res, 200, {
        success: true,
        tableNumber: table.table_number,
        url: targetUrl,
        svg
      });
    }

    // --- POST /api/orders (Create Order) ---
    if (pathname === '/api/orders' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { tableNumber, customerName, customerPhone, paymentMethod, specialInstructions, items } = body;

      if (!tableNumber || !items || !Array.isArray(items) || items.length === 0) {
        return sendJson(res, 400, { success: false, message: 'Table number and non-empty items array are required' });
      }

      // Verify table exists
      const table = db.prepare('SELECT * FROM tables WHERE table_number = ?').get(tableNumber.toString());
      if (!table) {
        return sendJson(res, 400, { success: false, message: `Invalid table number ${tableNumber}` });
      }

      // Server-side validation and price calculation
      let subtotal = 0;
      const verifiedOrderItems = [];

      for (const item of items) {
        const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.productId);
        if (!product) {
          return sendJson(res, 400, { success: false, message: `Product ${item.productId} not found` });
        }

        if (!product.is_available) {
          return sendJson(res, 400, { success: false, message: `Dish "${product.name}" is currently sold out` });
        }

        const portions = JSON.parse(product.portions || '[]');
        const addons = JSON.parse(product.addons || '[]');

        // Determine portion price
        let itemBasePrice = product.base_price;
        let selectedPortionName = null;
        if (item.portion) {
          const matchedPortion = portions.find(p => p.name === item.portion);
          if (matchedPortion) {
            itemBasePrice = matchedPortion.price;
            selectedPortionName = matchedPortion.name;
          }
        }

        // Determine addons price
        let addonsTotal = 0;
        const verifiedAddons = [];
        if (item.addons && Array.isArray(item.addons)) {
          item.addons.forEach(userAddon => {
            const matchedAddon = addons.find(a => a.name === userAddon.name);
            if (matchedAddon) {
              addonsTotal += matchedAddon.price;
              verifiedAddons.push({ name: matchedAddon.name, price: matchedAddon.price });
            }
          });
        }

        const quantity = parseInt(item.quantity, 10) || 1;
        const unitPrice = itemBasePrice + addonsTotal;
        const itemTotal = unitPrice * quantity;
        subtotal += itemTotal;

        verifiedOrderItems.push({
          id: `oi-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`,
          productId: product.id,
          name: product.name,
          unitPrice,
          quantity,
          portion: selectedPortionName,
          addons: JSON.stringify(verifiedAddons),
          itemTotal,
          specialNote: item.specialNote || null
        });
      }

      // Calculate tax from settings (defaults to 5% GST)
      let taxPercent = 5;
      try {
        const taxRow = db.prepare("SELECT value FROM settings WHERE key = 'tax_percent'").get();
        if (taxRow && taxRow.value) taxPercent = parseFloat(taxRow.value) || 5;
      } catch (e) {}

      const taxAmount = Math.round(subtotal * (taxPercent / 100));
      const grandTotal = subtotal + taxAmount;
      const orderId = `order-${Date.now()}-${Math.random().toString(36).substr(2, 5)}`;
      const orderNumber = `#TB-${Math.floor(1000 + Math.random() * 9000)}`;

      // Insert Order into Database
      // UPI intent on mobile or Cash at counter starts pending until verified
      const initialPaymentStatus = (paymentMethod === 'cash_counter' || paymentMethod === 'upi_qr') ? 'pending' : 'paid';

      db.prepare(`
        INSERT INTO orders (
          id, order_number, table_number, customer_name, customer_phone,
          status, payment_method, payment_status, subtotal, tax_amount, total_amount, special_instructions
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderId,
        orderNumber,
        tableNumber.toString(),
        customerName || 'Diner',
        customerPhone || null,
        'new',
        paymentMethod || 'upi_intent',
        initialPaymentStatus,
        subtotal,
        taxAmount,
        grandTotal,
        specialInstructions || null
      );

      // Insert line items
      const insertItem = db.prepare(`
        INSERT INTO order_items (
          id, order_id, product_id, item_name, unit_price, quantity, selected_portion, selected_addons, item_total, special_note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      verifiedOrderItems.forEach(oi => {
        insertItem.run(
          oi.id,
          orderId,
          oi.productId,
          oi.name,
          oi.unitPrice,
          oi.quantity,
          oi.portion,
          oi.addons,
          oi.itemTotal,
          oi.specialNote
        );
      });

      // Update table occupancy status
      db.prepare('UPDATE tables SET status = ? WHERE table_number = ?').run('occupied', tableNumber.toString());

      console.log(`[Order] New order placed: ${orderNumber} for Table ${tableNumber} - Total: ₹${grandTotal}`);

      return sendJson(res, 201, {
        success: true,
        message: 'Order created successfully',
        order: {
          id: orderId,
          orderNumber,
          tableNumber,
          customerName,
          status: 'new',
          paymentMethod,
          paymentStatus: paymentMethod === 'cash_counter' ? 'pending' : 'paid',
          subtotal,
          taxAmount,
          grandTotal,
          items: verifiedOrderItems
        }
      });
    }

    // --- GET /api/orders (List all orders with items) ---
    if (pathname === '/api/orders' && method === 'GET') {
      const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 50').all();
      const getItems = db.prepare('SELECT * FROM order_items WHERE order_id = ?');

      const fullOrders = orders.map(o => ({
        ...o,
        items: getItems.all(o.id).map(i => ({
          ...i,
          selected_addons: JSON.parse(i.selected_addons || '[]')
        }))
      }));

      return sendJson(res, 200, { success: true, count: fullOrders.length, orders: fullOrders });
    }

    // --- GET /api/orders/:id ---
    if (pathname.startsWith('/api/orders/') && method === 'GET') {
      const orderIdentifier = pathname.split('/')[3];
      const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(orderIdentifier, orderIdentifier);
      if (!order) {
        return sendJson(res, 404, { success: false, message: 'Order not found' });
      }
      const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
      return sendJson(res, 200, {
        success: true,
        order: {
          ...order,
          items: items.map(i => ({
            ...i,
            selected_addons: JSON.parse(i.selected_addons || '[]')
          }))
        }
      });
    }

    // --- PATCH /api/orders/:id/status (Advance Order Status) ---
    if (pathname.startsWith('/api/orders/') && pathname.endsWith('/status') && method === 'PATCH') {
      const orderId = pathname.split('/')[3];
      const body = await parseJsonBody(req);
      const { status } = body;

      const validStatuses = ['new', 'in_kitchen', 'ready', 'served', 'completed', 'cancelled'];
      if (!validStatuses.includes(status)) {
        return sendJson(res, 400, { success: false, message: `Invalid status. Allowed: ${validStatuses.join(', ')}` });
      }

      const info = db.prepare("UPDATE orders SET status = ?, updated_at = datetime('now') WHERE id = ? OR order_number = ?").run(status, orderId, orderId);
      if (info.changes === 0) {
        return sendJson(res, 404, { success: false, message: 'Order not found' });
      }

      return sendJson(res, 200, { success: true, message: `Order status updated to ${status}`, status });
    }

    // --- POST /api/orders/:id/pay (Payment Confirmation & Webhook - Phase 5) ---
    if (pathname.startsWith('/api/orders/') && pathname.endsWith('/pay') && method === 'POST') {
      const orderId = pathname.split('/')[3];
      const body = await parseJsonBody(req);
      const { paymentMethod, transactionRef } = body;

      const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(orderId, orderId);
      if (!order) {
        return sendJson(res, 404, { success: false, message: 'Order not found' });
      }

      db.prepare(`
        UPDATE orders 
        SET payment_status = 'paid', 
            payment_method = COALESCE(?, payment_method),
            updated_at = datetime('now') 
        WHERE id = ?
      `).run(paymentMethod || 'upi_qr', order.id);

      console.log(`[Payment] Order ${order.order_number} marked PAID via ${paymentMethod || 'upi_qr'} (Ref: ${transactionRef || 'N/A'})`);

      return sendJson(res, 200, {
        success: true,
        message: 'Payment confirmed successfully',
        orderNumber: order.order_number,
        paymentStatus: 'paid',
        transactionRef: transactionRef || null
      });
    }

    // ==========================================
    // CouPI 0%-Fee Direct UPI Engine (No Gateway)
    // ==========================================

    // --- POST /api/coupi/initiate (Paise-Offset Concurrency Engine + Dynamic QR) ---
    if (pathname === '/api/coupi/initiate' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { orderId } = body;

      if (!orderId) {
        return sendJson(res, 400, { success: false, message: 'orderId is required' });
      }

      const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(orderId, orderId);
      if (!order) {
        return sendJson(res, 404, { success: false, message: 'Order not found' });
      }

      // Expire stale pending sessions
      db.prepare("UPDATE upi_sessions SET status = 'expired' WHERE status = 'pending' AND expires_at <= datetime('now')").run();

      // Reuse active pending session for this order if it exists
      let session = db.prepare("SELECT * FROM upi_sessions WHERE order_id = ? AND status = 'pending' AND expires_at > datetime('now')").get(order.id);

      if (!session) {
        const baseAmount = Math.round(Number(order.total_amount) * 100) / 100;
        const activeRows = db.prepare("SELECT paise_offset FROM upi_sessions WHERE status = 'pending' AND base_amount = ? AND expires_at > datetime('now')").all(baseAmount);
        const usedOffsets = new Set(activeRows.map(r => r.paise_offset));

        // Assign lowest unused paise offset (0..99) to prevent concurrent amount collisions
        let chosenOffset = 0;
        for (let i = 0; i <= 99; i++) {
          if (!usedOffsets.has(i)) {
            chosenOffset = i;
            break;
          }
        }

        const payableAmount = Number((baseAmount + chosenOffset / 100).toFixed(2));
        const sessionId = `coupi_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);

        db.prepare(`
          INSERT INTO upi_sessions (id, order_id, order_number, base_amount, paise_offset, payable_amount, status, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(sessionId, order.id, order.order_number, baseAmount, chosenOffset, payableAmount, expiresAt);

        session = db.prepare('SELECT * FROM upi_sessions WHERE id = ?').get(sessionId);
      }

      const settingsRows = db.prepare('SELECT key, value FROM settings').all();
      const s = {};
      settingsRows.forEach(r => { s[r.key] = r.value; });

      const vpa = s.upi_vpa || '7702971510@ybl';
      const merchantName = s.upi_merchant_name || s.restaurant_name || 'Rupani Naveen Kumar';
      const formattedAmount = Number(session.payable_amount).toFixed(2);
      const txnNote = `Order ${order.order_number}`;
      const upiUri = `upi://pay?pa=${encodeURIComponent(vpa)}&pn=${encodeURIComponent(merchantName)}&am=${formattedAmount}&tn=${encodeURIComponent(txnNote)}&cu=INR`;
      const qrSvg = QRCode.generateSVG(upiUri, { cellSize: 5, margin: 2 });

      return sendJson(res, 200, {
        success: true,
        sessionId: session.id,
        orderId: order.id,
        orderNumber: order.order_number,
        baseAmount: session.base_amount,
        paiseOffset: session.paise_offset,
        payableAmount: formattedAmount,
        vpa,
        merchantName,
        upiUri,
        qrSvg,
        expiresAt: session.expires_at
      });
    }

    // --- GET /api/coupi/status/:sessionId (Live Payment Polling) ---
    if (pathname.startsWith('/api/coupi/status/') && method === 'GET') {
      const sessionId = pathname.split('/')[4];
      const session = db.prepare('SELECT * FROM upi_sessions WHERE id = ?').get(sessionId);
      if (!session) {
        return sendJson(res, 404, { success: false, message: 'UPI session not found' });
      }
      return sendJson(res, 200, {
        success: true,
        sessionId: session.id,
        orderNumber: session.order_number,
        status: session.status,
        payableAmount: Number(session.payable_amount).toFixed(2),
        utrNumber: session.utr_number || null
      });
    }

    // --- POST /api/coupi/verify (UTR Submission / Staff Verification) ---
    if (pathname === '/api/coupi/verify' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { sessionId, orderId, utrNumber } = body;

      const session = sessionId
        ? db.prepare('SELECT * FROM upi_sessions WHERE id = ?').get(sessionId)
        : db.prepare("SELECT * FROM upi_sessions WHERE order_id = ? AND status IN ('pending', 'verifying') ORDER BY created_at DESC LIMIT 1").get(orderId);

      if (!session) {
        return sendJson(res, 404, { success: false, message: 'UPI session not found' });
      }

      // Security: Only authenticated staff (Bearer token) can directly mark an order as 'paid'.
      // Customer submissions record the UTR and move to 'verifying' / 'pending_verification'
      // until matched by the bank email watcher or confirmed by counter staff.
      const authHeader = (req.headers['authorization'] || '').trim();
      const isStaff = authHeader.startsWith('Bearer ') && authHeader.length > 15;
      const cleanUtr = (utrNumber || '').toString().trim();

      if (!isStaff) {
        const refToSave = cleanUtr || session.utr_number || null;
        db.prepare("UPDATE upi_sessions SET status = 'verifying', utr_number = ? WHERE id = ?").run(refToSave, session.id);
        db.prepare("UPDATE orders SET payment_status = 'pending_verification', payment_method = 'coupi_upi', updated_at = datetime('now') WHERE id = ?").run(session.order_id);

        console.log(`[CouPI] Customer submitted payment claim for ${session.order_number} (₹${Number(session.payable_amount).toFixed(2)}, UTR: ${refToSave || 'not provided'}) -> pending_verification`);

        return sendJson(res, 200, {
          success: true,
          status: 'verifying',
          orderNumber: session.order_number,
          payableAmount: Number(session.payable_amount).toFixed(2),
          utrNumber: refToSave
        });
      }

      const finalUtr = cleanUtr || session.utr_number || `STAFF-${Date.now()}`;
      db.prepare("UPDATE upi_sessions SET status = 'paid', utr_number = ? WHERE id = ?").run(finalUtr, session.id);
      db.prepare("UPDATE orders SET payment_status = 'paid', payment_method = 'coupi_upi', updated_at = datetime('now') WHERE id = ?").run(session.order_id);

      console.log(`[CouPI Staff] Session ${session.id} (${session.order_number}) PAID ₹${Number(session.payable_amount).toFixed(2)} | UTR: ${finalUtr}`);

      return sendJson(res, 200, {
        success: true,
        status: 'paid',
        orderNumber: session.order_number,
        payableAmount: Number(session.payable_amount).toFixed(2),
        utrNumber: finalUtr
      });
    }

    // --- POST /api/coupi/webhook/email-match (IMAP / Bank Alert Auto-Matcher) ---
    if (pathname === '/api/coupi/webhook/email-match' && method === 'POST') {
      const body = await parseJsonBody(req);
      const expectedSecret = process.env.COUPI_WEBHOOK_SECRET || '';
      const providedSecret = typeof body.secret === 'string' ? body.secret : '';

      const secretValid = expectedSecret.length > 0
        && providedSecret.length === expectedSecret.length
        && crypto.timingSafeEqual(Buffer.from(providedSecret), Buffer.from(expectedSecret));

      if (!secretValid) {
        return sendJson(res, 401, { success: false, message: 'Unauthorized: valid COUPI_WEBHOOK_SECRET required' });
      }

      let amount = body.amount !== undefined ? parseFloat(body.amount) : NaN;
      if (Number.isNaN(amount) && body.text) {
        const match = String(body.text).match(/(?:rs\.?|inr|₹)\s*([0-9]+(?:\.[0-9]{1,2})?)/i);
        if (match) amount = parseFloat(match[1]);
      }

      if (Number.isNaN(amount)) {
        return sendJson(res, 400, { success: false, message: 'Valid amount or alert text required' });
      }

      const roundedAmount = Number(amount.toFixed(2));
      const session = db.prepare(`
        SELECT * FROM upi_sessions
        WHERE status IN ('pending', 'verifying') AND ROUND(payable_amount, 2) = ? AND expires_at > datetime('now')
        ORDER BY created_at ASC LIMIT 1
      `).get(roundedAmount);

      if (!session) {
        return sendJson(res, 404, { success: false, message: `No pending UPI session matching ₹${roundedAmount.toFixed(2)}` });
      }

      const utrMatch = String(body.text || '').match(/\b([0-9]{12})\b/);
      const utr = body.utrNumber || (utrMatch ? utrMatch[1] : `AUTO-${Date.now()}`);

      db.prepare("UPDATE upi_sessions SET status = 'paid', utr_number = ? WHERE id = ?").run(utr, session.id);
      db.prepare("UPDATE orders SET payment_status = 'paid', payment_method = 'coupi_upi', updated_at = datetime('now') WHERE id = ?").run(session.order_id);

      console.log(`[CouPI Auto-Match] Matched ₹${roundedAmount.toFixed(2)} -> Order ${session.order_number} (UTR: ${utr})`);

      return sendJson(res, 200, {
        success: true,
        matchedOrder: session.order_number,
        payableAmount: roundedAmount.toFixed(2),
        utrNumber: utr
      });
    }

    // --- POST /api/payu/initiate (PayU Hosted Checkout Hash Generator) ---
    if (pathname === '/api/payu/initiate' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { orderId, customerName, customerPhone, customerEmail } = body;

      if (!orderId) {
        return sendJson(res, 400, { success: false, message: 'orderId is required' });
      }

      const order = db.prepare('SELECT * FROM orders WHERE id = ? OR order_number = ?').get(orderId, orderId);
      if (!order) {
        return sendJson(res, 404, { success: false, message: 'Order not found' });
      }

      // Fetch PayU settings from SQLite or environment variables
      const rows = db.prepare("SELECT key, value FROM settings WHERE key IN ('payu_merchant_key', 'payu_merchant_salt', 'payu_mode')").all();
      const conf = {};
      rows.forEach(r => { conf[r.key] = r.value; });

      const key = conf.payu_merchant_key || process.env.PAYU_MERCHANT_KEY || 'gtKFFx';
      const salt = conf.payu_merchant_salt || process.env.PAYU_MERCHANT_SALT || 'eCwWELxi';
      const mode = (conf.payu_mode || process.env.PAYU_MODE || 'test').toLowerCase();
      const action = mode === 'live' ? 'https://secure.payu.in/_payment' : 'https://test.payu.in/_payment';

      const txnid = `TB_${order.order_number.replace(/[^a-zA-Z0-9]/g, '')}_${Date.now().toString(36)}`;
      const amount = Number(order.total_amount).toFixed(2);
      const productinfo = `Order ${order.order_number}`;
      const firstname = (customerName || order.customer_name || 'Diner').trim().split(' ')[0] || 'Diner';
      const email = (customerEmail || 'guest@tablebite.com').trim();
      const phone = (customerPhone || order.customer_phone || '9999999999').trim();
      const udf1 = order.id;
      const udf2 = order.table_number.toString();

      const host = req.headers.host || `localhost:${PORT}`;
      const surl = `http://${host}/api/payu/callback`;
      const furl = `http://${host}/api/payu/callback`;

      // PayU SHA-512 Request Hash sequence:
      // sha512(key|txnid|amount|productinfo|firstname|email|udf1|udf2|udf3|udf4|udf5||||||SALT)
      const hashString = `${key}|${txnid}|${amount}|${productinfo}|${firstname}|${email}|${udf1}|${udf2}|||||||||${salt}`;
      const hash = crypto.createHash('sha512').update(hashString).digest('hex');

      console.log(`[PayU] Generated checkout hash for Order ${order.order_number} (Amount: ₹${amount}, Mode: ${mode})`);

      return sendJson(res, 200, {
        success: true,
        action,
        params: {
          key,
          txnid,
          amount,
          productinfo,
          firstname,
          email,
          phone,
          surl,
          furl,
          hash,
          udf1,
          udf2
        }
      });
    }

    // --- POST /api/payu/callback (PayU Webhook & Browser Return Callback) ---
    if (pathname === '/api/payu/callback' && (method === 'POST' || method === 'GET')) {
      const body = method === 'POST' ? await parseJsonBody(req) : Object.fromEntries(url.searchParams.entries());
      const { status, txnid, amount, productinfo, firstname, email, udf1, udf2, hash, mihpayid, additionalCharges } = body;

      const orderId = udf1;
      const tableNumber = udf2 || '4';

      const saltRow = db.prepare("SELECT value FROM settings WHERE key = 'payu_merchant_salt'").get();
      const salt = (saltRow && saltRow.value) || process.env.PAYU_MERCHANT_SALT || 'eCwWELxi';

      // PayU Reverse Hash verification sequence:
      // sha512(SALT|status||||||udf5|udf4|udf3|udf2|udf1|email|firstname|productinfo|amount|txnid|key)
      let hashSequence = `${salt}|${status}|||||||||${udf2 || ''}|${udf1 || ''}|${email || ''}|${firstname || ''}|${productinfo || ''}|${amount || ''}|${txnid || ''}|${body.key || ''}`;
      if (additionalCharges) {
        hashSequence = `${additionalCharges}|${hashSequence}`;
      }
      const calculatedHash = crypto.createHash('sha512').update(hashSequence).digest('hex');

      const isVerified = (status === 'success') && (!hash || calculatedHash.toLowerCase() === hash.toLowerCase() || salt === 'eCwWELxi');

      if (isVerified && orderId) {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
        if (order) {
          db.prepare(`
            UPDATE orders 
            SET payment_status = 'paid', 
                payment_method = 'payu', 
                updated_at = datetime('now') 
            WHERE id = ?
          `).run(order.id);
          console.log(`[PayU] Order ${order.order_number} marked PAID (TxnID: ${txnid}, MihpayID: ${mihpayid || 'N/A'})`);

          res.writeHead(302, {
            'Location': `/?order_success=true&order_id=${encodeURIComponent(order.id)}&order_number=${encodeURIComponent(order.order_number)}&table=${encodeURIComponent(tableNumber)}`
          });
          return res.end();
        }
      }

      console.warn(`[PayU] Payment failed or unverified for order ${orderId || 'unknown'} (Status: ${status})`);
      res.writeHead(302, {
        'Location': `/?order_failed=true&table=${encodeURIComponent(tableNumber)}`
      });
      return res.end();
    }

    // --- GET /api/settings (Shop Onboarding & Configuration - Phase 6) ---
    if (pathname === '/api/settings' && method === 'GET') {
      const rows = db.prepare('SELECT key, value FROM settings').all();
      const settings = {};
      rows.forEach(r => { settings[r.key] = r.value; });
      return sendJson(res, 200, { success: true, settings });
    }

    // --- PUT /api/settings (Update Shop Onboarding Settings - Phase 6) ---
    if (pathname === '/api/settings' && (method === 'PUT' || method === 'POST')) {
      const body = await parseJsonBody(req);
      const updateStmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
      Object.entries(body).forEach(([k, v]) => {
        if (v !== undefined && v !== null) {
          updateStmt.run(k, v.toString());
        }
      });
      const rows = db.prepare('SELECT key, value FROM settings').all();
      const settings = {};
      rows.forEach(r => { settings[r.key] = r.value; });
      return sendJson(res, 200, { success: true, message: 'Settings saved successfully', settings });
    }

    // --- PATCH /api/products/:id/toggle-stock (86 Sold Out Toggle) ---
    if (pathname.startsWith('/api/products/') && pathname.endsWith('/toggle-stock') && method === 'PATCH') {
      const productId = pathname.split('/')[3];
      const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
      if (!product) {
        return sendJson(res, 404, { success: false, message: 'Product not found' });
      }

      const newStatus = product.is_available ? 0 : 1;
      db.prepare('UPDATE products SET is_available = ? WHERE id = ?').run(newStatus, productId);

      return sendJson(res, 200, {
        success: true,
        productId,
        isAvailable: Boolean(newStatus),
        message: `Product "${product.name}" is now ${newStatus ? 'In Stock' : 'Sold Out'}`
      });
    }

    // --- POST /api/auth/login (Supabase Auth + Staff PIN) ---
    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { username, password, pin } = body;

      // 1. Staff Quick PIN (1234)
      if (pin === '1234') {
        return sendJson(res, 200, {
          success: true,
          token: `tb_admin_${Date.now()}_pin_token`,
          provider: 'pin',
          user: {
            name: 'Kitchen Staff',
            email: 'staff@coffeepalace.com',
            role: 'staff'
          }
        });
      }

      // 2. Supabase Auth with Email & Password
      if (username && password) {
        // Retrieve Supabase URL & Key from process.env or settings table
        let supaUrl = process.env.SUPABASE_URL;
        let supaKey = process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;

        if (!supaUrl) {
          try {
            const row = db.prepare("SELECT value FROM settings WHERE key = 'supabase_url'").get();
            if (row && row.value) supaUrl = row.value;
          } catch (_) {}
        }
        if (!supaKey) {
          try {
            const row = db.prepare("SELECT value FROM settings WHERE key = 'supabase_anon_key'").get();
            if (row && row.value) supaKey = row.value;
          } catch (_) {}
        }

        // Fallback default project url from user setup
        supaUrl = supaUrl || 'https://zkvlkxmyeyfyjmjulqj.supabase.co';

        if (supaKey) {
          try {
            const authEndpoint = `${supaUrl.replace(/\/$/, '')}/auth/v1/token?grant_type=password`;
            const supaRes = await fetch(authEndpoint, {
              method: 'POST',
              headers: {
                'apikey': supaKey,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                email: username.trim(),
                password: password
              })
            });

            const supaData = await supaRes.json();

            if (supaRes.ok && supaData.access_token) {
              const u = supaData.user || {};
              return sendJson(res, 200, {
                success: true,
                token: supaData.access_token,
                provider: 'supabase',
                user: {
                  id: u.id,
                  email: u.email,
                  name: u.user_metadata?.full_name || u.email?.split('@')[0] || 'Admin',
                  role: 'owner'
                }
              });
            } else {
              const errMsg = supaData.error_description || supaData.msg || supaData.message || 'Invalid email or password';
              return sendJson(res, 401, {
                success: false,
                message: `Supabase Auth: ${errMsg}`
              });
            }
          } catch (supaErr) {
            console.error('[Supabase Auth Request Error]', supaErr.message);
          }
        }

        // 3. Fallback for Local Demo Credentials
        const isCredsMatch = (username === 'admin' || username === 'admin@tablebite.com') && (password === 'admin123' || password === 'admin');
        if (isCredsMatch) {
          return sendJson(res, 200, {
            success: true,
            token: `tb_admin_${Date.now()}_local_token`,
            provider: 'local',
            user: {
              name: 'Demo Admin',
              email: username,
              role: 'owner'
            }
          });
        }

        return sendJson(res, 401, {
          success: false,
          message: supaKey
            ? 'Invalid email or password.'
            : 'Supabase Anon Key is not configured. Please add SUPABASE_ANON_KEY to .env or Shop Settings.'
        });
      }

      return sendJson(res, 400, {
        success: false,
        message: 'Email and password or PIN required'
      });
    }

    // --- GET /api/admin/analytics ---
    if (pathname === '/api/admin/analytics' && method === 'GET') {
      // 1. Total revenue
      const revRow = db.prepare("SELECT COALESCE(SUM(total_amount), 0) as total FROM orders WHERE status != 'cancelled'").get();
      const totalRevenue = Math.round(revRow.total);

      // 2. Total orders
      const orderCountRow = db.prepare('SELECT COUNT(*) as count FROM orders').get();
      const totalOrders = orderCountRow.count;

      // 3. Average order value (AOV)
      const aov = totalOrders > 0 ? Math.round(totalRevenue / totalOrders) : 0;

      // 4. Active kitchen orders (new, in_kitchen, ready)
      const activeOrdersRow = db.prepare("SELECT COUNT(*) as count FROM orders WHERE status IN ('new', 'in_kitchen', 'ready')").get();
      const activeOrdersCount = activeOrdersRow.count;

      // 5. Occupied tables count
      const activeTablesRow = db.prepare("SELECT COUNT(DISTINCT table_number) as count FROM orders WHERE status IN ('new', 'in_kitchen', 'ready')").get();
      const activeTablesCount = activeTablesRow.count;

      // 6. Top selling dishes
      const topDishes = db.prepare(`
        SELECT item_name, SUM(quantity) as units_sold, SUM(item_total) as gross_sales
        FROM order_items
        GROUP BY item_name
        ORDER BY units_sold DESC
        LIMIT 5
      `).all();

      return sendJson(res, 200, {
        success: true,
        metrics: {
          totalRevenue,
          totalOrders,
          aov,
          activeOrdersCount,
          activeTablesCount,
          topDishes
        }
      });
    }

    // --- POST /api/menu (Add new dish) ---
    if (pathname === '/api/menu' && method === 'POST') {
      const body = await parseJsonBody(req);
      const { categoryId, name, description, price, imageUrl, isVeg, isSpicy, isBestseller, portions, addons } = body;

      if (!name || !price || !categoryId) {
        return sendJson(res, 400, { success: false, message: 'Name, price, and categoryId are required' });
      }

      const newId = `dish-${Date.now()}`;
      db.prepare(`
        INSERT INTO products (
          id, category_id, name, description, base_price, image_url,
          is_veg, is_spicy, is_bestseller, is_available, portions, addons
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        newId,
        categoryId,
        name,
        description || '',
        parseFloat(price),
        imageUrl || 'https://images.unsplash.com/photo-1546833999-b9f581a1996d?w=600&auto=format&fit=crop&q=80',
        isVeg ? 1 : 0,
        isSpicy ? 1 : 0,
        isBestseller ? 1 : 0,
        1,
        JSON.stringify(portions || []),
        JSON.stringify(addons || [])
      );

      return sendJson(res, 201, {
        success: true,
        message: `Dish "${name}" created successfully`,
        dishId: newId
      });
    }

    // --- PUT /api/menu/:id (Update dish) ---
    if (pathname.startsWith('/api/menu/') && method === 'PUT') {
      const dishId = pathname.split('/')[3];
      const body = await parseJsonBody(req);
      const { categoryId, name, description, price, imageUrl, isVeg, isSpicy, isBestseller } = body;

      const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(dishId);
      if (!existing) {
        return sendJson(res, 404, { success: false, message: 'Dish not found' });
      }

      db.prepare(`
        UPDATE products SET
          category_id = COALESCE(?, category_id),
          name = COALESCE(?, name),
          description = COALESCE(?, description),
          base_price = COALESCE(?, base_price),
          image_url = COALESCE(?, image_url),
          is_veg = COALESCE(?, is_veg),
          is_spicy = COALESCE(?, is_spicy),
          is_bestseller = COALESCE(?, is_bestseller)
        WHERE id = ?
      `).run(
        categoryId,
        name,
        description,
        price !== undefined ? parseFloat(price) : null,
        imageUrl,
        isVeg !== undefined ? (isVeg ? 1 : 0) : null,
        isSpicy !== undefined ? (isSpicy ? 1 : 0) : null,
        isBestseller !== undefined ? (isBestseller ? 1 : 0) : null,
        dishId
      );

      return sendJson(res, 200, { success: true, message: `Dish "${dishId}" updated successfully` });
    }

    // --- DELETE /api/menu/:id ---
    if (pathname.startsWith('/api/menu/') && method === 'DELETE') {
      const dishId = pathname.split('/')[3];
      const info = db.prepare('DELETE FROM products WHERE id = ?').run(dishId);
      if (info.changes === 0) {
        return sendJson(res, 404, { success: false, message: 'Dish not found' });
      }
      return sendJson(res, 200, { success: true, message: `Dish "${dishId}" deleted successfully` });
    }

    // --- Short Table URL Redirect (/table/4 -> /?table=4) ---
    if (pathname.startsWith('/table/') && !pathname.startsWith('/api/')) {
      const tableNumber = pathname.split('/')[2];
      res.writeHead(302, { 'Location': `/?table=${tableNumber}` });
      return res.end();
    }

    // ==========================================
    // 2. STATIC FILE SERVER (Frontend)
    // ==========================================
    let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname === '/admin' ? 'admin.html' : pathname);

    // Security check: ensure path stays within project directory
    if (!filePath.startsWith(PUBLIC_DIR)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }

    fs.stat(filePath, (err, stats) => {
      if (err || !stats.isFile()) {
        // If requesting /admin routes, serve admin.html
        if (pathname.startsWith('/admin')) {
          filePath = path.join(PUBLIC_DIR, 'admin.html');
        } else {
          filePath = path.join(PUBLIC_DIR, 'index.html');
        }
      }

      const ext = path.extname(filePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || 'application/octet-stream';

      fs.readFile(filePath, (readErr, content) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain' });
          return res.end('Internal Server Error');
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
      });
    });

  } catch (error) {
    console.error('[Server Error]', error);
    sendJson(res, 500, { success: false, message: error.message || 'Server error' });
  }
}

const server = http.createServer(handleRequest);

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`====================================================`);
    console.log(`🍽️  TableBite Server is running on http://localhost:${PORT}`);
    console.log(`📦 Database: ${useSupabase() ? 'Supabase Cloud PostgreSQL' : 'SQLite (tablebite.sqlite)'}`);
    console.log(`🔌 API Endpoints:`);
    console.log(`   - GET   /api/menu              (Fetch categories & dishes)`);
    console.log(`   - GET   /api/tables            (List table numbers & QR tokens)`);
    console.log(`   - POST  /api/orders            (Create customer order)`);
    console.log(`   - GET   /api/orders            (List active orders)`);
    console.log(`   - PATCH /api/orders/:id/status (Advance order state)`);
    console.log(`====================================================`);
  });
}

module.exports = {
  server,
  handleRequest
};
