// News tool — fetch headlines from RSS feeds. No API key required.

import { Type, type Static } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";

const NewsParams = Type.Object({
  category: Type.String({
    description:
      'News category to check: "tech", "ai", "general", "hacker_news"',
  }),
  count: Type.Optional(
    Type.Number({
      description: "Number of headlines to fetch (default: 5, max: 10)",
    })
  ),
});

type NewsParams = Static<typeof NewsParams>;

// RSS feeds by category
const RSS_FEEDS: Record<string, { url: string; name: string }[]> = {
  tech: [
    { url: "https://feeds.arstechnica.com/arstechnica/index", name: "Ars Technica" },
    { url: "https://www.theverge.com/rss/index.xml", name: "The Verge" },
  ],
  ai: [
    { url: "https://techcrunch.com/category/artificial-intelligence/feed/", name: "TechCrunch AI" },
  ],
  general: [
    { url: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml", name: "NYT" },
    { url: "https://feeds.bbci.co.uk/news/rss.xml", name: "BBC" },
  ],
  hacker_news: [
    { url: "https://hnrss.org/frontpage", name: "Hacker News" },
  ],
};

interface FeedItem {
  title: string;
  link: string;
  source: string;
  pubDate?: string;
}

async function parseRSSFeed(url: string, sourceName: string): Promise<FeedItem[]> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "VTuber-Bot/1.0" },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) return [];

    const xml = await res.text();
    const items: FeedItem[] = [];

    // Simple XML parsing — extract <item> or <entry> elements
    const itemRegex = /<item[\s>]([\s\S]*?)<\/item>|<entry[\s>]([\s\S]*?)<\/entry>/gi;
    let match;

    while ((match = itemRegex.exec(xml)) !== null) {
      const block = match[1] || match[2];
      const title = block.match(/<title[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1]?.trim();
      const link =
        block.match(/<link[^>]*href=["']([^"']+)["']/i)?.[1] ||
        block.match(/<link[^>]*>([\s\S]*?)<\/link>/i)?.[1]?.trim();
      const pubDate = block.match(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i)?.[1]?.trim() ||
        block.match(/<published[^>]*>([\s\S]*?)<\/published>/i)?.[1]?.trim();

      if (title) {
        items.push({
          title: title.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'),
          link: link ?? "",
          source: sourceName,
          pubDate,
        });
      }
    }

    return items;
  } catch {
    return [];
  }
}

export function createNewsTool(): AgentTool<typeof NewsParams> {
  return {
    name: "news",
    label: "Checking news",
    description:
      'Fetch latest news headlines. Categories: "tech" (Ars Technica, The Verge), "ai" (TechCrunch), "general" (NYT, BBC), "hacker_news". Returns headlines you can discuss on stream.',
    parameters: NewsParams,
    execute: async (
      toolCallId,
      params,
      signal?,
      onUpdate?
    ): Promise<AgentToolResult<void>> => {
      const count = Math.min(params.count ?? 5, 10);
      const category = params.category.toLowerCase();

      console.log(`[NEWS] Fetching ${count} ${category} headlines`);

      const feeds = RSS_FEEDS[category];
      if (!feeds) {
        return {
          content: [
            {
              type: "text",
              text: `Unknown category "${category}". Available: ${Object.keys(RSS_FEEDS).join(", ")}`,
            },
          ],
          details: undefined,
        };
      }

      try {
        // Fetch all feeds for this category in parallel
        const results = await Promise.all(
          feeds.map((f) => parseRSSFeed(f.url, f.name))
        );

        // Merge and sort by date (newest first)
        const allItems = results
          .flat()
          .sort((a, b) => {
            if (!a.pubDate || !b.pubDate) return 0;
            return new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime();
          })
          .slice(0, count);

        if (allItems.length === 0) {
          return {
            content: [{ type: "text", text: `No ${category} news available right now. Feeds might be down.` }],
            details: undefined,
          };
        }

        const lines = allItems.map((item, i) => {
          const age = item.pubDate ? getRelativeTime(new Date(item.pubDate)) : "";
          return `${i + 1}. [${item.source}] ${item.title}${age ? ` (${age})` : ""}`;
        });

        return {
          content: [
            {
              type: "text",
              text: `${category.toUpperCase()} news:\n${lines.join("\n")}`,
            },
          ],
          details: undefined,
        };
      } catch (err: any) {
        return {
          content: [{ type: "text", text: `News fetch error: ${err.message}` }],
          details: undefined,
        };
      }
    },
  };
}

function getRelativeTime(date: Date): string {
  const now = Date.now();
  const diff = now - date.getTime();
  const mins = Math.floor(diff / 60000);

  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
