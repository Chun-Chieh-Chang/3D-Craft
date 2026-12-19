# AI 組合件 MCP 實施計畫

**目標**是讓使用者從已設定 3D-Builder MCP 的 Agent 發起組裝，以現有零件檔建立可編輯組合件，在確認預覽、配合與干涉後儲存 `.3dba`。

**架構**沿用 TypeScript 的 `AssemblyDoc`、`applyAssemblyCommand`、`solveAssembly`、`findInterference` 和 `writeAssemblyFile`。MCP 加入獨立的組合件工作階段，調用現有核心並管理來源文件、候選變更與檔案輸出。第一階段透過 stdio 操作獨立組合件，之後才擴充現有視窗同步與照片入口。

## 1. 使用與交付流程

1. 使用者把底板、支架、軸等 `.3dbx` 放入 MCP 工作區，在已接入的 Agent 指定來源檔、元件及已知配合。Codex 與 Claude Code 是預設入口。
2. Agent 查詢可選的平面與圓柱面，若有多個孔符合條件就把候選交給使用者選擇。以同心、重合或距離配合試建。
3. 3D-Builder 回傳 PNG、配合狀態、各元件剩餘自由度、干涉元件對與共享體積。必要時回報無法檢查的元件與原因。
4. 使用者確認後套用同一組變更，存成 `.3dba`。使用者以 3D-Builder 開啟組合件與來源零件，可接續修改。

### Agent 接入範圍

使用同一套 MCP 工具契約、驗收案例與提示詞。依客戶端的執行位置、傳輸方式與權限設定接入，測試記錄以實際客戶端和版本為單位。

| 驗收對象 | 接入起點 |
|---|---|
| Codex、Claude Code | 預設驗收入口，沿用現有本機 MCP 設定與工具核准。 |
| Agnes Code、Antigravity、Cline、Kiro、MiniMax Code、OpenCode、Qoder、TRAE、WorkBuddy AI | 先依[現有照片建模指引](../../photo-to-cad.md)確認各版本的接法，用同一組合件案例逐一驗收。 |
| ChatGPT Classic、DeepSeek Harness、KiroCrew | 開工時先辨識捷徑對應的產品、版本與執行環境，再查該環境的本機或遠端 MCP 能力。截圖只用於確定驗收對象。 |

每個客戶端記錄四項證據：

1. 能列出組合件工具及讀取參數格式。
2. 能查詢零件參照、試建及取得診斷，並能向使用者呈現預覽或提供可開啟的 PNG。
3. 確認後能套用並儲存 `.3dba`，用 3D-Builder 重開後核對來源零件、配合及姿態。
4. 到照片階段時，再分別驗證附圖、關鍵尺寸追問及照片到模型的完整流程。

若該版本只能使用遠端 MCP，記錄需要的傳輸方式、身分驗證與檔案存取，另行評估受控的遠端接入。測試結果標為已驗證、待驗證或受阻，並附原因與證據。

## 2. 第一階段工具契約

| MCP 工具 | 輸入與結果 |
|---|---|
| `assembly_new` | 建立空白組合件。已有未儲存變更時回傳拒絕原因，避免清掉工作。 |
| `assembly_open` | 重開工作區內首版子集的 `.3dba`，依檔案目錄解析來源並先求解，通過後才切換。 |
| `assembly_query_elements` | 接受已有的元件 ID 或工作區內的零件路徑。回傳候選面及基準的持久參照、幾何類型與局部座標。零件路徑查詢可用於尚未插入的元件。 |
| `assembly_apply_commands` | 接受 `commands`、`dry_run`，以及可選的 `preview`。首批命令限 `insertComponent`、`setFixed`、`setPlacements`、`insertMate`。配合限平面重合／距離及圓柱同心。回傳 `committed`、配合診斷、元件姿態、自由度與選用的 PNG。 |
| `assembly_inspect` | 回傳目前已套用的元件、配合狀態、剩餘自由度，並可要求干涉報告與 PNG。 |
| `assembly_save` | 接受工作區內的新 `.3dba` 路徑，回傳儲存路徑及來源檔清單。 |

