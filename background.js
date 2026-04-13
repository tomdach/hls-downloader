/**
 * background.js
 * Service worker de l'extension.
 * Gère la détection des flux M3U8 via webRequest,
 * le stockage des flux par onglet, et le téléchargement.
 */

// Importer les modules
importScripts('lib/m3u8-parser.js', 'lib/downloader.js', 'lib/native-converter.js');

// --- Stockage des flux détectés par onglet ---
// Structure: { tabId: [{ url, normalizedUrl, pageUrl, pageTitle, quality, timestamp, source, isMaster, variants, bestVariant }] }
const detectedStreams = {};

// --- URLs enfants connues (variantes de master playlists) ---
// Structure: { tabId: Set<normalizedUrl> }
const knownChildUrls = {};

// --- Compteur de doublons/enfants ignorés par onglet ---
const ignoredCount = {};

// --- Téléchargements en cours ---
// Structure: { downloadId: { downloader, tabId, streamUrl } }
const activeDownloads = {};
let downloadIdCounter = 0;

/**
 * Normalise une URL pour la comparaison de doublons.
 * Retire tous les query params et le fragment.
 * @param {string} url - URL à normaliser
 * @returns {string} URL normalisée (protocol + host + pathname)
 */
function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol + '//' + parsed.host + parsed.pathname;
  } catch (e) {
    return url;
  }
}

/**
 * Ajoute un flux M3U8 détecté pour un onglet.
 * Gère le dédoublonnage par URL normalisée et le filtrage des enfants de master playlists.
 * @param {number} tabId - ID de l'onglet
 * @param {Object} streamInfo - Informations sur le flux
 */
function addStream(tabId, streamInfo) {
  if (!detectedStreams[tabId]) {
    detectedStreams[tabId] = [];
  }
  if (!knownChildUrls[tabId]) {
    knownChildUrls[tabId] = new Set();
  }
  if (ignoredCount[tabId] === undefined) {
    ignoredCount[tabId] = 0;
  }

  const normalized = normalizeUrl(streamInfo.url);

  // Ignorer si c'est un enfant connu d'un master playlist
  if (knownChildUrls[tabId].has(normalized)) {
    ignoredCount[tabId]++;
    return;
  }

  // Ignorer si doublon (même URL normalisée)
  const exists = detectedStreams[tabId].some(s => s.normalizedUrl === normalized);
  if (exists) {
    ignoredCount[tabId]++;
    return;
  }

  const stream = {
    url: streamInfo.url,
    normalizedUrl: normalized,
    pageUrl: streamInfo.pageUrl || '',
    pageTitle: streamInfo.pageTitle || '',
    quality: streamInfo.quality || null,
    timestamp: streamInfo.timestamp || Date.now(),
    source: streamInfo.source || 'webRequest',
    isMaster: false,
    variants: null,
    bestVariant: null
  };

  detectedStreams[tabId].push(stream);
  updateBadge(tabId);

  // Analyser en arrière-plan pour détecter si c'est un master playlist
  analyzeMasterInBackground(tabId, stream);
}

/**
 * Analyse un flux en arrière-plan pour détecter s'il s'agit d'un master playlist.
 * Si oui, stocke les variantes et enregistre les URLs enfants.
 * @param {number} tabId - ID de l'onglet
 * @param {Object} stream - Objet stream dans detectedStreams
 */
