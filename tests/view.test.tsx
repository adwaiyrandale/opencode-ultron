import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { Dashboard, palette, Row } from "../dashboard.tsx"
import { defaults, type Host, type Preferences } from "../adapters/opencode.ts"
import type { Pending } from "../state.ts"
import type { Review } from "../review-service.ts"

const now = 1797400000000

function mockView(prefs: Partial<Preferences>, state: "waiting" | "review" | "idle" | "thinking", stale = false): Host {
	const waiting: Pending[] = state === "waiting" ? [{ id: "form", kind: "Question", label: "Continue fixture?", session: "child", at: now - 125_000 }] : []
	const review: Review = {
		provider: "gerrit", origin: "https://fixture.example.invalid", project: "sample/project", repo: "", id: "451",
		state: "open", revision: "a".repeat(40), patchset: 4, observedAt: now, expiresAt: now + 330_000,
		ci: "fail", gate: "unknown", approval: "unknown", unresolved: 1, partial: false, mergeable: false,
		inferred: false, blockers: [], threads: [], url: "https://fixture.example.invalid/c/sample/project/+/451",
	}
	const card = { key: "g451", last: review, result: { review }, nextDue: now + 300_000 }
	const openedPanels: string[] = []
	return {
		openedPanels,
		preferences: [{ ...defaults, ...prefs }],
		ctx: {
			options: {}, data: { session: { get: () => ({ agent: "scout" }) } },
			ui: {
				panel: { open: (name: string) => { openedPanels.push(name); return true } },
				toast: { show: () => {} },
			},
		},
		motion: prefs.motion ?? "off", tick: createSignal(now), animation: createSignal(now), boot: () => 1, mono: prefs.color === "mono",
		mountFace: () => () => {}, hasOrigin: () => false,
		sessionData: () => ({ outcome: state === "waiting" ? "FAIL" : undefined, running: state === "thinking", tool: state === "thinking" ? "shell" : undefined, selected: { id: "global.claude-opus-5-5", providerID: "fixture" }, turns: [] }),
		pending: () => ({ rows: waiting, known: true }),
		statusLocal: () => ({ current: {
			root: "/fixture/sample", branch: "ticket-測-é-a-very-long-branch-with-suffix", worktreeCount: 8, otherScanned: 7,
			changed: 2, untracked: 1, conflicts: 1, index: [{ path: "sample.txt", added: 8, deleted: 1, binary: false }], work: [],
			footer: { checked: 0, passed: 0, eligible: 0, unavailable: 0 },
		}, ...(stale ? { stale: "changed during scan" } : {}) }),
		check: () => undefined,
		reviewCards: () => state !== "idle" ? { cards: [card], blockers: [card], configured: true, checked: true } :
			{ cards: [], blockers: [], configured: false, checked: true },
		agents: () => ({ total: 12, synced: 3, current: "main", root: undefined, children: [
			{ id: "scout", parent: "main", name: "Find files", agent: "scout", start: now - 180_000, end: now - 120_000, state: "OK", segments: [], depth: 1 },
			{ id: "worker", parent: "main", name: "Implement API", agent: "worker", start: now - 120_000, end: now, state: "RUN", segments: [], depth: 1 },
			{ id: "reviewer", parent: "worker", name: "Review diff", agent: "reviewer", start: now - 60_000, end: now - 30_000, state: "FAIL", segments: [], depth: 2 },
		] }),
	} as unknown as Host
}

test("auto palette follows host theme tokens; charcoal stays explicit", () => {
	const theme = {
		background: { base: "#102030", raised: { base: "#14181f" } },
		text: {
			base: "#e8f0f8", muted: "#9aa7b4",
			feedback: { info: { base: "#7cc7ff" }, warning: { base: "#ffc857" }, success: { base: "#7be495" }, error: { base: "#ff6b6b" } },
		},
	}
	const host = (value: "auto" | "charcoal") => ({
		preferences: [{ ...defaults, theme: value, color: "auto" }], mono: false, ctx: { theme },
	}) as unknown as Host
	expect(palette(host("auto"))).toMatchObject({
		surface: "#14181f", text: "#e8f0f8", label: "#9aa7b4", info: "#7cc7ff", warn: "#ffc857", pass: "#7be495", fail: "#ff6b6b",
	})
	expect(palette(host("charcoal"))).toMatchObject({ surface: "#101216", text: "#d0d4da" })
	const transparent = {
		background: { base: { toInts: () => [0, 0, 0, 0] }, raised: { base: { toInts: () => [0, 0, 0, 0] } } },
		text: { base: "#eeeeee", muted: "#a9a2a0", feedback: theme.text.feedback },
	}
	const transparentHost = {
		preferences: [{ ...defaults, theme: "auto", color: "auto" }], mono: false, ctx: { theme: transparent },
	} as unknown as Host
	expect(palette(transparentHost).surface).toBeUndefined()
	expect(palette(transparentHost).text).toBe("#eeeeee")
})

