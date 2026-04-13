/**
 * downloader.js
 * Gère le téléchargement parallèle des segments .ts et leur fusion
 * en un seul fichier téléchargeable.
 */

/**
 * Classe de téléchargement HLS
 * Gère le téléchargement parallèle avec limite de concurrence,
 * retry automatique, et fusion des segments.
 */
class HLSDownloader {
  /**
   * @param {Object} options - Options du téléchargeur
   * @param {number} options.concurrency - Nombre de téléchargements simultanés (défaut: 5)
   * @param {number} options.maxRetries - Nombre max de tentatives par segment (défaut: 3)
   * @param {Function} options.onProgress - Callback de progression
   */
  constructor(options = {}) {
    this.concurrency = options.concurrency || 5;
    this.maxRetries = options.maxRetries || 3;
    this.onProgress = options.onProgress || (() => {});
    this.aborted = false;
  }

  /**
   * Annule le téléchargement en cours
   */
  abort() {
    this.aborted = true;
  }

  /**
   * Télécharge un segment unique avec retry automatique
   * @param {string} url - URL du segment
   * @param {number} retryCount - Tentative actuelle
   * @returns {Promise<ArrayBuffer>} Données binaires du segment
   */
  async downloadSegment(url, retryCount = 0) {
    if (this.aborted) {
      throw new Error('Téléchargement annulé');
    }

    try {
      const response = await fetch(url, {
        headers: {
          'Accept': '*/*'
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} pour ${url}`);
      }

      return await response.arrayBuffer();
    } catch (error) {
      if (this.aborted) {
        throw new Error('Téléchargement annulé');
      }

      // Retry si on n'a pas atteint le maximum de tentatives
      if (retryCount < this.maxRetries) {
        // Attente exponentielle avant retry (500ms, 1s, 2s)
        const delay = Math.pow(2, retryCount) * 500;
        await new Promise(resolve => setTimeout(resolve, delay));
        return this.downloadSegment(url, retryCount + 1);
      }

      throw new Error(`Echec du segment après ${this.maxRetries} tentatives: ${error.message}`);
    }
  }

  /**
   * Télécharge tous les segments en parallèle avec limite de concurrence
   * @param {Array} segments - Liste des segments [{url, index, duration}]
   * @returns {Promise<ArrayBuffer[]>} Tableau des données binaires dans l'ordre
   */
  async downloadAllSegments(segments) {
    const totalSegments = segments.length;
    // Tableau de résultats indexés pour maintenir l'ordre
    const results = new Array(totalSegments);
    let completedCount = 0;
    let failedSegments = [];

    // File d'attente de segments à télécharger
    let queueIndex = 0;

    /**
     * Worker qui prend le prochain segment de la file et le télécharge
     */
    const worker = async () => {
      while (queueIndex < totalSegments && !this.aborted) {
        const currentIndex = queueIndex++;
        const segment = segments[currentIndex];

        try {
          const data = await this.downloadSegment(segment.url);
          results[currentIndex] = data;
          completedCount++;

          // Notifier la progression
          this.onProgress({
            type: 'segment',
            completed: completedCount,
            total: totalSegments,
            percent: Math.round((completedCount / totalSegments) * 100)
          });
        } catch (error) {
          failedSegments.push({
            index: currentIndex,
            url: segment.url,
            error: error.message
          });
          completedCount++;

          this.onProgress({
            type: 'error',
            completed: completedCount,
            total: totalSegments,
            percent: Math.round((completedCount / totalSegments) * 100),
            error: error.message
          });
        }
      }
    };

    // Lancer les workers en parallèle (limité par concurrency)
    const workers = [];
    for (let i = 0; i < Math.min(this.concurrency, totalSegments); i++) {
      workers.push(worker());
    }

    // Attendre que tous les workers terminent
    await Promise.all(workers);

    if (this.aborted) {
      throw new Error('Téléchargement annulé par l\'utilisateur');
    }

    if (failedSegments.length > 0) {
      throw new Error(
        `${failedSegments.length} segment(s) en échec: ${failedSegments.map(s => s.error).join(', ')}`
      );
    }

    return results;
  }

  /**
   * Fusionne les segments en un seul ArrayBuffer
   * @param {ArrayBuffer[]} segments - Tableau des segments téléchargés
   * @returns {Blob} Blob contenant tous les segments fusionnés
   */
  mergeSegments(segments) {
    this.onProgress({ type: 'merging', percent: 100 });

    // Calculer la taille totale
    const totalSize = segments.reduce((acc, seg) => acc + seg.byteLength, 0);

    // Créer un seul grand buffer
    const merged = new Uint8Array(totalSize);
    let offset = 0;

    for (const segment of segments) {
      merged.set(new Uint8Array(segment), offset);
      offset += segment.byteLength;
    }

    // Retourner un Blob au format MPEG-TS
    return new Blob([merged], { type: 'video/mp2t' });
  }

  /**
   * Génère un nom de fichier à partir des infos disponibles
   * @param {string} pageUrl - URL de la page source
   * @param {string|null} quality - Qualité (ex: "1080p")
   * @returns {string} Nom de fichier formaté
   */
  static generateFilename(pageUrl, quality, pageTitle = '') {
    // Extraire le nom du site
    let siteName = 'video';
    try {
      const url = new URL(pageUrl);
      siteName = url.hostname
        .replace('www.', '')
        .replace(/\.[^.]+$/, '')  // Enlever le TLD
        .replace(/[^a-zA-Z0-9-]/g, '-');
      // Mettre la première lettre en majuscule
      siteName = siteName.charAt(0).toUpperCase() + siteName.slice(1);
    } catch (e) {
      // Garder le nom par défaut
    }

    // Nettoyer le titre de la page pour en extraire le nom du film
    let title = '';
    if (pageTitle) {
      // Découper le titre en segments (séparateurs : - | — · )
      const segments = pageTitle.split(/\s*[\-\|—·]\s*/);

      // Retirer les segments qui ressemblent au nom du site
      const siteNameLower = siteName.toLowerCase();
      const filtered = segments.filter(s =>
        s.trim().length > 0 &&
        !siteNameLower.includes(s.trim().toLowerCase()) &&
        !s.trim().toLowerCase().includes(siteNameLower)
      );

      title = (filtered.length > 0 ? filtered.join(' - ') : segments[0] || '')
        .trim();

      // Nettoyer les caractères interdits dans les noms de fichiers
      title = title
        .replace(/[\/\\:*?"<>|]/g, '')
        .replace(/\s+/g, ' ')
        .trim();

      // Tronquer si trop long
      if (title.length > 80) {
        title = title.substring(0, 80).trim();
      }
    }

    // Éviter la répétition si titre = nom du site
    if (title.toLowerCase() === siteName.toLowerCase()) {
      title = '';
    }

    // Construire le nom de fichier : Site - Titre du Film.ts
    let filename = siteName;
    if (title) {
      filename += ' - ' + title;
    }
    filename += '.ts';

    return filename;
  }
}

// Exporter pour utilisation dans le service worker
if (typeof globalThis !== 'undefined') {
  globalThis.HLSDownloader = HLSDownloader;
}
