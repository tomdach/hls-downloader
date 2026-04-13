/**
 * popup.js
 * Logique de l'interface popup.
 * Affiche les flux détectés, gère le choix de qualité,
 * lance les téléchargements et affiche la progression.
 */

// --- Éléments DOM ---
const emptyStateEl = document.getElementById('emptyState');
const streamListEl = document.getElementById('streamList');
const statusBarEl = document.getElementById('statusBar');
const downloadAreaEl = document.getElementById('downloadArea');
const downloadStatusEl = document.getElementById('downloadStatus');
const downloadPercentEl = document.getElementById('downloadPercent');
const progressFillEl = document.getElementById('progressFill');
const downloadSegmentsEl = document.getElementById('downloadSegments');
const clearBtn = document.getElementById('clearBtn');
const cancelBtn = document.getElementById('cancelBtn');

// --- État local ---
let currentTabId = null;
let currentDownloadId = null;
let isDownloading = false;

/**
 * Initialise le popup : récupère l'onglet actif et charge les flux
 */
async function init() {
  // Récupérer l'onglet actif
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) return;

  currentTabId = tab.id;

  // Charger les flux détectés
  loadStreams();

  // Écouter les mises à jour de progression
  chrome.runtime.onMessage.addListener(handleMessage);
}

/**
 * Charge et affiche les flux détectés pour l'onglet actif
 */
function loadStreams() {
  chrome.runtime.sendMessage(
    { type: 'GET_STREAMS', tabId: currentTabId },
    (response) => {
      if (chrome.runtime.lastError) {
        showEmpty();
        return;
      }

      const streams = response.streams || [];
      const ignored = response.ignoredCount || 0;

      if (streams.length === 0) {
        showEmpty();
      } else {
        showStreams(streams);
        showStatusBar(streams.length, ignored);
      }
    }
  );
}

/**
 * Affiche l'état vide (aucun flux détecté)
 */
function showEmpty() {
  emptyStateEl.style.display = 'flex';
  streamListEl.style.display = 'none';
  statusBarEl.style.display = 'none';
}

/**
 * Affiche la liste des flux détectés
 * @param {Array} streams - Liste des flux
 */
function showStreams(streams) {
  emptyStateEl.style.display = 'none';
  streamListEl.style.display = 'block';
  streamListEl.replaceChildren();

  streams.forEach((stream, index) => {
    const card = createStreamCard(stream, index);
    streamListEl.appendChild(card);
  });
}

/**
 * Affiche la barre de statut avec le nombre de flux et doublons
 * @param {number} streamCount - Nombre de flux affichés
 * @param {number} ignoredCount - Nombre de doublons ignorés
 */
function showStatusBar(streamCount, ignoredCount) {
  statusBarEl.style.display = 'block';
  let text = `${streamCount} flux détecté${streamCount > 1 ? 's' : ''}`;
  if (ignoredCount > 0) {
    text += ` · ${ignoredCount} doublon${ignoredCount > 1 ? 's' : ''} ignoré${ignoredCount > 1 ? 's' : ''}`;
  }
  statusBarEl.textContent = text;
}

/**
 * Crée une carte HTML pour un flux détecté (construction DOM sécurisée)
 * @param {Object} stream - Informations du flux
 * @param {number} index - Index dans la liste
 * @returns {HTMLElement} Élément de carte
 */
function createStreamCard(stream, index) {
  const card = document.createElement('div');
  card.className = 'stream-card';
  card.id = `stream-${index}`;

  // URL tronquée (textContent = pas de XSS)
  const urlSpan = document.createElement('span');
  urlSpan.className = 'stream-url';
  urlSpan.title = stream.url;
  urlSpan.textContent = truncateUrl(stream.url, 80);
  card.appendChild(urlSpan);

  // Zone des métadonnées
  const metaDiv = document.createElement('div');
  metaDiv.className = 'stream-meta';
  if (stream.quality) {
    const qualityBadge = document.createElement('span');
    qualityBadge.className = 'badge badge-quality';
    qualityBadge.textContent = stream.quality;
    metaDiv.appendChild(qualityBadge);
  }
  const sourceBadge = document.createElement('span');
  sourceBadge.className = 'badge badge-source';
  sourceBadge.textContent = stream.source;
  metaDiv.appendChild(sourceBadge);
  if (stream.isMaster) {
    const masterBadge = document.createElement('span');
    masterBadge.className = 'badge badge-master';
    masterBadge.textContent = 'Multi-qualité';
    metaDiv.appendChild(masterBadge);
  }
  card.appendChild(metaDiv);

  // Zone des actions
  const actionsDiv = document.createElement('div');
  actionsDiv.className = 'stream-actions';
  actionsDiv.id = `actions-${index}`;

  if (stream.isMaster && stream.variants && stream.variants.length > 0) {
    // Master playlist : dropdown + boutons
    buildMasterActions(actionsDiv, stream, index);
  } else {
    // Flux simple : bouton direct
    const downloadBtn = document.createElement('button');
    downloadBtn.className = 'btn-download';
    downloadBtn.textContent = '\u2B07 Télécharger';
    downloadBtn.addEventListener('click', () => handleSimpleDownload(stream));
    actionsDiv.appendChild(downloadBtn);
  }

  card.appendChild(actionsDiv);
  return card;
}

