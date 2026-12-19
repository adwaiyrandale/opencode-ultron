import { Rpc } from "@opencode/plugin/rpc"
import type { FileDiff, Local } from "./git-service.ts"
import type { Provider, ReviewResult, ReviewTarget } from "./review-service.ts"
import type { QuotaWindow } from "./quota.ts"

const str = (maxLength: number) => ({ type: "string" as const, maxLength })
const integer = { type: "integer", minimum: 0 } as const
const boolean = { type: "boolean" } as const
const number = { type: "number" } as const
const enumeration = (...values: string[]) => ({ type: "string" as const, enum: values })
const array = <T>(items: T, maxItems: number) => ({ type: "array" as const, items, maxItems })
const obj = <T extends Record<string, unknown>>(properties: T, optional: readonly (keyof T)[] = []) => ({
	type: "object" as const, properties, additionalProperties: false,
	required: Object.keys(properties).filter((key) => !optional.includes(key)),
})

const path = str(4096)
const change = obj({ path, previous: path, added: integer, deleted: integer, binary: boolean }, ["previous", "added", "deleted"])
const status = obj({ path, previous: path, index: str(1), work: str(1), conflict: boolean }, ["previous"])
const worktree = obj({ path, branch: str(1024), head: str(64), detached: boolean, prunable: boolean, changed: integer, untracked: integer, ahead: integer, behind: integer }, ["branch", "head", "changed", "untracked", "ahead", "behind"])
const local = obj({
	state: enumeration("ok"), root: path, observedAt: integer, startedAt: integer, fingerprint: str(64),
	head: str(64), branch: str(1024), upstream: str(1024), ahead: integer, behind: integer,
	changeId: str(41), coauthored: boolean, detached: boolean, unborn: boolean, submodule: boolean, partial: boolean, mixed: boolean,
	changed: integer, untracked: integer, conflicts: integer, status: array(status, 300), index: array(change, 300), work: array(change, 300),
	worktrees: array(worktree, 30), worktreeCount: integer, otherScanned: integer,
	footer: obj({ checked: integer, passed: integer, eligible: integer, unavailable: integer }),
}, ["fingerprint", "head", "branch", "upstream", "ahead", "behind", "changeId", "coauthored"])
const localError = obj({ state: enumeration("not-repo", "missing", "denied", "timeout", "limited", "git-error"), observedAt: integer })
const provider = enumeration("gerrit", "bitbucket")
const target = obj({ provider, origin: str(300), id: str(64), project: str(300), repo: str(100), branch: str(500) }, ["id", "project", "repo", "branch"])
const check = enumeration("pass", "fail", "run", "unknown")
const review = obj({
	provider, origin: str(300), project: str(300), repo: str(100), id: str(510),
	state: enumeration("open", "merged", "abandoned", "declined", "absent"), revision: str(64), patchset: integer,
	observedAt: integer, expiresAt: integer, ci: check, gate: check, approval: check,
	unresolved: integer, partial: boolean, mergeable: boolean, inferred: boolean,
	blockers: array(str(500), 3), threads: array(str(500), 2), url: str(2048),
}, ["revision", "patchset", "unresolved"])
const reviewError = obj({
	error: enumeration("unconfigured", "auth", "not-found", "rate-limit", "unreachable", "partial", "invalid"),
	retryAt: integer,
}, ["retryAt"])

const localResult = { anyOf: [local, localError] }
const reviewResult = { anyOf: [obj({ review }), reviewError] }
const origins = obj({ gerrit: str(300), bitbucket: str(300) }, ["gerrit", "bitbucket"])
const directory = obj({ directory: path })
const diffRequest = obj({ directory: path, path })
const diffResult = { anyOf: [
	obj({ state: enumeration("ok"), staged: str(6400), unstaged: str(6400), partial: boolean }),
	obj({ state: localError.properties.state }),
] }

export const UltronRpc = Rpc.define({
	id: "ultron",
	methods: {
		nimbusLocal: { input: directory, output: localResult },
		nimbusDiff: { input: diffRequest, output: diffResult },
		reviewOrigins: { input: obj({}), output: origins },
		nimbusReview: { input: target, output: reviewResult },
		usageLimits: { input: obj({}), output: array(obj({
			provider: enumeration("Codex CLI", "OpenCode"), name: str(100),
			usedPercent: number, resetsAt: integer, spent: number, limit: number, unit: str(16),
		}, ["spent", "limit", "unit"]), 60) },
	},
	events: {},
})

type Shape = {
	type?: string; anyOf?: readonly Shape[]; enum?: readonly string[]
	maxLength?: number; minimum?: number; maxItems?: number; items?: Shape
	properties?: Record<string, Shape>; required?: readonly string[]
}

function matches(schema: Shape, value: unknown): boolean {
	if (schema.anyOf) return schema.anyOf.some((item) => matches(item, value))
	if (schema.type === "string") return typeof value === "string" &&
		(schema.maxLength === undefined || value.length <= schema.maxLength) && (!schema.enum || schema.enum.includes(value))
	if (schema.type === "integer") return typeof value === "number" && Number.isSafeInteger(value) && value >= (schema.minimum ?? 0)
	if (schema.type === "number") return typeof value === "number" && Number.isFinite(value)
	if (schema.type === "boolean") return typeof value === "boolean"
	if (schema.type === "array") return Array.isArray(value) && value.length <= schema.maxItems! && value.every((item) => matches(schema.items!, item))
	if (schema.type !== "object" || !value || typeof value !== "object" || Array.isArray(value)) return false
	const keys = schema.properties!
	return schema.required!.every((key) => Object.hasOwn(value, key)) &&
		Object.entries(value).every(([key, item]) => Object.hasOwn(keys, key) && matches(keys[key], item))
}

function decode<T>(schema: Shape, value: unknown): T {
	if (!matches(schema, value)) throw new Error("Invalid Ultron RPC payload")
	return value as T
}

export const decoded = {
	directory: (value: unknown) => decode<{ directory: string }>(directory, value).directory,
	target: (value: unknown) => decode<ReviewTarget & { origin: string }>(target, value),
	local: (value: unknown) => decode<Local>(localResult, value),
	diffRequest: (value: unknown) => decode<{ directory: string; path: string }>(diffRequest, value),
	diff: (value: unknown) => decode<FileDiff>(diffResult, value),
	review: (value: unknown) => decode<ReviewResult>(reviewResult, value),
	origins: (value: unknown) => decode<Partial<Record<Provider, string>>>(origins, value),
	usageLimits: (value: unknown) => decode<QuotaWindow[]>(array(obj({
		provider: enumeration("Codex CLI", "OpenCode"), name: str(100),
		usedPercent: number, resetsAt: integer, spent: number, limit: number, unit: str(16),
	}, ["spent", "limit", "unit"]), 60), value),
}
export default UltronRpc
// last modified by AI tools on 2026-12-16
