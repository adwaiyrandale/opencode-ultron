export function natural(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined
}

export function repeat(text: string, count: number): string {
	return text.repeat(Math.min(200, Math.floor(natural(count) ?? 0)))
}

export function sparkline(values: readonly (number | undefined)[], max?: number, ascii = false): string {
	const glyphs = ascii ? "_.-:=+*#" : "▁▂▃▄▅▆▇█"
	const highest = natural(max) ?? Math.max(0, ...values.map((value) => natural(value) ?? 0))
	return values.map((value) => {
		const amount = natural(value)
		return amount === undefined ? " " : glyphs[highest ? Math.min(7, Math.round(amount / highest * 7)) : 0]
	}).join("")
}

export function duration(ms: number): string {
	const seconds = Math.floor((natural(ms) ?? 0) / 1000)
	return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export function count(value: number): string {
	return value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(Math.round(value))
}

export function tokens(input: unknown, read: unknown, write: unknown, semantics: "inclusive" | "exclusive" | "unknown") {
	const i = natural(input)
	const cacheRead = natural(read)
	const cacheWrite = natural(write)
	if (i === undefined || cacheRead === undefined || cacheWrite === undefined || semantics === "unknown") return
	const total = semantics === "inclusive" ? i : i + cacheRead + cacheWrite
	if (Number.isFinite(total) && total >= cacheRead + cacheWrite) return { total, cacheRead, cacheWrite }
}

export type Metric =
	| { id: string; at: number; kind: "user" }
	| {
		id: string; at: number; kind: "assistant"; complete: boolean
		prompt?: ReturnType<typeof tokens>; cost?: number
		output?: number; reasoning?: number; firstToken?: number; streamed?: number; retry?: boolean
	}

export type ToolRecord = {
	name: string; outcome: "OK" | "FAIL" | "RUN"; at: number; duration?: number
	path?: string; kind: "read" | "edit" | "other"; session: string
}

export function contextHealth(used?: number, limit?: number) {
	const total = natural(used)
	const max = natural(limit)
	if (total === undefined || !max) return { pct: undefined, tone: "unknown" as const }
	const pct = Math.min(100, Math.round(total / max * 100))
	return { pct, tone: pct < 50 ? "green" as const : pct < 75 ? "yellow" as const : "red" as const }
}

export function healthBar(pct: number | undefined, cells: number, ascii = false): string {
	const count = Math.max(0, Math.min(20, Math.floor(natural(cells) ?? 0)))
	const filled = pct === undefined ? 0 : Math.min(count, Math.round(pct / 100 * count))
	return (ascii ? "#" : "█").repeat(filled) + (ascii ? "." : "░").repeat(Math.max(0, count - filled))
}

export type SpeedStep = {
	at: number; firstToken?: number; streamed?: number; output?: number; reasoning?: number; complete: boolean
}

export function speedStats(steps: readonly SpeedStep[], turnStart: number | undefined, now: number) {
	const ordered = [...steps].sort((a, b) => a.at - b.at)
	const last = [...ordered].reverse().find((step) => step.firstToken !== undefined && step.firstToken >= step.at)
	const ttft = last?.firstToken === undefined ? undefined : Math.max(0, last.firstToken - last.at) / 1000
	let tokensTotal = 0
	let seconds = 0
	for (const step of ordered) {
		const end = step.streamed
		const produced = (natural(step.output) ?? 0) + (natural(step.reasoning) ?? 0)
		if (end !== undefined && end > step.at && produced > 0) {
			tokensTotal += produced
			seconds += (end - step.at) / 1000
		}
	}
	const runningStep = ordered.some((step) => !step.complete)
	const turnMs = turnStart === undefined ? undefined : Math.max(0,
		(runningStep ? now : Math.max(turnStart, ...ordered.map((step) => step.streamed ?? step.at))) - turnStart)
	return {
		tps: seconds > 0 ? tokensTotal / seconds : undefined,
		ttft,
		turnMs,
	}
}

export type ToolStat = {
	name: string; count: number; ok: number; fail: number; run: number
	totalMs: number; avgMs?: number; lastAt: number; lastOutcome: ToolRecord["outcome"]
}

export function toolStats(records: readonly ToolRecord[]): ToolStat[] {
	const byName = new Map<string, ToolStat>()
	for (const record of records) {
		const stat = byName.get(record.name) ?? {
			name: record.name, count: 0, ok: 0, fail: 0, run: 0, totalMs: 0, lastAt: 0, lastOutcome: record.outcome,
		}
		stat.count++
		if (record.outcome === "OK") stat.ok++
		else if (record.outcome === "FAIL") stat.fail++
		else stat.run++
		stat.totalMs += natural(record.duration) ?? 0
		if (record.at >= stat.lastAt) { stat.lastAt = record.at; stat.lastOutcome = record.outcome }
		byName.set(record.name, stat)
	}
	return [...byName.values()]
		.map((stat) => ({ ...stat, avgMs: stat.count ? stat.totalMs / stat.count : undefined }))
		.sort((a, b) => b.count - a.count || b.totalMs - a.totalMs || a.name.localeCompare(b.name))
}

export type HotFile = { path: string; read: number; edit: number }

export function hotFiles(records: readonly ToolRecord[], limit = 5): HotFile[] {
	const byPath = new Map<string, HotFile>()
	for (const record of records) {
		if (!record.path || record.kind === "other") continue
		const file = byPath.get(record.path) ?? { path: record.path, read: 0, edit: 0 }
		if (record.kind === "read") file.read++
		else file.edit++
		byPath.set(record.path, file)
	}
	return [...byPath.values()]
		.sort((a, b) => b.read + b.edit - (a.read + a.edit) || b.edit - a.edit || a.path.localeCompare(b.path))
		.slice(0, Math.max(0, Math.floor(natural(limit) ?? 0)))
}

export function turnBuckets(messages: readonly Metric[]) {
	const unique = [...new Map(messages.map((message) => [message.id, message])).values()]
		.sort((a, b) => a.at - b.at || Number(a.kind !== "user") - Number(b.kind !== "user") || a.id.localeCompare(b.id))
	const turns: { at: number; cost: number; costKnown: boolean; usageKnown: boolean; read: number; total: number; pending: boolean; observed: boolean }[] = []
	for (const message of unique) {
		if (message.kind === "user") {
			turns.push({ at: message.at, cost: 0, costKnown: true, usageKnown: true, read: 0, total: 0, pending: false, observed: false })
			continue
		}
		const turn = turns.at(-1)
		if (!turn) continue
		const cost = natural(message.cost)
		turn.observed = true
		turn.cost += cost ?? 0
		turn.costKnown &&= cost !== undefined && message.complete
		turn.pending ||= !message.complete
		turn.usageKnown &&= !!message.prompt && message.complete
		turn.read += message.prompt?.cacheRead ?? 0
		turn.total += message.prompt?.total ?? 0
	}
	return turns.slice(-8)
}

export function modelLabel(id: string): string {
	const short = id.replace(/^(global|us|eu|apac|us-gov)\./, "")
	const claude = /^claude-(haiku|sonnet|opus)-(\d+)-(\d+)(?:-\d{8})?$/i.exec(short)
	return claude ? `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}.${claude[3]}` : short
}

export type Interval = { start: number; end: number }
export type Agent = {
	id: string; parent?: string; name: string; agent?: string; model?: string
	cost?: number; tokens?: number; start: number; end: number;
	state: "RUN" | "OK" | "FAIL" | "STOP" | "IDLE"; segments: Interval[]
}

export function tree(nodes: readonly Agent[], root: string): Array<Agent & { depth: number }> {
	const unique = new Map(nodes.filter((node) => node.id !== root).map((node) => [node.id, node]))
	const children = new Map<string, Agent[]>()
	for (const node of unique.values()) {
		const visited = new Set([node.id])
		let current = node.parent
		while (current && unique.has(current) && !visited.has(current)) {
			visited.add(current)
			current = unique.get(current)?.parent
		}
		const parent = current && visited.has(current) ? root : node.parent && unique.has(node.parent) ? node.parent : root
		const siblings = children.get(parent) ?? []
		siblings.push(node)
		children.set(parent, siblings)
	}
	const ordered: Array<Agent & { depth: number }> = []
	const visit = (id: string, depth: number) => {
		for (const node of (children.get(id) ?? []).sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))) {
			ordered.push({ ...node, depth })
			visit(node.id, depth + 1)
		}
	}
	visit(root, 1)
	return ordered
}

