import {
	App,
	MarkdownPostProcessorContext,
	Plugin,
	PluginSettingTab,
	Setting,
} from "obsidian";
import {
	CodeGroupSettings,
	DEFAULT_SETTINGS,
} from "./settings";

// ─── Types ─────────────────────────────────────────────────────────────

/** An item collected during the document-level scan. */
interface DocumentItem {
	type: "start" | "end" | "pre";
	element: HTMLElement;
}

// ─── Plugin ────────────────────────────────────────────────────────────

export default class CodeGroupPlugin extends Plugin {
	settings: CodeGroupSettings = DEFAULT_SETTINGS;

	// ── Lifecycle ──────────────────────────────────────────────────

	async onload() {
		await this.loadSettings();

		// Register a markdown post-processor that scans the rendered
		// DOM for `::: code-group … :::` fences and transforms them
		// into tabbed code-group components.
		this.registerMarkdownPostProcessor(
			(element: HTMLElement, _ctx: MarkdownPostProcessorContext) => {
				// Primary path: DOM-walking for `::: code-group` rendered
				// as plain text (most Obsidian versions).
				this.processCodeGroups(element);
				// Fallback path: if some renderer treats `:::` as callouts.
				this.processCalloutCodeGroups(element);
			}
		);

		// Also try a deferred document-level scan.  Some Obsidian
		// versions call the post-processor BEFORE all child elements
		// are attached to the DOM.  A microtask delay lets the browser
		// finish rendering so our scan sees the full content.
		this.registerMarkdownPostProcessor(
			(element: HTMLElement, _ctx: MarkdownPostProcessorContext) => {
				queueMicrotask(() => {
					// Only run if the element is still in the DOM AND
					// we haven't already transformed groups inside it.
					if (element.isConnected) {
						this.processCodeGroups(element);
						this.processCalloutCodeGroups(element);
					}
				});
			}
		);

		// Command palette: insert an editable code-group template.
		this.addCommand({
			id: "insert-code-group-template",
			name: "Insert code group template",
			editorCallback: (editor) => {
				const template =
					"::: code-group\n\n" +
					"```ts\n" +
					"// TypeScript example\n" +
					"```\n\n" +
					"```js\n" +
					"// JavaScript example\n" +
					"```\n\n" +
					"```kotlin\n" +
					"// Kotlin example\n" +
					"```\n\n" +
					":::\n";
				editor.replaceSelection(template);
			},
		});

		// Command palette: show debug info in console.
		this.addCommand({
			id: "show-code-group-debug-status",
			name: "Show code group debug status",
			callback: () => {
				console.log(
					"[VitePress Code Groups]",
					`Plugin loaded. Default label: "${this.settings.defaultLabel}".`
				);
			},
		});

		// Settings tab.
		this.addSettingTab(new CodeGroupSettingTab(this.app, this));

		console.log("[VitePress Code Groups] Plugin loaded.");
	}

	onunload() {
		console.log("[VitePress Code Groups] Plugin unloaded.");
	}

	// ── DOM walking ────────────────────────────────────────────────

