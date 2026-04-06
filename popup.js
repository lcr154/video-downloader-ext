let companionOnline = false;

function showToast(msg, duration = 2000) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}

function getBadgeClass(type) {
  const map = { MP4: 'badge-mp4', HLS: 'badge-hls', DASH: 'badge-dash', WebM: 'badge-webm', TS: 'badge-ts' };
  return map[type] || 'badge-video';
}

function shortUrl(url) {
  try {
    const u = new URL(url);
    const path = u.pathname.length > 50 ? '...' + u.pathname.slice(-40) : u.pathname;
    return u.hostname + path;
  } catch {
    return url.length > 60 ? url.slice(0, 57) + '...' : url;
  }
}

function renderVideos(videos) {
  const list = document.getElementById('videoList');

  if (!videos || videos.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <div class="empty-icon">🎬</div>
        <div class="empty-text">No videos detected yet</div>
        <div class="empty-hint">Play or load a video page to detect streams</div>
      </div>`;
    return;
  }

  list.innerHTML = videos.map((v, i) => {
    const label = `Video ${i + 1}`;
    const thumbHtml = v.thumb
      ? `<img class="video-thumb" src="${v.thumb}" alt="" onerror="this.style.display='none'">`
      : '';
    return `
    <div class="video-item" data-vidx="${i}">
      <div class="video-row">
        ${thumbHtml}
        <div class="video-right">
          <div class="video-top">
            <span class="video-badge ${getBadgeClass(v.type)}">${v.type}</span>
            <span class="video-label">${label}</span>
          </div>
          <div class="video-url" title="${v.url}">${shortUrl(v.url)}</div>
          <div class="video-actions">
            <button class="btn-download btn-ytdlp" data-url="${encodeURIComponent(v.url)}" data-index="${i}">
              ⬇ Download
            </button>
            <button class="btn-copy" data-url="${encodeURIComponent(v.url)}">📋</button>
          </div>
          <div class="quality-container" id="quality-${i}"></div>
        </div>
      </div>
    </div>`;
  }).join('');

  const defaultQualities = [
    { label: '360p', height: 360 },
    { label: '480p', height: 480 },
    { label: '720p', height: 720 },
    { label: '1080p', height: 1080 },
    { label: 'Best', height: 0 },
  ];

  list.querySelectorAll('.btn-ytdlp').forEach(btn => {
    btn.addEventListener('click', async () => {
      const url = decodeURIComponent(btn.dataset.url);
      const idx = btn.dataset.index;
      const container = document.getElementById(`quality-${idx}`);

      if (container.innerHTML) {
        container.innerHTML = '';
        return;
      }

      // Check companion
      try {
        await fetch('http://localhost:9614/ping', { signal: AbortSignal.timeout(2000) });
      } catch {
        container.innerHTML = '<div class="quality-panel loading-formats" style="color:#fc8181">Companion app offline. Run VideoDownloader-Companion.exe</div>';
        return;
      }

      container.innerHTML = '<div class="quality-panel loading-formats">Loading qualities...</div>';

      try {
        const r = await fetch('http://localhost:9614/formats', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url }),
          signal: AbortSignal.timeout(35000),
        });
        const data = await r.json();
        if (data.ok && data.qualities?.length) {
          renderQualityPanel(container, url, data.qualities);
        } else {
          renderQualityPanel(container, url, defaultQualities);
        }
      } catch {
        renderQualityPanel(container, url, defaultQualities);
      }
    });
  });

  // Copy URL
  list.querySelectorAll('.btn-copy').forEach(btn => {
    btn.addEventListener('click', () => {
      const url = decodeURIComponent(btn.dataset.url);
      navigator.clipboard.writeText(url).then(() => showToast('✓ Copied!'));
    });
  });
}

function renderQualityPanel(container, url, qualities) {
  const buttons = qualities.map(q => {
    const val = q.height === 0 ? 'best' : String(q.height);
    const sizeHint = q.size_mb ? `<span class="size-hint">~${q.size_mb} MB</span>` : '';
    return `<button class="btn-quality" data-quality="${val}">${q.label}${sizeHint}</button>`;
  }).join('');

  container.innerHTML = `<div class="quality-panel">${buttons}</div>`;

  container.querySelectorAll('.btn-quality').forEach(btn => {
    btn.addEventListener('click', () => {
      const quality = btn.dataset.quality;
      container.innerHTML = '';
      startDownload(url, quality);
    });
  });
}

function startDownload(url, quality) {
  chrome.runtime.sendMessage({ action: 'downloadViaCompanion', url, quality }, (resp) => {
    if (resp?.ok) {
      showToast('✓ Download started');
      startProgressPolling();
    } else {
      showToast('✗ ' + (resp?.error || 'Failed'));
    }
  });
}

async function checkCompanion() {
  try {
    const r = await fetch('http://localhost:9614/ping', { signal: AbortSignal.timeout(1500) });
    const data = await r.json();
    companionOnline = data.ok === true;
  } catch {
    companionOnline = false;
  }

  const dot = document.getElementById('companionDot');
  const text = document.getElementById('companionText');
  if (companionOnline) {
    dot.className = 'status-dot online';
    text.textContent = 'Companion app: online';
  } else {
    dot.className = 'status-dot offline';
    text.textContent = 'Companion app: offline';
  }
}

function loadVideos() {
  chrome.runtime.sendMessage({ action: 'getVideos' }, (resp) => {
    renderVideos(resp?.videos || []);
  });
}

document.getElementById('refreshBtn').addEventListener('click', loadVideos);
document.getElementById('clearBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ action: 'clearVideos' }, () => {
    renderVideos([]);
    showToast('✓ Cleared');
  });
});

// Downloads progress polling
let progressInterval = null;

function formatBytes(bytes) {
  if (!bytes || bytes < 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + ' MB';
  return (bytes / 1073741824).toFixed(2) + ' GB';
}

function renderDownloads(downloads) {
  const section = document.getElementById('downloadsSection');
  const list = document.getElementById('downloadsList');

  const entries = Object.entries(downloads);
  if (entries.length === 0) {
    section.style.display = 'none';
    return;
  }

  section.style.display = 'block';
  list.innerHTML = entries.map(([id, dl]) => {
    const name = dl.filename || `Download #${id}`;
    const pct = Math.round(dl.percent || 0);
    const barClass = dl.status === 'done' ? 'done' : dl.status === 'error' ? 'error' : '';
    const details = [];
    if (dl.size) details.push(dl.size);
    if (dl.downloaded_bytes) details.push(formatBytes(dl.downloaded_bytes));
    if (dl.speed) details.push(dl.speed);
    if (dl.eta && dl.eta !== 'Unknown') details.push('ETA ' + dl.eta);
    if (dl.fragments) details.push('Frag ' + dl.fragments);

    const statusText = dl.status === 'downloading' ? pct + '%'
      : dl.status === 'done' ? '✓ done'
      : dl.status === 'error' ? '✗ error'
      : dl.status;
    const errorMsg = dl.error && dl.status === 'error' ? `<div class="dl-details" style="color:#fc8181">${dl.error}</div>` : '';

    return `
      <div class="dl-item">
        <div class="dl-info">
          <span class="dl-name" title="${name}">${name}</span>
          <span class="dl-status ${dl.status}">${statusText}</span>
        </div>
        <div class="dl-bar-bg">
          <div class="dl-bar ${barClass}" style="width: ${pct}%"></div>
        </div>
        ${details.length ? `<div class="dl-details"><span>${details.join(' - ')}</span></div>` : ''}
        ${errorMsg}
      </div>`;
  }).join('');
}

async function pollProgress() {
  if (!companionOnline) return;
  try {
    const r = await fetch('http://localhost:9614/progress', { signal: AbortSignal.timeout(2000) });
    const data = await r.json();
    if (data.ok) {
      renderDownloads(data.downloads);
      const hasActive = Object.values(data.downloads).some(d => ['starting', 'downloading', 'merging'].includes(d.status));
      if (!hasActive && progressInterval) {
        clearInterval(progressInterval);
        progressInterval = null;
      }
    }
  } catch {}
}

function startProgressPolling() {
  if (progressInterval) return;
  pollProgress();
  progressInterval = setInterval(pollProgress, 1000);
}

// Init
checkCompanion().then(() => {
  loadVideos();
  startProgressPolling();
});
