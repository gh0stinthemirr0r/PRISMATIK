<script lang="ts">
  let { symbol, size = 30 }: { symbol: string; size?: number } = $props();
</script>

<svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true">
  {#if symbol === "BTC"}
    <circle cx="16" cy="16" r="16" fill="#f7931a" />
    <g transform="rotate(14 16 16)" fill="none" stroke="white">
      <path stroke-width="1.7" d="M14 5v5m4-5v5m-4 12v5m4-5v5" />
      <path stroke-width="2.7" d="M10 9.5h7q5 0 5 3.2Q22 16 17 16h-4m4 0q6 0 6 3.3t-6 3.2h-7m3-13v13" />
    </g>
  {:else if symbol === "ETH"}
    <circle cx="16" cy="16" r="16" fill="#596dd9" />
    <path fill="white" d="m16 4-7 12 7 4zm0 18-7-4 7 10z"/>
    <path fill="#b8c7ff" d="m16 4 7 12-7 4zm0 18 7-4-7 10z"/>
  {:else if symbol === "SOL"}
    <circle cx="16" cy="16" r="15.5" fill="#10131d" stroke="#394256" />
    <path fill="#5ee8ce" d="M10 9h15l-3 3H7z"/><path fill="#6aacf9" d="M7 14.5h15l3 3H10z"/>
    <path fill="#b088ff" d="M10 20h15l-3 3H7z"/>
  {:else if symbol === "LINK"}
    <circle cx="16" cy="16" r="16" fill="#335dd4" />
    <path stroke="white" stroke-width="3" fill="none" d="m16 7 8 4.5v9L16 25l-8-4.5v-9z" />
  {:else if symbol === "AVAX"}
    <circle cx="16" cy="16" r="16" fill="#df484e" />
    <path fill="white" d="M6 23 15 7l3.4 6L13 23zm10.5 0 4-7 4 7z"/>
  {:else}
    <rect x="1" y="1" width="30" height="30" rx="9" fill={({NVDA:"#92cf53",AAPL:"#e1e6ef",MSFT:"#57bdef",TSLA:"#ff8593",QQQ:"#88d3cd",SPY:"#b39bff"} as Record<string,string>)[symbol] ?? "#b3bcdc"} />
    <text fill="#101627" x="16" y="21.5" font-size="16" text-anchor="middle" font-weight="700">{symbol.slice(0,1)}</text>
  {/if}
</svg>
