const express = require('express');
const router = express.Router();
const pushService = require('../services/pushService');

// GET /api/push/vapid-public-key
router.get('/vapid-public-key', async (req, res, next) => {
  try {
    const keys = await pushService.getVapidKeys();
    res.json({ success: true, publicKey: keys.publicKey });
  } catch (err) {
    next(err);
  }
});

// POST /api/push/subscribe
router.post('/subscribe', async (req, res, next) => {
  try {
    const { subscription, adminEmail } = req.body;
    const userAgent = req.headers['user-agent'] || '';
    await pushService.saveSubscription(subscription, adminEmail || '', userAgent);
    res.json({ success: true, message: 'Admin push notifications enabled' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

// POST /api/push/unsubscribe
router.post('/unsubscribe', async (req, res, next) => {
  try {
    const { endpoint } = req.body;
    await pushService.removeSubscription(endpoint);
    res.json({ success: true, message: 'Admin push notifications disabled' });
  } catch (err) {
    next(err);
  }
});

// POST /api/push/test
router.post('/test', async (req, res, next) => {
  try {
    const result = await pushService.sendNewOrderNotification({
      id: 'TEST-ORDER-01',
      totalAmount: 1250,
      paymentMethod: 'COD',
      customer: {
        name: 'Test Customer',
        phone: '9820012345',
        address: { street: 'APMC Market, Vashi', city: 'Navi Mumbai', pincode: '400705' },
      },
      items: [{ productName: 'California Almonds', quantity: 2 }],
    });
    res.json({ success: true, sent: result.sent });
  } catch (err) {
    next(err);
  }
});

module.exports = router;