/**
 * Construit l'UI d'un master playlist : dropdown qualité + boutons
 * @param {HTMLElement} container - Conteneur des actions
 * @param {Object} stream - Informations du flux
 * @param {number} index - Index du flux
 */
function buildMasterActions(container, stream, index) {
  // Dropdown de sélection de qualité
  const select = document.createElement('select');
  select.className = 'quality-select';
  select.id = `quality-${index}`;

  stream.variants.forEach((variant, i) => {
    const option = document.createElement('option');
    option.value = i.toString();
    const bwMbps = (variant.bandwidth / 1000000).toFixed(1);
    const label = variant.quality || variant.resolution || 'Inconnu';
    option.textContent = (i === 0 ? '\uD83C\uDFC6 ' : '') + `${label} (${bwMbps} Mbps)`;
    select.appendChild(option);
  });

  // Pré-sélectionner la meilleure (index 0)
  select.value = '0';
  container.appendChild(select);

  // Boutons
  const buttonsDiv = document.createElement('div');
  buttonsDiv.className = 'master-actions';

  // Bouton "Meilleure qualité"
  const bestBtn = document.createElement('button');
  bestBtn.className = 'btn-best';
  bestBtn.textContent = '\u2B07 Meilleure qualité';
  bestBtn.addEventListener('click', () => {
    disableActions(container);
    const best = stream.bestVariant || stream.variants[0];
    startDownload(best.url, stream.pageUrl, best.quality);
  });
  buttonsDiv.appendChild(bestBtn);

  // Bouton "Choisir"
  const chooseBtn = document.createElement('button');
  chooseBtn.className = 'btn-choose';
  chooseBtn.textContent = 'Choisir';
  chooseBtn.addEventListener('click', () => {
    disableActions(container);
    const selectedIndex = parseInt(select.value, 10);
    const variant = stream.variants[selectedIndex];
    startDownload(variant.url, stream.pageUrl, variant.quality);
  });
  buttonsDiv.appendChild(chooseBtn);

  container.appendChild(buttonsDiv);
}

/**
 * Gère le téléchargement d'un flux simple (non-master)
 * @param {Object} stream - Informations du flux
 */
function handleSimpleDownload(stream) {
  if (isDownloading) {
    showToast('Un téléchargement est déjà en cours', 'error');
    return;
  }
  startDownload(stream.url, stream.pageUrl, stream.quality);
}

/**
 * Désactive tous les boutons et le select dans un conteneur
 * @param {HTMLElement} container - Conteneur des actions
 */
function disableActions(container) {
  container.querySelectorAll('button').forEach(b => { b.disabled = true; });
  container.querySelectorAll('select').forEach(s => { s.disabled = true; });
}

/**
 * Lance le téléchargement d'un flux
 * @param {string} url - URL du M3U8 à télécharger
 * @param {string} pageUrl - URL de la page source
 * @param {string|null} quality - Qualité choisie
 */
function startDownload(url, pageUrl, quality) {
  isDownloading = true;

  // Afficher la zone de progression
  downloadAreaEl.style.display = 'block';
  downloadStatusEl.textContent = 'Démarrage du téléchargement...';
  downloadStatusEl.className = '';
  progressFillEl.className = 'progress-fill';
  downloadPercentEl.textContent = '0%';
  progressFillEl.style.width = '0%';
  downloadSegmentsEl.textContent = '0 / 0 segments';

  // Envoyer la requête de téléchargement au service worker
  chrome.runtime.sendMessage({
    type: 'START_DOWNLOAD',
    url: url,
    pageUrl: pageUrl,
    quality: quality,
    tabId: currentTabId
  }, (response) => {
    if (chrome.runtime.lastError) {
      downloadError(chrome.runtime.lastError.message);
      return;
    }

    if (response && response.error) {
      downloadError(response.error);
      return;
    }

    if (response && response.downloadId) {
      currentDownloadId = response.downloadId;
    }
  });
}

/**
 * Gère les messages de progression du téléchargement
 * @param {Object} message - Message reçu
 */