async function analyzeMasterInBackground(tabId, stream) {
  try {
    const response = await fetch(stream.url);
    if (!response.ok) return;

    const content = await response.text();
    const parsed = M3U8Parser.parseM3U8(content, stream.url);

    if (parsed.type !== 'master' || !parsed.variants || parsed.variants.length === 0) return;

    // C'est un master playlist !
    stream.isMaster = true;
    stream.variants = parsed.variants;
    stream.bestVariant = parsed.variants[0]; // Déjà trié par bandwidth décroissant

    // Enregistrer les URLs enfants pour filtrage futur
    if (!knownChildUrls[tabId]) {
      knownChildUrls[tabId] = new Set();
    }
    for (const variant of parsed.variants) {
      knownChildUrls[tabId].add(normalizeUrl(variant.url));
    }

    // Supprimer les streams enfants déjà détectés
    const before = detectedStreams[tabId].length;
    detectedStreams[tabId] = detectedStreams[tabId].filter(s => {
      if (s === stream) return true; // Garder le master lui-même
      if (knownChildUrls[tabId].has(s.normalizedUrl)) {
        ignoredCount[tabId]++;
        return false;
      }
      return true;
    });

    if (detectedStreams[tabId].length !== before) {
      updateBadge(tabId);
    }
  } catch (e) {
    // Echec de l'analyse — pas grave, le flux reste comme média simple
  }
}

/**
 * Met à jour le badge de l'icône avec le nombre de flux détectés
 * @param {number} tabId - ID de l'onglet
 */
function updateBadge(tabId) {
  const count = (detectedStreams[tabId] || []).length;
  const text = count > 0 ? count.toString() : '';

  chrome.action.setBadgeText({ text: text, tabId: tabId });
  chrome.action.setBadgeBackgroundColor({ color: '#6C5CE7', tabId: tabId });
}

// --- Détection via chrome.webRequest ---
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const url = details.url.toLowerCase();

    // Détecter les fichiers M3U8
    if (url.includes('.m3u8') || url.includes('format=m3u8')) {
      // Trouver l'onglet associé
      const tabId = details.tabId;
      if (tabId < 0) return; // Requête sans onglet (extension, service worker...)

      addStream(tabId, {
        url: details.url, // Garder l'URL originale (pas en minuscules)
        source: 'webRequest',
        timestamp: Date.now()
      });

      // Essayer de récupérer les infos de l'onglet
      chrome.tabs.get(tabId, (tab) => {
        if (chrome.runtime.lastError) return;
        // Mettre à jour les infos de la page pour ce flux
        const streams = detectedStreams[tabId];
        if (streams) {
          const stream = streams.find(s => s.url === details.url);
          if (stream) {
            stream.pageUrl = tab.url || '';
            stream.pageTitle = tab.title || '';
          }
        }
      });
    }
  },
  { urls: ['<all_urls>'] }
);

// --- Réception des messages du content script et du popup ---
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

  // Message du content script : flux M3U8 détecté
  if (message.type === 'M3U8_DETECTED') {
    const tabId = sender.tab ? sender.tab.id : -1;
    if (tabId >= 0) {
      addStream(tabId, {
        url: message.url,
        pageUrl: message.pageUrl,
        pageTitle: message.pageTitle,
        source: message.source,
        timestamp: message.timestamp
      });
    }
    return false;
  }

  // Message du popup : récupérer les flux de l'onglet actif
  if (message.type === 'GET_STREAMS') {
    const tabId = message.tabId;
    const streams = detectedStreams[tabId] || [];
    sendResponse({ streams: streams, ignoredCount: ignoredCount[tabId] || 0 });
    return false;
  }

  // Message du popup : effacer les flux d'un onglet
  if (message.type === 'CLEAR_STREAMS') {
    const tabId = message.tabId;
    detectedStreams[tabId] = [];
    knownChildUrls[tabId] = new Set();
    ignoredCount[tabId] = 0;
    updateBadge(tabId);
    sendResponse({ success: true });
    return false;
  }

  // Message du popup : analyser un M3U8 (master ou media)
  if (message.type === 'ANALYZE_M3U8') {
    analyzeM3U8(message.url)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true; // Réponse asynchrone
  }

  // Message du popup : lancer un téléchargement
  // On répond immédiatement avec le downloadId, la conversion continue en arrière-plan
  // (le popup peut se fermer entre-temps, la progression est envoyée via broadcastProgress)
  if (message.type === 'START_DOWNLOAD') {
    startDownload(message.url, message.pageUrl, message.quality, message.tabId)
      .then(result => sendResponse(result))
      .catch(err => sendResponse({ error: err.message }));
    return true; // Réponse asynchrone
  }

  // Message du popup : annuler un téléchargement
  if (message.type === 'CANCEL_DOWNLOAD') {
    const dlId = message.downloadId;
    if (activeDownloads[dlId]) {
      activeDownloads[dlId].downloader.abort();
      delete activeDownloads[dlId];
      sendResponse({ success: true });
    } else {
      sendResponse({ error: 'Téléchargement non trouvé' });
    }
    return false;
  }

  // Message du popup : obtenir le statut des téléchargements
  if (message.type === 'GET_DOWNLOAD_STATUS') {
    sendResponse({ downloads: Object.keys(activeDownloads) });
    return false;
  }
});

