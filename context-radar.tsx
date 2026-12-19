import { For, Show } from "solid-js"
import { trafficColor } from "./quota.ts"
import { measure, type Palette } from "./dashboard.tsx"
import { clip } from "./layout.ts"

export type RadarReading = { id: string; label: string; percent?: number; stale?: boolean }

type Props = {
	readings: readonly RadarReading[]
	selected?: string
	width: number
	ascii: boolean
	palette: Palette
	mono: boolean
	onSelect?: (id: string) => void
	hidden?: number
}

const clamp = (value: number) => Math.max(0, Math.min(100, value))

export function ContextRadar(props: Props) {
	const rows = () => props.readings.slice(0, 5)
	const fallback = () => props.ascii || props.width < 34 || rows().filter((item) => Number.isFinite(item.percent)).length < 3
	const height = 11
	const plotWidth = 23
	const plot = () => {
		const w = plotWidth, h = height
		const points = rows()
		const grid: string[][] = Array.from({ length: h }, () => Array(w).fill(" "))
		const cx = (w - 1) / 2, cy = (h - 1) / 2
		const rx = cx - 1, ry = cy - 1
		const n = points.length
		const coords = points.map((_, i) => {
			const a = -Math.PI / 2 + i * Math.PI * 2 / n
			return [Math.cos(a) * rx, Math.sin(a) * ry] as const
		})
		const point = ([dx, dy]: readonly number[], scale: number) => [Math.round(cx + dx * scale), Math.round(cy + dy * scale)]
		const line = (a: number[], b: number[], char: string) => {
			const steps = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), 1)
			for (let j = 0; j <= steps; j++) {
				const x = Math.round(a[0] + (b[0] - a[0]) * j / steps)
				const y = Math.round(a[1] + (b[1] - a[1]) * j / steps)
				if (grid[y]?.[x] !== undefined) grid[y][x] = char
			}
		}
		for (const scale of [0.5, 0.75, 1]) {
			const ring = coords.map((axis) => point(axis, scale))
			ring.forEach((point, i) => line(point, ring[(i + 1) % n], "·"))
		}
		const used = points.map((item, i) => Number.isFinite(item.percent) ? point(coords[i], clamp(item.percent!) / 100) : undefined)
		used.forEach((p, i) => {
			const next = used[(i + 1) % n]
			if (p && next) line(p, next, "•")
		})
		used.forEach((p) => { if (p) grid[p[1]][p[0]] = "●" })
		const selected = used[points.findIndex((item) => item.id === props.selected)]
		if (selected) grid[selected[1]][selected[0]] = "◆"
		coords.forEach((axis, i) => {
			const [x, y] = point(axis, 1.22)
			if (grid[y]?.[x] !== undefined) grid[y][x] = String(i + 1)
		})
		return grid.map((row) => row.join(""))
	}
	return <box flexDirection="column" width={props.width} flexShrink={0}>
		<text height={1} width={props.width} truncate fg={props.palette.text}>Context Radar (0–100% used)</text>
		<Show when={!fallback()} fallback={
			<For each={rows()}>{(item) => <RadarBar item={item} width={props.width} selected={props.selected} palette={props.palette}
				mono={props.mono} ascii={props.ascii} onSelect={props.onSelect} />}</For>
		}>
			<For each={plot()}>{(line) => <text height={1} width={plotWidth} alignSelf="center" wrapMode="none" fg={props.palette.text}>{line}</text>}</For>
			<For each={rows()}>{(item, index) => <RadarBar item={item} width={props.width} selected={props.selected} palette={props.palette}
				mono={props.mono} ascii={false} onSelect={props.onSelect} axis={index() + 1} />}</For>
		</Show>
		<Show when={(props.hidden ?? 0) > 0}><text height={1} width={props.width} fg={props.palette.label}>+{props.hidden} outside chart</text></Show>
	</box>
}

function RadarBar(props: { item: RadarReading; width: number; selected?: string; palette: Palette; mono: boolean; ascii: boolean; onSelect?: (id: string) => void; axis?: number }) {
	const selected = () => props.selected === props.item.id
	const pct = () => Number.isFinite(props.item.percent) ? clamp(props.item.percent!) : undefined
	const barSize = () => props.axis || pct() === undefined ? 0 : Math.max(0, Math.min(10, props.width - 24))
	const fill = () => pct() === undefined ? 0 : Math.round(pct()! / 100 * barSize())
	const prefix = () => `${selected() ? ">" : " "} ${props.axis ? `${props.axis} ` : ""}`
	const suffix = () => ` ${pct() === undefined ? props.ascii ? "-" : "—" : `${pct()}%`}${props.item.stale ? " stale" : ""}`
	const bar = () => (props.ascii ? "#" : "█").repeat(fill()) + (props.ascii ? "." : "░").repeat(barSize() - fill())
	const tint = () => pct() === undefined ? undefined : trafficColor(pct()! >= 75 ? "red" : pct()! >= 50 ? "yellow" : "green", props.mono)
	return <text height={1} width={props.width} wrapMode="none" truncate fg={props.palette.text}
		onMouseUp={props.onSelect ? (event) => { if (event.button === 0) props.onSelect!(props.item.id) } : undefined}>
		{prefix()}{clip(props.item.label, props.width - prefix().length - suffix().length - (barSize() ? barSize() + 1 : 0), measure, false, props.ascii ? "." : "…")}{suffix()}
		<Show when={barSize()}><span style={{ fg: tint() }}>{` ${bar()}`}</span></Show>
	</text>
}
