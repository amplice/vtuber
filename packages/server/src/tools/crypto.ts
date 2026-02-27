// Crypto tool — check prices, trending coins, and market data via CoinGecko free API.

import { Type, type Static } from "@mariozechner/pi-ai";
import type { AgentTool, AgentToolResult } from "@mariozechner/pi-agent-core";

const CryptoParams = Type.Object({
  action: Type.String({
    description:
      'Action to perform: "price" (get price of coins), "trending" (top trending coins), "market" (top coins by market cap)',
  }),
  coins: Type.Optional(
    Type.String({
      description:
        'Comma-separated coin IDs for price action (e.g. "bitcoin,ethereum,solana"). Use CoinGecko IDs.',
    })
  ),
});

type CryptoParams = Static<typeof CryptoParams>;

const COINGECKO_BASE = "https://api.coingecko.com/api/v3";

async function fetchJSON(url: string): Promise<any> {
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`CoinGecko API error: ${res.status} ${res.statusText}`);
  }
  return res.json();
}

async function getPrices(coins: string): Promise<string> {
  const data = await fetchJSON(
    `${COINGECKO_BASE}/simple/price?ids=${coins}&vs_currencies=usd&include_24hr_change=true&include_market_cap=true`
  );

  const lines: string[] = [];
  for (const [id, info] of Object.entries(data) as [string, any][]) {
    const price = info.usd;
    const change = info.usd_24h_change;
    const mcap = info.usd_market_cap;
    const changeStr = change != null ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "N/A";
    const mcapStr = mcap != null ? `$${(mcap / 1e9).toFixed(2)}B` : "N/A";
    lines.push(`${id}: $${price.toLocaleString()} (24h: ${changeStr}, mcap: ${mcapStr})`);
  }
  return lines.join("\n") || "No data found.";
}

async function getTrending(): Promise<string> {
  const data = await fetchJSON(`${COINGECKO_BASE}/search/trending`);
  const coins = data.coins?.slice(0, 10) ?? [];

  if (coins.length === 0) return "No trending data available.";

  const lines = coins.map((c: any, i: number) => {
    const item = c.item;
    const price = item.data?.price ? `$${parseFloat(item.data.price).toFixed(6)}` : "N/A";
    const change = item.data?.price_change_percentage_24h?.usd;
    const changeStr = change != null ? `${change >= 0 ? "+" : ""}${change.toFixed(1)}%` : "";
    return `${i + 1}. ${item.name} (${item.symbol}) — ${price} ${changeStr}`;
  });

  return "Trending coins:\n" + lines.join("\n");
}

async function getMarket(): Promise<string> {
  const data = await fetchJSON(
    `${COINGECKO_BASE}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=15&page=1&sparkline=false`
  );

  const lines = data.map((c: any, i: number) => {
    const change = c.price_change_percentage_24h;
    const changeStr = change != null ? `${change >= 0 ? "+" : ""}${change.toFixed(2)}%` : "N/A";
    return `${i + 1}. ${c.name} (${c.symbol.toUpperCase()}) — $${c.current_price.toLocaleString()} (${changeStr})`;
  });

  return "Top 15 by market cap:\n" + lines.join("\n");
}

export function createCryptoTool(): AgentTool<typeof CryptoParams> {
  return {
    name: "crypto",
    label: "Checking crypto",
    description:
      'Check cryptocurrency prices and market data. Actions: "price" (specific coins), "trending" (what\'s hot), "market" (top 15 by market cap). Use this to check on Bitcoin, Ethereum, memecoins, etc.',
    parameters: CryptoParams,
    execute: async (
      toolCallId,
      params,
      signal?,
      onUpdate?
    ): Promise<AgentToolResult<void>> => {
      console.log(`[CRYPTO] Action: ${params.action}, coins: ${params.coins ?? "N/A"}`);

      try {
        let result: string;

        switch (params.action) {
          case "price":
            if (!params.coins) {
              result = "Please specify coins (e.g. bitcoin,ethereum,solana)";
            } else {
              result = await getPrices(params.coins);
            }
            break;
          case "trending":
            result = await getTrending();
            break;
          case "market":
            result = await getMarket();
            break;
          default:
            result = `Unknown action "${params.action}". Use: price, trending, or market.`;
        }

        return {
          content: [{ type: "text", text: result }],
          details: undefined,
        };
      } catch (err: any) {
        return {
          content: [{ type: "text", text: `Crypto API error: ${err.message}` }],
          details: undefined,
        };
      }
    },
  };
}
