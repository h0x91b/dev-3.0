// ── Nerd Font glyphs ───────────────────────────────────────────────
// Using nf-fa-* (FontAwesome) codepoints across the board — they are 4-hex
// U+F0xx values present in every Nerd Font bundle. Earlier we tried some
// nf-md-* codepoints (harddisk U+F02C9 in particular) that rendered as the
// wrong glyph in the bundled JetBrainsMono NF build; sticking to nf-fa
// avoids that kind of surprise.
export const NF = {
	chevronRight: "\uF054",   // nf-fa-chevron_right
	chevronDown: "\uF078",    // nf-fa-chevron_down
	folderClosed: "\uF07B",   // nf-fa-folder
	folderOpen: "\uF07C",     // nf-fa-folder_open
	home: "\uF015",           // nf-fa-home
	desktop: "\uF108",        // nf-fa-desktop
	documents: "\uF0F6",      // nf-fa-file_text_o
	downloads: "\uF019",      // nf-fa-download
	hardDrive: "\uF0A0",      // nf-fa-hdd_o
	clock: "\uF017",          // nf-fa-clock_o
	filter: "\uF0B0",         // nf-fa-filter
	close: "\uF00D",          // nf-fa-times
	loading: "\uF1CE",        // nf-fa-circle_o_notch (spinning)
	file: "\uF016",           // nf-fa-file_o
	archive: "\uF1C6",        // nf-fa-file_archive_o
	eye: "\uF06E",            // nf-fa-eye
	eyeSlash: "\uF070",       // nf-fa-eye_slash
	puzzle: "\uF12E",         // nf-fa-puzzle_piece
	warning: "\uF071",        // nf-fa-warning
	columns: "\uF0DB",        // nf-fa-columns
	keyboard: "\uF11C",       // nf-fa-keyboard_o
	comments: "\uF086",       // nf-fa-comments
	wrench: "\uF0AD",         // nf-fa-wrench
	plus: "\uF067",           // nf-fa-plus (safer than nf-md-folder_plus — see NF note above)
} as const;

const NF_FONT = "'JetBrainsMono Nerd Font Mono'";

interface GlyphProps {
	glyph: string;
	size?: string;
	color?: string;
	className?: string;
	title?: string;
	spin?: boolean;
}

export function Glyph({ glyph, size = "1rem", color, className = "", title, spin }: GlyphProps) {
	return (
		<span
			className={`inline-flex items-center justify-center leading-none flex-shrink-0 ${spin ? "animate-spin" : ""} ${className}`}
			style={{ fontFamily: NF_FONT, fontSize: size, width: size, height: size, color }}
			aria-hidden={title ? undefined : true}
			title={title}
		>
			{glyph}
		</span>
	);
}

export function FolderGlyph({ open }: { open: boolean }) {
	return <Glyph glyph={open ? NF.folderOpen : NF.folderClosed} size="1rem" color="#f6c653" />;
}
