export interface FooterOptions {
  input: boolean;
  output: boolean;
  cacheRead: boolean;
  cacheWrite: boolean;
  cacheHit: boolean;
  cost: boolean;
  context: boolean;
  provider: boolean;
  thinking: boolean;
}

export const defaultFooterOptions: FooterOptions = {
  input: true,
  output: true,
  cacheRead: true,
  cacheWrite: true,
  cacheHit: true,
  cost: false,
  context: true,
  provider: true,
  thinking: true,
};

export function formatTokens(count: number): string {
  if (count < 1000) return count.toString();
  if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  return `${Math.round(count / 1_000_000)}M`;
}

export const cacheHitPart = (hit: number) => `CH${hit.toFixed(1).padStart(5)}%`;
