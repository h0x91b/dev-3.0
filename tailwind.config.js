// Every rung multiplies by --dev3-text-scale, which only the dev3 conversation sets
// (src/mainview/harness/chat-text-size.ts). Unset, it is 1: the app renders as before.
const scaled = (size) => `calc(${size} * var(--dev3-text-scale, 1))`;

/** @type {import('tailwindcss').Config} */
export default {
	content: [
		"./src/mainview/**/*.{html,js,ts,jsx,tsx}",
		"./node_modules/streamdown/dist/*.js",
	],
	theme: {
		extend: {
			// Closed type scale — arbitrary text-[…] sizes are banned (they carry
			// no line-height and defeat mobile-dense-factor px-pinning).
			// px-pinned rungs (nano, dense) are immune to MOBILE_DENSE_FACTOR
			// root-font scaling, mirroring the 44px touch-target pattern in index.css.
			fontSize: {
				// ── sub-floor (px-pinned, decorative only) ──────────────────
				nano:      [scaled("9px"),       { lineHeight: "1.4" }], // purely decorative; carries meaning → use dense
				dense:     [scaled("10px"),      { lineHeight: "1.4" }], // dense chrome floor, px-pinned
				// ── rem-based rungs (scale with root font) ──────────────────
				micro:     [scaled("0.6875rem"), { lineHeight: "1.4" }], // 11px – compact meta
				xs:        [scaled("0.75rem"),   { lineHeight: scaled("1rem") }], // 12px (Tailwind default)
				"sm-plus": [scaled("0.8125rem"), { lineHeight: "1.5" }], // 13px – between xs and sm
				sm:        [scaled("0.875rem"),  { lineHeight: scaled("1.25rem") }], // 14px (Tailwind default)
				"base-sm": [scaled("0.95rem"),   { lineHeight: "1.5" }], // 15px – between sm and base
				chat:      [scaled("0.9375rem"), { lineHeight: "1.6" }], // 15px – dev3 conversation prose, monospace
				base:      [scaled("1rem"),      { lineHeight: scaled("1.5rem") }], // 16px (Tailwind default)
				"base-lg": [scaled("1.0625rem"), { lineHeight: "1.5" }], // 17px – between base and lg
				lg:        [scaled("1.125rem"),  { lineHeight: scaled("1.75rem") }], // 18px (Tailwind default)
				xl:        [scaled("1.25rem"),   { lineHeight: scaled("1.75rem") }], // 20px (Tailwind default)
				"xl-sm":   [scaled("1.375rem"),  { lineHeight: "1.3" }], // 22px – between xl and 2xl
				"2xl":     [scaled("1.5rem"),    { lineHeight: scaled("2rem") }], // 24px (Tailwind default)
				"3xl":     [scaled("1.875rem"),  { lineHeight: scaled("2.25rem") }], // 30px (Tailwind default)
			},
			// Off-scale modifiers compile to nothing in v3 — extend here, never snap
			// silently. Guarded by tailwind-opacity-scale.test.ts.
			opacity: { 8: "0.08", 12: "0.12" },
			fontFamily: {
				// The user's chosen monospace font, so `font-mono` text — branch names,
				// paths, seq numbers, script editors — matches the terminal. The variable
				// is written by terminal-font.ts; index.css holds the default so a first
				// paint before the bootstrap runs is still the historical stack.
				// Nerd Font ICONS deliberately do NOT go through this: they pin
				// 'JetBrainsMono Nerd Font Mono' inline, because a glyph asset is not
				// typography the user picked.
				mono: ["var(--dev3-mono-stack)"],
			},
			// `base` is deliberately NOT in `colors`: that would also emit a
			// `.text-base` COLOR utility, which collides with Tailwind's built-in
			// `text-base` FONT-SIZE utility and silently paints icons and headings
			// in the page background colour. Register the surface only where it is
			// actually used. Never move `base` back into `colors`.
			backgroundColor: {
				base: "rgb(var(--surface-base) / <alpha-value>)",
				// Unblurred glass fills over the app gradient; they carry their own alpha.
				"glass-panel": "var(--glass-panel)",
				"glass-card": "var(--glass-page-card)",
				"glass-card-hover": "var(--glass-page-card-hover)",
			},
			ringColor: { base: "rgb(var(--surface-base) / <alpha-value>)" },
			ringOffsetColor: { base: "rgb(var(--surface-base) / <alpha-value>)" },
			colors: {
				// Streamdown's semantic utility names mapped onto dev3 tokens.
				background: "rgb(var(--surface-base) / <alpha-value>)",
				foreground: "rgb(var(--text-primary) / <alpha-value>)",
				border: "rgb(var(--border-default) / <alpha-value>)",
				sidebar: "rgb(var(--surface-raised) / <alpha-value>)",
				muted: {
					DEFAULT: "rgb(var(--surface-elevated) / <alpha-value>)",
					foreground: "rgb(var(--text-tertiary) / <alpha-value>)",
				},
				primary: {
					DEFAULT: "rgb(var(--accent) / <alpha-value>)",
					foreground: "rgb(var(--surface-base) / <alpha-value>)",
				},
				// Knocked-out ink for text sitting on a solid accent/success fill —
				// the base surface colour under a name that cannot collide with the
				// `text-base` font-size rung.
				"base-ink": "rgb(var(--surface-base) / <alpha-value>)",
				raised: "rgb(var(--surface-raised) / <alpha-value>)",
				"raised-hover": "rgb(var(--surface-raised-hover) / <alpha-value>)",
				elevated: "rgb(var(--surface-elevated) / <alpha-value>)",
				"elevated-hover": "rgb(var(--surface-elevated-hover) / <alpha-value>)",
				overlay: "rgb(var(--surface-overlay) / <alpha-value>)",
				"overlay-hover": "rgb(var(--surface-overlay-hover) / <alpha-value>)",
				fg: "rgb(var(--text-primary) / <alpha-value>)",
				"fg-2": "rgb(var(--text-secondary) / <alpha-value>)",
				"fg-3": "rgb(var(--text-tertiary) / <alpha-value>)",
				"fg-muted": "rgb(var(--text-muted) / <alpha-value>)",
				"role-neutral": "rgb(var(--role-neutral) / <alpha-value>)",
				edge: "rgb(var(--border-default) / <alpha-value>)",
				"edge-active": "rgb(var(--border-active) / <alpha-value>)",
				accent: {
					DEFAULT: "rgb(var(--accent) / <alpha-value>)",
					hover: "rgb(var(--accent-hover) / <alpha-value>)",
					emphasis: "rgb(var(--accent-emphasis) / <alpha-value>)",
					fill: "rgb(var(--accent-fill) / <alpha-value>)",
					"fill-hover": "rgb(var(--accent-fill-hover) / <alpha-value>)",
				},
				danger: {
					DEFAULT: "rgb(var(--danger) / <alpha-value>)",
					strong: "rgb(var(--danger-strong) / <alpha-value>)",
					fill: "rgb(var(--danger-fill) / <alpha-value>)",
					"fill-hover": "rgb(var(--danger-fill-hover) / <alpha-value>)",
				},
				"danger-strong": "rgb(var(--danger-strong) / <alpha-value>)",
				"success-strong": "rgb(var(--success-strong) / <alpha-value>)",
				warning: {
					DEFAULT: "rgb(var(--warning) / <alpha-value>)",
					strong: "rgb(var(--warning-strong) / <alpha-value>)",
					fill: "rgb(var(--warning-fill) / <alpha-value>)",
					"fill-hover": "rgb(var(--warning-fill-hover) / <alpha-value>)",
				},
				"warning-strong": "rgb(var(--warning-strong) / <alpha-value>)",
				agent: "rgb(var(--agent) / <alpha-value>)",
				profile: "rgb(var(--profile) / <alpha-value>)",
				role: {
					user: "rgb(var(--role-user) / <alpha-value>)",
					coordinator: "rgb(var(--role-coordinator) / <alpha-value>)",
					agent: "rgb(var(--role-agent) / <alpha-value>)",
				},
				"pr-merged": "rgb(var(--pr-merged) / <alpha-value>)",
				syntax: {
					keyword: "rgb(var(--syntax-keyword) / <alpha-value>)",
					string: "rgb(var(--syntax-string) / <alpha-value>)",
					comment: "rgb(var(--syntax-comment) / <alpha-value>)",
					number: "rgb(var(--syntax-number) / <alpha-value>)",
					function: "rgb(var(--syntax-function) / <alpha-value>)",
					type: "rgb(var(--syntax-type) / <alpha-value>)",
				},
				favorite: "rgb(var(--favorite) / <alpha-value>)",
				awake: {
					DEFAULT: "rgb(var(--awake) / <alpha-value>)",
					hover: "rgb(var(--awake-hover) / <alpha-value>)",
				},
				success: {
					DEFAULT: "rgb(var(--success) / <alpha-value>)",
					hover: "rgb(var(--success-hover) / <alpha-value>)",
					fill: "rgb(var(--success-fill) / <alpha-value>)",
					"fill-hover": "rgb(var(--success-fill-hover) / <alpha-value>)",
				},
				hint: {
					DEFAULT: "rgb(var(--hint-bg) / <alpha-value>)",
					fg: "rgb(var(--hint-fg) / <alpha-value>)",
					border: "rgb(var(--hint-border) / <alpha-value>)",
					typed: "rgb(var(--hint-typed) / <alpha-value>)",
				},
				"stat-gold": "rgb(var(--stat-gold) / <alpha-value>)",
				"stat-fire": "rgb(var(--stat-fire) / <alpha-value>)",
			},
			boxShadow: {
				// Theme-aware card lift: neutral black in dark, soft blue-grey in light
				"card-hover": "var(--shadow-card-hover)",
				// Floating layer: tooltips, hover cards, help cards. See --shadow-popover.
				popover: "var(--shadow-popover)",
			},
			keyframes: {
				"slide-in-right": {
					"0%": { transform: "translateX(100%)", opacity: "0" },
					"100%": { transform: "translateX(0)", opacity: "1" },
				},
				"rail-flow": {
					"0%": { transform: "translateY(-120%)" },
					"100%": { transform: "translateY(220%)" },
				},
				// Sticky action bars entering from the bottom edge of a pane.
				"slide-up": {
					"0%": { transform: "translateY(0.5rem)", opacity: "0" },
					"100%": { transform: "translateY(0)", opacity: "1" },
				},
				// The undiscovered help button. Long cycle, mostly at rest: it has to
				// be findable without competing with the work on the screen.
				"help-attractor": {
					"0%, 70%, 100%": { boxShadow: "0 0 0 0 rgb(var(--accent) / 0.35)" },
					"85%": { boxShadow: "0 0 0 0.35rem rgb(var(--accent) / 0)" },
				},
			},
			animation: {
				"slide-in-right": "slide-in-right 0.3s ease-out",
				"rail-flow": "rail-flow 2s ease-in-out infinite",
				"slide-up": "slide-up 0.18s ease-out",
				"help-attractor": "help-attractor 3.2s ease-out infinite",
			},
		},
	},
	plugins: [],
};