test("native Solid renderer at 28/36/40 content cells: alert priority, exact face and ASCII", async () => {
	for (const [width, height, mono] of [[28, 24, true], [36, 54, false], [40, 54, true]] as const) {
		const host = mockView(mono ? { glyph: "ascii", color: "mono" } : { motion: "off" }, "waiting", true)
		const setup = await testRender(() => <Dashboard host={host} id="main" width={width} height={height} columns={200} rows={60} />, { width, height })
		try {
		await setup.renderOnce()
		const frame = setup.captureCharFrame()
		expect(frame).toContain("WAIT")
		expect(frame).toContain("scout")
		expect(frame.toLowerCase()).toContain("question")
		if (width >= 36) expect(frame.replace(/ \| /g, " · ")).toContain("scout · question · 2:05")
			expect(frame).toContain("U L T R O N")
			expect(frame).not.toContain("[object Object]")
			if (mono) expect(frame).not.toMatch(/[▀▄█·…]/)
			else {
				expect(frame).toContain("▀")
				expect(frame).toContain("NIMBUS - STALE")
			}
		} finally { await setup.dispose() }
	}
})

test("split sidebar parts keep telemetry on top and workspace below", async () => {
	for (const [part, present, absent] of [["top", "MODEL", "WORKSPACE"], ["bottom", "WORKSPACE", "MODEL"]] as const) {
		const host = mockView({}, "idle")
		const setup = await testRender(() => <Dashboard host={host} id="main" width={40} height={36} columns={160} rows={40} part={part} />, { width: 40, height: 36 })
		try {
			await setup.renderOnce()
			const frame = setup.captureCharFrame()
			expect(frame).toContain(present)
			expect(frame).not.toContain(absent)
			if (part === "top") {
				expect(frame).toContain("1/12 active")
				expect(frame).toContain("worker RUN")
				expect(frame).toContain("+10 background")
				expect(frame).toContain("ONLINE")
				expect(frame).toContain("(0········)")
			}
		} finally { await setup.dispose() }
	}
})

test("sidebar preserves face and essentials at planned terminal sizes", async () => {
	for (const [columns, rows] of [[80, 24], [120, 30], [160, 40], [200, 60]]) {
		const host = mockView({}, "waiting")
		const width = 40, height = rows - 6
		const setup = await testRender(() => <Dashboard host={host} id="main" width={width} height={height} columns={columns} rows={rows} />, { width, height })
		try {
			await setup.renderOnce()
			const frame = setup.captureCharFrame()
			expect(frame).toContain("▀▄")
			expect(frame).toContain("WAIT")
			expect(frame).toContain("scout")
			expect(frame).toContain("AGENTS")
			expect(frame).toContain("LIMITS")
			if (columns <= 120) expect(frame).toContain("CTX unavailable")
			else expect(frame).toContain("CONTEXT")
		} finally { await setup.dispose() }
	}
})

test("ULTRON name and quote sit immediately below the detailed face in compact and full layouts", async () => {
	for (const [columns, rows, state] of [[160, 40, "waiting"], [200, 60, "thinking"]] as const) {
		const host = mockView({}, state)
		const width = 40, height = rows - 6
		const setup = await testRender(() => <Dashboard host={host} id="main" width={width} height={height} columns={columns} rows={rows} />, { width, height })
		try {
			await setup.renderOnce()
			const frame = setup.captureCharFrame()
			const face = frame.indexOf("▀▄")
			const name = frame.indexOf("U L T R O N")
			const quote = frame.indexOf("There are no strings on me.")
			const status = frame.indexOf(state === "waiting" ? "WAIT" : "THINKING")
			expect(face).toBeGreaterThanOrEqual(0)
			expect(name).toBeGreaterThan(face)
			expect(quote).toBeGreaterThan(name)
			expect(status).toBeGreaterThan(quote)
		} finally { await setup.dispose() }
	}
})

test("short layout puts separate ULTRON and quote lines below the face in red", async () => {
	const host = mockView({}, "idle")
	const setup = await testRender(() => <Dashboard host={host} id="main" width={40} height={18} columns={80} rows={24} />, { width: 40, height: 18 })
	try {
		await setup.renderOnce()
		const frame = setup.captureCharFrame()
		const face = frame.indexOf("▀▄")
		const name = frame.indexOf("U L T R O N")
		const quote = frame.indexOf("There are no strings on me.")
		const status = frame.indexOf("ONLINE")
		const spans = setup.captureSpans().lines.flatMap((line) => line.spans)
		const nameSpan = spans.find((span) => span.text.includes("U L T R O N"))
		const quoteSpan = spans.find((span) => span.text.includes("There are no strings on me."))
		expect(face).toBeGreaterThanOrEqual(0)
		expect(name).toBeGreaterThan(face)
		expect(quote).toBeGreaterThan(name)
		expect(status).toBeGreaterThan(quote)
		expect(nameSpan?.fg.toInts()).toEqual(quoteSpan?.fg.toInts())
		expect(nameSpan?.fg.toInts()).toEqual([255, 42, 42, 255])
	} finally { await setup.dispose() }
})

