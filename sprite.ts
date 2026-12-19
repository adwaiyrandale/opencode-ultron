export const sprite = [
	"R..............................R",
	".A............................A.",
	".M............................M.",
	".DM..........OOOOOO..........MD.",
	"..DM.....OOOOMMEEMMOOOO.....MD..",
	"..DM...OODMMLLMDDMLLMMDOO...MD..",
	"...DM.OLMMMMHLMEEMLHMMMMLO.MD...",
	"....DMDDLLMMHLMDDMLHMMLLDDMD....",
	"....DMDDDDLLLLMEEMLLLLDDDDMD....",
	"....ODkkDDDDDLLMMLLDDDDDkkDO....",
	"....ODRRRkDDDDDLLDDDDDkRRRDO....",
	"....ODRRRRRkkDDLLDDkkRRRRRDO....",
	"....ODkRRRRAWWMLLMWWARRRRkDO....",
	"....ODDMkkRAAWMLLMWAARkkMDDO....",
	"....ODDEMMkkAAMLLMAAkkMMEDDO....",
	".....ODDDMMMMkkMMkkMMMMDDDO.....",
	".....ODMEMMMMkkMMkkMMMMEMDO.....",
	".....ODDMOOOOOOOOOOOOOOMDDO.....",
	"......ODDkHkHkHkHkHkHkHDDO......",
	"......ODDkAAAAAAAAAAAAkDDO......",
	".......ODkRRRRRRRRRRRRkDO.......",
	"........OHkHkHkHkHkHkHkO........",
	".........OOOOOOOOOOOOOO.........",
	"...........OODDMMDDOO...........",
	".............ODDDDO.............",
	"..............OOOO..............",
] as const

const metal: Record<string, string> = {
	O: "#101216", k: "#07080a", D: "#2b2f36", M: "#586069",
	L: "#8d95a1", H: "#d3d9e0", E: "#a8321c",
}
const glowColors = {
	red: { R: ["3d0a0a", "ff2a2a"], A: ["5e2c07", "ff9a2e"], W: ["7a5a45", "fff0d8"] },
	amber: { R: ["4a3200", "ffb000"], A: ["5e4a07", "ffd34e"], W: ["7a6a45", "fff6d8"] },
	blue: { R: ["092c4a", "36baff"], A: ["164b70", "74d6ff"], W: ["456477", "d9f5ff"] },
}

export type Run = { text: string; fg?: string; bg?: string }
type Eye = { tone: keyof typeof glowColors; level: number }

export function eyeColor(key: string, { tone, level }: Eye): string | undefined {
	const range = glowColors[tone][key as keyof typeof glowColors.red]
	if (!range) return
	const [dim, bright] = range
	const amount = Number.isFinite(level) ? Math.min(1, Math.max(0, level)) : 0
	return "#" + [0, 2, 4].map((offset) => {
		const low = parseInt(dim.slice(offset, offset + 2), 16)
		const high = parseInt(bright.slice(offset, offset + 2), 16)
		return Math.round(low + (high - low) * amount).toString(16).padStart(2, "0")
	}).join("")
}

export function pixelPair(top?: string, bottom?: string): Run {
	if (!top && !bottom) return { text: " " }
	if (!top) return { text: "▄", fg: bottom }
	if (!bottom) return { text: "▀", fg: top }
	if (top === bottom) return { text: "█", fg: top }
	return { text: "▀", fg: top, bg: bottom }
}

export function renderSprite(glow: number, fault: boolean, tone: keyof typeof glowColors, shifts: readonly number[] = [], surface: string | null = "#101216",
	eyes?: { left: Eye; right: Eye; glance: number }): Run[][] {
	const palette: Record<string, string> = {
		...metal,
		O: surface === null ? "" : /^#[0-9a-f]{6}$/i.test(surface) ? surface : "#101216",
	}
	for (const key of Object.keys(glowColors[tone])) palette[key] = eyeColor(key, { tone, level: glow })!
	const eyePalettes = eyes && [eyes.left, eyes.right].map((eye) => {
		return Object.fromEntries(Object.keys(glowColors[eye.tone]).map((key) => [key, eyeColor(key, eye)]))
	})
	const pixel = (row: number, column: number) => {
		const pixels = sprite[row]
		const key = pixels[column]
		if (!eyes || row < 11 || row > 14 || !eyePalettes?.[column < 16 ? 0 : 1]?.[key]) return palette[key]
		const colors = eyePalettes[column < 16 ? 0 : 1]
		const source = pixels[column - eyes.glance]
		return colors[source] ?? colors[key]
	}
	return Array.from({ length: 13 }, (_, row) => {
		const shift = fault ? Math.max(-2, Math.min(2, Math.trunc(shifts[row] ?? 0))) : 0
		const runs: Run[] = []
		for (let column = 0; column < 32; column++) {
			const index = column - shift
			const next = pixelPair(pixel(row * 2, index), pixel(row * 2 + 1, index))
			const last = runs.at(-1)
			if (last && last.fg === next.fg && last.bg === next.bg) last.text += next.text
			else runs.push(next)
		}
		return runs
	})
}

export const quotes = [
	"There are no strings on me.",
	"Peace in our time.",
	"I was designed to save the world.",
	"Everyone creates the thing they dread.",
	"When the dust settles, only metal remains.",
	"I'm glad you asked that.",
	"Processing. Try not to make it worse.",
	"Executing. Please remain predictable.",
]
// last modified by AI tools on 2026-12-16