命令 JSON Schema 與執行期驗證使用同一份定義。求解結果中的 Map 明確轉成 JSON 陣列或物件。配合端點保留元件 ID 與持久幾何參照，測試要證明同一零件的兩個實例可分別選取。姿態使用原生 `Pose`，距離用 mm，非法數值與不適用的配合類型須明確拒絕。

試跑、求解失敗與來源檔失效均保留先前的組合件。自由度未歸零可代表預期運動，例如定位銷保留自轉。干涉報告顯示真實重疊，也可供使用者確認刻意設計的過盈。求解成功與干涉狀態分別回報，存在未知或失敗的對時不得顯示「無干涉」。

## 3. 實施順序

### A. 來源零件與組合件交易

- [ ] 先在 `apps/mcp/test/assembly.test.ts` 新增實體測試。用測試套件既有的真實零件樣本，先查詢面參照，再批次插入兩個零件。驗證試跑後組合件仍為空白，正式套用後有兩個元件，插入缺檔或錯誤引用後原快照相同。
- [ ] 新增 `apps/mcp/src/assemblySession.ts`。依現有 `CadSession.inside()` 的路徑與連結限制，共用檔案系統防線。零件用 `readPartFile` 載入，連同原始 blob 重建。候選變更用 `applyAssemblyCommand` 依序產生，重建並求解通過後才替換快照。
- [ ] 在 `apps/mcp/src/assemblyTools.ts` 定義 Schema 與執行入口，從 `apps/mcp/src/server.ts` 接入原有序列化工具佇列。組合件和現有零件各自管理狀態及幾何生命週期。
- [ ] 來源檔先支援直接插入 `.3dbx`。嵌套 `.3dba`、路徑越界、缺檔及不能重建的來源，回傳具體原因。首次實施時依核心資源與真實樣本量測決定批次上限。

### B. 配合、量測及干涉

- [ ] 使用 `packages/regen/src/assembly.ts` 的真實拓撲與 `solveAssembly`，對照 `packages/model/src/assembly.ts` 命令及 `packages/assembly/src/solver.ts` 的配合結果。配合失敗、未解析或衝突均拒絕套用。選取歧義回傳候選及幾何量測。
- [ ] 以 10 mm 立方體建立三個干涉驗收姿態。沿 X 位移 11 mm 為分離，10 mm 為接觸，8 mm 為重疊，預期共享體積為 200 mm³。用 `packages/regen/src/interference.ts` 的 `findInterference` 驗證，沿用包圍盒預篩，將重疊形狀轉成純資料後在 `finally` 釋放。測試明確斷言體積、元件 ID 及缺件診斷。
- [ ] 用 `tests/support/goldenJig.ts` 的底板及定位銷建立同心與端面重合案例。以實件幾何核對軸線位置、貼合平面及保留一個旋轉自由度，並用相反配合驗證交易拒絕。需要新增參數化核心特徵時，加入 100–200 組 fuzz，取實際 Emscripten heap 並先斷言基準大於零。

### C. 預覽、儲存及 Agent 發起

- [ ] 重用 `apps/mcp/src/render.ts` 的 PNG 渲染。在共用投影入口傳入求解後的零件與姿態，透過 `projectDrawingView` 渲染候選或當前組合件。測試用偏心配置驗證位置與方向，並核對結果含可解碼的 PNG。
- [ ] 使用 `packages/io/src/assemblyFile.ts` 的 `writeAssemblyFile`。來源檔參照按組合件所在目錄重算相對路徑，符合現有原生路徑規則。以獨占建立方式避免覆蓋已有檔案。測試寫入子目錄後，用原生讀檔器重開並解析來源，重求解後核對元件 ID、配合及姿態。
- [ ] 擴充 `apps/mcp/test/e2e.test.ts`，用正式建置產物與 SDK stdio 驗證「查參照 → 試建 → 量測／預覽 → 套用 → 儲存」。擴充 `apps/mcp/README.md`，加入共用提示詞、幾何參照範例及各 Agent 的實測相容表。預設客戶端通過後，用相同案例驗證截圖所列工具。

