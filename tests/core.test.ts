import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import { clip, display, layout, type Mode } from "../layout.ts"
import { contextHealth, foregroundAgents, healthBar, hotFiles, lane, parallel, repeat, sparkline, speedStats, tokens, toolStats, tree, treePrefix, turnBuckets, type Agent } from "../model.ts"
import { pixelPair, renderSprite, sprite } from "../sprite.ts"
import { bounceTrack, initialExecution, stateLabel, transition } from "../state.ts"
import { parseCodexLimits, parseOpenCodeLimits, quotaTone, remainingPercent, trafficColor } from "../quota.ts"

test("preserves exact sprite and all half-cell branches", () => {
	expect(sprite.length).toBe(26)
	expect(new Set(sprite.map((row) => row.length))).toEqual(new Set([32]))
	expect(createHash("sha256").update(sprite.join("\n")).digest("hex").slice(0, 16)).toBe("a1166982a87072a3")
	expect(pixelPair()).toEqual({ text: " " })
	expect(pixelPair("a")).toEqual({ text: "▀", fg: "a" })
	expect(pixelPair(undefined, "b")).toEqual({ text: "▄", fg: "b" })
	expect(pixelPair("a", "a")).toEqual({ text: "█", fg: "a" })
	expect(pixelPair("a", "b")).toEqual({ text: "▀", fg: "a", bg: "b" })
	const rows = renderSprite(9, false, "red")
	expect(rows).toEqual(renderSprite(1, false, "red"))
	expect(rows.map((row) => row.map((run) => run.text).join("").length)).toEqual(Array(13).fill(32))
	expect(renderSprite(Number.NaN, true, "amber", [1])).toEqual(renderSprite(0, true, "amber", [1]))
	const themed = renderSprite(1, false, "red", [], "#1d2021").flat()
	expect(themed.some((run) => run.fg === "#1d2021" || run.bg === "#1d2021")).toBe(true)
	expect(themed.some((run) => run.fg === "#101216" || run.bg === "#101216")).toBe(false)
	const clear = renderSprite(1, false, "red", [], null).flat()
	expect(clear.some((run) => run.fg === "#101216" || run.bg === "#101216")).toBe(false)
})

test("covers all width/height boundaries", () => {
	const sizes = [17, 18, 29, 30, 53, 54]
	const expected: Mode[][] = [
		["minimal", "narrow", "narrow", "narrow", "narrow", "narrow"],
		["minimal", "short", "short", "compact", "compact", "compact"],
		["minimal", "short", "short", "compact", "compact", "compact"],
		["minimal", "short", "short", "compact", "compact", "full"],
	]
	expect([27, 28, 35, 36].map((width) => sizes.map((height) => layout(width, height, 200, 60)))).toEqual(expected)
	expect(layout(40, 60, 59, 60)).toBe("minimal")
	expect(layout(40, 60, 200, 60, false)).toBe("narrow")
})

test("preview sanitizes escape sequences and clipping keeps whole graphemes", () => {
	const text = "測e\u0301👩‍💻 שלום"
	expect(clip(text, 4, Bun.stringWidth)).toBe("測e\u0301…")
	expect(Bun.stringWidth(clip(text, 7, Bun.stringWidth, true))).toBeLessThanOrEqual(7)
	expect(display("a\x1b[34mb\na\u202eb")).toBe("ab a b")
	expect(display("a\nb", true)).not.toBe(display("a\\u000ab", true))
})

