// Shows machine-down alerts on this device. Does nothing else (no caching).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("push", (e) => {
  let d = {}; try { d = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(d.title || "Texas Eagle Vending", { body: d.body || "", icon: "/admin/icon-192.png", badge: "/admin/icon-192.png", requireInteraction: true }));
});
self.addEventListener("notificationclick", (e) => { e.notification.close(); e.waitUntil(self.clients.openWindow("/admin/#/alerts")); });