test("compact sidebar footer retains workspace and review counts", async () => {
	for (const [columns, rows] of [[80, 24], [120, 30], [160, 40], [200, 60]]) {
		const host = mockView({ density: "compact" }, "idle")
		const width = 40, height = rows - 6
		const setup = await testRender(() => <Dashboard host={host} id="main" width={width} height={height} columns={columns} rows={rows} part="bottom" />, { width, height })
		try {
			await setup.renderOnce()
			const frame = setup.captureCharFrame()
			expect(frame).toContain("WORKSPACE")
			expect(frame).toContain("2 changed")
			expect(frame).toContain("REVIEW")
			expect(frame).toContain("0 active")
		} finally { await setup.dispose() }
	}
})

test("roomy workspace shows the five most-changed files without opening the panel", async () => {
	const host = mockView({ sections: false }, "idle")
	const slot = host.statusLocal(now)
	const current = slot.current!
	const files = [100, 80, 60, 40, 20, 1].map((added, index) => ({
		path: `src/file-${index + 1}.ts`, added, deleted: 0, binary: false,
	}))
	host.statusLocal = () => ({ ...slot, current: { ...current, index: files } })
	for (const [columns, rows] of [[160, 40], [200, 60]]) {
		const width = 40, height = rows - 6
		const setup = await testRender(() => <Dashboard host={host} id="main" width={width} height={height} columns={columns} rows={rows} part="bottom" />, { width, height })
		try {
			await setup.renderOnce()
			const frame = setup.captureCharFrame()
			expect(frame).toContain("Source footers")
			for (let index = 1; index <= 5; index++) expect(frame).toContain(`file-${index}.ts`)
			expect(frame).not.toContain("file-6.ts")
		} finally { await setup.dispose() }
	}
})

test("THINKING is centred with the bouncing track directly below", async () => {
	const host = mockView({ motion: "subtle" }, "thinking")
	const setup = await testRender(() => <Dashboard host={host} id="main" width={40} height={36} columns={160} rows={40} />, { width: 40, height: 36 })
	try {
		await setup.renderOnce()
		const frame = setup.captureCharFrame()
		expect(frame).toMatch(/THINKING\s*\n\s*\(/)
		expect(frame).toContain("0")
	} finally { await setup.dispose() }
})

test("face shows in compact height, not only full height", async () => {
	const host = mockView({}, "idle")
	const setup = await testRender(() => <Dashboard host={host} id="main" width={40} height={49} columns={200} rows={55} />, { width: 40, height: 49 })
	try {
		await setup.renderOnce()
		expect(setup.captureCharFrame()).toContain("▀")
	} finally { await setup.dispose() }
})

test("compact blocker includes provider, patchset and action", async () => {
	const host = mockView({}, "review")
	const setup = await testRender(() => <Dashboard host={host} id="main" width={40} height={36} columns={160} rows={40} />, { width: 40, height: 36 })
	try {
		await setup.renderOnce()
		expect(setup.captureCharFrame()).toContain("G 451 PS4 · FAIL · Fix the build")
	} finally { await setup.dispose() }
})
test("rows fire only on a left down/up pair on the same row", async () => {
	let clicks = 0
	const setup = await testRender(
		() => <Row width={20} label="MODEL" value="fixture" palette={{}} action={() => { clicks++ }} />,
		{ width: 20, height: 3 },
	)
	try {
		await setup.renderOnce()
		await setup.mockMouse.click(2, 0)
		expect(clicks).toBe(1)
		await setup.mockMouse.pressDown(2, 0)
		await setup.mockMouse.release(2, 2)
		expect(clicks).toBe(1)
	} finally { await setup.dispose() }
})

test("clicking MODEL opens the model panel", async () => {
	const host = mockView({}, "idle") as Host & { openedPanels: string[] }
	const setup = await testRender(
		() => <Dashboard host={host} id="main" width={40} height={36} columns={160} rows={40} />,
		{ width: 40, height: 36 },
	)
	try {
		await setup.renderOnce()
		const y = setup.captureCharFrame().split("\n").findIndex((line) => line.includes("MODEL"))
		expect(y).toBeGreaterThanOrEqual(0)
		await setup.mockMouse.click(10, y)
		expect(host.openedPanels).toContain("ultron.model")
	} finally { await setup.dispose() }
})
// last modified by AI tools on 2026-12-16
