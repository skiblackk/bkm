'use client';

import { useCallback, useEffect, useState } from 'react';
import { Bell, BellRing, Check, Loader2, MonitorSmartphone, ShieldAlert } from 'lucide-react';

/**
 * "Tell me on this laptop, even when BKM is closed."
 *
 * A notification that only exists inside the application is a notification for
 * people who are already looking. This card turns the device itself into the
 * channel: once subscribed, the operating system shows the alert with the tab
 * closed, so a leave request reaching an administrator no longer depends on
 * that administrator having BKM open at the time.
 *
 * The card is deliberately honest about the three states that matter —
 * unsupported browser, permission refused, subscribed — and it proves the
 * channel at the moment of subscribing rather than asking the person to trust it.
 */

function urlBase64ToUint8Array(base64String: string) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

type DeviceRow = { id: string; userAgent: string | null; createdAt: string; lastUsedAt: string | null; failing: boolean };
type Status = 'checking' | 'unsupported' | 'server-off' | 'denied' | 'off' | 'on' | 'busy' | 'ios-install';

/**
 * iPhone push has one precondition nothing in the page can satisfy for the
 * person: Safari only allows web push from an app that has been added to the
 * Home Screen. Comparing the display mode is the only honest way to know —
 * requesting permission in a plain Safari tab returns "denied" and looks like
 * the feature is broken when it is merely not installed yet.
 */
function needsHomeScreenInstall() {
  if (typeof window === 'undefined') return false;
  const iOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  return iOS && !standalone;
}

function deviceLabel(agent: string | null) {
  if (!agent) return 'This device';
  if (/iphone|ipad|android/i.test(agent)) return /iphone|ipad/i.test(agent) ? 'iPhone / iPad' : 'Android device';
  if (/macintosh|mac os/i.test(agent)) return 'Mac';
  if (/windows/i.test(agent)) return 'Windows computer';
  if (/linux/i.test(agent)) return 'Linux computer';
  return 'This device';
}

