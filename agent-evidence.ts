import { relative, resolve } from "node:path"
import { within } from "./git-service.ts"
import type { Host } from "./adapters/opencode.ts"

/**
 * Renderable evidence for one agent. Each descriptor has a stable `kind`,
 * concise `label`, and optional `value`, `detail`, `state`, and `route`.
 * Routes are emitted only when Host confirms an authorized current repo path.
 */
export type AgentEvidenceItem = {
	kind: "completion" | "session" | "edit" | "check" | "review"
	label: string
	value?: string
	detail?: string
	state?: "ok" | "fail" | "run" | "unknown" | "stale"
	route?: { type: "workspace"; path: string }
}

export function agentEvidence(host: Host, id: string, now: number): AgentEvidenceItem[] {
	const session = host.sessionData(id)
	const items: AgentEvidenceItem[] = []
	if (!session.info) return items

	items.push({
		kind: "completion",
		label: "Completion",
		value: session.running ? "RUN" : session.outcome ?? "UNKNOWN",
		state: session.running ? "run" : session.outcome === "OK" ? "ok" : session.outcome === "FAIL" ? "fail" : "unknown",
	})
	items.push({
		kind: "session",
		label: "Latest session",
		value: session.info.title ?? session.info.agent ?? id,
		detail: new Date(session.info.time.updated).toISOString(),
	})

	const local = host.statusLocal(now).current
	const directory = session.info.location.directory
	const changed = new Set(local ? [...local.status, ...local.index, ...local.work].map(({ path }) => path) : [])
	const edits = new Set<string>()
	for (const tool of [...session.toolRecords].sort((a, b) => b.at - a.at)) {
		if (tool.kind !== "edit" || tool.outcome !== "OK" || !tool.path) continue
		const absolute = resolve(directory, tool.path)
		if (edits.has(absolute)) continue
		edits.add(absolute)
		const inRepo = local && within(local.root, absolute)
		const path = inRepo ? relative(local.root, absolute) : relative(directory, absolute)
		const route = inRepo && changed.has(path) ? { type: "workspace" as const, path } : undefined
		items.push({ kind: "edit", label: "Observed edit", value: path, route })
		if (edits.size >= 8) break
	}

	const check = host.check(id)
	if (check?.session === id) items.push({
		kind: "check", label: check.label, value: check.state,
		state: check.stale ? "stale" : check.state === "PASS" ? "ok" : check.state === "FAIL" ? "fail" : check.state === "RUN" ? "run" : "unknown",
		detail: check.stale ? "Observed check is stale" : undefined,
	})

	return items
}
