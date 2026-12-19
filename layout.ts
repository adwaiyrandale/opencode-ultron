export type Mode = "minimal" | "narrow" | "short" | "compact" | "full"

export function layout(width: number, height: number, columns: number, rows: number, chatFits = true): Mode {
	if (height < 18 || columns < 60 || rows < 18) return "minimal"
	if (width < 28 || !chatFits) return "narrow"
	if (width >= 36 && height >= 54) return "full"
	if (height < 30) return "short"
	return "compact"
}

const controls = /[\p{Cc}\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/gu
const ansi = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))|\u009b[0-?]*[ -/]*[@-~]/g
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" })

export function display(value: string, details = false): string {
	const bounded = value.slice(0, 8192)
	if (details) return bounded.replace(/\\/g, "\\\\").replace(controls, (character) =>
		`\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`)
	return bounded.replace(ansi, "").replace(controls, " ")
}

export function clip(value: string, cells: number, measure: (value: string) => number, middle = false, ellipsis = "…"): string {
	const text = display(value)
	if (cells <= 0) return ""
	if (measure(text) <= cells) return text
	const budget = cells - measure(ellipsis)
	if (budget < 0) return ""
	const chunks = Array.from(segmenter.segment(text), ({ segment }) => segment)
	let prefix = ""
	let suffix = ""
	let left = 0
	let right = chunks.length - 1
	for (let remaining = budget; remaining > 0 && left <= right;) {
		const tail = middle && measure(suffix) < measure(prefix)
		const chunk = chunks[tail ? right-- : left++]
		const width = measure(chunk)
		if (width > remaining) break
		remaining -= width
		if (tail) suffix = chunk + suffix
		else prefix += chunk
	}
	return prefix + ellipsis + suffix
}
// last modified by AI tools on 2026-12-16
