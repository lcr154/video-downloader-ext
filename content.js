// Content script - scans page DOM for video sources and player iframes

(function() {
  'use strict';

  function getPageThumbnail() {
    // 1. GetCourse window.configs.previewUrl
    try {
      if (window.configs?.previewUrl) return window.configs.previewUrl;
    } catch {}
    // 2. og:image
    const og = document.querySelector('meta[property="og:image"]');
    if (og?.content) return og.content;
    // 3. twitter:image
    const tw = document.querySelector('meta[name="twitter:image"]');
    if (tw?.content) return tw.content;
    // 4. video poster
    const vid = document.querySelector('video[poster]');
    if (vid?.poster) return vid.poster;
    // 5. GetCourse preview from script
    try {
      const scripts = document.querySelectorAll('script');
      for (const s of scripts) {
        const m = s.textContent.match(/"previewUrl"\s*:\s*"([^"]+)"/);
        if (m) return m[1].replace(/\\\//g, '/');
      }
    } catch {}
    return '';
  }

  function getYouTubeThumbnail(url) {
    const m = url.match(/(?:v=|youtu\.be\/)([\w-]{11})/);
    return m ? `https://img.youtube.com/vi/${m[1]}/mqdefault.jpg` : '';
  }

  function sendVideoUrl(url, type) {
    if (!url || url.startsWith('data:')) return;
    if (url.length < 15) return;
    let thumb = '';
    if (/youtube\.com|youtu\.be/i.test(url)) {
      thumb = getYouTubeThumbnail(url);
    }
    if (!thumb) {
      thumb = getPageThumbnail();
    }
    chrome.runtime.sendMessage({ action: 'contentVideo', url, type, thumb }).catch(() => {});
  }

  // Known video player iframe patterns
  const PLAYER_PATTERNS = [
    /kinescope\.io/i,
    /player\.vimeo\.com/i,
    /youtube\.com\/embed/i,
    /youtube-nocookie\.com\/embed/i,
    /rutube\.ru\/play\/embed/i,
    /vk\.com\/video_ext/i,
    /getcourse\.ru.*player/i,
    /getcourse\.ru.*video/i,
    /cdn\.getcourse\.ru/i,
    /wistia\.com/i,
    /dzen\.ru\/embed/i,
    /play\.boomstream\.com/i,
  ];

  function isPlayerIframe(src) {
    return PLAYER_PATTERNS.some(p => p.test(src));
  }

  function scanDOM() {
    // 1. <video> and <source> tags - including blob: (report page URL instead)
    document.querySelectorAll('video, video source, source').forEach(el => {
      const src = el.src || el.getAttribute('src');
      if (!src) return;
      if (src.startsWith('blob:')) {
        // Video is playing via MSE - send current page URL (useful for yt-dlp)
        sendVideoUrl(window.location.href, 'Page (has video)');
      } else {
        sendVideoUrl(src, 'DOM');
      }
    });

    // 2. Iframes - look for video player embeds
    document.querySelectorAll('iframe').forEach(el => {
      const src = el.src || el.getAttribute('src');
      if (src && isPlayerIframe(src)) {
        sendVideoUrl(src, 'Embed');
      }
    });

    // 3. <a> tags pointing to video files
    document.querySelectorAll('a[href]').forEach(el => {
      const href = el.href;
      if (/\.(mp4|webm|m3u8|mpd|flv|avi|mov)(\?|$)/i.test(href)) {
        sendVideoUrl(href, 'Link');
      }
    });

    // 4. Look for video URLs in data attributes
    document.querySelectorAll('[data-video-url], [data-src], [data-video]').forEach(el => {
      const url = el.getAttribute('data-video-url') || el.getAttribute('data-src') || el.getAttribute('data-video');
      if (url && /\.(mp4|webm|m3u8|mpd)(\?|$)/i.test(url)) {
        sendVideoUrl(url, 'Data attr');
      }
    });
  }

  // For YouTube/known sites - send page URL directly (yt-dlp handles them natively)
  const loc = window.location.href;
  if (/youtube\.com\/watch/i.test(loc) || /youtu\.be\//i.test(loc)) {
    sendVideoUrl(loc, 'YouTube');
  } else if (/vimeo\.com\/\d+/i.test(loc)) {
    sendVideoUrl(loc, 'Vimeo');
  } else if (/rutube\.ru\/video\//i.test(loc)) {
    sendVideoUrl(loc, 'Rutube');
  }

  // Scan immediately
  scanDOM();

  // Observe DOM mutations (SPAs, lazy loading)
  const observer = new MutationObserver(() => scanDOM());
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // Intercept XHR for HLS/DASH manifests
  const origXhrOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url) {
    if (typeof url === 'string') {
      if (/\.m3u8(\?|$)/i.test(url)) sendVideoUrl(url, 'HLS');
      else if (/\.mpd(\?|$)/i.test(url)) sendVideoUrl(url, 'DASH');
      else if (/\.(mp4|webm)(\?|$)/i.test(url)) sendVideoUrl(url, 'XHR');
    }
    return origXhrOpen.apply(this, arguments);
  };

  // Intercept fetch() for HLS/DASH manifests
  const origFetch = window.fetch;
  window.fetch = function(input, init) {
    const url = typeof input === 'string' ? input : input?.url;
    if (url) {
      if (/\.m3u8(\?|$)/i.test(url)) sendVideoUrl(url, 'HLS');
      else if (/\.mpd(\?|$)/i.test(url)) sendVideoUrl(url, 'DASH');
      else if (/\.(mp4|webm)(\?|$)/i.test(url)) sendVideoUrl(url, 'Fetch');
    }
    return origFetch.apply(this, arguments);
  };

  // Re-scan periodically (some players load late)
  setTimeout(scanDOM, 2000);
  setTimeout(scanDOM, 5000);

})();