function handleMessage(message) {
  if (message.type !== 'DOWNLOAD_PROGRESS') return;
  if (message.tabId !== currentTabId) return;

  const progress = message.progress;

  switch (progress.type) {
    case 'start':
      downloadStatusEl.textContent = 'Téléchargement des segments...';
      downloadStatusEl.className = '';
      progressFillEl.className = 'progress-fill';
      downloadSegmentsEl.textContent = `0 / ${progress.total} segments`;
      break;

    case 'segment':
      downloadPercentEl.textContent = `${progress.percent}%`;
      progressFillEl.style.width = `${progress.percent}%`;
      downloadSegmentsEl.textContent = `${progress.completed} / ${progress.total} segments`;
      downloadStatusEl.textContent = 'Téléchargement des segments...';
      break;

    case 'merging':
      downloadStatusEl.textContent = 'Fusion des segments...';
      downloadPercentEl.textContent = '100%';
      progressFillEl.style.width = '100%';
      break;

    case 'converting':
      downloadStatusEl.textContent = 'Téléchargement en cours...';
      downloadStatusEl.className = 'status-converting';
      progressFillEl.className = 'progress-fill';
      progressFillEl.style.width = '0%';
      downloadPercentEl.textContent = '0%';
      downloadSegmentsEl.textContent = 'Démarrage de ffmpeg...';
      break;

    case 'ffmpeg_progress': {
      const pct = progress.percent || 0;
      downloadStatusEl.textContent = 'Téléchargement en cours...';
      downloadStatusEl.className = 'status-converting';
      progressFillEl.className = 'progress-fill';
      progressFillEl.style.width = pct + '%';
      downloadPercentEl.textContent = pct > 0 ? pct + '%' : (progress.sizeMB ? progress.sizeMB + ' Mo' : '');
      const timeInfo = progress.time || '';
      const speedInfo = progress.speed ? ' · ' + progress.speed : '';
      const sizeInfo = pct > 0 && progress.sizeMB ? ' · ' + progress.sizeMB + ' Mo' : '';
      downloadSegmentsEl.textContent = timeInfo + speedInfo + sizeInfo;
      break;
    }

    case 'complete':
      downloadStatusEl.textContent = 'Terminé !';
      downloadStatusEl.className = 'status-complete';
      progressFillEl.className = 'progress-fill';
      downloadPercentEl.textContent = '100%';
      progressFillEl.style.width = '100%';
      showToast('Vidéo téléchargée avec succès !', 'success');
      isDownloading = false;
      currentDownloadId = null;
      setTimeout(() => { downloadAreaEl.style.display = 'none'; }, 3000);
      break;

    case 'complete_ts':
      downloadStatusEl.textContent = 'Fichier .ts sauvegardé';
      downloadStatusEl.className = 'status-complete';
      progressFillEl.className = 'progress-fill';
      downloadPercentEl.textContent = '100%';
      progressFillEl.style.width = '100%';
      showToast(progress.message || 'Installez le native host pour la conversion MP4.', 'info');
      isDownloading = false;
      currentDownloadId = null;
      setTimeout(() => { downloadAreaEl.style.display = 'none'; }, 5000);
      break;

    case 'error':
      downloadError(progress.error);
      break;
  }
}

/**
 * Affiche une erreur de téléchargement
 * @param {string} errorMsg - Message d'erreur
 */
function downloadError(errorMsg) {
  downloadStatusEl.textContent = 'Erreur !';
  downloadPercentEl.textContent = '';
  showToast(`Erreur : ${errorMsg}`, 'error');
  isDownloading = false;
  currentDownloadId = null;

  setTimeout(() => {
    downloadAreaEl.style.display = 'none';
  }, 3000);
}

// --- Bouton effacer ---
clearBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage(
    { type: 'CLEAR_STREAMS', tabId: currentTabId },
    () => {
      showEmpty();
      showToast('Flux effacés', 'success');
    }
  );
});

// --- Bouton annuler ---
cancelBtn.addEventListener('click', () => {
  if (currentDownloadId) {
    chrome.runtime.sendMessage({
      type: 'CANCEL_DOWNLOAD',
      downloadId: currentDownloadId
    });
  }
  isDownloading = false;
  currentDownloadId = null;
  downloadAreaEl.style.display = 'none';
  showToast('Téléchargement annulé', 'error');
});

// --- Utilitaires ---

/**
 * Tronque une URL pour l'affichage
 * @param {string} url - URL à tronquer
 * @param {number} maxLength - Longueur maximale
 * @returns {string} URL tronquée
 */
function truncateUrl(url, maxLength) {
  if (url.length <= maxLength) return url;
  // Garder le début et la fin
  const start = url.substring(0, maxLength / 2);
  const end = url.substring(url.length - maxLength / 4);
  return start + '...' + end;
}

/**
 * Affiche une notification toast
 * @param {string} message - Message à afficher
 * @param {string} type - Type de toast ('success', 'error', 'info', ou '')
 */
function showToast(message, type = '') {
  // Supprimer les toasts existants
  document.querySelectorAll('.toast').forEach(t => t.remove());

  const toast = document.createElement('div');
  toast.className = `toast ${type ? 'toast-' + type : ''}`;
  toast.textContent = message;
  document.body.appendChild(toast);

  // Supprimer après 2.5 secondes
  setTimeout(() => toast.remove(), 2500);
}

// --- Démarrage ---
init();
