# VitePress Code Groups

An offline Obsidian plugin that renders VitePress `::: code-group` blocks as tabs in Reading view.

## Write a code group

````markdown
::: code-group

```ts [example.ts]
export const answer: number = 42;
```

```js [example.js]
export const answer = 42;
```

:::
````

The label in brackets is optional. When omitted, the language name is used (or the configurable default label when no language is set).

## Use

1. Build with `npm run build`.
2. Copy `main.js`, `manifest.json`, and `styles.css` to `<vault>/.obsidian/plugins/vitepress-code-groups/`.
3. Enable **VitePress Code Groups** in **Settings → Community plugins**.

Use **Insert code group template** from the command palette to insert an editable starter group.

The plugin runs entirely locally and does not access the network.

## Debugging

Open Obsidian's developer tools with **Ctrl+Shift+I**, select **Console**, then reload the plugin. Filter for `VitePress Code Groups`. The plugin writes standard console logs when it loads and when it finds a code group. You can also run **Show code group debug status** from the command palette. If neither the load notification nor this command appears, verify that the folder is named `vitepress-code-groups` and contains all three release files.
