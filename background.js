
// Official MV3: Make icon open side panel and show context menu (Chrome 114+)
if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
    .catch((err) => console.warn('[ASD background] sidePanel error:', err));
}
// background.js — Service worker for Adobe Scan Downloader
// Uses the Adobe Document Cloud platform API for scanning and downloading.
// Token is extracted from window.adobeIMS by content.js + page-script.js.

'use strict';

const API_KEY = 'CCHomeWeb1';
const REQUEST_DELAY_MS = 400;    // delay between API calls to avoid rate limiting
const DOWNLOAD_SUBFOLDER = 'AdobeScan';
const DOWNLOAD_WAIT_TIMEOUT_MS = 12000;
const DEFAULT_DOWNLOAD_DELAY_MS = 1500;
const MIN_DOWNLOAD_DELAY_MS = 0;
const MAX_DOWNLOAD_DELAY_MS = 10000;
const MAX_SCAN_DEPTH = 20;
const WINDOWS_RESERVED = /^(CON|PRN|AUX|NUL|COM\d|LPT\d)(\.|$)/i;

// ── State ─────────────────────────────────────────────────────────────────────
let _token = null;
let _repositoryId = null;
let _storageRegion = null;
let _stopped = false;

// ── Message handling ──────────────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Token relayed from content.js → page-script.js → content.js → here
  if (msg.type === 'ASD_TOKEN') {
    if (msg.token && typeof msg.token === 'string' && msg.token.length > 10) {
      _token = msg.token;
    }
    return;
  }

  if (msg.action === 'hasToken') {
    sendResponse({ hasToken: !!_token });
    return true;
  }

  if (msg.action === 'startScan') {
    startScan(msg.fromRoot).catch(err => {
      chrome.storage.session.set({ scanStatus: 'error', scanError: err.message }).catch(() => {});
    });
    sendResponse({ started: true });
    return true;
  }

  if (msg.action === 'startDownload') {
    startDownload(msg.mirrorFolders).catch(err => {
      chrome.storage.session.set({ dlStatus: 'error', dlError: err.message }).catch(() => {});
    });
    sendResponse({ started: true });
    return true;
  }

  if (msg.action === 'stopDownload') {
    _stopped = true;
    sendResponse({ ok: true });
    return true;
  }
});

// ── Helpers ───────────────────────────────────────────────────────────────────
function authHeaders(extra = {}) {
  return {
    Authorization: `Bearer ${_token}`,
    'X-Api-Key': API_KEY,
    ...extra,
  };
}

function sleep(ms) {
  return new Promise(r => setTimeout(r, ms));
}

function clampDownloadDelay(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return DEFAULT_DOWNLOAD_DELAY_MS;
  return Math.max(MIN_DOWNLOAD_DELAY_MS, Math.min(MAX_DOWNLOAD_DELAY_MS, Math.round(n)));
}

async function getDownloadDelayMs() {
  try {
    const data = await chrome.storage.local.get(['downloadDelayMs']);
    return clampDownloadDelay(data.downloadDelayMs);
  } catch (_) {
    return DEFAULT_DOWNLOAD_DELAY_MS;
  }
}

