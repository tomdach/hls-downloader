/**
 * content.js
 * Content script injecté dans chaque page web.
 * Override XMLHttpRequest et fetch() pour intercepter les requêtes
 * vers des fichiers M3U8 côté page.
 */

(function () {
  'use strict';

  // Éviter la double injection
  if (window.__hlsDetectorInjected) return;
  window.__hlsDetectorInjected = true;

  /**
   * Vérifie si une URL correspond à un fichier M3U8
   * @param {string} url - URL à vérifier
   * @returns {boolean}
   */
  function isM3U8Url(url) {
    if (!url || typeof url !== 'string') return false;
    // Vérifier l'extension .m3u8 ou le type MIME dans l'URL
    const cleanUrl = url.split('?')[0].split('#')[0].toLowerCase();
    return cleanUrl.endsWith('.m3u8') ||
           url.includes('m3u8') ||
           url.includes('/manifest') && url.includes('format=m3u8');
  }

  /**
   * Envoie une URL M3U8 détectée au service worker
   * @param {string} url - URL M3U8 détectée
   * @param {string} source - Source de la détection ('fetch' ou 'xhr')
   */
  function reportM3U8(url, source) {
    try {
      chrome.runtime.sendMessage({
        type: 'M3U8_DETECTED',
        url: url,
        pageUrl: window.location.href,
        pageTitle: document.title,
        source: source,
        timestamp: Date.now()
      });
    } catch (e) {
      // Le service worker est peut-être inactif, ignorer silencieusement
    }
  }

  // --- Override de fetch() ---
  const originalFetch = window.fetch;
  window.fetch = function (...args) {
    const request = args[0];
    let url = '';

    // Extraire l'URL selon le type d'argument
    if (typeof request === 'string') {
      url = request;
    } else if (request instanceof Request) {
      url = request.url;
    } else if (request && request.toString) {
      url = request.toString();
    }

    // Vérifier si c'est un M3U8
    if (isM3U8Url(url)) {
      reportM3U8(url, 'fetch');
    }

    // Appeler le fetch original
    return originalFetch.apply(this, args);
  };

  // --- Override de XMLHttpRequest ---
  const originalXHROpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    // Sauvegarder l'URL pour la vérifier
    this._hlsUrl = url;

    // Vérifier si c'est un M3U8
    if (typeof url === 'string' && isM3U8Url(url)) {
      reportM3U8(url, 'xhr');
    }

    // Appeler la méthode originale
    return originalXHROpen.call(this, method, url, ...rest);
  };

  // --- Observation des balises <video> et <source> ---
  /**
   * Vérifie les sources d'un élément vidéo
   * @param {HTMLVideoElement} video - Élément vidéo à vérifier
   */
  function checkVideoElement(video) {
    // Vérifier l'attribut src directement
    if (video.src && isM3U8Url(video.src)) {
      reportM3U8(video.src, 'video-element');
    }

    // Vérifier les éléments <source> enfants
    const sources = video.querySelectorAll('source');
    sources.forEach(source => {
      if (source.src && isM3U8Url(source.src)) {
        reportM3U8(source.src, 'video-source');
      }
    });
  }

  // Observer le DOM pour détecter les vidéos ajoutées dynamiquement
  const observer = new MutationObserver(mutations => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (node.nodeType !== Node.ELEMENT_NODE) continue;

        // Si le noeud ajouté est une vidéo
        if (node.tagName === 'VIDEO') {
          checkVideoElement(node);
        }

        // Chercher les vidéos dans les descendants
        if (node.querySelectorAll) {
          const videos = node.querySelectorAll('video');
          videos.forEach(checkVideoElement);
        }
      }
    }
  });

  // Démarrer l'observation quand le DOM est prêt
  if (document.body) {
    observer.observe(document.body, { childList: true, subtree: true });
    // Vérifier les vidéos déjà présentes
    document.querySelectorAll('video').forEach(checkVideoElement);
  } else {
    document.addEventListener('DOMContentLoaded', () => {
      observer.observe(document.body, { childList: true, subtree: true });
      document.querySelectorAll('video').forEach(checkVideoElement);
    });
  }
})();
