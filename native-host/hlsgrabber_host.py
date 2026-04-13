#!/usr/local/bin/python3
"""
hlsgrabber_host.py
Native Messaging Host pour HLS Grabber.
Reçoit des messages de l'extension Chrome et convertit les fichiers .ts en .mp4 via ffmpeg.
"""

import sys
import json
import struct
import subprocess
import os
import re
import time


def read_message():
    """Lit un message depuis stdin au format Chrome Native Messaging."""
    raw_length = sys.stdin.buffer.read(4)
    if not raw_length:
        sys.exit(0)
    message_length = struct.unpack('<I', raw_length)[0]
    message_data = sys.stdin.buffer.read(message_length).decode('utf-8')
    return json.loads(message_data)


def send_message(message):
    """Envoie un message via stdout au format Chrome Native Messaging."""
    encoded = json.dumps(message).encode('utf-8')
    sys.stdout.buffer.write(struct.pack('<I', len(encoded)))
    sys.stdout.buffer.write(encoded)
    sys.stdout.buffer.flush()


def handle_ping():
    """Répond au ping de l'extension pour vérifier que le host fonctionne."""
    send_message({"success": True})


def handle_convert(input_path):
    """Convertit un fichier .ts en .mp4 via ffmpeg (remuxage sans ré-encodage)."""
    if not os.path.isfile(input_path):
        send_message({"success": False, "error": f"Fichier introuvable : {input_path}"})
        return

    output_path = os.path.splitext(input_path)[0] + '.mp4'

    try:
        result = subprocess.run(
            ['/usr/local/bin/ffmpeg', '-i', input_path, '-c', 'copy', '-movflags', '+faststart', '-y', output_path],
            capture_output=True,
            text=True,
            timeout=300
        )

        if result.returncode != 0:
            send_message({
                "success": False,
                "error": f"ffmpeg erreur (code {result.returncode}): {result.stderr[:500]}"
            })
            return

        if not os.path.isfile(output_path):
            send_message({"success": False, "error": "Le fichier MP4 n'a pas été créé"})
            return

        try:
            os.remove(input_path)
        except OSError:
            pass

        send_message({"success": True, "outputPath": output_path})

    except FileNotFoundError:
        send_message({
            "success": False,
            "error": "ffmpeg non trouvé. Installez-le avec : brew install ffmpeg"
        })
    except subprocess.TimeoutExpired:
        send_message({"success": False, "error": "Conversion timeout (> 5 minutes)"})
    except Exception as e:
        send_message({"success": False, "error": str(e)})


def parse_ffmpeg_progress(line):
    """Parse une ligne de progression ffmpeg et retourne les infos utiles."""
    info = {}
    # Extraire la taille : size=   1024KiB ou size=  10240KiB
    size_match = re.search(r'size=\s*([\d.]+)\s*(KiB|MiB|GiB|kB|MB|GB)', line)
    if size_match:
        val = float(size_match.group(1))
        unit = size_match.group(2)
        if unit in ('KiB', 'kB'):
            info['sizeMB'] = round(val / 1024, 1)
        elif unit in ('MiB', 'MB'):
            info['sizeMB'] = round(val, 1)
        elif unit in ('GiB', 'GB'):
            info['sizeMB'] = round(val * 1024, 1)
    # Extraire le temps : time=00:01:23.45
    time_match = re.search(r'time=(\d+:\d+:\d+\.\d+)', line)
    if time_match:
        info['time'] = time_match.group(1).split('.')[0]  # Garder HH:MM:SS
    # Extraire la vitesse : speed=1.5x
    speed_match = re.search(r'speed=\s*([\d.]+)x', line)
    if speed_match:
        info['speed'] = speed_match.group(1) + 'x'
    return info if info else None


def handle_download(url, filename):
    """Télécharge un flux M3U8 directement en MP4 via ffmpeg avec progression."""
    downloads_dir = os.path.expanduser('~/Downloads')
    output_path = os.path.join(downloads_dir, filename)

    # S'assurer que le nom de fichier est en .mp4
    if not output_path.endswith('.mp4'):
        output_path = os.path.splitext(output_path)[0] + '.mp4'

    try:
        # Lancer ffmpeg avec Popen pour lire la progression en temps réel
        process = subprocess.Popen(
            ['/usr/local/bin/ffmpeg', '-i', url, '-c', 'copy', '-movflags', '+faststart', '-y', output_path],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            text=True
        )

        # Lire stderr ligne par ligne pour la progression
        # ffmpeg écrit la progression avec des \r (retour chariot) sur la même ligne
        buffer = ''
        last_progress = 0
        while True:
            char = process.stderr.read(1)
            if not char:
                break
            if char == '\r' or char == '\n':
                if buffer.strip():
                    progress = parse_ffmpeg_progress(buffer)
                    if progress:
                        # Envoyer la progression toutes les 2 secondes max
                        now = time.time()
                        if now - last_progress >= 2:
                            send_message({"type": "progress", **progress})
                            last_progress = now
                buffer = ''
            else:
                buffer += char

        process.wait()

        if process.returncode != 0:
            send_message({
                "success": False,
                "error": f"ffmpeg erreur (code {process.returncode})"
            })
            return

        if not os.path.isfile(output_path):
            send_message({"success": False, "error": "Le fichier MP4 n'a pas été créé"})
            return

        # Taille finale du fichier
        file_size = os.path.getsize(output_path)
        size_mb = round(file_size / (1024 * 1024), 1)

        send_message({"success": True, "outputPath": output_path, "sizeMB": size_mb})

    except FileNotFoundError:
        send_message({
            "success": False,
            "error": "ffmpeg non trouvé. Installez-le avec : brew install ffmpeg"
        })
    except Exception as e:
        send_message({"success": False, "error": str(e)})


def main():
    """Boucle principale : lit et traite les messages."""
    message = read_message()
    action = message.get('action', '')

    if action == 'ping':
        handle_ping()
    elif action == 'convert':
        input_path = message.get('inputPath', '')
        handle_convert(input_path)
    elif action == 'download':
        url = message.get('url', '')
        filename = message.get('filename', 'video.mp4')
        handle_download(url, filename)
    else:
        send_message({"success": False, "error": f"Action inconnue : {action}"})


if __name__ == '__main__':
    try:
        main()
    except Exception as e:
        try:
            send_message({"success": False, "error": str(e)})
        except Exception:
            pass
