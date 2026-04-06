#!/usr/bin/env python3
"""
Video Downloader Companion App v1.3
Quality selection, GetCourse support, real-time progress
"""

import os
import re
import subprocess
import sys
import threading
import time
import urllib.request
from flask import Flask, request, jsonify
from flask_cors import CORS

app = Flask(__name__)
CORS(app, origins=['chrome-extension://*', 'http://localhost:*'])

DOWNLOAD_DIR = os.path.expanduser('~/Downloads/VideoDownloader')
os.makedirs(DOWNLOAD_DIR, exist_ok=True)

# Find yt-dlp binary: next to this exe/script, or in PATH
APP_DIR = os.path.dirname(os.path.abspath(getattr(sys, '_MEIPASS', __file__) if hasattr(sys, '_MEIPASS') else __file__))

def find_ytdlp():
    # Check next to companion
    local = os.path.join(APP_DIR, 'yt-dlp.exe')
    if os.path.isfile(local):
        return [local]
    # Check PATH
    import shutil
    if shutil.which('yt-dlp'):
        return ['yt-dlp']
    # Fallback: python module
    return ['python', '-m', 'yt_dlp']

def find_ffmpeg_dir():
    local = os.path.join(APP_DIR, 'ffmpeg.exe')
    if os.path.isfile(local):
        return APP_DIR
    return None

YTDLP_CMD = find_ytdlp()
FFMPEG_DIR = find_ffmpeg_dir()

downloads = {}
download_counter = 0
downloads_lock = threading.Lock()


def extract_getcourse_m3u8(url):
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        resp = urllib.request.urlopen(req, timeout=15)
        html = resp.read().decode('utf-8')
        m = re.search(r'"masterPlaylistUrl"\s*:\s*"([^"]+)"', html)
        if m:
            return m.group(1).replace('\\/', '/')
    except Exception as e:
        print(f"[GetCourse] Extract error: {e}", flush=True)
    return None


def is_getcourse_url(url):
    return 'gceuproxy.com/sign-player' in url or ('getcourse.ru' in url and 'player' in url)


def fix_kinescope_url(url):
    """Kinescope m3u8 with type=video has no audio. Use master playlist instead."""
    if 'kinescope.io' in url and 'type=video' in url:
        # Strip quality and type params to get master playlist with audio+video
        import urllib.parse
        parsed = urllib.parse.urlparse(url)
        params = urllib.parse.parse_qs(parsed.query)
        params.pop('type', None)
        params.pop('quality', None)
        new_query = urllib.parse.urlencode({k: v[0] for k, v in params.items()})
        # Replace /media.m3u8 with parent URL (page URL works better for yt-dlp)
        base = parsed._replace(query=new_query).geturl()
        print(f"[Kinescope] Fixed URL: {base[:100]}", flush=True)
        return base
    return url


def is_kinescope_embed(url):
    """Check if URL is a Kinescope embed page (not m3u8)."""
    return 'kinescope.io/' in url and '.m3u8' not in url


def resolve_url(url):
    """Resolve special URLs."""
    url = fix_kinescope_url(url)
    if is_getcourse_url(url):
        m3u8 = extract_getcourse_m3u8(url)
        if m3u8:
            return m3u8
    return url


def parse_ytdlp_line(line, dl_id):
    with downloads_lock:
        dl = downloads.get(dl_id)
        if not dl:
            return
        m = re.search(r'\[download\]\s+([\d.]+)%\s+of\s+~?([\d.]+\S+)\s+at\s+([\d.]+\S+)\s+ETA\s+(\S+)', line)
        if m:
            dl['percent'] = float(m.group(1))
            dl['size'] = m.group(2)
            dl['speed'] = m.group(3)
            dl['eta'] = m.group(4)
            dl['status'] = 'downloading'
            return
        if '[download] 100%' in line:
            dl['percent'] = 100
            dl['speed'] = ''
            dl['eta'] = ''
            return
        m2 = re.search(r'\[download\] Destination:\s+(.+)', line)
        if m2:
            dl['filename'] = os.path.basename(m2.group(1).strip())
            return
        if 'has already been downloaded' in line:
            dl['status'] = 'done'
            dl['percent'] = 100
            return
        if '[Merger]' in line or 'Merging' in line:
            dl['status'] = 'merging'
            dl['percent'] = 100
            return
        m3 = re.search(r'Fragment\s+(\d+)\s+of\s+(\d+)', line, re.IGNORECASE)
        if not m3:
            m3 = re.search(r'Frag\s+(\d+)/(\d+)', line, re.IGNORECASE)
        if m3:
            cur, total = int(m3.group(1)), int(m3.group(2))
            dl['percent'] = round(cur / total * 100, 1) if total > 0 else 0
            dl['fragments'] = f"{cur}/{total}"
            dl['status'] = 'downloading'
            return


@app.route('/ping', methods=['GET'])
def ping():
    return jsonify({'ok': True, 'version': '1.3.0'})


