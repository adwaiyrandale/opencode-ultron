#!/bin/sh
set -eu

usage() {
	printf '%s\n' 'Usage: install-ultron.sh [--dry-run] [--update | --uninstall]' \
		'Uses $XDG_CONFIG_HOME/opencode/plugins or ~/.config/opencode/plugins.'
}

dry_run=0
operation=install
for flag in "$@"; do
	case "$flag" in
		--dry-run) dry_run=1 ;;
		--update|--uninstall)
			if [ "$operation" != install ]; then usage >&2; exit 2; fi
			operation=${flag#--}
			;;
		--help|-h) usage; exit 0 ;;
		*) usage >&2; exit 2 ;;
	esac
done

base=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
source=$base
config=${XDG_CONFIG_HOME:-"$HOME/.config"}/opencode
plugins=$config/plugins
entry=$plugins/ultron

case "$config" in
	/*) ;;
	*) printf 'Config path must be absolute: %s\n' "$config" >&2; exit 2 ;;
esac

if [ -L "$plugins" ] || { [ -e "$plugins" ] && [ ! -d "$plugins" ]; }; then
	printf 'Plugin directory collision: %s\n' "$plugins" >&2
	exit 1
fi
if [ -L "$entry" ]; then
	target=$(readlink "$entry")
	if [ "$target" != "$source" ]; then
		printf 'Refusing to replace/remove symlink: %s -> %s\n' "$entry" "$target" >&2
		exit 1
	fi
	if [ "$operation" = uninstall ]; then
		printf 'Remove owned symlink: %s -> %s\n' "$entry" "$target"
		if [ "$dry_run" -eq 0 ]; then unlink "$entry"; fi
		exit 0
	fi
	if [ ! -f "$entry/package.json" ]; then
		printf 'Owned symlink points at incomplete source: %s\n' "$source" >&2
		exit 1
	fi
	printf 'Already installed: %s -> %s\n' "$entry" "$target"
	exit 0
fi
if [ -e "$entry" ]; then
	printf 'Plugin path already exists: %s\n' "$entry" >&2
	exit 1
fi
if [ "$operation" = uninstall ]; then
	printf 'No Ultron symlink at %s\n' "$entry"
	exit 0
fi
if [ ! -f "$source/server.ts" ] || [ ! -f "$source/tui.tsx" ] || [ ! -f "$source/package.json" ]; then
	printf 'Ultron source is incomplete: %s\n' "$source" >&2
	exit 1
fi

if [ ! -d "$plugins" ]; then printf 'Create directory if needed: %s\n' "$plugins"; fi
printf 'Create symlink: %s -> %s\n' "$entry" "$source"
if [ "$dry_run" -eq 0 ]; then
	mkdir -p "$plugins"
	# No -f: an entry created concurrently must not be overwritten.
	ln -s "$source" "$entry"
fi
# last modified by AI tools on 2026-12-16
