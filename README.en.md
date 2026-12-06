# ZPTE Templates for VSCode

Editor support for the ZPTE (Zandy_Template) template engine with a **LSP-first architecture**:
semantic capabilities are supplied by a single backend,
[zpte-language-server](https://github.com/Zandy/zpte-language-server)
(diagnostics / completion / hover / definition / outline / folding / semantic highlighting),
while this extension is a standard LSP client + VSCode-specific capabilities
(render preview / TextMate fallback highlighting / snippets).

## Architecture

```
                    ┌────────────────────────────────────┐
                    │ zpte-language-server (PHP)         │  ← sole backend of semantic capabilities
                    │ bin/zpte-lsp (stdIO JSON-RPC)      │    separate repo, independent evolution
                    │ diagnostics · completion · hover · │
                    │ definition · outline · folding ·   │
                    │ semanticTokens (0.2.0+)            │
                    └─────────────────┬──────────────────┘
                                      │ LSP 3.17
     ┌────────────────────────────────┼────────────────────────────┐
     │                                │                            │
┌────┴───────────────────┐ ┌──────────┴───────┐ ┌───────────────────┴──────┐
│ VSCode (this extension)│ │ Zed / Neovim /   │ │ JetBrains etc.           │
│ vscode-languageclient  │ │ generic LSP      │ │ LSP consumers            │
│ + render preview       │ │ client (launched │ │ (LSP Support plugin)     │
│   (Webview)            │ │ via config)      │ │                          │
│ + TextMate fallback    │ │                  │ │                          │
└────────────────────────┘ └──────────────────┘ └──────────────────────────┘
```

| Consumer | Semantic capabilities | Integration |
|---|---|---|
| **VSCode (this extension)** | LSP (server bundled with the extension) | official `vscode-languageclient` package |
| Zed | LSP | `languages` config pointing at `bin/zpte-lsp` |
| Neovim | LSP | `nvim-lspconfig`/`vim.lsp.start` launching `php bin/zpte-lsp` |
| JetBrains (PhpStorm etc.) | LSP (native since 2023.2) or TextMate | LSP Support plugin / TextMate Bundles importing `syntaxes/zpte.tmLanguage.json` (highlighting only) |
| Sublime Text | highlighting only | put `syntaxes/zpte.tmLanguage.json` into Packages |

The concrete shape of the server's semantic capabilities (diagnostic error codes, completion
items, hover documentation, definition-jump rules, semanticTokens legend) is defined by the
[zpte-language-server repository](https://github.com/Zandy/zpte-language-server) —
**the extension no longer embeds any language data or semantic implementations**
(removed as of 0.5.0; any remnant means drift).

## Features

- **Semantic capabilities (LSP, supplied by the server)**: structural diagnostics
  (ZTE100–ZTE107, pushed on open/change), completion for directives/filters/is tests,
  bilingual (Chinese/English) hover documentation, definition jumps for include/extends/
  template paths, block-paired outline and folding, semanticTokens (dynamically registered
  by server 0.2.0+, legend `directive/directiveClose/output/filter/string/
  commentLiteral`, layered on top of TextMate)
- **Render preview (E6, VSCode-specific)**: command `zpte.preview` (editor title button +
  command palette) — after the current document is saved, spawns php to render via the
  engine's `outString` and shows the result in a sandboxed Webview
  (`enableScripts: false` + CSP `script-src 'none'`); template dir `zpte.tplDir`,
  injected variables `zpte.previewVars`; render failures are shown in an error panel
  inside the Webview; saving the currently previewed document refreshes automatically
- **Fallback highlighting (VSCode-specific)**: TextMate grammar — directives/outputs/
  template comments in distinct colors, with a CSS `{color:red}` lookahead guard;
  under custom delimiters LSP semanticTokens take over (server 0.2.0+)
- **Structure snippets**: 16 skeletons such as zpte-if / zpte-loop / zpte-foreach /
  zpte-switch (triggered by the `zpte-` prefix)
- **Editing aids**: language-configuration comment toggling, bracket matching, auto closing

## Dependencies

- `vscode-languageclient` (**the only runtime dependency**, Microsoft's official LSP
  client npm package): handles the server process lifecycle, LSP protocol frame
  encoding/decoding, capability negotiation, and consumption of semanticTokens
  dynamicRegistration. The zero-dependency principle was broken at 0.5.0 — this package
  is the industry-standard implementation (an accepted cost of the single semantic
  backend), and in exchange the drift between seven inline providers and the server's
  dual implementations dropped to zero
- The server process needs `php` available on PATH (or set `zpte.phpPath`);
  structural diagnostics require the engine's Template.php (set `zpte.enginePath`,
  or the server falls back by sibling layout)