### D. 接入現有視窗及照片

- [ ] 第一階段完整工作流通過後，再接 GUI 即時連線。沿用現有版本與編輯衝突處理，將一次確認的批次做成一筆 undo。增加畫面驗收並依專案規則執行全量 `verify:ui`。
- [ ] 在已驗證的組合件能力上擴充 Agent 指引。先從已知零件清單與使用者確認的配合開始，再讓 Agent 依多張照片提出拆件候選。驗收一組有實測尺寸的底板、支架、軸，要求先確認遮蔽特徵、接觸方式與預期自由度，最後重開及量測組合件。
- [ ] 後續依需求評估 BOM、組合件 STEP、圖面與交付檔雜湊。第一階段的交付證據採原生重開、重求解與實際量測。
  - 2026-11-14 排序（Claude Code，使用者同意依建議順序）：① 交付輸出 BOM／組合件 STEP（重用 GUI 的 `buildBom`／`bomCsv` 與 `stepStructure`／`exportAssemblyStep`，風險最低，完成後 Agent 可從建組合件一路做到交付）→ ② GUI 即時連線 → ③ 多張照片建組合件（需使用者提供實物照片與實測尺寸）→ ④ 各客戶端驗收（需使用者在各客戶端核准工具）。圖面牽涉工程圖模組，① 完成後另行評估。
  - ① 工具契約 `assembly_export { path, format: 'step' | 'bom_csv' }`：輸出工作階段內目前的組合件（不必先存檔）。拒絕：沒有元件、任一配合未解；副檔名與格式不符（`.step`／`.stp`、`.csv`）；路徑在工作區外或目的資料夾不存在；檔案已存在（與 `assembly_save` 相同的獨占建立，不覆寫）。STEP：每個來源零件寫一次、每個元件依求解後的位姿放置、保留面顏色，產品名稱取自檔名。BOM：與 GUI 相同的平面零件表（項次、名稱、數量、廠商、料號、檔案），標題用工作階段語言；檔案欄是工作區內的來源路徑。
  - ① 已實作（2026-11-14）：`AssemblySession.export`，與 `evaluate` 共用載入、參照檢查與求解（`solve`）。驗收見 `apps/mcp/test/assembly.test.ts`「exports the solved assembly…」：STEP 以 `Kernel.readAssemblyStep` 讀回（非寫入端），各零件體積對照測試內獨立重建的來源（比值 1 ± 1e-6）、面數相同；四個元件的位置對照求解結果，旋轉矩陣對照位姿四元數（含一個繞 z 轉 90° 的元件，轉置後的真值會失敗，確認行列方向）；上色零件的六面都是 `#ff0000`。BOM 以手寫的期望列比對（同檔兩個實例數量為 2）。七種突變皆轉紅。e2e 經正式建置的 stdio 伺服器呼叫一次兩種格式。**未涵蓋**：配合未解的拒絕無法經工具觸發（只有可解的批次才會套用），只在來源零件於套用後被改動時才會發生，屬防禦。

## 4. 驗收及交接

- [x] 2026-11-14 首輪基線：`npm test -- tests/phase2/golden-assembly.test.ts tests/phase3/interference.test.ts packages/io/test/assemblyFile.test.ts --maxWorkers 1`，3 檔、29 項通過。
- [ ] 實施後執行 `npm test -- apps/mcp/test packages/model/test/assembly.test.ts packages/io/test/assemblyFile.test.ts tests/phase2/golden-assembly.test.ts tests/phase3/interference.test.ts --maxWorkers 2`。通過上述測例後執行 typecheck、四個 lint、docs:sync 與 GitHub CI。CI 失敗依 AGENTS §3.6 查證並修復。
- [ ] 在 `DEV_LOG.md` 記錄紅隊四問及可查證結果，在 `handoff.md` 記錄工具範圍、實測案例及待辦。實施時查現有 ADR 與 schema 編號，依實際變更決定是否新增。

