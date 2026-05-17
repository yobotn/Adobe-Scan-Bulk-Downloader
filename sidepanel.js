const statusDot = document.getElementById('statusDot');
const statusText = document.getElementById('statusText');
const foundCount = document.getElementById('foundCount');
const doneCount = document.getElementById('doneCount');
const warningBox = document.getElementById('warningBox');
const scanBtn = document.getElementById('scanBtn');
const rescanBtn = document.getElementById('rescanBtn');
const downloadBtn = document.getElementById('downloadBtn');
const stopBtn = document.getElementById('stopBtn');
const mainActions = document.getElementById('mainActions');
const downloadActions = document.getElementById('downloadActions');
const progressSection = document.getElementById('progressSection');
const progressFill = document.getElementById('progressFill');
const progressLabel = document.getElementById('progressLabel');
const progressPct = document.getElementById('progressPct');
const logSection = document.getElementById('logSection');
const delayInput = document.getElementById('delayInput');

let isRunning = false;
let hasCompletedScan = false;
let needsReloadForToken = false;
let tokenMonitorTimer = null;

const DEFAULT_DELAY_MS = 1500;
const MIN_DELAY_MS = 0;
const MAX_DELAY_MS = 10000;

function clampDelay(v) {
  return Math.max(MIN_DELAY_MS, Math.min(MAX_DELAY_MS, Number(v) || DEFAULT_DELAY_MS));
}

function setStatus(text, state) {
  statusText.textContent = text;
  statusDot.className = 'dot' + (state ? ' ' + state : '');
}

function log(msg, type = '') {
  logSection.style.display = 'block';
  const el = document.createElement('div');
  el.className = 'log-entry' + (type ? ' ' + type : '');
  el.textContent = msg;
  logSection.appendChild(el);
  logSection.scrollTop = logSection.scrollHeight;
}

function updateProgress(done, total) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0;
  progressFill.style.width = pct + '%';
  progressPct.textContent = pct + '%';
  progressLabel.textContent = `Downloading ${done} of ${total}...`;
  doneCount.textContent = String(done);
}

function setPreScanMode() {
  hasCompletedScan = false;
  mainActions.style.display = 'block';
  downloadActions.style.display = 'none';
  progressSection.style.display = 'none';
  stopBtn.style.display = 'none';
  downloadBtn.style.display = 'block';
}

function setScanButtonModeForToken(hasToken) {
  needsReloadForToken = !hasToken;
  if (hasToken) {
    scanBtn.textContent = 'Scan for Files';
  } else {
    scanBtn.textContent = 'Reload Adobe Page';
  }
}

async function hasTokenNow() {
  try {
    const resp = await chrome.runtime.sendMessage({ action: 'hasToken' });
    return !!resp?.hasToken;
  } catch (_) {
    return false;
  }
}

function startTokenMonitor() {
  if (tokenMonitorTimer) return;
  tokenMonitorTimer = setInterval(async () => {
    const tokenReady = await hasTokenNow();
    if (!tokenReady) return;

    setScanButtonModeForToken(true);
    warningBox.style.display = 'none';
    setStatus('Token captured. Ready to scan.', 'active');
    scanBtn.disabled = false;

    clearInterval(tokenMonitorTimer);
    tokenMonitorTimer = null;
  }, 1000);
}

function stopTokenMonitor() {
  if (!tokenMonitorTimer) return;
  clearInterval(tokenMonitorTimer);
  tokenMonitorTimer = null;
}

function setPostScanMode() {
  hasCompletedScan = true;
  mainActions.style.display = 'none';
  downloadActions.style.display = 'block';
  progressSection.style.display = 'block';
  stopBtn.style.display = 'none';
  downloadBtn.style.display = 'block';
}

async function loadDelaySetting() {
  const stored = await chrome.storage.local.get(['downloadDelayMs']);
  const delay = clampDelay(stored.downloadDelayMs);
  delayInput.value = String(delay);
}

