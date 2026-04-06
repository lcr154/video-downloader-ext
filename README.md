# Video Downloader - Chrome Extension

Chrome extension + Python companion app for detecting and downloading videos from websites.
Supports MP4, HLS (.m3u8), DASH (.mpd), WebM. Works with GetCourse, Kinescope, YouTube, Vimeo, and any site with embedded video.

## Features

- **Auto-detection**: Intercepts network requests (webRequest API) + scans DOM for video sources
- **HLS/DASH streaming**: Downloads via yt-dlp through companion app
- **Quality selector**: Choose 360p-1080p or Best quality before downloading
- **Real-time progress**: Progress bar with speed, ETA, and fragment tracking
- **Thumbnails**: YouTube, GetCourse preview, og:image fallback
- **GetCourse support**: Extracts masterPlaylistUrl from sign-player pages
- **Kinescope support**: Catches master.m3u8 from browser, fixes audio-less streams
- **Smart filtering**: Prefers master.m3u8 over media.m3u8, hides embed URLs when HLS available
- **XHR/Fetch interception**: Catches dynamically loaded m3u8/mpd manifests

## Architecture

```
Chrome Extension (MV3)
  |
  +-- background.js     # Service worker: webRequest interception, video storage per tab
  +-- content.js        # DOM scanning, XHR/fetch intercept, iframe detection
  +-- popup.html/js     # UI: video list, quality selector, progress bars
  |
  v (HTTP localhost:9614)
  |
Companion App (app.py)
  +-- Flask server       # /ping, /formats, /download, /progress endpoints
  +-- yt-dlp subprocess  # Actual downloading with --newline for progress parsing
  +-- ffmpeg             # Merging video+audio streams
```

## Video Detection Methods

| Method | What it catches |
|--------|----------------|
| `webRequest.onBeforeRequest` | All .m3u8, .mp4, .webm, .mpd requests |
| `webRequest.onHeadersReceived` | Responses with `Content-Type: video/*` |
| Content script DOM scan | `<video>`, `<source>`, `<iframe>` with player URLs |
| XHR/Fetch intercept | Dynamically loaded manifests (SPAs, lazy players) |
| Player iframe patterns | Kinescope, Vimeo, YouTube, Rutube, VK, GetCourse, Wistia |

## Setup

### 1. Install the Extension

1. Open Chrome -> `chrome://extensions/`
2. Enable **Developer mode** (toggle in top right)
3. Click **Load unpacked**
4. Select this folder
5. Extension appears in toolbar with a red badge counter

### 2. Install Companion App

The companion app is required for downloading HLS/DASH streams (most modern video players).

```bash
# Install Python dependencies
pip install -r requirements.txt

# Install yt-dlp (if not already)
pip install yt-dlp

# Install ffmpeg (needed for merging video+audio)
# Windows: download from https://ffmpeg.org/download.html and add to PATH
# Mac: brew install ffmpeg
# Linux: sudo apt install ffmpeg

# Run companion app
python app.py
```

The companion app runs on `http://localhost:9614`.
The extension popup shows a green dot when it's online.

### 3. Usage

1. Navigate to a page with video
2. Click the extension icon - badge shows detected video count
3. Click **Download** on any video
4. Choose quality (360p / 480p / 720p / 1080p / Best)
5. Progress bar shows download status in real-time
6. Files saved to `~/Downloads/VideoDownloader/`

## Supported Sites

| Site | How it works |
|------|-------------|
| **YouTube** | Page URL detected by content script -> yt-dlp native |
| **GetCourse** | sign-player URL -> extract masterPlaylistUrl -> yt-dlp HLS |
| **Kinescope** | master.m3u8 caught by webRequest (play video first) -> yt-dlp |
| **Vimeo** | Embed iframe detected -> yt-dlp native |
| **Any site with .m3u8** | HLS manifest intercepted -> yt-dlp |
| **Any site with .mp4** | Direct URL detected -> yt-dlp or direct download |

## File Structure

```
video-downloader-ext/
  manifest.json      # Extension config (MV3)
  background.js      # Service worker - request interception
  content.js         # DOM scanner, XHR/fetch hooks
  popup.html         # Extension popup UI
  popup.js           # Popup logic, quality selector, progress
  app.py             # Companion app (Flask + yt-dlp)
  requirements.txt   # Python dependencies
  icons/             # Extension icons (16/32/48/128)
```

## Known Limitations

- **Kinescope**: User must play the video first to trigger m3u8 loading
- **DRM content**: Encrypted streams (Netflix, Disney+) cannot be downloaded
- **blob: URLs**: Not supported (only external URLs)
- **Companion must be running**: HLS/DASH downloads require the companion app

## Tech Stack

- **Extension**: Chrome Manifest V3, webRequest API, service worker
- **Companion**: Python, Flask, flask-cors, yt-dlp, ffmpeg
- **UI**: Vanilla HTML/CSS/JS, dark theme

## License

MIT

---

**More projects:** [lcr154.github.io](https://lcr154.github.io) | [ZenMind Bot](https://github.com/lcr154/zenmind-bot) | [SaveNet VPN Bot](https://github.com/lcr154/savenet-vpn-bot)