/**
 * Analyse un fichier M3U8 (télécharge et parse)
 * @param {string} url - URL du fichier M3U8
 * @returns {Promise<Object>} Résultat du parsing
 */
async function analyzeM3U8(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Impossible de télécharger le M3U8 (HTTP ${response.status})`);
  }

  const content = await response.text();
  const result = M3U8Parser.parseM3U8(content, url);
  return result;
}

/**
 * Lance le téléchargement complet d'un flux M3U8
 * @param {string} url - URL du M3U8 (media playlist)
 * @param {string} pageUrl - URL de la page source
 * @param {string|null} quality - Qualité choisie
 * @param {number} tabId - ID de l'onglet
 * @returns {Promise<Object>} Résultat du téléchargement
 */
async function startDownload(url, pageUrl, quality, tabId) {
  const dlId = ++downloadIdCounter;

  // Télécharger et parser le M3U8
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Impossible de télécharger le M3U8 (HTTP ${response.status})`);
  }

  const content = await response.text();
  const parsed = M3U8Parser.parseM3U8(content, url);

  // Si c'est une master playlist, trouver la bonne variante
  let downloadUrl = url;

  if (parsed.type === 'master') {
    let variant = parsed.variants[0]; // Par défaut : meilleure qualité
    if (quality) {
      const match = parsed.variants.find(v => v.quality === quality);
      if (match) variant = match;
    }
    downloadUrl = variant.url;
  }

  // Récupérer le titre de la page pour le nom de fichier
  let pageTitle = '';
  try {
    const tab = await chrome.tabs.get(tabId);
    pageTitle = tab.title || '';
  } catch (e) { /* ignorer */ }

  // Générer le nom de fichier (.mp4)
  const filename = HLSDownloader.generateFilename(pageUrl, quality, pageTitle)
    .replace('.ts', '.mp4');

  // Enregistrer le téléchargement actif
  activeDownloads[dlId] = { tabId, streamUrl: url };

  // Vérifier si le native host est disponible pour le téléchargement direct
  const nativeAvailable = await NativeConverter.isAvailable();

  if (nativeAvailable) {
    // === MODE DIRECT : ffmpeg télécharge + convertit en une seule passe ===

    // Parser le M3U8 pour obtenir la durée totale (pour la barre de progression)
    let totalDuration = 0;
    try {
      const mediaResp = await fetch(downloadUrl);
      if (mediaResp.ok) {
        const mediaText = await mediaResp.text();
        const mediaParsed = M3U8Parser.parseM3U8(mediaText, downloadUrl);
        if (mediaParsed.totalDuration) {
          totalDuration = mediaParsed.totalDuration;
        }
      }
    } catch (e) { /* pas grave, on aura juste pas le % */ }

    broadcastProgress(dlId, tabId, {
      type: 'converting',
      percent: 0,
      totalDuration: totalDuration
    });

    // Lancer le téléchargement ffmpeg avec progression en temps réel
    NativeConverter.download(downloadUrl, filename, (progress) => {
      // Calculer le pourcentage si on connaît la durée totale
      let percent = 0;
      if (totalDuration > 0 && progress.time) {
        const parts = progress.time.split(':');
        const currentSeconds = parseInt(parts[0]) * 3600 + parseInt(parts[1]) * 60 + parseInt(parts[2]);
        percent = Math.min(99, Math.round((currentSeconds / totalDuration) * 100));
      }

      broadcastProgress(dlId, tabId, {
        type: 'ffmpeg_progress',
        percent: percent,
        sizeMB: progress.sizeMB || 0,
        time: progress.time || '',
        speed: progress.speed || '',
        totalDuration: totalDuration
      });
    }).then(result => {
      if (result.success) {
        broadcastProgress(dlId, tabId, {
          type: 'complete',
          percent: 100,
          filename: filename,
          sizeMB: result.sizeMB
        });
      } else {
        broadcastProgress(dlId, tabId, {
          type: 'error',
          error: result.error
        });
      }
      delete activeDownloads[dlId];
    });

    return { success: true, downloadId: dlId, filename: filename };
  }

  // === MODE FALLBACK : téléchargement JS segment par segment → .ts ===
  const mediaResponse = await fetch(downloadUrl);
  if (!mediaResponse.ok) {
    throw new Error(`Impossible de télécharger le M3U8 (HTTP ${mediaResponse.status})`);
  }
  const mediaContent = await mediaResponse.text();
  const mediaParsed = M3U8Parser.parseM3U8(mediaContent, downloadUrl);

  if (mediaParsed.type !== 'media') {
    throw new Error('Le M3U8 ne contient pas de segments téléchargeables');
  }

  const downloader = new HLSDownloader({
    concurrency: 5,
    maxRetries: 3,
    onProgress: (progress) => {
      broadcastProgress(dlId, tabId, progress);
    }
  });

  activeDownloads[dlId].downloader = downloader;

  broadcastProgress(dlId, tabId, {
    type: 'start',
    total: mediaParsed.totalSegments,
    completed: 0,
    percent: 0
  });

  try {
    const segmentData = await downloader.downloadAllSegments(mediaParsed.segments);
    const blob = downloader.mergeSegments(segmentData);
    const tsFilename = filename.replace('.mp4', '.ts');
    const chromeDownloadId = await downloadBlobViaOffscreen(blob, tsFilename);

    // Effacer le .ts de la barre de téléchargement et tenter la conversion
    convertAfterDownload(chromeDownloadId, dlId, tabId, tsFilename);

    return { success: true, downloadId: dlId, filename: tsFilename };

  } catch (error) {
    delete activeDownloads[dlId];

    broadcastProgress(dlId, tabId, {
      type: 'error',
      error: error.message
    });

    throw error;
  }
}

