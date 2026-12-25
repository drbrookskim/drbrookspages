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

function updateStatFallback(html, key, value) {
  const re = new RegExp(`(data-stat="${key}">)(\\d+)(<\\/strong>)`);
  return html.replace(re, `$1${value}$3`);
}

async function main() {
  const profile = readJson(PROFILE_PATH);
  const novels = readJson(NOVELS_PATH);
  const hubServices = readJson(HUB_SERVICES_PATH);
  const certs = readJson(CERTS_PATH);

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

  let changed = false;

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

  console.log('[summary]', { brunchArticles, publishedNovels, servicesCount, certifications, changed });
}

main().catch((err) => {
  console.error('[error] sync-stats failed:', err);
  process.exit(1);
});