export default function DesktopAlertsCard({ compact = false }: { compact?: boolean }) {
  const [status, setStatus] = useState<Status>('checking');
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const response = await fetch('/api/push/subscribe', { cache: 'no-store' });
      if (!response.ok) { setStatus('off'); return; }
      const payload = await response.json();
      setDevices(payload.devices ?? []);
      if (!payload.configured) { setStatus('server-off'); return; }
      if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        setStatus('unsupported');
        return;
      }
      if (needsHomeScreenInstall()) { setStatus('ios-install'); return; }
      if (Notification.permission === 'denied') { setStatus('denied'); return; }
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      setStatus(subscription ? 'on' : 'off');
    } catch {
      setStatus('off');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const enable = async () => {
    setStatus('busy'); setError(''); setMessage('');
    try {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) throw new Error('This browser cannot show alerts. Use Chrome, Edge, Firefox or Safari on iOS 16.4 or later.');
      const registration = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      await navigator.serviceWorker.ready;
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') throw new Error('Your browser is set to block notifications for BKM. Allow them in the site settings, then try again.');

      const keyResponse = await fetch('/api/push/subscribe', { cache: 'no-store' });
      const keyPayload = await keyResponse.json();
      if (!keyPayload.configured || !keyPayload.publicKey) throw new Error('Alerts are not configured on the server yet.');

      const existing = await registration.pushManager.getSubscription();
      const subscription = existing ?? await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(keyPayload.publicKey),
      });

      const saved = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: subscription.toJSON(), prove: true }),
      });
      const result = await saved.json();
      if (!saved.ok) throw new Error(result.error ?? 'Your browser could not be registered.');

      setMessage(result.proven
        ? 'Alerts are on for this device. A test alert should be on your screen now.'
        : 'This device is registered. The test alert could not be delivered yet — the queue will retry.');
      setStatus('on');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Alerts could not be turned on.');
      setStatus('off');
    }
  };

  const disable = async () => {
    setStatus('busy'); setError(''); setMessage('');
    try {
      const registration = await navigator.serviceWorker.getRegistration('/');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await fetch('/api/push/subscribe', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ endpoint: subscription.endpoint }),
        });
        await subscription.unsubscribe();
      }
      setMessage('Alerts are off for this device. The bell inside BKM still works.');
      setStatus('off');
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Alerts could not be turned off.');
      setStatus('on');
    }
  };

  const removeDevice = async (id: string) => {
    setStatus('busy');
    await fetch('/api/push/subscribe', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id }),
    }).catch(() => undefined);
    setMessage('That device will no longer receive alerts.');
    setStatus('off');
    await load();
  };

  const tone = status === 'on' ? 'emerald' : status === 'denied' || status === 'unsupported' ? 'amber' : 'navy';

  return (
    <section className={compact ? 'rounded-xl border border-line bg-white p-4' : 'rounded-2xl border border-line bg-white p-5 shadow-panel'}>
      <div className="flex items-start gap-3">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${status === 'on' ? 'bg-emerald-50 text-emerald-700' : 'bg-gold/15 text-navy'}`}>
          {status === 'on' ? <BellRing size={18} /> : <Bell size={18} />}
        </span>
        <div className="min-w-0 flex-1">
          <div className="eyebrow">Reaching you</div>
          <h3 className="mt-1 text-sm font-semibold text-navy">Alerts on this device</h3>
          <p className="mt-1 text-xs leading-5 text-slate-500">
            Leave decisions, approvals and mail that needs a reply arrive on this phone or computer — even when BKM is closed or in another tab. Tap the alert and it opens the exact record.
          </p>

          {status === 'checking' && <div className="mt-3 flex items-center gap-2 text-[11px] text-slate-400"><Loader2 size={12} className="animate-spin" /> Checking this device…</div>}

          {status === 'on' && (
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold text-emerald-700"><Check size={13} /> On for this device</div>
              <div className="flex flex-wrap gap-2">
                {devices.map((device) => (
                  <span key={device.id} className={`flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-semibold ${device.failing ? 'border-amber-200 bg-amber-50 text-amber-700' : 'border-line bg-canvas text-slate-600'}`}>
                    <MonitorSmartphone size={10} /> {deviceLabel(device.userAgent)}
                    {device.failing && <span className="text-amber-700">· retrying</span>}
                    <button type="button" onClick={() => void removeDevice(device.id)} className="ml-0.5 text-slate-400 hover:text-red-600">×</button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {status === 'ios-install' && (
            <div className="mt-3 space-y-2 rounded-lg border border-gold/40 bg-gold/10 px-3 py-3 text-[11px] leading-5 text-navy">
              <p className="font-semibold">One step on iPhone, then alerts work like any other app.</p>
              <p>Safari only allows alerts for apps on your Home Screen. Tap the Share button (the square with an arrow), choose <strong>Add to Home Screen</strong>, then open BKM from the new icon and turn alerts on there.</p>
            </div>
          )}

          {(status === 'off' || status === 'denied' || status === 'server-off' || status === 'unsupported' || status === 'ios-install') && (
            <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-canvas px-2.5 py-2 text-[11px] leading-4 text-slate-500">
              <ShieldAlert size={12} className="mt-0.5 shrink-0 text-slate-400" />
              {status === 'denied' ? 'Notifications are blocked for BKM in this browser. Open the site settings (the padlock in the address bar) and allow notifications, then try again.'
                : status === 'unsupported' ? 'This browser cannot show alerts. Open BKM in Chrome, Edge, Firefox, or Safari on iOS 16.4 or later.'
                : status === 'server-off' ? 'Alerts are not configured on the server yet. Your administrator has been told.'
                : status === 'ios-install' ? 'Add BKM to your Home Screen first (above), then tap the button below from the installed app.'
                : 'Not yet on this device. One tap turns it on, and you will see a test alert straight away.'}
            </p>
          )}

          {message && <p className="mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 text-[11px] font-medium text-emerald-800">{message}</p>}
          {error && <p className="mt-2 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2 text-[11px] font-medium text-red-700">{error}</p>}

          {(status === 'off' || status === 'on') && (
            <div className="mt-3 flex flex-wrap gap-2">
              {status === 'off'
                ? <button type="button" onClick={() => void enable()} className="rounded-lg bg-navy px-3.5 py-2 text-[11px] font-bold text-white transition hover:bg-navy-deep">Turn on alerts on this device</button>
                : <button type="button" onClick={() => void disable()} className="rounded-lg border border-line px-3.5 py-2 text-[11px] font-bold text-slate-600 transition hover:border-gold">Turn off on this device</button>}
            </div>
          )}
          {status === 'denied' && (
            <button type="button" onClick={() => void load()} className="mt-3 rounded-lg border border-line px-3.5 py-2 text-[11px] font-bold text-slate-600 transition hover:border-gold">Check again</button>
          )}
        </div>
      </div>
      <p className={`mt-3 text-[10px] ${tone === 'amber' ? 'text-amber-700' : 'text-slate-400'}`}>
        Critical alerts (leave, access, attendance) are also emailed to you, so nothing depends on one channel.
      </p>
    </section>
  );
}