@app.route('/formats', methods=['POST'])
def formats():
    """Get available video formats/qualities for a URL."""
    data = request.json
    url = resolve_url(data.get('url', '').strip())
    if not url:
        return jsonify({'ok': False, 'error': 'No URL'}), 400

    try:
        cmd = YTDLP_CMD + ['--dump-json', '--no-download', '--no-playlist', url]
        if FFMPEG_DIR:
            cmd += ['--ffmpeg-location', FFMPEG_DIR]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        if result.returncode != 0:
            return jsonify({'ok': False, 'error': 'Failed to get formats'})

        import json
        info = json.loads(result.stdout)
        seen = set()
        qualities = []

        # Collect unique video heights
        for f in info.get('formats', []):
            h = f.get('height')
            if not h or h in seen:
                continue
            seen.add(h)
            vcodec = f.get('vcodec', '')
            if vcodec and vcodec != 'none':
                size = f.get('filesize') or f.get('filesize_approx') or 0
                qualities.append({
                    'height': h,
                    'label': f'{h}p',
                    'size_mb': round(size / 1048576, 1) if size else None,
                })

        # Sort by height
        qualities.sort(key=lambda q: q['height'])

        # Add "best" option
        qualities.append({'height': 0, 'label': 'Best', 'size_mb': None})

        return jsonify({'ok': True, 'qualities': qualities, 'title': info.get('title', '')})

    except subprocess.TimeoutExpired:
        return jsonify({'ok': False, 'error': 'Timeout'})
    except Exception as e:
        return jsonify({'ok': False, 'error': str(e)})


@app.route('/download', methods=['POST'])
def download():
    global download_counter
    data = request.json
    url = data.get('url', '').strip()
    quality = data.get('quality', 'best')  # 'best', '720', '480', etc.
    if not url:
        return jsonify({'ok': False, 'error': 'No URL provided'}), 400

    print(f"[REQUEST] {url[:100]} quality={quality}", flush=True)

    original_url = url
    url = resolve_url(url)

    with downloads_lock:
        download_counter += 1
        dl_id = str(download_counter)
        downloads[dl_id] = {
            'status': 'starting',
            'percent': 0,
            'speed': '',
            'eta': '',
            'size': '',
            'filename': '',
            'fragments': '',
            'error': '',
            'url': original_url[:80],
            'started': time.time(),
        }

    def run_download(download_url, dl_id, quality):
        try:
            cmd = YTDLP_CMD + [
                '--no-playlist',
                '--newline',
                '-o', os.path.join(DOWNLOAD_DIR, '%(title)s.%(ext)s'),
                '--merge-output-format', 'mp4',
            ]
            if FFMPEG_DIR:
                cmd += ['--ffmpeg-location', FFMPEG_DIR]

            if quality and quality != 'best':
                # bestvideo with height <= quality + bestaudio
                cmd += ['-f', f'bestvideo[height<={quality}]+bestaudio/best[height<={quality}]/best']

            cmd.append(download_url)

            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                    text=True, bufsize=1)
            for line in proc.stdout:
                line = line.strip()
                if line:
                    parse_ytdlp_line(line, dl_id)
            proc.wait(timeout=1800)
            with downloads_lock:
                dl = downloads.get(dl_id)
                if dl:
                    if proc.returncode == 0:
                        dl['status'] = 'done'
                        dl['percent'] = 100
                    else:
                        dl['status'] = 'error'
                        if is_kinescope_embed(download_url):
                            dl['error'] = 'Kinescope: play video first, then download the HLS link'
                        else:
                            dl['error'] = f'Exit code {proc.returncode}'
            print(f"[yt-dlp] Finished (code {proc.returncode})", flush=True)
        except Exception as e:
            with downloads_lock:
                dl = downloads.get(dl_id)
                if dl:
                    dl['status'] = 'error'
                    dl['error'] = str(e)
            print(f"[yt-dlp] Error: {e}", flush=True)

    thread = threading.Thread(target=run_download, args=(url, dl_id, quality), daemon=True)
    thread.start()

    return jsonify({'ok': True, 'download_id': dl_id})


def get_part_file_size():
    total = 0
    try:
        for f in os.listdir(DOWNLOAD_DIR):
            if f.endswith('.part') and '.part-Frag' not in f:
                total += os.path.getsize(os.path.join(DOWNLOAD_DIR, f))
    except Exception:
        pass
    return total


@app.route('/progress', methods=['GET'])
def progress():
    with downloads_lock:
        now = time.time()
        active = {}
        for dl_id, dl in downloads.items():
            if dl['status'] in ('starting', 'downloading', 'merging') or (now - dl.get('started', 0)) < 300:
                d = dict(dl)
                if d['status'] in ('downloading', 'merging'):
                    d['downloaded_bytes'] = get_part_file_size()
                active[dl_id] = d
        return jsonify({'ok': True, 'downloads': active})


@app.route('/status', methods=['GET'])
def status():
    files = []
    try:
        for f in os.listdir(DOWNLOAD_DIR):
            fp = os.path.join(DOWNLOAD_DIR, f)
            files.append({'name': f, 'size': os.path.getsize(fp)})
    except Exception:
        pass
    return jsonify({'ok': True, 'download_dir': DOWNLOAD_DIR, 'files': files})


if __name__ == '__main__':
    print("=" * 50)
    print("Video Downloader Companion App v1.3")
    print(f"Downloads: {DOWNLOAD_DIR}")
    print("=" * 50)
    app.run(host='127.0.0.1', port=9614, debug=False)
