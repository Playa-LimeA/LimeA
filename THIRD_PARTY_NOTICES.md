# Third-party notices

## Mozilla PDF.js

LimeA uses the unmodified `pdfjs-dist` 6.5.438 distribution from https://github.com/mozilla/pdf.js for local PDF text extraction and original-page preview. PDF.js is licensed under Apache-2.0. Its full license is distributed in `out/main/pdf-resources/LICENSE` and `out/renderer/pdf-resources/LICENSE`.

The bundled character maps, standard fonts and WebAssembly resources retain their upstream license files in the corresponding `pdf-resources/cmaps`, `pdf-resources/standard_fonts` and `pdf-resources/wasm` directories. The optional `@napi-rs/canvas` runtime dependency retains its license with its package.

## DeepSeek Harness terminal

The terminal screen integration and terminal-theme.ts are adapted from packages/client/ui-sidebar-terminal in https://github.com/deepseek-ai/deepseek-harness at fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159. LimeA replaces the host transport, lifecycle and persistence adapters.

MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Cyrene-Agent

`src/shared/mcp-import.ts` adapts the configuration parsing helpers from [Cyrene-Agent](https://github.com/Playa-Cyrene/Cyrene-Agent) (`src/renderer/react/features/settings/McpSettingsPanel.tsx`, source revision `c99db07776267acbfa0064399543ac8106034597`). Copyright (c) 2026 Playa, MIT License. Full notice: [third-party/Cyrene-Agent-LICENSE.txt](third-party/Cyrene-Agent-LICENSE.txt).
