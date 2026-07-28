/**
 * Persistent settings for the VitePress Code Groups plugin.
 *
 * These values are saved to / loaded from Obsidian's `data.json`
 * inside the plugin folder automatically via `Plugin.loadData()`
 * and `Plugin.saveData()`.
 */

export interface CodeGroupSettings {
	/**
	 * Fallback label used when a code block inside a `::: code-group`
	 * container has no detectable language identifier on its fence.
	 */
	defaultLabel: string;
}

/** Sensible defaults applied on first run or after a reset. */
export const DEFAULT_SETTINGS: CodeGroupSettings = {
	defaultLabel: "Code",
};