test("usage semantics and duplicate revisions preserve unknowns", () => {
	expect(tokens(12, 3, 1, "inclusive")).toEqual({ total: 12, cacheRead: 3, cacheWrite: 1 })
	expect(tokens(8, 3, 1, "exclusive")).toEqual({ total: 12, cacheRead: 3, cacheWrite: 1 })
	expect(tokens(8, 3, 1, "unknown")).toBeUndefined()
	expect(tokens(2, 3, 0, "inclusive")).toBeUndefined()
	expect(turnBuckets([
		{ kind: "user", id: "one", at: 1 },
		{ kind: "assistant", id: "a", at: 2, complete: false },
		{ kind: "assistant", id: "a", at: 2, complete: true, cost: 0, prompt: tokens(10, 2, 0, "inclusive") },
		{ kind: "user", id: "two", at: 3 },
	]).map(({ cost, read, observed }) => ({ cost, read, observed }))).toEqual([
		{ cost: 0, read: 2, observed: true }, { cost: 0, read: 0, observed: false },
	])
	expect(sparkline([0, undefined, 1, Infinity], 1)).toBe("▁ █ ")
	expect(repeat("x", Infinity)).toBe("")
	expect(repeat("x", 300).length).toBe(200)
})

test("context health, generation speed, tool rollups, and hot files", () => {
	expect([49, 50, 74, 75, 100].map((used) => contextHealth(used, 100).tone))
		.toEqual(["green", "yellow", "yellow", "red", "red"])
	expect(healthBar(50, 8)).toBe("████░░░░")
	expect(speedStats([
		{ at: 100, firstToken: 500, streamed: 2100, output: 32, complete: true },
	], 50, 3000)).toEqual({ tps: 16, ttft: 0.4, turnMs: 2050 })
	const records = [
		{ name: "read", outcome: "OK" as const, at: 1, kind: "read" as const, session: "s", path: "src/a.ts" },
		{ name: "edit", outcome: "FAIL" as const, at: 2, kind: "edit" as const, session: "s", path: "src/a.ts" },
	]
	expect(toolStats(records)[0]).toMatchObject({ count: 1, fail: 1 })
	expect(hotFiles(records)).toEqual([{ path: "src/a.ts", read: 1, edit: 1 }])
})

test("normalizes Codex 5-hour/weekly and OpenCode reported usage windows", () => {
	expect(parseCodexLimits({ rateLimits: {
		primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1_800_000_000 },
		secondary: { usedPercent: 61, windowDurationMins: 10080, resetsAt: 1_800_000_100 },
	} })).toMatchObject([
		{ provider: "Codex CLI", name: "5h", usedPercent: 42, resetsAt: 1_800_000_000_000 },
		{ provider: "Codex CLI", name: "Weekly", usedPercent: 61 },
	])
	expect(parseOpenCodeLimits({ data: {
		go: {
			rolling: { percent: 25, limited: false, resetsAt: 1_800_000_000_000 },
			weekly: { percent: 30, limited: false, resetsAt: 1_800_000_000_000 },
			monthly: { percent: 15, limited: false, resetsAt: 1_800_000_000_000 },
		},
		budgets: [{ spent: 2, limit: 10, resetsAt: 1_800_000_000_000 }],
	} })).toMatchObject([
		{ provider: "OpenCode", name: "5h", usedPercent: 25 },
		{ provider: "OpenCode", name: "Weekly", usedPercent: 30 },
		{ provider: "OpenCode", name: "Monthly", usedPercent: 15 },
		{ provider: "OpenCode", name: "Budget", usedPercent: 20, spent: 2, limit: 10 },
	])
})

test("quota bars show remaining capacity and use distinct low-quota thresholds", () => {
	const quota = (usedPercent: number) => ({
		provider: "Codex CLI" as const, name: "5h", usedPercent, resetsAt: 1_800_000_000_000,
	})
	expect([0, 49, 50, 75, 76, 100].map((used) => quotaTone(quota(used))))
		.toEqual(["green", "green", "yellow", "yellow", "red", "red"])
	expect([0, 49, 50, 100].map((used) => remainingPercent(quota(used))))
		.toEqual([100, 51, 50, 0])
	expect(trafficColor("green")).toBe("#16a34a")
	expect(trafficColor("yellow")).toBe("#ca8a04")
	expect(trafficColor("red")).toBe("#dc2626")
	expect(trafficColor("green", true)).toBeUndefined()
})