/** Sanitize a single path segment for use as a Windows-safe filename. */
function sanitizeSegment(name) {
  let s = (name || 'unnamed')
    .replace(/[<>:"|?*\\/]/g, '_')
    .replace(/[\x00-\x1f\u2028\u2029]/g, '')
    .replace(/^\.+/, '')
    .trim();
  if (WINDOWS_RESERVED.test(s)) s = '_' + s;
  s = s.slice(0, 200);
  return s || 'unnamed';
}

/**
 * Build the local download path for a file.
 * @param {object} file   - File object with .name and .path (/cloud-content/...)
 * @param {boolean} mirror - true = preserve full folder tree; false = flat
 */
function buildDownloadPath(file, mirror) {
  const fileName = sanitizeSegment(file.name || `file_${file.assetId}`);
  if (!mirror) {
    return `${DOWNLOAD_SUBFOLDER}/${fileName}`;
  }
  // Strip /cloud-content/, sanitize each segment, rejoin
  const segments = (file.path || '')
    .replace(/^\/cloud-content\/?/, '')
    .split('/')
    .filter(Boolean)
    .map(sanitizeSegment);

  if (segments.length === 0) return `${DOWNLOAD_SUBFOLDER}/${fileName}`;
  // Replace last segment with sanitized filename (in case special chars differ)
  segments[segments.length - 1] = fileName;
  return `${DOWNLOAD_SUBFOLDER}/${segments.join('/')}`;
}

// ── Adobe Platform API ────────────────────────────────────────────────────────

/** Call /index to discover repositoryId and storageRegion for this account. */
async function initialize() {
  const resp = await fetch('https://platform-cs.adobe.io/index', {
    headers: authHeaders({ Accept: '*/*' }),
  });
  if (!resp.ok) {
    throw new Error(
      resp.status === 401 || resp.status === 403
        ? 'Not authenticated. Please open acrobat.adobe.com, sign in, then try again.'
        : `Adobe API error ${resp.status} on /index`
    );
  }
  const data = await resp.json();
  const regions = data['repo:regions'] || [];
  const rawRegion = regions[0] || 'VA6C2';
  if (!/^[a-z0-9]{2,10}$/i.test(rawRegion)) throw new Error(`Invalid region: "${rawRegion}"`);
  _storageRegion = rawRegion.toUpperCase();

  const embed = data.children?.[0]?._embedded;
  const meta = embed?.['http://ns.adobe.com/adobecloud/rel/metadata/repository'];
  _repositoryId = meta?.['repo:repositoryId'];
  if (!_repositoryId) throw new Error('repositoryId not found. Reload acrobat.adobe.com and try again.');
}

/** List all children of a folder path, following pagination. */
async function listFolder(folderPath) {
  const children = [];
  const region = _storageRegion.toLowerCase();
  let url = `https://platform-cs-edge-${region}.adobe.io/content/storage/path/${_repositoryId}${folderPath}`;

  while (url) {
    await sleep(REQUEST_DELAY_MS);
    if (_stopped) return children;

    const resp = await fetch(url, {
      headers: authHeaders({ Accept: 'application/vnd.adobecloud.directory+json' }),
    });

    if (!resp.ok) {
      if (resp.status === 404) return children; // empty folder — not an error
      throw new Error(`Folder listing failed (${resp.status}) for ${folderPath}`);
    }

    const data = await resp.json();

    // Adobe API can return children in two different shapes depending on the endpoint version
    const items =
      data.children ||
      data._embedded?.['http://ns.adobe.com/adobecloud/rel/assets'] ||
      [];

    // Debug: log response keys on the very first folder fetch so we can inspect structure
    if (children.length === 0 && url.includes('/cloud-content')) {
      console.log('[ASD] folder response keys:', Object.keys(data));
      console.log('[ASD] children count:', data.children?.length, '| _embedded assets:', data._embedded?.['http://ns.adobe.com/adobecloud/rel/assets']?.length);
      if (items[0]) console.log('[ASD] first item keys:', Object.keys(items[0]));
    }

    for (const c of items) {
      // Skip non-ACTIVE items (deleted, trashed, etc.)
      if (c['repo:state'] && c['repo:state'] !== 'ACTIVE') continue;
      children.push({
        name:       c['repo:name'],
        path:       c['repo:path'],
        type:       c['dc:format'] || null,
        size:       c['repo:size'] || 0,
        assetId:    c['repo:assetId'],
        modified:   c['repo:modifyDate'],
        assetClass: c['repo:assetClass'] || null,
        region:     c['storage:region'] || _storageRegion,
      });
    }

    // Follow pagination link (validate host first)
    const nextHref = data._links?.next?.href;
    if (nextHref) {
      try {
        const host = new URL(nextHref).hostname;
        if (!host.endsWith('.adobe.io') && !host.endsWith('.adobe.com')) {
          url = null; break;
        }
      } catch { url = null; break; }
      url = nextHref;
    } else {
      url = null;
    }
  }

  return children;
}

/** Recursively traverse a folder path and collect all files into `files`. */
async function scanFolderRecursive(folderPath, files, depth = 0, stats = { folders: 0 }) {
  if (depth > MAX_SCAN_DEPTH || _stopped) return;

  stats.folders++;
  const displayPath = folderPath.replace('/cloud-content', '') || '/';
  chrome.storage.session.set({
    scanFolder: displayPath,
    scanFolders: stats.folders,
    scanCount: files.length,
  }).catch(() => {});

  let children;
  try {
    children = await listFolder(folderPath);
  } catch (e) {
    console.warn('[ASD] scan error at', folderPath, e.message);
    return;
  }

  const countBefore = files.length;

  for (const child of children) {
    if (_stopped) return;
    const isDir =
      child.type === 'application/vnd.adobecloud.directory+json' ||
      child.type === 'application/vnd.adobe.directory+json' ||
      child.assetClass === 'directory';
    if (isDir) {
      await scanFolderRecursive(child.path, files, depth + 1, stats);
    } else {
      files.push(child);
      chrome.storage.session.set({ scanCount: files.length }).catch(() => {});
    }
  }

  // Report how many files were found directly inside this folder (after all children processed)
  const foundHere = files.length - countBefore;
  chrome.storage.session.set({
    scanFolderDone: displayPath,
    scanFolderFiles: foundHere,
    scanCount: files.length,
  }).catch(() => {});
}

// ── Scan ──────────────────────────────────────────────────────────────────────
async function startScan(fromRoot) {
  // Ask the active Adobe tab to extract a fresh token before we begin
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      await chrome.tabs.sendMessage(tab.id, { action: 'getToken' }).catch(() => {});
      await sleep(800); // give page-script.js time to post the token
    }
  } catch (_) {}

  if (!_token) {
    throw new Error('No auth token — open acrobat.adobe.com, sign in, then click Scan.');
  }

  _stopped = false;
  await chrome.storage.session.set({
    scanStatus: 'scanning',
    scanCount: 0,
    scanFolders: 0,
    scanFolder: '/',
    scanError: null,
    pendingFiles: null,
  });

  await initialize();

  const files = [];
  if (fromRoot) {
    // Recursively scan the entire library
    await scanFolderRecursive('/cloud-content', files);
  } else {
    // Top-level only — no recursion into subfolders
    const children = await listFolder('/cloud-content');
    for (const c of children) {
      if (_stopped) break;
      const isDir =
        c.type === 'application/vnd.adobecloud.directory+json' ||
        c.type === 'application/vnd.adobe.directory+json' ||
        c.assetClass === 'directory';
      if (!isDir) files.push(c);
    }
  }

  await chrome.storage.session.set({
    scanStatus: _stopped ? 'stopped' : 'done',
    scanCount: files.length,
    pendingFiles: JSON.stringify(files),
  });
}

