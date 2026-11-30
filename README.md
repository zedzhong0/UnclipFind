# UnclipFind

> Find the words behind the ellipsis.

UnclipFind searches truncated titles and collapsed sections in Chrome and Firefox. It highlights the words hidden behind an ellipsis and can temporarily open a disclosure at the matching passage. Searches run entirely on your device.

## Demos

**Find a word beyond an ellipsis.** Searching for “Diffusion” reveals the rest of “Introduction to Modern…” while the title keeps its original width.

![UnclipFind highlights “Diffusion” in the clipped part of a title.](docs/demos/clipped-title-search.gif)

**Find an answer in a closed FAQ.** With **Include hidden content** enabled, searching for “30 days” opens the return policy and highlights the deadline. **Restore** closes the answer again.

![A search for “30 days” opens the return policy at the matching sentence, then Restore closes it.](docs/demos/collapsed-disclosure-reveal.gif)

Try both cases on the [local benchmark page](demo/index.html) using the development build below.

## Status

This repository currently targets the functional MVP. It provides clipping-aware literal and regular expression search, match navigation, a Shadow DOM search bar, targeted contextual revealing, exact highlights, and reversible page modifications. Browser-store listings are not published yet.

| Capability                          | Native find              | UnclipFind MVP                  |
| ----------------------------------- | ------------------------ | ------------------------------- |
| Visible text                        | Yes                      | Yes                             |
| Ellipsized and line-clamped matches | May find without showing | Detects and reveals             |
| Exact match navigation              | Yes                      | Yes                             |
| Search inside closed `<details>`    | Browser-dependent        | Opens at the match and restores |
| Open Shadow DOM                     | Browser-dependent        | Traversed                       |
| Local-only processing               | Yes                      | Yes                             |

## Install a development build

Use Node.js 22.23.5 and npm to build this checkout. If you use nvm, run `nvm install` in the project directory once, then `nvm use` when opening a new terminal.

```bash
npm ci
npm run build
```

Chrome:

1. Open `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select `dist/chrome`.

Firefox:

1. Open `about:debugging#/runtime/this-firefox`.
2. Choose **Load Temporary Add-on** and select `dist/firefox/manifest.json`.

Activate the extension with its toolbar button. UnclipFind also suggests `Ctrl+Shift+F` (`Command+Shift+F` on macOS) as a shortcut. Chrome may show **Not set** if the suggested shortcut conflicts with an existing one. Chrome Web Store and Firefox Add-ons links will replace these instructions after publication.

Start the benchmark in a separate terminal and leave it running while testing.

```bash
npm run demo
```

Open [the benchmark](http://127.0.0.1:4173) and activate the extension. If the benchmark is already running, reuse that page. Press `Ctrl+C` in its terminal when you want to stop it.

## Use

Type a query and use Enter or Shift+Enter to move between matches. Turn on **Include hidden content** to search closed disclosures and CSS-hidden text. Selecting a hidden result temporarily opens eligible containers and highlights the match in place. Moving to another result, choosing **Restore**, or closing the search bar undoes the extension’s changes. **Restore** keeps the query and result count.

For a pattern, select **`.*` (Use regular expression)** and enter it without slash delimiters. Try `PKG-\d{3}` on the benchmark to find both shipment IDs. **Match case** also applies to patterns. Regex mode uses RE2 syntax and highlights nonempty matches. Lookaround and backreferences are unsupported.

By default, open UnclipFind with its toolbar button or activation shortcut. While the bar is open, `Ctrl+F` or `Cmd+F` focuses the search box and selects the current query.

**Use ⌘F for UnclipFind in Chrome on Mac.** Open `chrome://extensions/shortcuts`, find **UnclipFind**, and click the pencil beside **Open UnclipFind on the current page**. Press **⌘F** and keep the scope set to **In Chrome**. You can now open UnclipFind directly on a webpage. To switch back to Chrome’s Find, clear the binding or assign UnclipFind another shortcut.

Chrome protects its internal pages. On `chrome://extensions`, use the **Search extensions** field to find an installed extension.

## Architecture

The extension is intentionally framework-free:

- `src/core/search`: DOM text traversal and cross-node literal and regex matching.
- `src/core/visibility`: range geometry and clipping classification.
- `src/core/reveal`: contextual reveal plans and safe hidden-content handling.
- `src/core/highlight`: Custom Highlight API plus non-destructive fallback.
- `src/core/mutations`: idempotent mutation journaling and restoration.
- `src/content`: isolated search UI and session coordination.
- `src/background`: `activeTab` injection from the toolbar or shortcut.
- `tests`: unit coverage and real-browser geometry scenarios.
- `demo`: public benchmark fixture used by browser tests.

Core modules depend on standard DOM APIs rather than extension APIs so the visibility engine can later become a standalone package.

## Permissions

- `activeTab`: access only the page on which the user activates UnclipFind.
- `scripting`: inject the bundled content script after that explicit activation.

The extension requests no browsing-history, storage, cookie, web-request, optional-host, or permanent-host permission. See [PRIVACY.md](PRIVACY.md).

## Development

From the project directory, select the development Node version in your shell (`nvm use` if using nvm). For a first-time browser test setup, run `npx playwright install chromium firefox`.

```bash
npm run check
npm run test:browser
npm run package
```

`npm run check` runs `typecheck`, `lint`, `test:unit`, and `build`. The unpacked extensions are in `dist/chrome` and `dist/firefox`. The browser tests use Playwright, and the package command writes both ZIPs to `dist/packages`. Use `npm run dev` for an unpacked build that updates as you edit.

The Playwright suite injects the built content bundle into the benchmark in actual Chromium and Firefox engines. Loading the unpacked manifest and exercising the toolbar action remains a manual smoke check because Firefox does not expose equivalent unpacked-extension automation.

If UnclipFind helped you find what you were looking for, consider [starring it on GitHub](https://github.com/zedzhong0/UnclipFind).

## License

MIT — see [LICENSE](LICENSE).