test("execution failure survives until a new start; tool failure is independent", () => {
	const first = transition(initialExecution(), { kind: "start", seq: 10, at: 10 })
	const tool = transition(first, { kind: "tool-failed", seq: 12, at: 12, id: "tool" })
	expect(tool.outcome).toBeUndefined()
	expect(tool.faultUntil).toBe(4012)
	const failure = transition(tool, { kind: "failed", seq: 13, at: 13 })
	expect(failure.outcome).toBe("FAIL")
	expect(transition(failure, { kind: "start", seq: 11, at: 11 })).toBe(failure)
	const retry = transition(failure, { kind: "start", seq: 14, at: 14 })
	expect(retry.previousFailure).toBe(13)
	expect(retry.outcome).toBeUndefined()
	expect(stateLabel([{ kind: "Question", session: "a", id: "b", label: "q" }], false, undefined, "FAIL", false)).toStartWith("WAIT")
})

test("ONLINE and Thinking bounce a fixed-width marker; off and ASCII stay stable", () => {
	expect([0, 160, 320, 480, 640, 800].map((at) => bounceTrack(at, "subtle"))).toEqual([
		"{0····}", "{·0···}", "{··0··}", "{···0·}", "{····0}", "{···0·}",
	])
	expect(bounceTrack(80, "full", true)).toBe("{.0...}")
	expect(bounceTrack(999999, "off")).toBe("{0····}")
	expect(stateLabel([], false, undefined, undefined, false, { at: 0, motion: "subtle" })).toBe("ONLINE {0····}")
	expect(stateLabel([], true, "shell", undefined, false, { at: 160, motion: "subtle" })).toBe("Thinking {·0···} · shell")
	expect(stateLabel([], false, undefined, undefined, false)).toBe("ONLINE {0····}")
})

describe("agent aggregation", () => {
	const agent = (id: string, parent: string, start = 10, end = 20): Agent => ({
		id, parent, start, end, name: id, state: "OK", segments: [{ start, end }],
	})
	test("orphans, cycles and duplicate IDs are bounded and unique", () => {
		expect(tree([agent("b", "a"), agent("c", "a"), agent("b", "a"), agent("a", "b"), agent("d", "missing")], "root")
			.map(({ id, depth }) => [id, depth])).toEqual([["a", 1], ["b", 1], ["c", 1], ["d", 1]])
	})
	test("foreground tree keeps running branches and prefixes, completed agents stay background", () => {
		const worker: Agent = { ...agent("w", "root"), agent: "worker", state: "OK" }
		const scout: Agent = { ...agent("s", "root"), agent: "scout", state: "FAIL" }
		const reviewer: Agent = { ...agent("r", "w"), agent: "reviewer", state: "RUN" }
		const nodes = tree([worker, scout, reviewer], "root")
		const visible = foregroundAgents(nodes, 3)
		expect(visible.map((node) => node.agent)).toEqual(["scout", "worker", "reviewer"])
		expect(visible.map((node, index) => treePrefix(visible, index))).toEqual(["├─ ", "└─ ", "   └─ "])
		expect(visible.map((node, index) => treePrefix(visible, index, true))).toEqual(["|-", "\\-", "   \\-"])
		expect(foregroundAgents(nodes, 0)).toEqual([])
	})
	test("timeline clips and adjacent agents do not overlap", () => {
		expect(parallel([agent("a", "r", 10, 20), agent("b", "r", 20, 30)])).toEqual({ peak: 1, time: 20 })
		expect(lane([{ start: 0, end: 15 }], 10, 20, 10)).toBe("█████─────")
		expect(lane([{ start: -20, end: -15 }], 10, 20, 10)).toBe("──────────")
		expect(lane([], 10, 10, 40)).toBe("")
	})
})
// last modified by AI tools on 2026-12-16