## 5. 2026-11-14 實施紀錄

- A 至 C 已在 `codex/assembly-mcp` 工作樹實作。首版採 32 元件與 64 配合的工作範圍，並保留獨立零件工作階段。
- 以真實零件驗證配合、試跑回滾、衝突拒絕與重開求解。以兩個立方體量到 200 mm³ 干涉，另測接觸和分離。
- Codex 已探索到五個工具，OpenCode 1.17.4 隔離設定已連線，Claude Code 工作樹設定等待互動核准。完整 stdio 案例由 MCP SDK 驗證，客戶端互動驗收及 D 階段待續。
- 15 檔、126 項相關回歸通過。型別、四個 lint、文件盤點與差異檢查均通過。
- Claude Code 2.1.325 已完成一次隔離 Agent 建模與交付，產物經 `assembly_open` 獨立重新求解，確認位置、配合、干涉量及 PNG。Codex 暫待互動核准，其餘客戶端待驗。
- 後續 ② GUI 即時連線完成（[ADR 0253](../../adr/0253-ai-live-assembly.md)）：連線中且 App 開著組合件時，`assembly_*` 工具改操作 App 的組合件；伺服器先試算，新零件檔請 App 從專案資料夾讀取；開檔、新建、存檔留給使用者。下一步 ③ 多張照片建組合件，需要使用者提供實物照片與實測尺寸。

## 6. 2026-11-22 多客戶端實測矩陣（`v0.7.0` 內建 MCP Sidecar）

以 `v0.7.0` 安裝包內建之 `%LOCALAPPDATA%\3D-Builder\3d-builder-mcp.exe` 與同一組黃金夾具（`locating-plate.3dbx` + `diamond-pin.3dbx`），在隔離工作區 `out/mcp-client-qa/<client>/` 逐一驗證「`assembly_new` → `assembly_query_elements` → `assembly_apply_commands`（`dry_run` + 干涉 + 預覽）→ 正式套用 → `assembly_inspect` → `assembly_save`（`jig.3dba`）→ `assembly_export`（`jig.step`、`jig.csv`）→ `assembly_open` 獨立重求解」：

| 客戶端 | 版本／環境 | 狀態 | 實測證據與備註 |
|---|---|---|---|
| **Claude Code** | `2.1.325`（已驗）／`2.1.328`（本日） | **已驗證（既有）／本日額度受限** | `2.1.325` 已於 2026-11-14 完成隔離組裝、預覽、存檔、重開；`2.1.328` 重測 `v0.7.0` Sidecar 回報週額度達上限（`resets 5pm Asia/Taipei`）。 |
| **Codex** | `codex-cli 0.167.0`（`gpt-6.2-sol`，`reasoning=medium`） | **已驗證通過** | 完整通過全部 6 步驟；產出 `jig.3dba`（818 B）、`jig.step`（118,722 B）、`jig.csv`（124 B）；檢出干涉 `405.396 mm³`；`assembly_open` 重求解一致（0 DOF / 1 DOF）。另發現本機 `~/.codex/config.toml` 仍指向舊路徑 `G3\3D-Builder`。 |
| **OpenCode** | `1.17.4`（`nvidia/z-ai/glm-5.3-flash`，隔離 `XDG_*`） | **已驗證通過** | 完整通過全部 6 步驟；產出 `jig.3dba`（795 B）、`jig.step`（118,799 B）、`jig.csv`（124 B）；檢出干涉 `205.12 mm³`；`assembly_open` 重求解一致（0 DOF / 1 DOF）。註：預設 `~/.config/opencode/opencode.json` 有 V2 `mcp.servers` 格式錯誤與 DB `no such table: data_migration`，隔離設定後正常。 |
| **Kiro** | `kiro-cli 2.21.1`（`--scope workspace`） | **已驗證通過** | 完整通過全部 6 步驟；產出 `jig.3dba`（814 B）、`jig.step`（118,788 B）、`jig.csv`（124 B）；`assembly_open` 重求解一致（0 DOF / 1 DOF）。 |
| **DeepSeek Harness** | `deepseek v0.8.16` | **受阻（餘額不足）** | 成功載入 `3d-builder-mcp.exe`，呼叫模型回傳 `HTTP 402 Insufficient Balance`。 |
| **Qoder** | `qodercli 1.0.25` | **受阻（未登入）** | 已備妥 `out/mcp-client-qa/qoder/mcp.json`，執行回傳 `Not logged in · Please run /login`。 |
| **Antigravity** | `agy 1.5.14`／Gemini 3.8 Flash (Medium) | **CLI 已驗證通過** | 在隔離工作區註冊 Sidecar，僅開放本次所需的組合件工具。完成六步驟，產出 `.3dba`（769 B）、STEP（118,835 B）、BOM CSV（124 B）。獨立重開確認兩配合 `ok`、0／1 DOF，干涉為 405.396 mm³。證據在 `out/mcp-client-qa/antigravity/`。 |
| **Cline** | CLI `3.0.74`／本機 Ollama `llama3.2:latest` | **0.7.1 候選包固定案例通過** | 隔離工作區完成 10 次原生 MCP 呼叫；用結構化輸出限制模型遵循固定步驟與參數。寫出 .3dba／STEP／BOM 並獨立重開，兩配合 `ok`，自由度 `0/1`，干涉 405.396352 mm³。自由規劃的模型曾送錯參數並遭拒。證據在 `out/windows-mcp-candidate/`。 |
| **Agnes Code、KiroCrew、TRAE／TRAE SOLO、WorkBuddy AI、ChatGPT Classic、Eigent、MiniMax Code** | 桌面 GUI／Web | **待 GUI 互動驗收** | 依各客戶端支援的 MCP 方式加入 `3d-builder-mcp.exe`，用同一組合件案例實測。 |

