import { Plugin } from "@opencode/plugin"
import { realpath } from "node:fs/promises"
import { parse } from "node:path"
import { GitService, within } from "./git-service.ts"
import { ReviewService, reviewSettings, type Provider } from "./review-service.ts"
import { decoded, UltronRpc } from "./rpc.ts"
import { codexLimits } from "./codex-quota.ts"

export default Plugin.define({
	id: "ultron",
	async setup(context) {
		const lifetime = new AbortController()
		const enabled: Provider[] = []
		const configured = context.options.reviews ?? process.env.ULTRON_REVIEW_PROVIDERS?.split(",").map((name) => name.trim())
		if (Array.isArray(configured)) {
			if (configured.includes("gerrit")) enabled.push("gerrit")
			if (configured.includes("bitbucket")) enabled.push("bitbucket")
		}
		const reviews = new ReviewService(reviewSettings(process.env, enabled), fetch, Date.now, lifetime.signal)
		const root = await realpath(context.location.project.directory).catch(() => "")
		const location = await realpath(context.location.directory).catch(() => "")
		const git = new GitService()
		const scope = async (signal: AbortSignal) => {
			const known = await context.worktree.list({ projectID: context.location.project.id }, { signal }).catch(() => [])
			const members = (await Promise.all(known.slice(0, 30).map((entry) => realpath(entry.directory).catch(() => "")))).filter(Boolean).sort()
			const permits = (path: string) => path === location ||
				!!(root && root !== parse(root).root && within(root, path)) || members.some((member) => within(member, path))
			return { permits, identity: JSON.stringify([root, location, members]) }
		}
		const registration = await context.rpc.register(UltronRpc, {
			async nimbusLocal(input, call) {
				const directory = decoded.directory(input)
				const signal = AbortSignal.any([call.signal, lifetime.signal])
				return git.read(directory, signal, await scope(signal))
			},
			async nimbusDiff(input, call) {
				const { directory, path } = decoded.diffRequest(input)
				const signal = AbortSignal.any([call.signal, lifetime.signal])
				return git.diff(directory, path, signal, await scope(signal))
			},
			async reviewOrigins() { return reviews.origins() },
			async usageLimits(_input, call) {
				if (call.signal.aborted || lifetime.signal.aborted) return []
				return codexLimits()
			},
			async nimbusReview(input, call) {
				const { origin, ...target } = decoded.target(input)
				if (origin !== reviews.origins()[target.provider]) return { error: "unconfigured" }
				return reviews.read(target, AbortSignal.any([call.signal, lifetime.signal]))
			},
		})
		return async () => {
			lifetime.abort()
			await registration.dispose()
		}
	},
})
// last modified by AI tools on 2026-12-16
