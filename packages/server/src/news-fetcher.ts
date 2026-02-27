// News Fetcher — periodically downloads headlines to a cache file.
// The Director reads from this cache to surface individual items during silence,
// instead of fetching RSS live every time.

import fs from "fs";
import path from "path";

const CACHE_PATH = path.resolve("data/news-cache.json");

// Same RSS feeds as the news tool
const RSS_FEEDS: Record<string, { url: string; name: string }[]> = {
  tech: [
    { url: "https://feeds.arstechnica.com/arstechnica/index", name: "Ars Technica" },
    { url: "https://www.theverge.com/rss/index.xml", name: "The Verge" },
  ],
  ai: [
    { url: "https://techcrunch.com/category/artificial-intelligence/feed/", name: "TechCrunch AI" },
  ],
  hacker_news: [
    { url: "https://hnrss.org/frontpage", name: "Hacker News" },
  ],
};

export interface CachedHeadline {
  title: string;
  source: string;
  category: string;
  age: string;
  used: boolean; // marked true after Director surfaces it
}

interface NewsCache {
  fetchedAt: string;
  headlines: CachedHeadline[];
}

async function parseRSSFeed(url: string, sourceName: string): Promise<{ title: string; pubDate?: string }[]> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "VTuber-Bot/1.0" },
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [];

    const xml = await res.text();
    const items: { title: string; pubDate?: string }[] = [];
    const itemRegex = /<item[\s>]([\s\S]*?)<\/item>|<entry[\s>]([\s\S]*?)<\/entry>/gi;
    let match;

    while ((match = itemRegex.exec(xml)) !== null) {
      const block = match[1] || match[2];
      const title = block.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim();
      const pubDate =
        block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1]?.trim() ||
        block.match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1]?.trim();

      if (title) {
        items.push({
          title: title.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'),
          pubDate,
        });
      }
    }
    return items;
  } catch {
    return [];
  }
}

function getRelativeTime(date: Date): string {
  const diff = Date.now() - date.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

/** Fetch all feeds and write the cache file */
export async function fetchAndCacheNews(): Promise<number> {
  const headlines: CachedHeadline[] = [];

  for (const [category, feeds] of Object.entries(RSS_FEEDS)) {
    const results = await Promise.all(
      feeds.map((f) => parseRSSFeed(f.url, f.name))
    );

    for (let i = 0; i < feeds.length; i++) {
      for (const item of results[i].slice(0, 5)) {
        headlines.push({
          title: item.title,
          source: feeds[i].name,
          category,
          age: item.pubDate ? getRelativeTime(new Date(item.pubDate)) : "",
          used: false,
        });
      }
    }
  }

  const cache: NewsCache = {
    fetchedAt: new Date().toISOString(),
    headlines,
  };

  fs.mkdirSync(path.dirname(CACHE_PATH), { recursive: true });
  fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
  console.log(`[NEWS] Cached ${headlines.length} headlines`);
  return headlines.length;
}

/** Get one unused headline and mark it as used. Returns null when all used. */
export function getNextHeadline(): CachedHeadline | null {
  if (!fs.existsSync(CACHE_PATH)) return null;

  try {
    const cache: NewsCache = JSON.parse(fs.readFileSync(CACHE_PATH, "utf-8"));
    const unused = cache.headlines.filter((h) => !h.used);
    if (unused.length === 0) return null;

    // Pick a random unused headline
    const pick = unused[Math.floor(Math.random() * unused.length)];
    pick.used = true;
    fs.writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2));
    return pick;
  } catch {
    return null;
  }
}

/** How many unused headlines remain */
export function unusedHeadlineCount(): number {
  if (!fs.existsSync(CACHE_PATH)) return 0;
  try {
    const cache: NewsCache = JSON.parse(fs.readFileSync(CACHE_PATH, "utf-8"));
    return cache.headlines.filter((h) => !h.used).length;
  } catch {
    return 0;
  }
}

let fetchTimer: ReturnType<typeof setInterval> | null = null;

/** Start periodic news fetching (default: every 30 min) */
export function startNewsFetcher(intervalMinutes: number = 30): void {
  // Fetch immediately on start
  fetchAndCacheNews().catch((err) => {
    console.error("[NEWS] Initial fetch error:", err.message);
  });

  fetchTimer = setInterval(() => {
    fetchAndCacheNews().catch((err) => {
      console.error("[NEWS] Periodic fetch error:", err.message);
    });
  }, intervalMinutes * 60 * 1000);

  console.log(`[NEWS] Fetcher started — refreshing every ${intervalMinutes} min`);
}

/** Stop periodic fetching */
export function stopNewsFetcher(): void {
  if (fetchTimer) {
    clearInterval(fetchTimer);
    fetchTimer = null;
  }
}
