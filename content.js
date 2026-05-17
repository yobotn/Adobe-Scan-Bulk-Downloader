// content.js — runs on acrobat.adobe.com and cloud.acrobat.com
// Injects page-script.js into the host page to access window.adobeIMS,
// then relays the extracted token to the background service worker.

if (window.__asd_content_loaded) { /* skip duplicate injection */ } else {
window.__asd_content_loaded = true;

(function () {
  'use strict';

  /** Inject page-script.js into the actual page context so it can access window.adobeIMS. */
  function injectPageScript() {
    if (!chrome.runtime?.id) return;
    const existing = document.getElementById('__asd_page_script');
    if (existing) existing.remove();
    const script = document.createElement('script');
    script.id = '__asd_page_script';
    script.src = chrome.runtime.getURL('page-script.js');
    script.onload = () => script.remove();
    script.onerror = () => console.warn('[ASD content] page-script injection failed');
    (document.head || document.documentElement).appendChild(script);
  }

  /** Relay token messages from the injected page script to the background service worker. */
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    if (!event.data || event.data.type !== 'ASD_TOKEN') return;
    if (!chrome.runtime?.id) return;
    if (!event.data.token || typeof event.data.token !== 'string') return;

    chrome.runtime.sendMessage({
      type: 'ASD_TOKEN',
      token: event.data.token,
      expiry: event.data.expiry || null,
    }).catch(() => {}); // SW may be idle — token will be picked up on next injection cycle
  });

  // Inject once on page load
  injectPageScript();

  // Also inject on demand when background asks for a fresh token
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === 'getToken') injectPageScript();
  });
})();

} // end duplicate-injection guard
