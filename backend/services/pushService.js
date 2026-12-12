const webpush = require('web-push');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const vapidFilePath = path.join(__dirname, '..', 'data', 'vapid.json');
let cachedVapidKeys = null;

async function getVapidKeys() {
  if (cachedVapidKeys) return cachedVapidKeys;

  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    cachedVapidKeys = {
      publicKey: process.env.VAPID_PUBLIC_KEY,
      privateKey: process.env.VAPID_PRIVATE_KEY,
    };
    return cachedVapidKeys;
  }

  if (db.isPostgresConnected()) {
    try {
      const res = await db.query('SELECT public_key, private_key FROM push_vapid_keys WHERE id = 1');
      if (res.rows.length > 0) {
        cachedVapidKeys = {
          publicKey: res.rows[0].public_key,
          privateKey: res.rows[0].private_key,
        };
        return cachedVapidKeys;
      }

      const generated = webpush.generateVAPIDKeys();
      await db.query(
        'INSERT INTO push_vapid_keys (id, public_key, private_key) VALUES (1, $1, $2) ON CONFLICT (id) DO NOTHING',
        [generated.publicKey, generated.privateKey]
      );
      cachedVapidKeys = generated;
      return cachedVapidKeys;
    } catch (err) {
      console.warn('VAPID Postgres lookup note:', err.message);
    }
  }

  try {
    if (fs.existsSync(vapidFilePath)) {
      cachedVapidKeys = JSON.parse(fs.readFileSync(vapidFilePath, 'utf8'));
      return cachedVapidKeys;
    }
  } catch (_) {}

  const generated = webpush.generateVAPIDKeys();
  try {
    fs.mkdirSync(path.dirname(vapidFilePath), { recursive: true });
    fs.writeFileSync(vapidFilePath, JSON.stringify(generated, null, 2), 'utf8');
  } catch (_) {}
  cachedVapidKeys = generated;
  return cachedVapidKeys;
}

async function saveSubscription(subscription, adminEmail = '', userAgent = '') {
  if (!subscription || !subscription.endpoint || !subscription.keys) {
    throw new Error('Invalid push subscription object');
  }
  const { endpoint, keys } = subscription;
  const p256dh = keys.p256dh || '';
  const auth = keys.auth || '';

  if (db.isPostgresConnected()) {
    await db.query(`
      INSERT INTO admin_push_subscriptions (endpoint, p256dh, auth, admin_email, user_agent, updated_at)
      VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
      ON CONFLICT (endpoint) DO UPDATE SET
        p256dh = EXCLUDED.p256dh,
        auth = EXCLUDED.auth,
        admin_email = EXCLUDED.admin_email,
        user_agent = EXCLUDED.user_agent,
        updated_at = CURRENT_TIMESTAMP
    `, [endpoint, p256dh, auth, adminEmail, userAgent]);
  } else {
    const fb = db.getFallbackDb();
    if (!fb.pushSubscriptions) fb.pushSubscriptions = [];
    const idx = fb.pushSubscriptions.findIndex(s => s.endpoint === endpoint);
    const entry = { endpoint, keys: { p256dh, auth }, adminEmail, userAgent, updatedAt: new Date().toISOString() };
    if (idx >= 0) fb.pushSubscriptions[idx] = entry;
    else fb.pushSubscriptions.push(entry);
    db.saveFallbackDb(fb);
  }
}

async function removeSubscription(endpoint) {
  if (!endpoint) return;
  if (db.isPostgresConnected()) {
    await db.query('DELETE FROM admin_push_subscriptions WHERE endpoint = $1', [endpoint]);
  } else {
    const fb = db.getFallbackDb();
    fb.pushSubscriptions = (fb.pushSubscriptions || []).filter(s => s.endpoint !== endpoint);
    db.saveFallbackDb(fb);
  }
}

async function getAllSubscriptions() {
  if (db.isPostgresConnected()) {
    const res = await db.query('SELECT endpoint, p256dh, auth FROM admin_push_subscriptions');
    return res.rows.map(r => ({
      endpoint: r.endpoint,
      keys: { p256dh: r.p256dh, auth: r.auth },
    }));
  } else {
    const fb = db.getFallbackDb();
    return fb.pushSubscriptions || [];
  }
}

function formatAddress(addr) {
  if (!addr) return 'Address not provided';
  if (typeof addr === 'string') return addr;
  return [addr.street, addr.area, addr.city, addr.pincode].filter(Boolean).join(', ') || 'India';
}

async function sendNewOrderNotification(order) {
  try {
    const subs = await getAllSubscriptions();
    if (!subs.length) return { sent: 0 };

    const keys = await getVapidKeys();
    webpush.setVapidDetails('mailto:admin@naturale.com', keys.publicKey, keys.privateKey);

    const custName = order.customer?.name || order.customerName || 'Customer';
    const custPhone = order.customer?.phone || order.customerPhone || '';
    const addressText = formatAddress(order.customer?.address || order.address);
    const total = Math.round(Number(order.totalAmount || 0));
    const items = Array.isArray(order.items) ? order.items : [];
    const itemsSummary = items.length > 0
      ? items.slice(0, 2).map(i => `${i.quantity || 1}x ${i.productName || 'Item'}`).join(', ') +
        (items.length > 2 ? ` +${items.length - 2} more` : '')
      : 'Dry Fruits Order';

    const payload = JSON.stringify({
      title: `🛒 New Order #${order.id} • ₹${total}`,
      body: `${custName}${custPhone ? ` (${custPhone})` : ''}\n📍 ${addressText}\n📦 ${itemsSummary} • ${order.paymentMethod || 'COD'}`,
      url: '/orders',
      orderId: order.id,
      customerName: custName,
      customerPhone: custPhone,
      address: addressText,
      totalAmount: total,
      paymentMethod: order.paymentMethod || 'COD',
      itemsSummary,
      createdAt: order.createdAt || new Date().toISOString(),
    });

    let sent = 0;
    await Promise.all(
      subs.map(async (sub) => {
        try {
          await webpush.sendNotification(sub, payload);
          sent++;
        } catch (err) {
          if (err.statusCode === 404 || err.statusCode === 410) {
            await removeSubscription(sub.endpoint);
          } else {
            console.warn('WebPush send error:', err.message);
          }
        }
      })
    );
    return { sent };
  } catch (err) {
    console.warn('sendNewOrderNotification error:', err.message);
    return { sent: 0 };
  }
}

module.exports = {
  getVapidKeys,
  saveSubscription,
  removeSubscription,
  sendNewOrderNotification,
};

