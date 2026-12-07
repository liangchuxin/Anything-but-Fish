const isPreviewWorker = (worker) => worker && new URL(worker.scriptURL).pathname.endsWith("/mockServiceWorker.js");

// Remove only the retired preview worker; existing pages release it on reload.
export async function retirePreviewWorker(serviceWorker) {
  if (!serviceWorker) return false;
  const controlled = isPreviewWorker(serviceWorker.controller);
  const registrations = await serviceWorker.getRegistrations();
  const removed = await Promise.all(registrations.map((registration) =>
    [registration.active, registration.waiting, registration.installing].some(isPreviewWorker)
      ? registration.unregister()
      : false,
  ));
  return Boolean(controlled && removed.some(Boolean));
}