export type TreeAgent = Agent & { depth: number }

export function foregroundAgents(nodes: readonly TreeAgent[], limit: number, waiting: ReadonlySet<string> = new Set()): TreeAgent[] {
	const cap = Math.max(0, Math.floor(natural(limit) ?? 0))
	if (!cap || !nodes.length) return []
	const selected = new Set<string>()
	const addWithAncestors = (node: TreeAgent) => {
		let current: TreeAgent | undefined = node
		while (current) {
			selected.add(current.id)
			if (current.depth <= 1) break
			const index = nodes.indexOf(current)
			current = [...nodes.slice(0, index)].reverse().find((candidate) => candidate.depth === current!.depth - 1)
		}
	}
	const blocked = nodes.filter((node) => waiting.has(node.id))
	for (const node of blocked.slice(0, cap)) addWithAncestors(node)
	const running = nodes.filter((node) => node.state === "RUN" && !waiting.has(node.id))
	for (const node of running.slice(0, Math.max(0, cap - selected.size))) addWithAncestors(node)
	if ((!running.length && !blocked.length) || selected.size < cap) {
		const failure = nodes.filter((node) => node.state === "FAIL" || node.state === "STOP")
			.sort((a, b) => b.end - a.end || b.start - a.start || a.id.localeCompare(b.id))[0]
		if (failure) addWithAncestors(failure)
	}
	return nodes.filter((node) => selected.has(node.id))
}

