/**
 * m3u8-parser.js
 * Parser pour les fichiers M3U8 (master playlists et media playlists)
 * Gère les tags #EXTINF, #EXT-X-STREAM-INF, #EXT-X-ENDLIST,
 * ainsi que les URLs relatives et absolues.
 */

/**
 * Résout une URL relative par rapport à une URL de base
 * @param {string} baseUrl - URL de base du fichier M3U8
 * @param {string} relativeUrl - URL à résoudre (peut être relative ou absolue)
 * @returns {string} URL absolue
 */
function resolveUrl(baseUrl, relativeUrl) {
  // Si c'est déjà une URL absolue, la retourner telle quelle
  if (relativeUrl.startsWith('http://') || relativeUrl.startsWith('https://')) {
    return relativeUrl;
  }

  // Si c'est un protocole relatif
  if (relativeUrl.startsWith('//')) {
    const protocol = new URL(baseUrl).protocol;
    return protocol + relativeUrl;
  }

  // Utiliser l'API URL pour résoudre les chemins relatifs
  try {
    return new URL(relativeUrl, baseUrl).href;
  } catch (e) {
    // Fallback : construction manuelle
    const basePath = baseUrl.substring(0, baseUrl.lastIndexOf('/') + 1);
    return basePath + relativeUrl;
  }
}

/**
 * Parse les attributs d'un tag #EXT-X-STREAM-INF
 * Ex: BANDWIDTH=1280000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
 * @param {string} line - Ligne contenant les attributs
 * @returns {Object} Objet avec les attributs parsés
 */
function parseAttributes(line) {
  const attrs = {};
  // Regex pour matcher les paires clé=valeur (avec support des guillemets)
  const regex = /([A-Z0-9-]+)=(?:"([^"]*)"|([\w.]+))/g;
  let match;

  while ((match = regex.exec(line)) !== null) {
    const key = match[1];
    const value = match[2] !== undefined ? match[2] : match[3];
    attrs[key] = value;
  }

  return attrs;
}

/**
 * Extrait la résolution lisible depuis les attributs STREAM-INF
 * @param {Object} attrs - Attributs parsés
 * @returns {string|null} Résolution formatée (ex: "1080p") ou null
 */
function extractResolution(attrs) {
  if (attrs.RESOLUTION) {
    // Format: 1920x1080 -> on prend la hauteur
    const parts = attrs.RESOLUTION.split('x');
    if (parts.length === 2) {
      return parts[1] + 'p';
    }
    return attrs.RESOLUTION;
  }

  // Fallback : estimer la qualité depuis le bandwidth
  if (attrs.BANDWIDTH) {
    const bw = parseInt(attrs.BANDWIDTH, 10);
    if (bw >= 5000000) return '1080p';
    if (bw >= 2500000) return '720p';
    if (bw >= 1000000) return '480p';
    if (bw >= 500000) return '360p';
    return Math.round(bw / 1000) + 'kbps';
  }

  return null;
}

/**
 * Parse un fichier M3U8 et détermine son type
 * @param {string} content - Contenu texte du fichier M3U8
 * @param {string} baseUrl - URL du fichier M3U8 (pour résoudre les URLs relatives)
 * @returns {Object} Résultat du parsing avec type et données
 */
function parseM3U8(content, baseUrl) {
  const lines = content.split('\n').map(l => l.trim()).filter(l => l.length > 0);

  // Vérifier que c'est bien un fichier M3U8
  if (!lines[0] || !lines[0].startsWith('#EXTM3U')) {
    return { type: 'invalid', error: 'Pas un fichier M3U8 valide' };
  }

  // Détecter si c'est une master playlist (contient #EXT-X-STREAM-INF)
  const isMaster = lines.some(l => l.startsWith('#EXT-X-STREAM-INF'));

  if (isMaster) {
    return parseMasterPlaylist(lines, baseUrl);
  } else {
    return parseMediaPlaylist(lines, baseUrl);
  }
}

/**
 * Parse une master playlist (multi-qualité)
 * @param {string[]} lines - Lignes du fichier M3U8
 * @param {string} baseUrl - URL de base
 * @returns {Object} Liste des variantes avec qualité, bandwidth, URL
 */
function parseMasterPlaylist(lines, baseUrl) {
  const variants = [];

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      const attrs = parseAttributes(lines[i]);
      const resolution = extractResolution(attrs);

      // La ligne suivante (non-commentaire) contient l'URL de la variante
      let variantUrl = null;
      for (let j = i + 1; j < lines.length; j++) {
        if (!lines[j].startsWith('#')) {
          variantUrl = resolveUrl(baseUrl, lines[j]);
          break;
        }
      }

      if (variantUrl) {
        variants.push({
          url: variantUrl,
          bandwidth: parseInt(attrs.BANDWIDTH || '0', 10),
          resolution: attrs.RESOLUTION || null,
          quality: resolution,
          codecs: attrs.CODECS || null
        });
      }
    }
  }

  // Trier par bandwidth décroissant (meilleure qualité en premier)
  variants.sort((a, b) => b.bandwidth - a.bandwidth);

  return {
    type: 'master',
    variants: variants
  };
}

/**
 * Parse une media playlist (liste de segments .ts)
 * @param {string[]} lines - Lignes du fichier M3U8
 * @param {string} baseUrl - URL de base
 * @returns {Object} Liste des segments avec durée et URL
 */
function parseMediaPlaylist(lines, baseUrl) {
  const segments = [];
  let currentDuration = 0;
  let totalDuration = 0;

  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXTINF')) {
      // Extraire la durée du segment
      const match = lines[i].match(/#EXTINF:([\d.]+)/);
      if (match) {
        currentDuration = parseFloat(match[1]);
      }
    } else if (!lines[i].startsWith('#') && lines[i].length > 0) {
      // C'est une URL de segment
      const segmentUrl = resolveUrl(baseUrl, lines[i]);
      segments.push({
        url: segmentUrl,
        duration: currentDuration,
        index: segments.length
      });
      totalDuration += currentDuration;
      currentDuration = 0;
    }
  }

  return {
    type: 'media',
    segments: segments,
    totalDuration: totalDuration,
    totalSegments: segments.length
  };
}

// Exporter les fonctions pour utilisation dans le service worker
if (typeof globalThis !== 'undefined') {
  globalThis.M3U8Parser = {
    parseM3U8,
    resolveUrl,
    parseAttributes,
    extractResolution,
    parseMasterPlaylist,
    parseMediaPlaylist
  };
}
