import type { Interval } from "./model.ts"

export type Execution = {
	sequence: number; updatedAt: number; running?: number; outcome?: "OK" | "FAIL" | "STOP"; previousFailure?: number
	tools: Map<string, string>; faultUntil?: number; intervals: Interval[]
}
export type Transition =
	| { kind: "start" | "success" | "failed" | "stop" | "step-failed"; seq: number; at: number }
	| { kind: "tool-start"; seq: number; at: number; id: string; name: string }
	| { kind: "tool-done" | "tool-failed"; seq: number; at: number; id: string }

export function initialExecution(): Execution {
	return { sequence: -1, updatedAt: 0, tools: new Map(), intervals: [] }
}

export function transition(state: Execution, event: Transition): Execution {
	if (event.seq <= state.sequence) return state
	const next = { ...state, sequence: event.seq, updatedAt: event.at }
	switch (event.kind) {
		case "start":
			return { ...next, running: event.at, outcome: undefined, tools: new Map(), faultUntil: undefined }
		case "success":
		case "failed":
		case "stop": {
			const outcome = event.kind === "success" ? "OK" : event.kind === "failed" ? "FAIL" : "STOP"
			const intervals = state.running === undefined ? state.intervals : [...state.intervals, { start: state.running, end: event.at }].slice(-64)
			return { ...next, outcome, running: undefined, tools: new Map(), intervals,
				previousFailure: outcome === "FAIL" ? event.at : state.previousFailure }
		}
		case "tool-start": {
			const tools = new Map(state.tools)
			tools.set(event.id, event.name.slice(0, 200))
			if (tools.size > 32) tools.delete(tools.keys().next().value!)
			return { ...next, tools }
		}
		case "tool-failed":
		case "tool-done": {
			const tools = new Map(state.tools)
			tools.delete(event.id)
			return { ...next, tools, faultUntil: event.kind === "tool-failed" ? event.at + 4000 : state.faultUntil }
		}
		case "step-failed":
			return { ...next, faultUntil: event.at + 4000 }
	}
}

export type Pending = { kind: "Permission" | "Question"; id: string; session: string; label: string; at?: number }

export function bouncePosition(at: number, motion: "off" | "subtle" | "full" = "off", slots = 5): number {
	const count = Math.max(2, Math.min(9, Math.floor(slots) || 5))
	if (motion === "off" || !Number.isFinite(at)) return 0
	const stepMs = motion === "full" ? 80 : 160
	const step = Math.max(0, Math.floor(at / stepMs))
	const cycle = (count - 1) * 2
	const phase = step % cycle
	return phase < count ? phase : cycle - phase
}

export function bounceTrack(at: number, motion: "off" | "subtle" | "full" = "off", ascii = false, slots = 5): string {
	const count = Math.max(2, Math.min(9, Math.floor(slots) || 5))
	const empty = ascii ? "." : "·"
	const position = bouncePosition(at, motion, count)
	return `{${empty.repeat(position)}0${empty.repeat(count - position - 1)}}`
}

export function stateLabel(
	pending: readonly Pending[], running: boolean, tool: string | undefined, outcome: Execution["outcome"], boot: boolean,
	options: { at?: number; motion?: "off" | "subtle" | "full"; ascii?: boolean } = {},
) {
	const track = bounceTrack(options.at ?? 0, options.motion ?? "off", options.ascii ?? false)
	if (pending.length) return `WAIT · ${pending.length} input request${pending.length === 1 ? "" : "s"}`
	if (outcome === "FAIL" && !running) return "FAIL · Execution failed"
	if (running) return `Thinking ${track}${tool ? ` · ${tool}` : ""}`
	if (boot) return `Initializing ${track}`
	if (outcome === "STOP") return "STOP · Interrupted"
	if (outcome === "OK") return "OK · Completed"
	return `ONLINE ${track}`
}
// last modified by AI tools on 2026-12-16