/**
 * Ouvre la base IndexedDB utilisée pour transférer les blobs au document offscreen.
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
 * Stocke un blob dans IndexedDB pour qu'il soit accessible par le document offscreen.
 * @param {string} key - Clé de stockage
 * @param {Blob} blob - Blob à stocker
 */
async function storeBlobInIDB(key, blob) {
  const db = await openBlobDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('blobs', 'readwrite');
    tx.objectStore('blobs').put(blob, key);
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

/**
 * Supprime un blob de IndexedDB.
 * @param {string} key - Clé à supprimer
 */
async function deleteBlobFromIDB(key) {
  try {
    const db = await openBlobDB();
    const tx = db.transaction('blobs', 'readwrite');
    tx.objectStore('blobs').delete(key);
    tx.oncomplete = () => db.close();
    tx.onerror = () => db.close();
  } catch (e) {
    // Ignorer les erreurs de nettoyage
  }
}

/**
 * Crée le document offscreen s'il n'existe pas déjà.
 */
async function ensureOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });
  if (existingContexts.length > 0) return;

  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['BLOBS'],
    justification: 'Création de Blob URL pour le téléchargement vidéo'
  });
}

/**
 * Transfère un Blob via IndexedDB au document offscreen pour créer un Blob URL,
 * puis lance le téléchargement via chrome.downloads.
 * IndexedDB est accessible par les deux contextes (service worker + offscreen)
 * sans sérialisation — le Blob reste intact.
 * @param {Blob} blob - Blob vidéo à télécharger
 * @param {string} filename - Nom du fichier de sortie
 * @returns {Promise<number>} ID du téléchargement Chrome
 */