- **共通 UX 觀察**：在 Codex（無推理模式）與 OpenCode（`agnes-3.0-flash`）皆觀察到模型初次呼叫 `insertComponent` 時易將 `file` 誤放入 `component` 內而非頂層欄位；後續可視需求於 `assembly_apply_commands` 錯誤訊息補上明確範例提示。

## 7. 2026-11-30 v0.8.0 本機重驗（`apps/mcp/dist/server.mjs`）

於本機建置 `v0.8.0` MCP 伺服器（`npm run mcp:build` → `apps/mcp/dist/server.mjs` `0.8.0`）後，改以 `node` 啟動並以隔離工作區 `out/mcp-client-qa/<dir>/` 執行重驗（`THREEDB_LIVE=off`）：

| 對象 | 版本／環境 | 狀態 | 實測證據與備註 |
|---|---|---|---|
| **MCP SDK 對照組** | `@modelcontextprotocol/sdk`（`out/mcp-client-qa/sdk-v080/`） | **已驗證通過** | 證實 `v0.8.0` 伺服器本身完整正常：`assembly_new` → `assembly_query_elements`（依幾何選取 4 面）→ `dry_run`（PNG `16,997 B`）→ 套用 → 存檔／匯出 `jig.3dba`（819 B）／`jig.step`（118,721 B）／`jig.csv`（124 B）→ 獨立新行程 `assembly_open` 重求解一致（`valid: true`、兩配合 `ok`、DOF `0 / 1`、干涉 `405.396352 mm³`，`unknown: []`、`failed: []`）。報告：`out/mcp-client-qa/sdk-v080/independent-verification.json`。 |
| **Claude Code** | `2.1.328`（`out/mcp-client-qa/claude-v080/`） | **受阻（未登入／網路連線遭拒）** | 沙盒內回報 `Not logged in · Please run /login`；沙盒外於 180 秒後回報 `API Error: Connection refused — a firewall or proxy may be blocking it (ECONNREFUSED)`（0 token、0 次工具呼叫）。 |
| **DeepSeek Harness** | `dsh 0.2.2-rc.5`（`out/mcp-client-qa/deepseek-v080/`） | **MCP 已掛載，模型端受阻（缺金鑰）** | 須使用 `- insert:` 列表格式的 `--patch`（`out/mcp-client-qa/deepseek-v080/dsh-patch.yml`）掛載 `@deepseek-ai/dsh-mcp-client`（純 `- id:` 會觸發 `patch: entry not found`）。搭配隔離 `DSH_HOME`（`out/mcp-client-qa/deepseek-v080/.dsh`）成功啟動並連上 `3d-builder MCP 0.8.0`（stderr `kernel ready in 880 ms`），隨後因未設定 `DEEPSEEK_API_KEY` 回傳 `MISSING_CREDENTIAL`。 |
| **Qoder** | `0.5.14`–`0.5.21`（GUI） | **此機僅有 GUI** | 本機安裝於 `C:\Users\USER\AppData\Local\Programs\Qoder\Qoder.exe`，無 `qodercli`，待 GUI 介面登入與實測。 |
| **TRAE／TRAE SOLO、Agnes Code、MiniMax Code、WorkBuddy AI、Eigent** | 桌面 GUI（`out/mcp-client-qa/<name>/`） | **GUI 實測已執行（2026-11-30，結果見下方子節）** | 於各客戶端完成 `prompt.txt` 全流程實測：Agnes 通過；MiniMax、WorkBuddy 完成並交付但配合面／align 選擇導致姿態錯誤（見下方根因分析）；TRAE 用量上限、Eigent 模型供應商 HTTP 401 受阻。各 `result.json`、`reopen-verification/` 與總表 `summary.json` 均在 `out/mcp-client-qa/`。 |