// ── Download ──────────────────────────────────────────────────────────────────
async function startDownload(/*mirrorFolders*/) {
  if (!_token) throw new Error('Not authenticated');

  _stopped = false;
  const stored = await chrome.storage.session.get(['pendingFiles']);
  const files = JSON.parse(stored.pendingFiles || '[]');
  if (!files.length) throw new Error('No files found. Run scan first.');

  await chrome.storage.session.set({
    dlStatus: 'downloading',
    dlDone: 0,
    dlFailed: 0,
    dlTotal: files.length,
    dlCurrent: '',
    dlFailures: [],
    dlError: null,
  });

  let done = 0;
  let failed = 0;
  const failures = [];
  const downloadDelayMs = await getDownloadDelayMs();


  for (let i = 0; i < files.length; i++) {
    if (_stopped) break;
    const file = files[i];

    await chrome.storage.session.set({
      dlCurrent: file.path || file.name || `item_${i + 1}`,
    });

    try {
      const region = /^[a-z0-9]{2,10}$/i.test(file.region)
        ? file.region.toLowerCase()
        : _storageRegion.toLowerCase();

      // Primary: platform CDN edge URL
      const primaryUrl = `https://platform-cs-edge-${region}.adobe.io/content/storage/id/${file.assetId}`;
      // Fallback: legacy CC storage URL
      const fallbackUrl = `https://cc-api-storage.adobe.io/id/${file.assetId}`;

      // Always mirror folder structure
      const filename = buildDownloadPath(file, true);

      const downloadWithUrl = (url) =>
        new Promise((resolve, reject) => {
          chrome.downloads.download(
            {
              url,
              filename,
              conflictAction: 'uniquify',
              saveAs: false,
              headers: [
                { name: 'Authorization', value: `Bearer ${_token}` },
                { name: 'X-Api-Key', value: API_KEY },
              ],
            },
            (downloadId) => {
              if (chrome.runtime.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
              }
              if (typeof downloadId !== 'number') {
                reject(new Error('Download did not return a valid id'));
                return;
              }

              // Wait for download to complete or fail
              let settled = false;
              const safetyTimer = setTimeout(() => {
                if (!settled) {
                  chrome.downloads.search({ id: downloadId }, (items) => {
                    if (settled) return;
                    settled = true;
                    chrome.downloads.onChanged.removeListener(onChange);
                    const item = items?.[0];
                    // Continue quickly if still progressing, fail only if interrupted.
                    if (!item || item.state === 'in_progress' || item.state === 'complete') {
                      resolve(downloadId);
                      return;
                    }
                    reject(new Error(item.error || `state:${item.state || 'unknown'}`));
                  });
                }
              }, DOWNLOAD_WAIT_TIMEOUT_MS);

              function onChange(delta) {
                if (delta.id !== downloadId || settled) return;
                if (delta.state?.current === 'complete') {
                  clearTimeout(safetyTimer);
                  chrome.downloads.onChanged.removeListener(onChange);
                  settled = true;
                  resolve(downloadId);
                } else if (delta.state?.current === 'interrupted') {
                  clearTimeout(safetyTimer);
                  chrome.downloads.onChanged.removeListener(onChange);
                  settled = true;
                  reject(new Error(delta.error?.current || 'interrupted'));
                }
              }
              chrome.downloads.onChanged.addListener(onChange);
            }
          );
        });

      try {
        await downloadWithUrl(primaryUrl);
      } catch (primaryErr) {
        // Try fallback URL if primary fails
        await downloadWithUrl(fallbackUrl);
      }

      done++;
    } catch (e) {
      failed++;
      failures.push({
        name: file.name || `file_${i + 1}`,
        path: file.path || null,
        error: e?.message || 'Unknown error',
      });
      console.error('[ASD] Download failed:', file.name, e.message);
    }

    await chrome.storage.session.set({
      dlDone: done,
      dlFailed: failed,
      dlFailures: failures,
    });

    // Throttle between items to reduce transient rate limits and server-side pressure.
    if (!_stopped && i < files.length - 1 && downloadDelayMs > 0) {
      await sleep(downloadDelayMs);
    }
  }

  await chrome.storage.session.set({
    dlStatus: _stopped ? 'stopped' : 'complete',
    dlDone: done,
    dlFailed: failed,
    dlCurrent: '',
    dlFailures: failures,
  });
}

