/**
 * offscreen.js
 * Document offscreen utilisé pour créer des Blob URLs.
 * Les service workers MV3 ne supportent pas URL.createObjectURL,
 * donc on délègue cette opération à ce document offscreen.
 *
 * Le transfert de données se fait via IndexedDB (pas de sérialisation) :
 * - Le service worker stocke le Blob dans IndexedDB
 * - Ce document lit le Blob depuis IndexedDB et crée un Blob URL
 * - Le Blob URL est renvoyé au service worker via un port
 */

/**
 * Ouvre la base IndexedDB partagée avec le service worker
 * @returns {Promise<IDBDatabase>}
 */
function openBlobDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('hlsgrabber_blobs', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('blobs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/**
 * Lit un blob depuis IndexedDB
 * @param {string} key - Clé du blob à lire
 * @returns {Promise<Blob>}
 */
async function readBlobFromIDB(key) {
  const db = await openBlobDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blobs', 'readonly');
    const request = tx.objectStore('blobs').get(key);
    request.onsuccess = () => {
      db.close();
      if (request.result) {
        resolve(request.result);
      } else {
        reject(new Error('Blob introuvable dans IndexedDB'));
      }
    };
    request.onerror = () => {
      db.close();
      reject(request.error);
    };
  });
}

// Écouter les connexions entrantes du service worker
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'offscreen-blob') return;

  port.onMessage.addListener(async (message) => {

    // Lire le blob depuis IndexedDB et créer un Blob URL
    if (message.type === 'CREATE_BLOB_URL_FROM_IDB') {
      try {
        const blob = await readBlobFromIDB(message.key);
        const blobUrl = URL.createObjectURL(blob);
        port.postMessage({ blobUrl: blobUrl });
      } catch (error) {
        port.postMessage({ error: error.message });
      }
    }

    // Révoquer un Blob URL pour libérer la mémoire
    if (message.type === 'REVOKE_BLOB_URL') {
      try {
        URL.revokeObjectURL(message.blobUrl);
      } catch (e) {
        // Ignorer les erreurs de révocation
      }
    }
  });
});
