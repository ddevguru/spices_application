'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import axios from 'axios';
import { useRouter } from 'next/navigation';
import { Bell, BellRing, Phone, MapPin, Package, X, ArrowRight, CheckCircle2 } from 'lucide-react';
import { mockApi } from '../services/mockApi';
import { useAuth } from '../context/AuthContext';

function getApiBase() {
  const raw =
    (typeof process !== 'undefined' && process.env && process.env.NEXT_PUBLIC_API_URL) ||
    'https://dryfruits-api-vyn3.onrender.com';
  const trimmed = String(raw).trim().replace(/\/+$/, '');
  if (!trimmed || (!trimmed.includes('.') && !trimmed.includes('localhost') && !trimmed.includes('127.0.0.1'))) {
    return 'https://dryfruits-api-vyn3.onrender.com/api';
  }
  return trimmed.startsWith('http') ? `${trimmed}/api` : `https://${trimmed}/api`;
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function playOrderChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.12);
      gain.gain.setValueAtTime(0.14, now + idx * 0.12);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.12 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.12);
      osc.stop(now + idx * 0.12 + 0.36);
    });
  } catch (_) {}
}

export default function OrderNotificationCenter() {
  const { adminUser } = useAuth();
  const router = useRouter();
  const [popupOrder, setPopupOrder] = useState(null);
  const [notifPermission, setNotifPermission] = useState('default');
  const [pushSubscribed, setPushSubscribed] = useState(false);
  const [subscribing, setSubscribing] = useState(false);
  const seenOrderIdsRef = useRef(new Set());
  const initializedRef = useRef(false);
  const swRegRef = useRef(null);

  const subscribeToWebPush = useCallback(async (registration) => {
    try {
      if (!registration || !('pushManager' in registration)) return false;
      const apiBase = getApiBase();
      const keyRes = await axios.get(`${apiBase}/push/vapid-public-key`, { timeout: 15000 });
      const publicKey = keyRes.data?.publicKey;
      if (!publicKey) return false;

      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey),
        });
      }

      await axios.post(
        `${apiBase}/push/subscribe`,
        {
          subscription: subscription.toJSON(),
          adminEmail: adminUser?.email || 'admin@naturale.com',
        },
        { timeout: 15000 }
      );
      setPushSubscribed(true);
      return true;
    } catch (err) {
      console.warn('WebPush subscribe note:', err?.message || err);
      return false;
    }
  }, [adminUser]);

  // Register Service Worker & auto-subscribe if permission already granted
  useEffect(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    setNotifPermission(Notification.permission);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker
        .register('/sw.js')
        .then(async (reg) => {
          swRegRef.current = reg;
          if (Notification.permission === 'granted') {
            await subscribeToWebPush(reg);
          }
        })
        .catch((err) => console.warn('SW registration note:', err));
    }
  }, [subscribeToWebPush]);

  const handleEnableNotifications = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    setSubscribing(true);
    try {
      const permission = await Notification.requestPermission();
      setNotifPermission(permission);
      if (permission === 'granted') {
        const reg = swRegRef.current || (await navigator.serviceWorker.ready);
        swRegRef.current = reg;
        await subscribeToWebPush(reg);
        if (reg && reg.showNotification) {
          reg.showNotification('🔔 Naturale Order Alerts Active', {
            body: 'You will now receive instant popups for new customer orders even when the browser is closed.',
            tag: 'naturale-alerts-enabled',
          });
        }
      }
    } finally {
      setSubscribing(false);
    }
  };

  // Poll for new customer orders every 6 seconds for immediate In-App Popup + Desktop Notification
  useEffect(() => {
    let active = true;

    const checkOrders = async () => {
      try {
        const orders = await mockApi.getOrders();
        if (!active || !Array.isArray(orders)) return;

        if (!initializedRef.current) {
          orders.forEach((o) => {
            if (o?.id) seenOrderIdsRef.current.add(o.id);
          });
          initializedRef.current = true;
          return;
        }

        const freshOrders = orders.filter((o) => o?.id && !seenOrderIdsRef.current.has(o.id));
        if (freshOrders.length > 0) {
          freshOrders.forEach((o) => seenOrderIdsRef.current.add(o.id));
          const latest = freshOrders[0];
          setPopupOrder(latest);
          playOrderChime();

          // Also fire OS/Browser notification if tab is in background or minimized
          if (typeof window !== 'undefined' && 'Notification' in window && Notification.permission === 'granted') {
            const custName = latest.customer?.name || latest.customerName || 'Customer';
            const custPhone = latest.customer?.phone || latest.customerPhone || '';
            const total = Math.round(Number(latest.totalAmount || latest.total || 0));
            const title = `🛒 New Order #${latest.id} • ₹${total}`;
            const body = `${custName}${custPhone ? ` (${custPhone})` : ''} placed a new order!`;

            if (swRegRef.current && swRegRef.current.showNotification) {
              swRegRef.current.showNotification(title, {
                body,
                tag: `order-${latest.id}`,
                requireInteraction: true,
                data: { url: '/orders', orderId: latest.id },
              });
            } else {
              new Notification(title, { body, tag: `order-${latest.id}` });
            }
          }
        }
      } catch (_) {}
    };

    checkOrders();
    const interval = setInterval(checkOrders, 6000);
    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const formatAddress = (order) => {
    const addr = order?.customer?.address || order?.shippingAddress || order?.address;
    if (!addr) return 'Address not provided';
    if (typeof addr === 'string') return addr;
    return [addr.street, addr.area, addr.city, addr.pincode].filter(Boolean).join(', ') || 'India';
  };

  return (
    <>
      {/* Subtle floating permission pill if background notifications aren't enabled yet */}
      {notifPermission !== 'granted' && (
        <div
          style={{
            position: 'fixed',
            bottom: '20px',
            right: '20px',
            zIndex: 990,
            backgroundColor: '#111827',
            color: '#FFFFFF',
            borderRadius: '14px',
            padding: '12px 16px',
            boxShadow: '0 10px 25px rgba(0,0,0,0.25)',
            display: 'flex',
            alignItems: 'center',
            gap: '12px',
            maxWidth: '360px',
            border: '1px solid rgba(234, 88, 12, 0.5)',
          }}
        >
          <div
            style={{
              width: '36px',
              height: '36px',
              borderRadius: '10px',
              backgroundColor: 'rgba(234, 88, 12, 0.2)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexShrink: 0,
            }}
          >
            <BellRing size={18} color="#FB923C" />
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '12.5px', fontWeight: 700 }}>
              Enable Background Order Popups
            </div>
            <div style={{ fontSize: '11px', color: '#D1D5DB', marginTop: '2px' }}>
              {notifPermission === 'denied'
                ? 'Blocked in browser settings. Allow notifications for instant alerts.'
                : 'Get customer order popups even when browser is closed.'}
            </div>
          </div>
          {notifPermission !== 'denied' && (
            <button
              type="button"
              disabled={subscribing}
              onClick={handleEnableNotifications}
              style={{
                padding: '7px 12px',
                backgroundColor: '#EA580C',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                fontSize: '11.5px',
                fontWeight: 700,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
              }}
            >
              {subscribing ? 'Enabling...' : 'Allow'}
            </button>
          )}
        </div>
      )}

      {/* Rich In-App New Order Popup Modal */}
      {popupOrder && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(17, 24, 39, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 2000,
            padding: '20px',
          }}
        >
          <div
            style={{
              backgroundColor: '#FFFFFF',
              borderRadius: '20px',
              maxWidth: '500px',
              width: '100%',
              overflow: 'hidden',
              boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
              border: '2px solid #EA580C',
            }}
          >
            {/* Header */}
            <div
              style={{
                background: 'linear-gradient(135deg, #EA580C 0%, #C2410C 100%)',
                padding: '18px 22px',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div
                  style={{
                    width: '38px',
                    height: '38px',
                    borderRadius: '10px',
                    backgroundColor: 'rgba(255,255,255,0.2)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Bell size={20} color="#FFFFFF" />
                </div>
                <div>
                  <div style={{ fontSize: '11px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.8px', opacity: 0.9 }}>
                    New Customer Order Received
                  </div>
                  <div style={{ fontSize: '17px', fontWeight: 800 }}>
                    Order #{popupOrder.id}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPopupOrder(null)}
                style={{
                  background: 'rgba(255,255,255,0.2)',
                  border: 'none',
                  borderRadius: '8px',
                  color: '#FFFFFF',
                  padding: '6px',
                  cursor: 'pointer',
                  display: 'flex',
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Body with Customer Details */}
            <div style={{ padding: '20px 22px' }}>
              <div
                style={{
                  backgroundColor: '#FFF7ED',
                  border: '1px solid #FFEDD5',
                  borderRadius: '12px',
                  padding: '14px',
                  marginBottom: '14px',
                }}
              >
                <div style={{ fontSize: '15px', fontWeight: 800, color: '#111827', marginBottom: '6px' }}>
                  {popupOrder.customer?.name || popupOrder.customerName || 'Customer'}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', color: '#374151', marginBottom: '6px' }}>
                  <Phone size={14} color="#EA580C" />
                  <a
                    href={`tel:${popupOrder.customer?.phone || popupOrder.customerPhone || ''}`}
                    style={{ color: '#EA580C', fontWeight: 700, textDecoration: 'none' }}
                  >
                    {popupOrder.customer?.phone || popupOrder.customerPhone || 'N/A'}
                  </a>
                </div>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '6px', fontSize: '12.5px', color: '#4B5563', lineHeight: 1.45 }}>
                  <MapPin size={14} color="#EA580C" style={{ marginTop: '2px', flexShrink: 0 }} />
                  <span>{formatAddress(popupOrder)}</span>
                </div>
              </div>

              {/* Order Items */}
              <div style={{ marginBottom: '16px' }}>
                <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#6B7280', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Package size={14} color="#EA580C" /> Ordered Items ({(popupOrder.items || []).length})
                </div>
                <div style={{ maxHeight: '140px', overflowY: 'auto', border: '1px solid #E5E7EB', borderRadius: '10px', padding: '10px 12px' }}>
                  {(popupOrder.items || []).map((item, idx) => (
                    <div
                      key={idx}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: '12.5px',
                        padding: '4px 0',
                        borderBottom: idx < (popupOrder.items || []).length - 1 ? '1px solid #F3F4F6' : 'none',
                      }}
                    >
                      <span style={{ color: '#111827', fontWeight: 600 }}>
                        {item.quantity || 1}x {item.productName || item.name || 'Product'}
                        {item.variantTitle ? ` (${item.variantTitle})` : ''}
                      </span>
                      <span style={{ color: '#374151', fontWeight: 700 }}>
                        ₹{Math.round((item.price || 0) * (item.quantity || 1))}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {/* Total & Payment */}
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  padding: '12px 14px',
                  backgroundColor: '#F9FAFB',
                  borderRadius: '10px',
                  marginBottom: '18px',
                }}
              >
                <div>
                  <div style={{ fontSize: '11px', color: '#6B7280', fontWeight: 600 }}>Payment Method</div>
                  <div style={{ fontSize: '13px', color: '#111827', fontWeight: 700 }}>
                    {popupOrder.paymentMethod || 'COD'}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '11px', color: '#6B7280', fontWeight: 600 }}>Order Total</div>
                  <div style={{ fontSize: '20px', color: '#EA580C', fontWeight: 800 }}>
                    ₹{Math.round(Number(popupOrder.totalAmount || popupOrder.total || 0))}
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div style={{ display: 'flex', gap: '10px' }}>
                <button
                  type="button"
                  onClick={() => setPopupOrder(null)}
                  style={{
                    flex: 1,
                    padding: '11px 16px',
                    backgroundColor: '#F3F4F6',
                    color: '#374151',
                    border: '1px solid #D1D5DB',
                    borderRadius: '10px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  <CheckCircle2 size={15} /> Acknowledge
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPopupOrder(null);
                    router.push('/orders');
                  }}
                  style={{
                    flex: 1.4,
                    padding: '11px 16px',
                    backgroundColor: '#EA580C',
                    color: '#FFFFFF',
                    border: 'none',
                    borderRadius: '10px',
                    fontSize: '13px',
                    fontWeight: 700,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: '6px',
                  }}
                >
                  View Order & Assign <ArrowRight size={15} />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

