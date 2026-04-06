// Background Service Worker - intercepts network requests and detects media

const VIDEO_PATTERNS = [
  /\.mp4(\?|$)/i,
  /\.webm(\?|$)/i,
  /\.m3u8(\?|$)/i,
  /\.mpd(\?|$)/i,
  /\.flv(\?|$)/i,
  /\.avi(\?|$)/i,
  /\.mov(\?|$)/i,
  /\.mkv(\?|$)/i,
];

const MEDIA_CONTENT_TYPES = [
  'video/',
  'application/x-mpegurl',
  'application/vnd.apple.mpegurl',
  'application/dash+xml',
];

const BLOCKED_PATTERNS = /doubleclick|googlesyndication|adservice|googleads|facebook\.com\/tr|beacon|telemetry|impression|\/s\/search\/audio\//i;

// Skip small audio/non-video files
const SKIP_EXTENSIONS = /\.(mp3|wav|ogg|aac|woff2?|ttf|eot|css|js|json|xml|svg|ico|gif|png|jpe?g)(\?|$)/i;

// Store detected videos per tab: { tabId: { url: { url, type, title, timestamp } } }
let detectedVideos = {};

function getVideoType(url) {
  if (/\.m3u8/i.test(url)) return 'HLS';
  if (/\.mpd/i.test(url)) return 'DASH';
  if (/\.mp4/i.test(url)) return 'MP4';
  if (/\.webm/i.test(url)) return 'WebM';
  if (/\.flv/i.test(url)) return 'FLV';
  if (/\.ts(\?|$)/i.test(url)) return 'TS';
  return 'Video';
}

function isVideoUrl(url) {
  return VIDEO_PATTERNS.some(p => p.test(url));
}

function normalizeUrl(url) {
  // For YouTube videoplayback - strip range/rn/rbuf params to deduplicate segments
  if (/googlevideo\.com\/videoplayback/.test(url)) {
    try {
      const u = new URL(url);
      u.searchParams.delete('range');
      u.searchParams.delete('rn');
      u.searchParams.delete('rbuf');
      return u.toString();
    } catch { return url; }
  }
  return url;
}

function addVideo(tabId, url, type, pageTitle, thumb) {
  if (!detectedVideos[tabId]) detectedVideos[tabId] = {};

  const key = normalizeUrl(url);

  // Skip duplicates and very short URLs
  if (detectedVideos[tabId][key] || url.length < 10) return;

  // Skip known tracking/ad/junk patterns
  if (BLOCKED_PATTERNS.test(url)) return;

  // Skip non-video files (audio, fonts, images, etc.)
  if (SKIP_EXTENSIONS.test(url)) return;

  // Skip HLS/DASH segments (keep only master playlists)
  if (/\.ts(\?|$)/i.test(url) && !/master|index|playlist/i.test(url)) return;

  // Skip blob URLs (not downloadable externally)
  if (url.startsWith('blob:')) return;

  detectedVideos[tabId][key] = {
    url: key,
    type: type || getVideoType(url),
    title: pageTitle || 'Video',
    thumb: thumb || '',
    timestamp: Date.now(),
  };

  // Update badge
  const count = Object.keys(detectedVideos[tabId]).length;
  chrome.action.setBadgeText({ text: String(count), tabId });
  chrome.action.setBadgeBackgroundColor({ color: '#e53e3e', tabId });
}

// Kinescope/HLS pattern - catch m3u8 requests from any player
const HLS_URL_PATTERN = /\.m3u8(\?|$)/i;

// Intercept web requests
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const url = details.url;
    const isMedia = details.type === 'media';
    const isVideo = isVideoUrl(url);
    const isHLS = HLS_URL_PATTERN.test(url);

    if (isMedia || isVideo || isHLS) {
      chrome.tabs.get(details.tabId, (tab) => {
        if (chrome.runtime.lastError) return;
        addVideo(details.tabId, url, isHLS ? 'HLS' : null, tab?.title);
      });
    }
  },
  { urls: ['<all_urls>'] },
  []
);

// Also check response headers for video content-type
chrome.webRequest.onHeadersReceived.addListener(
  (details) => {
    const contentType = details.responseHeaders?.find(
      h => h.name.toLowerCase() === 'content-type'
    )?.value || '';
    
    if (MEDIA_CONTENT_TYPES.some(t => contentType.includes(t))) {
      chrome.tabs.get(details.tabId, (tab) => {
        if (chrome.runtime.lastError) return;
        addVideo(details.tabId, details.url, null, tab?.title);
      });
    }
  },
  { urls: ['<all_urls>'] },
  ['responseHeaders']
);

// Clear videos when tab navigates
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    detectedVideos[tabId] = {};
    chrome.action.setBadgeText({ text: '', tabId });
  }
});

// Clean up when tab closes
chrome.tabs.onRemoved.addListener((tabId) => {
  delete detectedVideos[tabId];
});

// Message handler for popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.action === 'getVideos') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      let videos = tabId ? Object.values(detectedVideos[tabId] || {}) : [];

      // Smart filtering: prioritize best downloadable URL per source
      const hasMaster = videos.some(v => /master\.m3u8/i.test(v.url));
      const hasHLS = videos.some(v => /\.m3u8/i.test(v.url));

      if (hasMaster) {
        // If master.m3u8 exists, hide individual media.m3u8 streams and embed URLs
        videos = videos.filter(v => {
          if (/media\.m3u8/i.test(v.url)) return false;  // partial streams
          if (v.type === 'Embed' && /kinescope\.io/i.test(v.url)) return false;
          return true;
        });
      } else if (hasHLS) {
        // If only media.m3u8 exists, hide embed URL for same domain
        videos = videos.filter(v => {
          if (v.type === 'Embed' && /kinescope\.io/i.test(v.url)) return false;
          return true;
        });
      }

      // Deduplicate: if page URL and embed URL point to same site, keep only one
      const hasDirectVideo = videos.some(v =>
        /\.(mp4|webm)(\?|$)/i.test(v.url) || /\.m3u8/i.test(v.url)
      );
      if (hasDirectVideo) {
        videos = videos.filter(v => v.type !== 'Page (has video)');
      }

      videos.sort((a, b) => b.timestamp - a.timestamp);
      sendResponse({ videos });
    });
    return true;
  }

  if (msg.action === 'clearVideos') {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tabId = tabs[0]?.id;
      if (tabId) {
        detectedVideos[tabId] = {};
        chrome.action.setBadgeText({ text: '', tabId });
      }
      sendResponse({ ok: true });
    });
    return true;
  }

  if (msg.action === 'downloadDirect') {
    const { url, filename } = msg;
    chrome.downloads.download({ url, filename }, (downloadId) => {
      sendResponse({ downloadId });
    });
    return true;
  }

  if (msg.action === 'downloadViaCompanion') {
    const { url, quality } = msg;
    fetch(`http://localhost:9614/download`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, quality: quality || 'best' }),
    })
      .then(r => r.json())
      .then(data => sendResponse({ ok: true, data }))
      .catch(err => sendResponse({ ok: false, error: err.message }));
    return true;
  }
});

// Handle videos detected by content script
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg.action === 'contentVideo' && sender.tab?.id) {
    addVideo(sender.tab.id, msg.url, msg.type, sender.tab.title, msg.thumb);
  }
});
