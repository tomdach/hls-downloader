/**
 * native-converter.js
 * Interface avec le Native Messaging Host pour la conversion .ts → .mp4
 * via ffmpeg. Fournit un fallback gracieux si le host n'est pas installé.
 */

const NativeConverter = {
  // Nom du native messaging host (doit correspondre au manifest)
  HOST_NAME: 'com.hlsgrabber.host',

  // Cache du résultat du ping (null = pas encore testé)
  _available: null,

  /**
   * Vérifie si le native host est installé et répond.
   * Seul un succès est mis en cache. Un échec est retesté à chaque appel
   * (le host a pu être installé entre-temps).
   * @returns {Promise<boolean>}
   */
  async isAvailable() {
    if (this._available === true) {
      return true;
    }

    try {
      const response = await this._sendMessage({ action: 'ping' });
      this._available = !!(response && response.success);
    } catch (e) {
      this._available = false;
    }

    return this._available;
  },

  /**
   * Télécharge un flux M3U8 directement en MP4 via ffmpeg dans le native host.
   * Utilise connectNative() pour recevoir la progression en temps réel.
   * @param {string} m3u8Url - URL du flux M3U8
   * @param {string} filename - Nom du fichier de sortie
   * @param {Function} onProgress - Callback appelé avec { sizeMB, time, speed }
   * @returns {Promise<{success: boolean, outputPath?: string, error?: string}>}
   */
  download(m3u8Url, filename, onProgress) {
    return new Promise((resolve) => {
      try {
        const port = chrome.runtime.connectNative(this.HOST_NAME);

        port.onMessage.addListener((message) => {
          if (message.type === 'progress') {
            // Message de progression ffmpeg
            if (onProgress) onProgress(message);
          } else if (message.success !== undefined) {
            // Message final (succès ou échec)
            port.disconnect();
            resolve(message);
          }
        });

        port.onDisconnect.addListener(() => {
          if (chrome.runtime.lastError) {
            resolve({ success: false, error: chrome.runtime.lastError.message });
          }
        });

        // Envoyer la commande de téléchargement
        port.postMessage({
          action: 'download',
          url: m3u8Url,
          filename: filename
        });
      } catch (e) {
        resolve({ success: false, error: e.message || 'Erreur de communication' });
      }
    });
  },

  /**
   * Convertit un fichier .ts en .mp4 via le native host.
   * @param {string} tsFilePath - Chemin absolu du fichier .ts
   * @returns {Promise<{success: boolean, outputPath?: string, error?: string}>}
   */
  async convert(tsFilePath) {
    try {
      const response = await this._sendMessage({
        action: 'convert',
        inputPath: tsFilePath
      });
      return response;
    } catch (e) {
      return { success: false, error: e.message || 'Erreur de communication avec le native host' };
    }
  },

  /**
   * Envoie un message au native host et retourne la réponse.
   * @param {Object} message - Message JSON à envoyer
   * @returns {Promise<Object>} Réponse du native host
   * @private
   */
  _sendMessage(message) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendNativeMessage(this.HOST_NAME, message, (response) => {
        if (chrome.runtime.lastError) {
          reject(new Error(chrome.runtime.lastError.message));
        } else {
          resolve(response);
        }
      });
    });
  }
};

// Exporter pour utilisation dans le service worker
if (typeof globalThis !== 'undefined') {
  globalThis.NativeConverter = NativeConverter;
}
