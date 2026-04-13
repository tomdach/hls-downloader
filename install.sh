#!/bin/bash
# install.sh
# Installe le Native Messaging Host pour HLS Grabber sur macOS.
# Usage: ./install.sh

set -e

echo "=== Installation du Native Messaging Host HLS Grabber ==="
echo ""

# Chemin du dossier native-host (relatif au script)
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HOST_DIR="$SCRIPT_DIR/native-host"
HOST_SCRIPT="$HOST_DIR/hlsgrabber_host.py"
HOST_MANIFEST="$HOST_DIR/com.hlsgrabber.host.json"
CHROME_NM_DIR="$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts"

# Vérifier que les fichiers existent
if [ ! -f "$HOST_SCRIPT" ]; then
    echo "ERREUR: $HOST_SCRIPT introuvable."
    exit 1
fi

if [ ! -f "$HOST_MANIFEST" ]; then
    echo "ERREUR: $HOST_MANIFEST introuvable."
    exit 1
fi

# Vérifier ffmpeg
if ! command -v ffmpeg &> /dev/null; then
    echo "ATTENTION: ffmpeg n'est pas installé."
    echo "Installez-le avec : brew install ffmpeg"
    echo ""
    echo "L'extension fonctionnera mais ne pourra pas convertir en MP4."
    echo ""
fi

# Demander l'ID de l'extension
echo "Ouvrez chrome://extensions/ en mode développeur."
echo "Trouvez 'HLS Stream Downloader' et copiez son ID."
echo ""
read -p "ID de l'extension Chrome : " EXTENSION_ID

if [ -z "$EXTENSION_ID" ]; then
    echo "ERREUR: L'ID de l'extension est requis."
    exit 1
fi

# Rendre le script Python exécutable
chmod +x "$HOST_SCRIPT"
echo ">> hlsgrabber_host.py rendu exécutable"

# Mettre à jour le manifest avec le chemin absolu et l'ID de l'extension
cat > "$HOST_MANIFEST" << EOF
{
  "name": "com.hlsgrabber.host",
  "description": "HLS Grabber - Conversion TS vers MP4 via ffmpeg",
  "path": "$HOST_SCRIPT",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXTENSION_ID/"]
}
EOF
echo ">> Manifest mis à jour avec le chemin : $HOST_SCRIPT"

# Créer le dossier Chrome NativeMessagingHosts s'il n'existe pas
mkdir -p "$CHROME_NM_DIR"

# Copier le manifest
cp "$HOST_MANIFEST" "$CHROME_NM_DIR/com.hlsgrabber.host.json"
echo ">> Manifest copié dans $CHROME_NM_DIR/"

echo ""
echo "=== Installation terminée ! ==="
echo "Redémarrez Chrome pour que les changements prennent effet."