## Configuration (settings.json)

| Key | Default | Description |
|---|---|---|
| `zpte.phpPath` | `"php"` | Path to the PHP executable (shared by the language server and the render preview) |
| `zpte.enginePath` | `""` | Absolute path to the engine's `Template.php`: sent to the server via initializationOptions (structural diagnostics); also used by the preview; when empty, the server falls back by sibling layout |
| `zpte.tplDir` | `""` | Template root directory: sent to the server (basis for definition jumps); used by the render preview as the engine's tplDir (an empty value makes the preview prompt for configuration) |
| `zpte.serverPath` | `""` | External zpte-language-server directory (development/debugging): when non-empty, launches `<that dir>/bin/zpte-lsp`; when empty, uses the bundled artifact in `server/` |
| `zpte.previewVars` | `"{}"` | Template variables injected into the render preview (JSON object string) |
| `zpte.delimiters.logicLeft` | `"<!--{"` | Left delimiter of logic directives (sent to the server via initializationOptions, consistent with the engine constants) |
| `zpte.delimiters.logicRight` | `"}-->"` | Right delimiter of logic directives |
| `zpte.delimiters.varLeft` | `"{"` | Left delimiter of variable output |
| `zpte.delimiters.varRight` | `"}"` | Right delimiter of variable output |

Configuration changes (`zpte.*`) take effect by restarting the language server
(initializationOptions are sent once at initialize time).

## Commands

| Command | Title | Description |
|---|---|---|
| `zpte.preview` | ZPTE: Render Preview Current Template | After the current document is saved, spawns php and renders via the engine, shown in a sandboxed Webview; same button on the editor title bar (visible for zpte/html); render failures are shown in an error panel inside the Webview |

## Build / Install / Verify

```bash
npm install                # installs vscode-languageclient (with package-lock)
npm run build-server       # copies ../zpte-language-server bin/ src/ data/ → server/
node scripts/check-structure.mjs   # structure self-check (contribution points + server artifacts + zero dual-implementation remnants)
node scripts/smoke-lsp.mjs         # LSP end-to-end smoke (real JSON-RPC × bundled artifacts)
node scripts/smoke-e46.mjs         # render preview smoke (real engine php process)
npx @vscode/vsce package   # package the vsix (server/ and node_modules ship with it)
code --install-extension zpte-templates-0.6.0.vsix
```

See `server/BUILD-INFO.txt` for the server artifact version (source repo/commit/copy time).

### Associated template files

The extension registers the `zpte` language (associated with the `.zpte` extension by
default). ZPTE templates are usually `.htm` — to avoid taking over all HTML files,
associate as needed (settings.json):

```json
{
  "files.associations": {
    "**/templates/**/*.htm": "zpte"
  }
}
```

## Syntax at a glance

```html
<!--{if $a > 5}-->...<!--{elseif $b is not empty}-->...<!--{else}-->...<!--{/if}-->
<!--{loop $rows as $row}-->{$row.name|escape}<!--{loop-else}-->empty<!--{/loop}-->
<!--{trans key="welcome" name="$user"}-->
```

For the full syntax see `docs/syntax.md` in the engine repository.

## Known limitations

- **Semantic behavior is bound to the server version**: diagnostic timing (open/change
  push), completion items, hover documentation, and jump rules are all decided by
  zpte-language-server — upgrading the server takes effect for all consumers at once;
  the extension does not tune parameters separately
- **semanticTokens awaits server 0.2.0**: the semantic-highlighting consumer side is
  ready (dynamicRegistration) and activates automatically once the server declares the
  capability; until then, expression-internal coloring under custom delimiter
  combinations relies on TextMate with default delimiters (the same known gap as
  before 0.4.0)
- **Config hot reload**: `zpte.*` changes take effect by restarting the language server
  (the server only reads initializationOptions); diagnostics/completion are briefly
  unavailable during the restart window
- **Render preview**: renders from on-disk content (auto-saves before triggering); the
  compile cache lives in the system temp directory `zpte-vscode-preview-cache`; the
  Webview disables scripts and allows no local resources, so relative-path assets in
  template output are not resolved or loaded; `zpte.previewVars` must be a JSON object
  string
- **Definition jump shape** (server implementation): `include` uses the bare
  PHP-file-path form (the engine does not support the `file="…"` attribute form);
  dynamic paths containing `$` are not jumped; jumps are unavailable when
  `zpte.tplDir` is empty (the server does not fall back to the workspace root —
  semantics differ from the extension's inline era)
- **Completion trigger characters**: `{ | space / -` (the server sends trigger
  characters from data/zpte.json, designed for default delimiters)

## License

MIT
