/**
 * Central asset manifest (K-4). Maps are purely cosmetic (PRD §10): swapping a theme here changes
 * background, table surface/edge, seat style and ambient layer without touching game code.
 * `bgDesktop`/`bgMobile`/`table`/`seat` may be a local /assets path or an external URL on the allowlist.
 */
export interface MapTheme {
  id: "neon_arcade" | "wild_west" | "tropical_beach" | "royal_castle";
  label: string;
  /** CSS custom properties applied on the table wrapper */
  vars: Record<string, string>;
  ambient: "neon" | "dust" | "waves" | "torch";
  assets: { bgDesktop?: string; bgMobile?: string; table?: string; seat?: string; ambientLayer?: string };
}

export const MAPS: Record<MapTheme["id"], MapTheme> = {
  neon_arcade: {
    id: "neon_arcade",
    label: "Cyberpunk City",
    ambient: "neon",
    vars: { "--bg": "linear-gradient(160deg,#0b1030,#1a0f3d)", "--table": "#12162e", "--table-edge": "#ff2bd6", "--seat": "#1c2250", "--seat-edge": "#26e6ff", "--ink": "#f4f6ff" },
    assets: {},
  },
  wild_west: {
    id: "wild_west",
    label: "Wild West",
    ambient: "dust",
    vars: { "--bg": "linear-gradient(180deg,#f7cf94,#e8a05e 58%,#c97b40)", "--table": "#7b4b25", "--table-edge": "#4a2a12", "--seat": "#b8612f", "--seat-edge": "#6e3317", "--ink": "#2b1608" },
    assets: {},
  },
  tropical_beach: {
    id: "tropical_beach",
    label: "Pirate Island",
    ambient: "waves",
    vars: { "--bg": "linear-gradient(180deg,#8fe3d9,#f2dfae)", "--table": "#b88a52", "--table-edge": "#7a5a2e", "--seat": "#2fa7a0", "--seat-edge": "#1c6d69", "--ink": "#0e3b38" },
    assets: {},
  },
  royal_castle: {
    id: "royal_castle",
    label: "Medieval Kingdom",
    ambient: "torch",
    vars: { "--bg": "linear-gradient(160deg,#3a0f1a,#1d1015)", "--table": "#5a1424", "--table-edge": "#e0b44a", "--seat": "#7a1f33", "--seat-edge": "#e0b44a", "--ink": "#fbefd0" },
    assets: {},
  },
};

export const MAP_LIST = Object.values(MAPS);

/** SEC-8 / AC-51: external asset URLs are accepted only for allowlisted hosts (https). */
export function isAllowedAssetUrl(url: string): boolean {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  try {
    const u = new URL(url);
    const hosts = (process.env.NEXT_PUBLIC_ASSET_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
    return u.protocol === "https:" && hosts.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Optional per-card image override: card art lives under public/assets/cards/<color>-<kind>[-<value>].webp */
export const CARD_ART_BASE: string | null = null; // set to "/assets/cards" once art exists
