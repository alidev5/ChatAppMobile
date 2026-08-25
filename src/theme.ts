export type ColorTokens = {
  primary: string;
  primaryPressed: string;
  primarySoft: string;
  primarySoftBorder: string;

  background: string;
  surface: string;
  surfaceLow: string;
  chatWash: string;
  composer: string;
  border: string;
  borderStrong: string;

  textPrimary: string;
  textSecondary: string;
  textMuted: string;
  textOnPrimary: string;

  success: string;
  successSoft: string;
  warning: string;
  warningSoft: string;
  danger: string;
  dangerSoft: string;

  bubbleSent: string;
  bubbleReceived: string;
  e2eChip: string;
  e2eChipText: string;
  dayChip: string;
  tickSeen: string;
};

/** Light theme — current chapp look. */
export const lightColors: ColorTokens = {
  primary: '#5856D6',
  primaryPressed: '#4338CA',
  primarySoft: '#EEEDFB',
  primarySoftBorder: '#D8D7F6',

  background: '#F7F5FC',
  surface: '#FFFFFF',
  surfaceLow: '#F5F2FD',
  chatWash: '#F3F0FA',
  composer: '#FFFFFF',
  border: '#E7E8EF',
  borderStrong: '#D4D6E0',

  textPrimary: '#101828',
  textSecondary: '#5D6675',
  textMuted: '#98A0B3',
  textOnPrimary: '#FFFFFF',

  success: '#16A34A',
  successSoft: '#E8F7EE',
  warning: '#B45309',
  warningSoft: '#FEF6E7',
  danger: '#DC2626',
  dangerSoft: '#FDECEC',

  bubbleSent: '#5856D6',
  bubbleReceived: '#FFFFFF',
  e2eChip: '#F4EDD4',
  e2eChipText: '#6B5B2A',
  dayChip: 'rgba(255,255,255,0.72)',
  tickSeen: '#5856D6',
};

/**
 * WhatsApp-style charcoal dark — not OLED pure black.
 * Surfaces sit on #0B141A / #111B21 / #202C33.
 */
export const darkColors: ColorTokens = {
  primary: '#7B79EA',
  primaryPressed: '#6B69E0',
  primarySoft: '#1F2A44',
  primarySoftBorder: '#2C3654',

  background: '#0B141A',
  surface: '#111B21',
  surfaceLow: '#1A242C',
  chatWash: '#0B141A',
  composer: '#2A3942',
  border: '#2A3942',
  borderStrong: '#3B4A54',

  textPrimary: '#E9EDEF',
  textSecondary: '#8696A0',
  textMuted: '#667781',
  textOnPrimary: '#FFFFFF',

  success: '#00A884',
  successSoft: '#1A3324',
  warning: '#E9C46A',
  warningSoft: '#3A3420',
  danger: '#F87171',
  dangerSoft: '#3A1F1F',

  bubbleSent: '#5856D6',
  bubbleReceived: '#202C33',
  e2eChip: '#2A2618',
  e2eChipText: '#D1C48A',
  dayChip: 'rgba(32,44,51,0.92)',
  tickSeen: '#53BDEB',
};

/** Default export for files that have not switched to useColors yet. */
export const colors = lightColors;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

export const radius = {
  sm: 10,
  md: 14,
  lg: 18,
  xl: 26,
  full: 999,
};

export function makeTypography(c: ColorTokens) {
  return {
    title: { fontSize: 30, fontWeight: '700' as const, color: c.textPrimary, letterSpacing: -0.8 },
    heading: { fontSize: 20, fontWeight: '700' as const, color: c.textPrimary, letterSpacing: -0.4 },
    subheading: { fontSize: 16, fontWeight: '600' as const, color: c.textPrimary, letterSpacing: -0.2 },
    body: { fontSize: 15, fontWeight: '400' as const, color: c.textPrimary },
    caption: { fontSize: 13, fontWeight: '400' as const, color: c.textSecondary },
    small: { fontSize: 12, fontWeight: '400' as const, color: c.textMuted },
  };
}

export const typography = makeTypography(lightColors);

export function makeShadow(dark: boolean) {
  return {
    card: {
      shadowColor: dark ? '#000000' : '#101828',
      shadowOffset: { width: 0, height: 1 },
      shadowOpacity: dark ? 0.28 : 0.04,
      shadowRadius: 6,
      elevation: 1,
    },
    floating: {
      shadowColor: dark ? '#000000' : '#101828',
      shadowOffset: { width: 0, height: 8 },
      shadowOpacity: dark ? 0.4 : 0.08,
      shadowRadius: 20,
      elevation: 6,
    },
  };
}

export const shadow = makeShadow(false);

const AVATAR_PALETTE = [
  '#6366F1',
  '#0EA5E9',
  '#10B981',
  '#F59E0B',
  '#EF4444',
  '#8B5CF6',
  '#EC4899',
  '#14B8A6',
];

export function avatarColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length];
}
