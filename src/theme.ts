export const colors = {
  // Brand — matches logos/chapp-app-icon.svg
  primary: '#5856D6',
  primaryPressed: '#4745C4',
  primarySoft: '#EEEDFB',
  primarySoftBorder: '#D8D7F6',

  // Neutrals
  background: '#F7F8FC',
  surface: '#FFFFFF',
  border: '#E6E9F0',
  borderStrong: '#D3D9E4',

  // Text
  textPrimary: '#0F172A',
  textSecondary: '#5B6472',
  textMuted: '#98A1B2',
  textOnPrimary: '#FFFFFF',

  // Feedback
  success: '#16A34A',
  successSoft: '#EAF7EF',
  danger: '#DC2626',
  dangerSoft: '#FDECEC',

  // Chat bubbles
  bubbleSent: '#5856D6',
  bubbleReceived: '#FFFFFF',
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
};

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  full: 999,
};

export const typography = {
  title: { fontSize: 28, fontWeight: '700' as const, color: colors.textPrimary, letterSpacing: -0.5 },
  heading: { fontSize: 20, fontWeight: '700' as const, color: colors.textPrimary, letterSpacing: -0.3 },
  subheading: { fontSize: 16, fontWeight: '600' as const, color: colors.textPrimary },
  body: { fontSize: 15, fontWeight: '400' as const, color: colors.textPrimary },
  caption: { fontSize: 13, fontWeight: '400' as const, color: colors.textSecondary },
  small: { fontSize: 12, fontWeight: '400' as const, color: colors.textMuted },
};

export const shadow = {
  card: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.06,
    shadowRadius: 8,
    elevation: 2,
  },
  floating: {
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 16,
    elevation: 8,
  },
};

/** Deterministic pastel avatar color per username. */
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