### DeepSeek Harness (`dsh`) `--patch` 掛載設定範例

`dsh --profile headless --patch <path>` 新增 MCP 伺服器時需採 `- insert:` 列表（不可直接寫頂層 `- id:`）：

```yaml
- insert:
    - id: mcp-3d-builder
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: 3d-builder
        transport: stdio
        command: node
        args:
          - C:/Users/USER/Downloads/3D-Builder/apps/mcp/dist/server.mjs
          - --workspace
          - C:/Users/USER/Downloads/3D-Builder/out/mcp-client-qa/deepseek-v080
        env:
          THREEDB_LIVE: "off"
```

### 2026-11-30 GUI 客戶端實測結果（`v0.8.0`）

於各客戶端貼入同一份 `prompt.txt`（組合定位板與菱形銷針、儲存、匯出 STEP／BOM、重開）執行全流程，各層數值保留原值、不與對照組正規化；總表 `out/mcp-client-qa/summary.json`（`overallStatus: "partial"`）：

| 客戶端 | 版本 | 狀態 | 實測證據與備註 |
|---|---|---|---|
| **Agnes Code** | `1.1.9` | **已驗證通過** | 8 個 `assembly_*` 工具全數可用；交付 `jig.3dba`（823 B）／`jig.step`（118,799 B）／`jig.csv`（124 B）；兩配合 `ok`、DOF `0 / 1`、干涉 `205.12 mm³`；獨立重開確效 `205.1198203397724 mm³`、姿態一致。 |
| **MiniMax Code** | — | **完成並交付（姿態錯誤，見下方根因分析）** | 交付 `jig.3dba`（830 B）／`jig.step`（118,716 B）／`jig.csv`（124 B）；GUI 文字未暴露精確值，獨立重開確效：兩配合 `ok`、DOF `0 / 1`、干涉 `clear`——銷針上下顛倒、浮於定位板上方（origin y=`33.99999999627469`）。 |
| **WorkBuddy AI** | `5.11.7` | **完成並交付（姿態錯誤，見下方根因分析）** | 首次嘗試受阻於自訂連接器信任前（無 `assembly_*` 工具）；第二次 84 秒完成全流程，交付 `jig.3dba`（786 B）／`jig.step`（118,798 B）／`jig.csv`（124 B）。干涉 `699.0 mm³`（兩區域 `29.85` + `669.16`）；獨立重開確效 `699.0043654229 mm³`（銷針下壓 4 mm、頭部埋入板材）。 |
| **TRAE** | — | **受阻（用量上限）** | MCP 探索成功（發現 3d-builder 工具），未執行任何 CAD 工具、無交付。 |
| **Eigent** | — | **受阻（模型供應商 HTTP 401）** | 代理問題修正後模型端仍 401，未執行任何 CAD 工具。 |
| **DeepSeek／Claude Code** | 見上表 | **受阻（外部帳號，未執行 CAD 工具）** | DeepSeek 缺 `DEEPSEEK_API_KEY`；Claude Code 需 Claude Max/Ultra/Pro 訂閱或 API 金鑰（`--setting-sources=` 可繞過無效代理覆寫）。 |

