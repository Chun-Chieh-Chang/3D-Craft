# 3D-Craft 桌面版（Tauri 2）

網頁版放進一個原生視窗：`apps/web` 的建置結果（`apps/web/dist`）由 Tauri 的 WebView2 載入，**不另寫原生程式**。OCCT 的 WASM（42.7 MB）隨安裝檔，離線可啟動。檔案存取走 WebView2 自己的 File System Access API（`showOpenFilePicker`、`showSaveFilePicker`、`showDirectoryPicker`，Windows 原生對話框），所以 `apps/web/src/files.ts` 沒有為桌面版改過。決定與驗證見 [ADR 0052](../../docs/adr/0052-desktop-shell.md)。

## 需要

- Rust（`winget install Rustlang.Rustup`，之後 `rustup default stable-x86_64-pc-windows-msvc`）。
- Visual Studio 2022 Build Tools 的「使用 C++ 的桌面開發」（`winget install Microsoft.VisualStudio.2022.BuildTools --override "--quiet --wait --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"`）。
- WebView2 Runtime（Windows 11 內建）。
- `npm install`（帶進 `@tauri-apps/cli`）。

## 指令

```bash
npm run dev -w @3db/desktop      # 開發：啟動 vite（5391）與原生視窗
npm run build -w @3db/desktop    # 安裝檔：apps/desktop/src-tauri/target/release/bundle/nsis/3D-Craft_<版本>_x64-setup.exe
```

第一次建置要編譯全部 Rust 套件（約 5 分鐘），之後約 2 分鐘。

## 設定上要知道的

- `tauri.conf.json` 的 `bundle.useLocalToolsDir: true`：Tauri 把 NSIS 工具放在 `src-tauri/target/.tauri`，而不是 `%LOCALAPPDATA%\tauri`。**在 Claude 桌面版的工作階段裡建置時，`%LOCALAPPDATA%` 被重新導向到它的套件資料夾，Tauri 要改資料夾名稱時會失敗（「系統無法將檔案移到不同的磁碟機」）；用本機工具資料夾就繞過去了**。一般的終端機兩種都可以。
- 安裝模式是 `currentUser`（不需要系統管理員），語言繁中與英文。
- `capabilities/default.json` 只開 `core:default`：視窗不向外殼要求任何額外權限。
- 解除安裝會刪掉程式、登錄項目與捷徑；**WebView2 的使用者資料**（自動儲存的還原副本、記住的專案資料夾）在 `%LOCALAPPDATA%\app.3dbuilder.desktop`，預設保留。

## 原生引擎（實驗，預設關閉）

安裝檔內的 `engine/` 是跑原生 OCCT 的引擎行程（[ADR 1008](../../docs/adr/1008-engine-process.md) §7）。啟動前設定環境變數 `CRAFT_ENGINE=1`，工程圖視圖、模具與壁厚分析、干涉與間隙檢查就由它計算；出錯時自動改用內建引擎。建置安裝檔或以 `npm run dev` 啟動時會先編譯它，需要 Visual Studio Build Tools 與 `node scripts/setup-native-deps.mjs`。

## 與 AI 代理合作（內建 MCP）

桌面版安裝檔內建本機 MCP 伺服器與執行環境，您不需安裝 Node.js，即可讓 AI 代理操作 3D-Craft。詳細工具與各客戶端範例見 [MCP 說明](../mcp/README.md) 與 [共用建模指引](../../docs/photo-to-cad.md)。

1. 開啟桌面版，選取「工具 → AI 控制」。
2. 確認「工作資料夾」路徑（預設為 `Documents\3D-Craft`），按「複製 MCP 設定」。
3. 將設定貼入 AI 代理（例如 Claude Code、Codex、Antigravity、OpenCode）的 MCP 設定檔，並重新啟動 AI 代理。

設定完成後有兩種用法：
- **工作資料夾模式（預設）**：直接請 AI 代理建立零件、組合件或工程圖，存成 `.3dbx`／`.3dba`／`.3dbd` 後在桌面版開啟編輯。
- **即時修改模式**：請 AI 代理呼叫 `live_status` 取得連線碼，在「工具 → AI 控制」貼上連線碼並按「連線」，即可即時修改開啟中的零件或組合件（每批修改為一個復原步驟，不支援工程圖）。

## 驗證

`tests/e2e/desktop-probe.mjs`：以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222` 啟動視窗後，用 Chrome DevTools Protocol 檢查視窗裡的網頁（安全環境、選擇器、OPFS、IndexedDB、核心是否載入），或用 `--run script.js:__name.method` 在視窗裡跑 `tests/e2e/` 的瀏覽器腳本（要用 `npm run dev -w @3db/desktop` 的開發版，它才提供 `/@fs/`）。

`app-icon.png` 是圖示的來源（1024 × 1024）；`npx tauri icon app-icon.png` 重新產生 `src-tauri/icons/`（行動版的 `android`、`ios` 資料夾不用，已在 `.gitignore`）。