	/**
	 * Walk the rendered DOM looking for `::: code-group … :::` blocks
	 * and transform them into tabbed components.
	 *
	 * Obsidian does **not** natively parse `:::` as a callout (that's
	 * VitePress/Markdown-it container syntax).  Instead, Obsidian
	 * renders the text `::: code-group` as a paragraph (or text node)
	 * and the code blocks as `<pre>` elements.
	 *
	 * **Key design decision:** We scan the **entire** rendered element
	 * at the document level rather than per-container.  Obsidian's
	 * reading mode may split `::: code-group` markers, code blocks, and
	 * the closing `:::` across **multiple sibling DOM containers**
	 * (e.g. separate `.markdown-preview-section` elements).  A document-
	 * level scan collects every marker and `<pre>` element regardless of
	 * nesting depth, sorts them in document order, and pairs them
	 * correctly — even when start and end live in different containers.
	 */
	private processCodeGroups(element: HTMLElement): void {
		// ── Debug: log details about the incoming element ────────
		const elTag = element.tagName.toLowerCase();
		const elClasses = Array.from(element.classList).join(", ");
		const elChildCount = element.childNodes.length;
		const elTextPreview = (element.textContent ?? "")
			.trim()
			.slice(0, 300);

		console.log(
			"[VitePress Code Groups] ══════════════════════════════"
		);
		console.log(
			"[VitePress Code Groups] processCodeGroups called:",
			`<${elTag}>`,
			`classes=[${elClasses}]`,
			`children=${elChildCount}`,
			`isConnected=${element.isConnected}`
		);
		console.log(
			"[VitePress Code Groups] element.textContent preview:",
			elTextPreview
		);

		// Dump the direct children so we can see the DOM structure.
		const childSummary = Array.from(element.childNodes).map(
			(n, idx) => {
				if (n.nodeType === Node.ELEMENT_NODE) {
					const e = n as HTMLElement;
					return `[${idx}] <${e.tagName.toLowerCase()}>.${Array.from(e.classList).join(".")} text="${(e.textContent ?? "").trim().slice(0, 80)}"`;
				}
				const txt = (n.textContent ?? "").trim().slice(0, 40);
				return `[${idx}] #text "${txt}"`;
			}
		);
		console.log(
			"[VitePress Code Groups] Direct children:",
			childSummary
		);

		// Locate the outermost markdown container so we see every
		// block regardless of how Obsidian has partitioned the DOM.
		const root = this.findMarkdownRoot(element);

		console.log(
			"[VitePress Code Groups] Scanning root:",
			`<${root.tagName.toLowerCase()}>`,
			`classes=[${Array.from(root.classList).join(", ")}]`,
			`sameAsElement=${root === element}`,
			`children=${root.childNodes.length}`
		);

		// ── Raw text check ────────────────────────────────────────
		const rootText = root.textContent ?? "";
		const hasStartText = rootText.includes("::: code-group");
		const hasEndText = rootText.includes("\n:::");
		console.log(
			"[VitePress Code Groups] Raw text in root:",
			`hasStart="::: code-group"=${hasStartText}`,
			`hasEnd="\\n:::"=${hasEndText}`,
			`rootTextLength=${rootText.length}`
		);

		if (!hasStartText && !hasEndText) {
			// Try searching the document body as a last resort.
			const bodyText = document.body.textContent ?? "";
			const bodyHasStart = bodyText.includes("::: code-group");
			console.log(
				"[VitePress Code Groups] ⚠ Root has NO markers. " +
					`document.body has "::: code-group"=${bodyHasStart}` +
					` (bodyTextLength=${bodyText.length})`
			);
		}

		let transformedCount = 0;

		// Each transformation mutates the DOM (elements are moved /
		// removed), so we re-scan after every successful pass.
		for (let pass = 0; pass < 50; pass++) {
			const ok = this.findAndTransformOneCodeGroup(root);
			if (!ok) break;
			transformedCount++;
		}

		console.log(
			"[VitePress Code Groups] Done —",
			transformedCount,
			"code-group(s) transformed."
		);
	}

	/**
	 * Find the best root element for document-level scanning.
	 *
	 * The post-processor `element` may be the entire reading view or a
	 * nested section.  We walk up to the outermost markdown container
	 * so that we can see code-group markers and code blocks even when
	 * Obsidian has split them across several sibling containers.
	 */
	private findMarkdownRoot(element: HTMLElement): HTMLElement {
		// Prefer explicit markdown-view wrappers when they exist.
		const readingView =
			element.closest<HTMLElement>(".markdown-reading-view");
		if (readingView) return readingView;

		const previewView =
			element.closest<HTMLElement>(".markdown-preview-view");
		if (previewView) return previewView;

		// Fallback: use the element that was handed to us.
		return element;
	}

	// ── Document-level item collection ────────────────────────────