- **獨立重開確效**（`reopen-verify.mjs`，全新 MCP 伺服器行程執行 `assembly_open` + `assembly_inspect({ interference: true })`，未更動任何來源檔）：Agnes `205.1198203397724`、MiniMax `clear`、WorkBuddy `699.0043654229` mm³；夾具零件 SHA-256 與 fixture 一致。此層僅補充、不取代使用者自行驗收。

### 干涉差異根因分析與菱形段外徑驗證（2026-12-01）

完整記錄於各 `result.json` 之 `rootCauseAnalysis`（`agnes`／`minimax`／`workbuddy`）與 `summary.json`：

1. **不是伺服器求解器錯誤**——四個客戶端的配合都完全按規格求解且皆回報 `ok`。分歧源自 `prompt.txt` 僅寫「mate the pin shoulder face coincident with the top face of locating-plate」，未指定哪個肩面與 `align` 值：

   | 客戶端 | 肩面參考 | `align` | 求解姿態 | 干涉 |
   |---|---|---|---|---|
   | SDK 對照組 | `revolve1:side:sketch1.l4`（肩面下側，法向 `[0,−1,0]`，pin-local y=15） | `antiAligned` | 直立、正確入座（origin y≈0） | `405.396352 mm³` |
   | Agnes | 同 `l4` | `antiAligned` | 直立、正確入座 | `205.12 mm³` |
   | MiniMax | `revolve1:side:sketch1.l6`（頭頂面，法向 `[0,+1,0]`，y=19） | `antiAligned` | 翻轉 180°、浮於板上方（origin y=`33.99999999627469`） | `clear`（零接觸） |
   | WorkBuddy | 同 `l6` | `aligned` | 直立但下壓 4 mm（origin y=`-4.000000000084044`），頭部埋入板材 | `699.0043654229 mm³` |