async function saveDelaySetting() {
  const delay = clampDelay(delayInput.value);
  delayInput.value = String(delay);
  await chrome.storage.local.set({ downloadDelayMs: delay });
}

async function checkContext() {
  setPreScanMode();
  await loadDelaySetting();
  chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
    if (!tab) return;
    const url = tab.url || '';
    const isAdobeCloud = url.includes('acrobat.adobe.com') || url.includes('cloud.acrobat.com');
    if (!isAdobeCloud) {
      stopTokenMonitor();
      setScanButtonModeForToken(false);
      setStatus('Open Adobe tab first', '');
      warningBox.style.display = 'block';
      warningBox.innerHTML = '<strong>Session not ready.</strong><br>Open acrobat.adobe.com in the active tab, then reload that tab and reopen this side panel.';
      scanBtn.disabled = true;
      return;
    }

    let hasToken = false;
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'hasToken' });
      hasToken = !!resp?.hasToken;
    } catch (_) {}

    if (!hasToken) {
      setScanButtonModeForToken(false);
      setStatus('Ready to refresh session', '');
      warningBox.style.display = 'block';
      warningBox.innerHTML = '<strong>No token yet.</strong><br>Reload the Adobe tab and wait for the page to fully load to ensure token capture.';
      scanBtn.disabled = false;
      startTokenMonitor();
      return;
    }

    stopTokenMonitor();
    setScanButtonModeForToken(true);
    warningBox.style.display = 'none';
    setStatus('Ready on Adobe Document Cloud', 'active');
    scanBtn.disabled = false;
  });
}

function startScan() {
  chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
    if (!tab) return;

    if (needsReloadForToken) {
      if (typeof tab.id === 'number') {
        await chrome.tabs.reload(tab.id).catch(() => {});
      }
      setStatus('Reloading Adobe tab...', '');
      warningBox.style.display = 'block';
      warningBox.innerHTML = '<strong>Reload triggered.</strong><br>Wait for the page to fully load; this panel will auto-detect token capture.';
      setScanButtonModeForToken(false);
      startTokenMonitor();
      return;
    }

    await saveDelaySetting();

    let hasToken = false;
    try {
      const resp = await chrome.runtime.sendMessage({ action: 'hasToken' });
      hasToken = !!resp?.hasToken;
    } catch (_) {}

    if (!hasToken) {
      setScanButtonModeForToken(false);
      setStatus('Session token missing', '');
      warningBox.style.display = 'block';
      warningBox.innerHTML = '<strong>No token yet.</strong><br>Click Reload Adobe Page and wait for the page to fully load; token detection is live.';
      log('Token not available yet. Reload Adobe tab and wait for full page load.', 'info');
      startTokenMonitor();
      return;
    }

    stopTokenMonitor();
    setScanButtonModeForToken(true);
    warningBox.style.display = 'none';
    scanBtn.disabled = true;
    setStatus('Scanning full library...', '');
    log('Starting API scan (full library)...', 'info');

    await chrome.storage.session.set({ scanStatus: 'idle', scanCount: 0, scanError: null, pendingFiles: null });

    try {
      await chrome.runtime.sendMessage({ action: 'startScan', fromRoot: true });
    } catch (e) {
      setStatus('Could not start scan', 'error');
      log('Error: ' + e.message, 'err');
      scanBtn.disabled = false;
      return;
    }

    let lastLoggedFolder = null;
    const pollInterval = setInterval(async () => {
      const { scanStatus, scanCount, scanError, scanFolders, scanFolderDone, scanFolderFiles } =
        await chrome.storage.session.get(['scanStatus', 'scanCount', 'scanError', 'scanFolders', 'scanFolderDone', 'scanFolderFiles']);

      const count = scanCount || 0;
      const folders = scanFolders || 0;
      foundCount.textContent = String(count);

      if (scanStatus === 'scanning') {
        setStatus(`Scanning... ${count} files in ${folders} folder${folders !== 1 ? 's' : ''}`, '');
        if (scanFolderDone && scanFolderDone !== lastLoggedFolder) {
          lastLoggedFolder = scanFolderDone;
          const fileLabel = scanFolderFiles === 1 ? '1 file' : `${scanFolderFiles || 0} files`;
          log(`Folder ${scanFolderDone} - ${fileLabel}`, scanFolderFiles > 0 ? 'ok' : 'info');
        }
      } else if (scanStatus === 'done') {
        clearInterval(pollInterval);
        setStatus(`Found ${count} file${count !== 1 ? 's' : ''}`, 'active');
        log(`Scan complete - ${count} file(s) across ${folders} folder(s). Ready to download.`, 'ok');
        setPostScanMode();
        updateProgress(0, count);
      } else if (scanStatus === 'error') {
        clearInterval(pollInterval);
        setStatus('Scan failed', 'error');
        log('Error: ' + (scanError || 'Unknown error'), 'err');
        scanBtn.disabled = false;
      } else if (scanStatus === 'stopped') {
        clearInterval(pollInterval);
        setStatus(`Scan stopped. ${count} file(s) found.`, '');
        scanBtn.disabled = false;
      }
    }, 500);
  });
}

