#!/usr/bin/env node
/**
 * Syncs Dr. Brooks archive counts into src/data/profile.json and index.html fallback values.
 * - Internal counts (novels, web services, certifications) are derived directly from repo JSON files.
 * - Brunch essay count is fetched from https://brunch.co.kr/@drbrooks when reachable; on any error,
 *   the existing value in src/data/profile.json is safely preserved.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PROFILE_PATH = path.join(ROOT, 'src/data/profile.json');
const NOVELS_PATH = path.join(ROOT, 'src/data/novels.json');
const HUB_SERVICES_PATH = path.join(ROOT, 'services/services.json');
const CERTS_PATH = path.join(ROOT, 'src/data/certifications.json');
const INDEX_PATH = path.join(ROOT, 'index.html');

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
}

async function fetchBrunchArticleCount(fallback) {
  const url = 'https://brunch.co.kr/@drbrooks';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; DrBrooksStatsSync/1.0)',
        'Accept-Language': 'ko-KR,ko;q=0.9,en;q=0.8'
      },
      signal: controller.signal
    });
    clearTimeout(timer);

    if (!res.ok) {
      console.warn(`[warn] Brunch returned HTTP ${res.status}; keeping ${fallback}`);
      return fallback;
    }

    const html = await res.text();
    const patterns = [
      /"articleCount"\s*:\s*(\d+)/,
      /data-article-count="(\d+)"/,
      /글\s*<[^>]*>\s*(\d+)\s*<\/[^>]+>/,
      /class="num_count"[^>]*>\s*(\d+)\s*</
    ];

    for (const pattern of patterns) {
      const match = html.match(pattern);
      if (match && match[1]) {
        const parsed = Number(match[1]);
        if (Number.isInteger(parsed) && parsed >= 100 && parsed < 100000) {
          console.log(`[info] Parsed Brunch article count: ${parsed}`);
          return parsed;
        }
      }
    }

    console.warn(`[warn] Could not parse Brunch article count from HTML; keeping ${fallback}`);
    return fallback;
  } catch (err) {
    console.warn(`[warn] Brunch fetch failed (${err.message}); keeping ${fallback}`);
    return fallback;
  }
}

function extractMunpiaId(url) {
  if (!url) return null;
  const m = url.match(/novelId=(\d+)/) || url.match(/novel\/detail\/(\d+)/) || url.match(/munpia\.com\/(\d+)/);
  return m ? m[1] : null;
}

async function fetchMunpiaCover(novel) {
  const novelId = extractMunpiaId(novel.url);
  if (!novelId) return novel.cover;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(`https://novel.munpia.com/${novelId}`, {
      headers: { 'User-Agent': 'Mozilla/5.0' },
      redirect: 'follow',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) return novel.cover;
    const html = await res.text();
    const match = html.match(/og:image["'][^>]*content=["']([^"']+)["']/i);
    if (match && match[1] && match[1].includes('munpia.com/v2/files/')) {
      return match[1];
    }
    return novel.cover;
  } catch (err) {
    console.warn(`[warn] Munpia cover fetch failed for ${novel.id} (${err.message}); keeping existing cover`);
    return novel.cover;
  }
}

function updateStatFallback(html, key, value) {
  const re = new RegExp(`(data-stat="${key}">)(\\d+)(<\\/strong>)`);
  return html.replace(re, `$1${value}$3`);
}

async function fetchRemoteServices(fallbackList) {
  const url = 'https://drbrookskim.github.io/drbrooksservices/services.json';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DrBrooksStatsSync/1.0)' },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      console.warn(`[warn] Remote services returned HTTP ${res.status}; keeping local (${fallbackList.length})`);
      return { list: fallbackList, updated: false };
    }
    const data = await res.json();
    if (Array.isArray(data) && data.length > 0) {
      const updated = JSON.stringify(data) !== JSON.stringify(fallbackList);
      console.log(`[info] Fetched remote services: ${data.length}${updated ? ' (updated)' : ''}`);
      return { list: data, updated };
    }
    return { list: fallbackList, updated: false };
  } catch (err) {
    console.warn(`[warn] Remote services fetch failed (${err.message}); keeping local (${fallbackList.length})`);
    return { list: fallbackList, updated: false };
  }
}

async function main() {
  const profile = readJson(PROFILE_PATH);
  const novels = readJson(NOVELS_PATH);
  const localHubServices = readJson(HUB_SERVICES_PATH);
  const certs = readJson(CERTS_PATH);

  let changed = false;
  const { list: hubServices, updated: servicesUpdated } = await fetchRemoteServices(localHubServices);
  if (servicesUpdated) {
    fs.writeFileSync(HUB_SERVICES_PATH, JSON.stringify(hubServices, null, 2) + '\n', 'utf-8');
    console.log('[updated] services/services.json');
    changed = true;
  }

  const prevStats = profile.stats || {};
  const brunchArticles = await fetchBrunchArticleCount(prevStats.brunchArticles ?? 193);
  const publishedNovels = Array.isArray(novels) ? novels.length : (prevStats.publishedNovels ?? 4);
  const servicesCount = Array.isArray(hubServices) ? hubServices.length : (prevStats.servicesCount ?? 13);
  const certifications = Array.isArray(certs) ? certs.length : (prevStats.certifications ?? 7);

  const nextStats = {
    ...prevStats,
    brunchArticles,
    publishedNovels,
    servicesCount,
    certifications
  };

  if (JSON.stringify(prevStats) !== JSON.stringify(nextStats)) {
    profile.stats = nextStats;
    fs.writeFileSync(PROFILE_PATH, JSON.stringify(profile, null, 2) + '\n', 'utf-8');
    console.log('[updated] src/data/profile.json');
    changed = true;
  }

  let indexHtml = fs.readFileSync(INDEX_PATH, 'utf-8');
  let nextHtml = indexHtml;
  nextHtml = updateStatFallback(nextHtml, 'essays', brunchArticles);
  nextHtml = updateStatFallback(nextHtml, 'novels', publishedNovels);
  nextHtml = updateStatFallback(nextHtml, 'services', servicesCount);
  nextHtml = updateStatFallback(nextHtml, 'certifications', certifications);

  if (nextHtml !== indexHtml) {
    fs.writeFileSync(INDEX_PATH, nextHtml, 'utf-8');
    console.log('[updated] index.html fallback stats');
    changed = true;
  }

  if (Array.isArray(novels)) {
    let novelsChanged = false;
    for (const novel of novels) {
      const nextCover = await fetchMunpiaCover(novel);
      if (nextCover && nextCover !== novel.cover) {
        console.log(`[updated cover] ${novel.id}: ${novel.cover} -> ${nextCover}`);
        novel.cover = nextCover;
        novelsChanged = true;
      }
    }
    if (novelsChanged) {
      fs.writeFileSync(NOVELS_PATH, JSON.stringify(novels, null, 2) + '\n', 'utf-8');
      console.log('[updated] src/data/novels.json');
      changed = true;
    }
  }

  console.log('[summary]', { brunchArticles, publishedNovels, servicesCount, certifications, changed });
}

main().catch((err) => {
  console.error('[error] sync-stats failed:', err);
  process.exit(1);
});