async function downloadBlobViaOffscreen(blob, filename) {
  // 1. Stocker le blob dans IndexedDB (pas de sérialisation, le blob reste intact)
  await storeBlobInIDB('pendingDownload', blob);

  // 2. S'assurer que le document offscreen existe
  await ensureOffscreenDocument();

  // 3. Demander au document offscreen de lire le blob depuis IDB et créer un Blob URL
  const blobUrl = await new Promise((resolve, reject) => {
    const port = chrome.runtime.connect({ name: 'offscreen-blob' });
    port.onMessage.addListener((msg) => {
      port.disconnect();
      if (msg.blobUrl) {
        resolve(msg.blobUrl);
      } else if (msg.error) {
        reject(new Error(msg.error));
      }
    });
    port.postMessage({ type: 'CREATE_BLOB_URL_FROM_IDB', key: 'pendingDownload' });
  });

  // 4. Nettoyer IndexedDB (le blob est maintenant référencé par le Blob URL)
  await deleteBlobFromIDB('pendingDownload');

  // 5. Lancer le téléchargement via l'API Chrome
  return new Promise((resolve, reject) => {
    chrome.downloads.download({
      url: blobUrl,
      filename: filename,
      saveAs: false
    }, (downloadId) => {
      if (chrome.runtime.lastError) {
        // Révoquer le Blob URL en cas d'erreur
        const port = chrome.runtime.connect({ name: 'offscreen-blob' });
        port.postMessage({ type: 'REVOKE_BLOB_URL', blobUrl: blobUrl });
        port.disconnect();
        reject(new Error(chrome.runtime.lastError.message));
      } else {
        // Révoquer le Blob URL après un délai
        setTimeout(() => {
          try {
            const port = chrome.runtime.connect({ name: 'offscreen-blob' });
            port.postMessage({ type: 'REVOKE_BLOB_URL', blobUrl: blobUrl });
            port.disconnect();
          } catch (e) { /* ignorer */ }
        }, 60000);
        resolve(downloadId);
      }
    });
  });
}

/**
 * Lance la conversion .ts → .mp4 après que le téléchargement Chrome soit terminé.
 * Fonctionne de manière autonome (pas besoin que le popup soit ouvert).
 * @param {number} chromeDownloadId - ID du téléchargement Chrome
 * @param {number} dlId - ID du téléchargement interne
 * @param {number} tabId - ID de l'onglet
 * @param {string} filename - Nom du fichier .ts
 */
async function convertAfterDownload(chromeDownloadId, dlId, tabId, filename) {
  try {
    const tsFilePath = await waitForDownloadComplete(chromeDownloadId);

    // Effacer le .ts de la barre de téléchargement Chrome (silencieux)
    chrome.downloads.erase({ id: chromeDownloadId });

    // Tenter la conversion en MP4 via le native host
    await attemptConversion(dlId, tabId, tsFilePath, filename);
  } catch (error) {
    broadcastProgress(dlId, tabId, {
      type: 'error',
      error: error.message
    });
  } finally {
    delete activeDownloads[dlId];
  }
}

/**
 * Attend qu'un téléchargement Chrome soit terminé et retourne le chemin du fichier.
 * Vérifie d'abord si le download est déjà terminé (race condition possible
 * car le download d'un blob en mémoire est quasi-instantané).
 * @param {number} downloadId - ID du téléchargement Chrome
 * @returns {Promise<string>} Chemin absolu du fichier téléchargé
 */