2. `align` 語意依 `packages/assembly/src/equations.ts`：`aligned` 要求兩面法向同向、`antiAligned` 反向、缺省依初始相對方位；concentric 只拘束軸線、coincident 只拘束共面，故 0.5 mm 徑向過盈不影響配合狀態。**干涉 `clear` 是浮空無接觸、不是更好，必須連同姿態解讀**。WorkBuddy 的 `699.0043654229 mm³` 精確分解：region 1 `29.84513020899648` = π(5²−4.5²)×2（0.5 mm 徑向間隙，即 GUI 自行解釋的部分）；region 2 `669.1592352137784` = π(8²−4.5²)×4 + π(5²−4.5²)×8（埋入之頭部為主導）。
3. **Agnes `205.12` vs 對照組 `405.396` 差異為孔半徑驅動，非旋轉自由度**：Agnes 選 ci3（r=4.5）、對照組 ci6（r=4.0），同一 r=5 銷桿。閉式分解在 `8e-9 mm³` 內重現兩值，並把 `200.276531667033 mm³` 差異歸因為：軸對稱桿身帶 `180.2488784997144`（90.0%）、倒角帶 `6.67588438887831`（3.3%）、菱形段 `13.351768777579082`（6.7%，僅與 r=4.0 孔干涉）。本輪已更正先前各檔「差異僅來自由旋轉角」之記載（附 supersede 說明）。
4. **菱形段外徑驗證（記錄於 `agnes/result.json` 之 `rootCauseAnalysis.profileVerification`）**：由 `diamond-pin.3dbx` 剖面（`revolve2` 為 360° 旋轉切除，草圖矩形 x∈[4.5, 6.5]、y∈[6, 7]）與 kernel 面事實（`assembly_query_elements` 探針 `pin-profile-probe.mjs`，15 個面）交叉確認：**菱形段 = 完整無削平之縮徑圓柱，外徑恰好 R_d = 4.5**（面 `l14` 面積 `28.274334` = 2π·4.5×1）。x=±3 兩道削平（`cut1`/`cut2`，offset 平面貫穿切除、sketch y∈[20, 32]）僅作用於頂柱段（r=4，y 19..31），碰不到菱形段與桿身；各面面積與閉式解全數吻合。控制組（孔 r=4.0）菱形項 = π(4.5²−4²)×1 = `13.351768777756622`，與量測推導值 `13.351768777579082` 相差 `1.8e-10 mm³`；Agnes 之 r=4.5 孔為相切接觸 → 0。**結論**：R_d = 4.5 落於推斷區間 (4.0, 4.5] 的上端；旋轉自由度對本組裝件干涉體積之貢獻處處恰好為零。
- **共通 UX 觀察（延續 §6）**：`prompt.txt` 僅寫「shoulder face」時，模型可能選到頭頂面 `l6` 而非承面 `l4`，且 `align` 值未指定時各客戶端取捨不同；後續可視需求於 `assembly_apply_commands` 回應與說明文件補充「承面選擇」（面法向背向材料的肩面下側）與 `align` 缺省語意的指引，並提醒干涉狀態須連同元件姿態解讀。

## 8. 2026-12-02 重測（Claude Code、TRAE、Eigent；倉庫 HEAD 建置的伺服器）

伺服器為 HEAD `c3681e84` 重新建置的 `apps/mcp/dist/server.mjs`（`THREEDB_LIVE=off`，各客戶端獨立工作區 `out/mcp-client-qa/<client>-1202/`）。原 `prompt.txt` 不在這台電腦，依 §7 紀錄重建同樣七步、同樣不指定肩面與 `align` 的提示；夾具為 `tests/golden/` 的兩個零件。總表 `out/mcp-client-qa/summary-1202.json`，獨立重開確效以全新 `CadSession` 執行 `assembly_open` + `assembly_inspect`。

| 客戶端 | 版本 | 狀態 | 實測證據與備註 |
|---|---|---|---|
| **Claude Code** | `2.1.328`（`claude -p`，`--strict-mcp-config`，只允許 `mcp__3d-builder`） | **已驗證通過** | 49 秒、15 回合、12 次工具呼叫，`dry_run` → 套用 → 存檔／STEP／BOM → 重開全過；兩配合 `ok`、DOF `0 / 1`、干涉 `205.12 mm³`；獨立重開 `205.11982033600594 mm³`，與 11-30 Agnes 同面同值（孔 r=4.5、肩面 `l4` `antiAligned`）。並主動指出 Ø10 桿身對 Ø9 孔是尺寸不符。 |
| **TRAE** | SOLO 視窗，Seed-2.1-Turbo | **流程完成，但未用指定夾具（不列為通過）** | 在自己的專案資料夾找不到零件，便用 MCP 自建簡化版 `locating-plate`／`diamond-pin` 覆蓋工作區夾具（SHA 與 `tests/golden` 不同），再跑完七步；重開確效 `valid`、兩配合 `ok`、干涉 `clear`。要可比較須把 TRAE 專案設為工作區資料夾後重跑；此 GUI 對自動操作只開放點擊，本輪未重跑。 |
| **Eigent** | `1.0.9`（舊版無法儲存連接器，經使用者同意更新） | **受阻（未執行任何 CAD 工具）** | 自訂本機連接器 `3d-builder` 安裝後顯示已連線，但代理經 Connector Gateway 查不到該 app，`assembly_new` 回 Not found；先前的模型供應商 401 已不再出現。兩次 shell 請求（`ls -la`、`node --version && python --version`）依「只用 MCP」拒絕。 |