	/**
	 * Collect every code-group marker (`::: code-group` / `:::`) and
	 * every `<pre>` code block inside `root`, then return them sorted
	 * in **document order**.
	 *
	 * Markers are detected by inspecting leaf-most elements whose
	 * `textContent` matches the expected patterns.  This works
	 * regardless of how deeply Obsidian nests the rendered markdown.
	 */
	private collectDocumentItems(root: HTMLElement): DocumentItem[] {
		const items: DocumentItem[] = [];

		// ── Phase 1: find marker elements ──────────────────────────
		// Look at *every* element whose textContent matches a marker
		// pattern, then keep only the innermost (leaf-most) matches so
		// we don't double-count a marker that appears on a wrapper div
		// and again on the inner <p>.
		const allEls = Array.from(
			root.querySelectorAll<HTMLElement>("*")
		);
		const candidateMarkers: HTMLElement[] = [];

		for (const el of allEls) {
			// Skip elements inside a <pre> — those are code content.
			if (el.closest("pre")) continue;
			// Skip elements already inside a transformed code-group.
			if (el.closest(".code-group-block")) continue;

			const text = (el.textContent ?? "").trim();
			if (
				/^:::\s*code-group\s*$/i.test(text) ||
				text === ":::"
			) {
				candidateMarkers.push(el);
			}
		}

		// Debug: log candidate marker details.
		console.log(
			"[VitePress Code Groups] collectDocumentItems:",
			`totalElements=${allEls.length}`,
			`candidateMarkers=${candidateMarkers.length}`,
			candidateMarkers.map(
				(el) =>
					`<${el.tagName.toLowerCase()}>"${(el.textContent ?? "").trim().slice(0, 60)}"`
			)
		);

		// Keep only the leaf-most markers.
		const leafMarkers = candidateMarkers.filter(
			(el) =>
				!candidateMarkers.some(
					(other) => other !== el && el.contains(other)
				)
		);

		console.log(
			"[VitePress Code Groups] After leaf filter:",
			`leafMarkers=${leafMarkers.length}`,
			leafMarkers.map(
				(el) =>
					`<${el.tagName.toLowerCase()}>"${(el.textContent ?? "").trim().slice(0, 60)}"`
			)
		);

		for (const el of leafMarkers) {
			const text = (el.textContent ?? "").trim();
			items.push({
				type: /^:::\s*code-group\s*$/i.test(text)
					? "start"
					: "end",
				element: el,
			});
		}

		// ── Phase 2: find <pre> elements ────────────────────────────
		const preEls = Array.from(
			root.querySelectorAll<HTMLElement>("pre")
		);
		for (const pre of preEls) {
			// Skip <pre> elements already inside a transformed group.
			if (pre.closest(".code-group-block")) continue;
			items.push({ type: "pre", element: pre });
		}

		console.log(
			"[VitePress Code Groups] pre elements found:",
			preEls.length,
			"(after filtering:",
			items.filter((i) => i.type === "pre").length,
			")"
		);

		// ── Phase 3: sort by document position ─────────────────────
		items.sort((a, b) => {
			const cmp = a.element.compareDocumentPosition(b.element);
			if (cmp & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
			if (cmp & Node.DOCUMENT_POSITION_PRECEDING) return 1;
			return 0;
		});

		// Debug: final item list.
		console.log(
			"[VitePress Code Groups] Sorted items:",
			items.map(
				(i) =>
					`${i.type} <${i.element.tagName.toLowerCase()}>"${(i.element.textContent ?? "").trim().slice(0, 60)}"`
			)
		);

		return items;
	}

	// ── Single-group detection & transformation ────────────────────

	/**
	 * Find **one** well-formed `::: code-group … :::` block inside
	 * `root` and transform it into a tabbed component.
	 *
	 * Returns `true` if a group was successfully transformed, `false`
	 * if no more valid groups remain.
	 *
	 * Malformed blocks (missing end marker, no code blocks, nested
	 * start before end) are skipped with a warning so they don't
	 * prevent other valid groups on the same page from rendering.
	 */
	private findAndTransformOneCodeGroup(root: HTMLElement): boolean {
		const items = this.collectDocumentItems(root);

		for (let i = 0; i < items.length; i++) {
			const item = items[i]!;
			if (item.type !== "start") continue;

			// Found a start marker.  Scan forward for the matching
			// end marker, collecting <pre> elements along the way.
			let endIndex = -1;
			const preElements: HTMLElement[] = [];
			let hitAnotherStart = false;

			for (let j = i + 1; j < items.length; j++) {
				const next = items[j]!;

				if (next.type === "start") {
					// Another start before an end → malformed.
					hitAnotherStart = true;
					break;
				}

				if (next.type === "end") {
					endIndex = j;
					break;
				}

				if (next.type === "pre") {
					preElements.push(next.element);
				}
			}

			// ── Diagnose & skip malformed groups ─────────────────
			if (hitAnotherStart) {
				console.warn(
					"[VitePress Code Groups] Skipping unclosed code-group — " +
						"hit another start before finding end."
				);
				continue;
			}

			if (endIndex === -1) {
				console.warn(
					"[VitePress Code Groups] Skipping unclosed code-group — " +
						"no closing ::: found in document."
				);
				continue;
			}

			if (preElements.length === 0) {
				console.warn(
					"[VitePress Code Groups] Skipping code-group — " +
						"no <pre> code blocks found between markers."
				);
				continue;
			}

			console.log(
				"[VitePress Code Groups] Valid code-group:",
				preElements.length,
				"code block(s)."
			);

			// ── Transform ────────────────────────────────────────
			try {
				this.replaceCodeGroupRange(
					item.element,
					items[endIndex]!.element,
					preElements
				);
				return true; // success — caller will re-scan
			} catch (err) {
				console.warn(
					"[VitePress Code Groups] Error transforming code-group:",
					err
				);
				continue;
			}
		}

		return false;
	}

	// ── Surgical range replacement ─────────────────────────────────

	/**
	 * Replace a `::: code-group … :::` range in the DOM with the
	 * tabbed code-group component.
	 *
	 * Unlike the old sibling-only approach, `startEl` and `endEl` may
	 * live in **different** parent containers.  We operate surgically:
	 *
	 * 1. Detach every `<pre>` from its current parent.
	 * 2. Build the tabbed component from those `<pre>` elements.
	 * 3. Insert the component before the start marker.
	 * 4. Remove the start and end marker elements.
	 *
	 * Any wrapper elements that become empty as a result are harmless
	 * (they collapse to zero height).
	 */
	private replaceCodeGroupRange(
		startEl: HTMLElement,
		endEl: HTMLElement,
		preElements: HTMLElement[]
	): void {
		// 1. Detach all <pre> elements so they survive cleanup.
		for (const pre of preElements) {
			if (pre.parentNode) {
				pre.parentNode.removeChild(pre);
			}
		}

		// 2. Build the tabbed component.
		const component = this.buildCodeGroupComponent(preElements);

		// 3. Insert the component right before the start marker.
		const startParent = startEl.parentNode;
		if (startParent) {
			startParent.insertBefore(component, startEl);
		}

		// 4. Remove the fence markers.
		if (startEl.parentNode) {
			startEl.parentNode.removeChild(startEl);
		}
		if (endEl.parentNode) {
			endEl.parentNode.removeChild(endEl);
		}
	}

	// ── Marker detection ───────────────────────────────────────────

	/**
	 * Does this DOM node represent the `::: code-group` start fence?
	 *
	 * In Obsidian's reading view the text is usually rendered as a
	 * `<p>` element or a bare text node whose entire content is
	 * `::: code-group`.
	 */
	private isCodeGroupStart(node: ChildNode): boolean {
		const text = (node.textContent ?? "").trim();
		// Match exactly "::: code-group" (case-insensitive) with
		// optional trailing whitespace / newlines.
		return /^:::\s*code-group\s*$/i.test(text);
	}

	/**
	 * Does this DOM node represent the `:::` closing fence?
	 */
	private isCodeGroupEnd(node: ChildNode): boolean {
		const text = (node.textContent ?? "").trim();
		// Must be exactly ":::" (three colons, nothing else).
		return text === ":::";
	}

	// ── Pre-element collection ─────────────────────────────────────

	/**
	 * Recursively collect all `<pre>` elements inside a DOM node.
	 *
	 * We collect at any nesting depth because some Obsidian themes
	 * or plugins wrap code blocks in additional `<div>` containers.
	 */
	private collectPreElements(
		node: ChildNode,
		result: HTMLElement[]
	): void {
		if (node.nodeType !== Node.ELEMENT_NODE) return;

		const el = node as HTMLElement;

		if (el.tagName === "PRE") {
			result.push(el);
			return; // Don't recurse inside a pre — it's a leaf.
		}

		// Recurse into children.
		for (const child of Array.from(el.childNodes)) {
			this.collectPreElements(child, result);
		}
	}

	// ── Component builder ──────────────────────────────────────────

	/**
	 * Build the tabbed code-group DOM structure from an array of
	 * `<pre>` elements.
	 *
	 * Produces:
	 * ```html
	 * <div class="code-group-block">
	 *   <div class="code-group-tabs">
	 *     <button class="code-group-tab is-active">C</button>
	 *     <button class="code-group-tab">Kotlin</button>
	 *   </div>
	 *   <div class="code-group-panels">
	 *     <div class="code-group-panel is-active"><pre>…</pre></div>
	 *     <div class="code-group-panel"><pre>…</pre></div>
	 *   </div>
	 * </div>
	 * ```
	 */
	private buildCodeGroupComponent(
		preElements: HTMLElement[]
	): HTMLElement {
		// Extract label info for each code block.
		const tabs = preElements.map((pre) => {
			const code = pre.querySelector("code");
			return {
				label: this.extractLabel(code, pre),
				preElement: pre,
			};
		});

		// — Wrapper —
		const wrapper = document.createElement("div");
		wrapper.addClass("code-group-block");

		// — Tab bar —
		const tabBar = document.createElement("div");
		tabBar.addClass("code-group-tabs");

		for (let i = 0; i < tabs.length; i++) {
			const tab = tabs[i]!;
			const button = document.createElement("button");
			button.addClass("code-group-tab");
			button.setText(tab.label);
			button.setAttribute("type", "button");
			button.setAttribute("data-index", String(i));

			if (i === 0) {
				button.addClass("is-active");
			}

			// Click switches the active panel.
			button.addEventListener("click", () => {
				this.switchTab(wrapper, i);
			});

			tabBar.appendChild(button);
		}

		// — Panels —
		const panelContainer = document.createElement("div");
		panelContainer.addClass("code-group-panels");

		for (let i = 0; i < tabs.length; i++) {
			const tab = tabs[i]!;
			const panel = document.createElement("div");
			panel.addClass("code-group-panel");

			if (i === 0) {
				panel.addClass("is-active");
			}

			// Move the pre element into the panel.
			panel.appendChild(tab.preElement);

			panelContainer.appendChild(panel);
		}

		wrapper.appendChild(tabBar);
		wrapper.appendChild(panelContainer);

		return wrapper;
	}

	// ── Label extraction ───────────────────────────────────────────

	/**
	 * Determine the display label for a code block.
	 *
	 * Priority:
	 *  1. `data-heading` / `data-title` / `data-language` attribute
	 *     on `<code>` or `<pre>` (set by Obsidian or themes).
	 *  2. Language class on `<code>` (`language-ts` → `TS`).
	 *  3. User-configured default label.
	 */
	private extractLabel(
		code: HTMLElement | null,
		pre: HTMLElement
	): string {
		// Try several attribute names that Obsidian or themes may set
		// for the code-block title / bracket label.
		const attrNames = [
			"data-heading",
			"data-title",
			"data-language",
			"data-label",
		];
		for (const attr of attrNames) {
			const val =
				code?.getAttribute(attr) ?? pre.getAttribute(attr);
			if (val && val.trim().length > 0) return val.trim();
		}

		// Derive from language class on the `<code>` element.
		if (code) {
			const langClass = Array.from(code.classList).find((c) =>
				c.startsWith("language-")
			);
			if (langClass) {
				const lang = langClass.replace("language-", "");
				return lang.toUpperCase();
			}
		}

		// Fallback.
		return this.settings.defaultLabel;
	}

	// ── Tab switching ──────────────────────────────────────────────

	/**
	 * Switch the active tab in a code-group component.
	 */
	private switchTab(container: HTMLElement, targetIndex: number): void {
		const tabButtons =
			container.querySelectorAll<HTMLElement>(".code-group-tab");
		tabButtons.forEach((btn, idx) => {
			if (idx === targetIndex) {
				btn.addClass("is-active");
			} else {
				btn.removeClass("is-active");
			}
		});

		const panels =
			container.querySelectorAll<HTMLElement>(".code-group-panel");
		panels.forEach((panel, idx) => {
			if (idx === targetIndex) {
				panel.addClass("is-active");
			} else {
				panel.removeClass("is-active");
			}
		});
	}

	// ── Fallback: callout-based detection ──────────────────────────

	/**
	 * Some Obsidian versions / themes **may** render `::: code-group`
	 * as a callout element.  We also check for this as a secondary
	 * path so the plugin works across different rendering pipelines.
	 *
	 * This is invoked by the post-processor alongside the DOM-walking
	 * approach.  Both paths are safe — they operate on disjoint
	 * parts of the DOM.
	 */
	private processCalloutCodeGroups(element: HTMLElement): void {
		const callouts = element.querySelectorAll<HTMLElement>(
			'[data-callout="code-group"]'
		);
		if (callouts.length === 0) return;

		console.log(
			"[VitePress Code Groups] Found",
			callouts.length,
			"callout-based code-group(s)."
		);

		callouts.forEach((callout) => {
			try {
				this.transformCalloutCodeGroup(callout);
			} catch (err) {
				console.warn(
					"[VitePress Code Groups] Failed to transform callout code-group:",
					err
				);
			}
		});
	}

	private transformCalloutCodeGroup(callout: HTMLElement): void {
		const content = callout.querySelector<HTMLElement>(".callout-content");
		if (!content) return;

		const preElements = Array.from(content.querySelectorAll("pre"));
		if (preElements.length === 0) return;

		// Hide callout chrome.
		const title = callout.querySelector<HTMLElement>(".callout-title");
		if (title) title.style.display = "none";

		const icon = callout.querySelector<HTMLElement>(".callout-icon");
		if (icon) icon.style.display = "none";

		callout.addClass("code-group-callout");

		// Detach pre elements.
		for (const pre of preElements) {
			if (pre.parentNode) pre.parentNode.removeChild(pre);
		}

		// Build component.
		const component = this.buildCodeGroupComponent(
			preElements as HTMLElement[]
		);

		content.empty();
		content.appendChild(component);
	}

	// ── Settings persistence ───────────────────────────────────────

	async loadSettings(): Promise<void> {
		const stored = await this.loadData();
		this.settings = Object.assign({}, DEFAULT_SETTINGS, stored ?? {});
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
	}
}

// ─── Settings tab ──────────────────────────────────────────────────────

class CodeGroupSettingTab extends PluginSettingTab {
	plugin: CodeGroupPlugin;

	constructor(app: App, plugin: CodeGroupPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		containerEl.createEl("h2", {
			text: "VitePress Code Groups — Settings",
		});

		new Setting(containerEl)
			.setName("Default label")
			.setDesc(
				"Fallback label used when a code block inside a " +
					"code-group has no language identifier. " +
					"For example, a plain ``` fence without a language " +
					"will display this text on its tab."
			)
			.addText((text) =>
				text
					.setPlaceholder("Code")
					.setValue(this.plugin.settings.defaultLabel)
					.onChange(async (value) => {
						const trimmed = value.trim();
						this.plugin.settings.defaultLabel =
							trimmed.length > 0 ? trimmed : "Code";
						await this.plugin.saveSettings();
					})
			);
	}
}