function waitForDownloadComplete(downloadId) {
  return new Promise((resolve, reject) => {
    // Vérifier d'abord si le download est déjà terminé
    chrome.downloads.search({ id: downloadId }, (results) => {
      if (results && results.length > 0) {
        if (results[0].state === 'complete' && results[0].filename) {
          resolve(results[0].filename);
          return;
        }
        if (results[0].state === 'interrupted') {
          reject(new Error('Téléchargement interrompu'));
          return;
        }
      }

      // Pas encore terminé — écouter les changements
      function onChanged(delta) {
        if (delta.id !== downloadId) return;

        if (delta.state) {
          if (delta.state.current === 'complete') {
            chrome.downloads.onChanged.removeListener(onChanged);
            chrome.downloads.search({ id: downloadId }, (results) => {
              if (results && results.length > 0 && results[0].filename) {
                resolve(results[0].filename);
              } else {
                reject(new Error('Impossible de trouver le fichier téléchargé'));
              }
            });
          } else if (delta.state.current === 'interrupted') {
            chrome.downloads.onChanged.removeListener(onChanged);
            reject(new Error('Téléchargement interrompu'));
          }
        }
      }

      chrome.downloads.onChanged.addListener(onChanged);
    });
  });
}

/**
 * Tente de convertir le fichier .ts en .mp4 via le native host.
 * Si le host n'est pas disponible, envoie un message de fallback.
 * @param {number} dlId - ID du téléchargement interne
 * @param {number} tabId - ID de l'onglet
 * @param {string} tsFilePath - Chemin absolu du fichier .ts
 * @param {string} filename - Nom du fichier original
 */
async function attemptConversion(dlId, tabId, tsFilePath, filename) {
  const available = await NativeConverter.isAvailable();

  if (!available) {
    broadcastProgress(dlId, tabId, {
      type: 'complete_ts',
      percent: 100,
      filename: filename,
      message: 'Fichier .ts sauvegardé. Installez le native host pour la conversion MP4.'
    });
    return;
  }

  // Notifier le popup que la conversion démarre
  broadcastProgress(dlId, tabId, {
    type: 'converting',
    percent: 100
  });

  // Lancer la conversion
  const result = await NativeConverter.convert(tsFilePath);

  if (result.success) {
    broadcastProgress(dlId, tabId, {
      type: 'complete',
      percent: 100,
      filename: filename.replace('.ts', '.mp4'),
      outputPath: result.outputPath
    });
  } else {
    // Conversion échouée mais le .ts est toujours là
    broadcastProgress(dlId, tabId, {
      type: 'complete_ts',
      percent: 100,
      filename: filename,
      message: 'Conversion échouée : ' + result.error + '. Le fichier .ts a été conservé.'
    });
  }
}

/**
 * Envoie la progression du téléchargement au popup
 * @param {number} dlId - ID du téléchargement interne
 * @param {number} tabId - ID de l'onglet
 * @param {Object} progress - Données de progression
 */
function broadcastProgress(dlId, tabId, progress) {
  chrome.runtime.sendMessage({
    type: 'DOWNLOAD_PROGRESS',
    downloadId: dlId,
    tabId: tabId,
    progress: progress
  }).catch(() => {
    // Le popup est peut-être fermé, ignorer
  });
}

// --- Nettoyage quand un onglet est fermé ---
chrome.tabs.onRemoved.addListener((tabId) => {
  delete detectedStreams[tabId];
  delete knownChildUrls[tabId];
  delete ignoredCount[tabId];
});

// --- Réinitialiser quand un onglet navigue vers une nouvelle page ---
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'loading' && changeInfo.url) {
    // Nouvelle navigation : effacer les anciens flux
    detectedStreams[tabId] = [];
    knownChildUrls[tabId] = new Set();
    ignoredCount[tabId] = 0;
    updateBadge(tabId);
  }
});
