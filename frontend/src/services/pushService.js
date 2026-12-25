import api from './api';

export function isPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function registerServiceWorker() {
  if (!isPushSupported()) {
    throw new Error('Push notifications are not supported in this browser.');
  }
  return navigator.serviceWorker.register('/sw.js', { scope: '/' });
}

export async function fetchVapidPublicKey() {
  const { data } = await api.get('/api/push/vapid-public-key');
  return data;
}

export async function fetchPushStatus() {
  const { data } = await api.get('/api/push/status');
  return data;
}

export async function subscribeToWicketAlerts() {
  if (!isPushSupported()) {
    throw new Error('Push notifications are not supported in this browser.');
  }

  const keyRes = await fetchVapidPublicKey();
  if (!keyRes?.configured || !keyRes?.publicKey) {
    throw new Error('Wicket push notifications are not configured on the server yet.');
  }

  if (Notification.permission === 'denied') {
    throw new Error('Notification permission is blocked in your browser settings.');
  }

  const permission =
    Notification.permission === 'granted'
      ? 'granted'
      : await Notification.requestPermission();

  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const registration = await registerServiceWorker();
  await navigator.serviceWorker.ready;

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyRes.publicKey),
    });
  }

  const payload = subscription.toJSON();
  const { data } = await api.post('/api/push/subscribe', { subscription: payload });
  return data;
}

export async function unsubscribeFromWicketAlerts() {
  let endpoint = '';
  if (isPushSupported()) {
    const registration = await navigator.serviceWorker.getRegistration('/sw.js');
    const subscription = await registration?.pushManager?.getSubscription();
    if (subscription) {
      endpoint = subscription.endpoint;
      await subscription.unsubscribe().catch(() => {});
    }
  }

  const { data } = await api.delete('/api/push/subscribe', {
    data: endpoint ? { endpoint } : {},
  });
  return data;
}
