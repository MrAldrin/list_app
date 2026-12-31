import { browserStorage } from '#lib/ui/browser-storage.ts';

export type Theme = 'light' | 'dark';

/** Keep the original key so existing browsers retain their choice. */
export const THEME_KEY = 'listapp_theme';

/** The saved choice, or null when nothing (or something unknown) is saved. */
export function savedTheme(storage = browserStorage()): Theme | null {
	try {
		const value = storage?.getItem(THEME_KEY);
		return value === 'dark' || value === 'light' ? value : null;
	} catch {
		return null;
	}
}

/** A saved choice wins; without one the page follows the phone or computer. */
export function effectiveTheme(saved: Theme | null, systemDark: boolean): Theme {
	return saved ?? (systemDark ? 'dark' : 'light');
}

/** Saves the choice; false when this browser cannot (storage blocked or full). */
export function saveTheme(theme: Theme, storage = browserStorage()): boolean {
	try {
		if (!storage) return false;
		storage.setItem(THEME_KEY, theme);
		return true;
	} catch {
		return false;
	}
}

/** The other one: what the toggle button switches to. */
export function otherTheme(theme: Theme): Theme {
	return theme === 'dark' ? 'light' : 'dark';
}

// Color themes (palettes): which colors light and dark mode use. Saved per
// browser next to the mode, under its own key.

/** One ready-made color theme. `id` is its `data-palette` value in `app.css`. */
export type Palette = {
	id: string;
	name: string;
	/** Where the colors come from, and under which license. */
	source: string;
	license: string;
	/** Background, surface, text, primary, danger, warning and success. */
	swatches: Record<Theme, readonly string[]>;
};

/**
 * The menu's color themes, in menu order. The first is the default. Step 2
 * (a custom theme) adds an entry here and its own colors.
 */
export const PALETTES: readonly Palette[] = [
	{
		id: 'classic',
		swatches: {
			light: ['#f4f5f7', '#ffffff', '#1f2933', '#2563eb', '#c62828', '#b45309', '#2e7d32'],
			dark: ['#111418', '#1c2128', '#e6e9ee', '#5b8def', '#ef5350', '#f0a04b', '#66bb6a']
		},
		name: 'Classic',
		source: 'This app',
		license: 'Project'
	},
	{
		id: 'nord',
		swatches: {
			light: ['#eceff4', '#ffffff', '#2e3440', '#506e92', '#a4535b', '#925e4e', '#607053'],
			dark: ['#2e3440', '#3b4252', '#eceff4', '#88c0d0', '#d9a0a6', '#ebcb8b', '#a3be8c']
		},
		name: 'Nord',
		source: 'https://www.nordtheme.com',
		license: 'MIT'
	},
	{
		id: 'solarized',
		swatches: {
			light: ['#fdf6e3', '#eee8d5', '#073642', '#1e6ca4', '#c42d2a', '#b34213', '#606e00'],
			dark: ['#002b36', '#073642', '#eee8d5', '#4da0da', '#e87876', '#bc9417', '#90a217']
		},
		name: 'Solarized',
		source: 'https://ethanschoonover.com/solarized',
		license: 'MIT'
	},
	{
		id: 'gruvbox',
		swatches: {
			light: ['#fbf1c7', '#f9f5d7', '#3c3836', '#076678', '#9d0006', '#af3a03', '#746f0d'],
			dark: ['#282828', '#3c3836', '#ebdbb2', '#89aa9d', '#fc7c6d', '#fabd2f', '#b8bb26']
		},
		name: 'Gruvbox',
		source: 'https://github.com/morhetz/gruvbox',
		license: 'MIT'
	},
	{
		id: 'catppuccin',
		swatches: {
			light: ['#eff1f5', '#ffffff', '#4c4f69', '#1d63ee', '#d20f39', '#b94908', '#317b21'],
			dark: ['#1e1e2e', '#313244', '#cdd6f4', '#89b4fa', '#f38ba8', '#fab387', '#a6e3a1']
		},
		name: 'Catppuccin',
		source: 'https://catppuccin.com/palette',
		license: 'MIT'
	},
	{
		id: 'rosepine',
		swatches: {
			light: ['#faf4ed', '#fffaf3', '#575279', '#286983', '#a2596e', '#966421', '#45767f'],
			dark: ['#191724', '#1f1d2e', '#e0def4', '#c4a7e7', '#eb6f92', '#f6c177', '#9ccfd8']
		},
		name: 'Rosé Pine',
		source: 'https://rosepinetheme.com/palette',
		license: 'MIT'
	}
];

export const DEFAULT_PALETTE = PALETTES[0].id;

export const PALETTE_KEY = 'listapp_palette';

/** The saved color theme, or the default when nothing (or something unknown) is saved. */
export function savedPalette(storage = browserStorage()): string {
	try {
		const value = storage?.getItem(PALETTE_KEY);
		return PALETTES.some((palette) => palette.id === value) ? (value as string) : DEFAULT_PALETTE;
	} catch {
		return DEFAULT_PALETTE;
	}
}

/** Saves the color theme; false when this browser cannot. */
export function savePalette(id: string, storage = browserStorage()): boolean {
	try {
		if (!storage) return false;
		storage.setItem(PALETTE_KEY, id);
		return true;
	} catch {
		return false;
	}
}