export function treePrefix(nodes: readonly TreeAgent[], index: number, ascii = false): string {
	const node = nodes[index]
	if (!node) return ""
	const depth = Math.min(4, Math.max(1, node.depth))
	const hasLater = (at: number, level: number) => nodes.slice(at + 1).some((candidate) => candidate.depth <= level)
	let prefix = ""
	let ancestorIndex = index
	for (let level = depth - 1; level >= 1; level--) {
		const ancestor = [...nodes.slice(0, ancestorIndex)].reverse()
			.find((candidate) => candidate.depth === level)
		const at = ancestor ? nodes.indexOf(ancestor) : ancestorIndex
		const later = ancestor ? hasLater(at, level) : false
		prefix = (ascii ? (later ? "|  " : "   ") : (later ? "│  " : "   ")) + prefix
		if (ancestor) ancestorIndex = at
	}
	const last = !hasLater(index, node.depth)
	return prefix + (ascii ? (last ? "\\-" : "|-") : (last ? "└─ " : "├─ "))
}

export function mergeIntervals(intervals: readonly Interval[]): Interval[] {
	const result: Interval[] = []
	for (const interval of intervals.filter(({ start, end }) => Number.isFinite(start) && Number.isFinite(end) && end > start)
		.sort((a, b) => a.start - b.start)) {
		const last = result.at(-1)
		if (last && last.end >= interval.start) last.end = Math.max(last.end, interval.end)
		else result.push({ ...interval })
	}
	return result
}

export function parallel(nodes: readonly Agent[]) {
	const segments = [...new Map(nodes.map((node) => [node.id, node])).values()].flatMap((node) => mergeIntervals(node.segments))
	const edges = segments.flatMap(({ start, end }) => [{ at: start, delta: 1 }, { at: end, delta: -1 }])
		.sort((a, b) => a.at - b.at || a.delta - b.delta)
	let peak = 0
	let active = 0
	for (const edge of edges) peak = Math.max(peak, active += edge.delta)
	return { peak, time: segments.reduce((sum, { start, end }) => sum + end - start, 0) }
}

export function lane(segments: readonly Interval[], from: number, to: number, width: number, ascii = false): string {
	const cells = Math.min(240, Math.floor(natural(width) ?? 0))
	if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from || !cells) return ""
	const row = Array<string>(cells).fill(ascii ? "-" : "─")
	for (const { start, end } of mergeIntervals(segments)) {
		const left = Math.max(0, Math.floor((start - from) / (to - from) * cells))
		const right = Math.min(cells, Math.ceil((end - from) / (to - from) * cells))
		row.fill(ascii ? "#" : "█", left, Math.max(0, right))
	}
	return row.join("")
}
// last modified by AI tools on 2026-12-16