async function startDownload() {
  if (isRunning || !hasCompletedScan) return;

  await saveDelaySetting();

  isRunning = true;
  downloadBtn.style.display = 'none';
  stopBtn.style.display = 'block';
  setStatus('Downloading...', 'active');

  stopBtn.onclick = () => {
    chrome.runtime.sendMessage({ action: 'stopDownload' }).catch(() => {});
  };

  try {
    await chrome.runtime.sendMessage({ action: 'startDownload', mirrorFolders: true });
  } catch (e) {
    setStatus('Could not start download', 'error');
    log('Error: ' + e.message, 'err');
    isRunning = false;
    stopBtn.style.display = 'none';
    downloadBtn.style.display = 'block';
    return;
  }

  let lastDone = -1;
  const pollInterval = setInterval(async () => {
    const { dlStatus, dlDone, dlTotal, dlFailed, dlError } =
      await chrome.storage.session.get(['dlStatus', 'dlDone', 'dlTotal', 'dlFailed', 'dlError']);

    const total = dlTotal || 0;
    const done = dlDone || 0;

    if (done !== lastDone) {
      lastDone = done;
      updateProgress(done, total);
      if (done > 0) setStatus(`Downloading ${done}/${total}...`, 'active');
    }

    if (dlStatus === 'complete') {
      clearInterval(pollInterval);
      isRunning = false;
      const failMsg = (dlFailed || 0) > 0 ? `, ${dlFailed} failed` : '';
      setStatus(`Done! ${done} file${done !== 1 ? 's' : ''} downloaded`, 'active');
      log(`All done. ${done} downloaded${failMsg}.`, 'ok');
      stopBtn.style.display = 'none';
      downloadBtn.textContent = 'Download Again';
      downloadBtn.style.display = 'block';
    } else if (dlStatus === 'stopped') {
      clearInterval(pollInterval);
      isRunning = false;
      setStatus(`Stopped at ${done}/${total}`, '');
      log(`Stopped. ${done} downloaded.`, 'info');
      stopBtn.style.display = 'none';
      downloadBtn.style.display = 'block';
    } else if (dlStatus === 'error') {
      clearInterval(pollInterval);
      isRunning = false;
      setStatus('Download error', 'error');
      log('Error: ' + (dlError || 'Unknown error'), 'err');
      stopBtn.style.display = 'none';
      downloadBtn.style.display = 'block';
    }
  }, 500);
}

scanBtn.addEventListener('click', startScan);
rescanBtn.addEventListener('click', startScan);
downloadBtn.addEventListener('click', startDownload);

delayInput.addEventListener('change', saveDelaySetting);
delayInput.addEventListener('blur', saveDelaySetting);

checkContext();
