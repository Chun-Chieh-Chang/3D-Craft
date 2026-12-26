# @3db/mcp — 讓 AI 代理操作 3D-Craft（ADR 0237）

## 標準 CAD 工具（ADR 0252）

`cad_execute_feature` 接受 `{ feature, repair? }`。尺寸為有限正數 mm（上限 100000），不接受未知欄位，也不自動四捨五入。操作如下：

| operation | 必要參數（另需唯一 `id`） |
|---|---|
| create_primitive | `shape: "box"`, `width`, `depth`, `height`；或 `shape: "cylinder"`, `radius`, `height` |
| extrude | `sketch`, `depth`；選填 `mode: "boss" / "cut"`, `reverse` |
| fillet | `edges`, `radius` |
| chamfer | `edges`, `distance`（等距） |
| hole | `sketch`（獨立孔位點）, `diameter`；選填 `depth`, `reverse` |
| boolean | `mode: "add" / "subtract" / "common"`, `main`, `tools`（本體參照） |
| pattern | `seeds`, `direction`（參照）, `count`（2–200 整數）, `spacing` |

基本體在 top 平面居中，向 +y 伸長，各自成為本體。`edges` 可直接使用 `query_elements` 回傳的 `ref`。需要額外草圖、不同陣列或表達式時，使用既有 `apply_commands`／`command_reference`。

```json
{"feature":{"operation":"create_primitive","shape":"box","id":"base","width":40,"depth":30,"height":10}}
```

每次特徵回覆包含文字 JSON 與實體渲染 PNG。`current` 是目前保留模型；`attempts` 記錄每次嘗試的值、錯誤與失敗特徵。無實體可渲染時回傳 `imageError`，不偽造圖片。

修復必須明確傳入，例如 `repair: {"maxAttempts":6,"factor":0.5,"minValue":0.1}`。僅對幾何重建失敗的圓角／倒角縮小數值，最多 8 次，成功才保留一筆 undo；耗盡後保留原件。外部 LLM 可讀圖片與診斷後改用其他構建指令。此處沒有內建視覺 LLM，也不保證所有設計皆可修復。

- `cad_get_viewport_screenshot`: `camera` 為 `isometric/top/front/right/custom`；custom 必須提供三維 `dir` 與 `up`。選填 `size`（64–2048）。回傳診斷及 Base64 PNG 的 MCP image block。
- `cad_inspect_geometry`: 選填 `body` ID。每個本體回傳體積、面積、質心、包絡盒、凹圓柱孔壁軸線及圓形孔口中心；包含參考本體。幾何孔位不代表已判定安裝用途。
- `cad_export_manufacturing`: `path`, `format: "step"/"stl"/"3mf"/"obj"/"glb"`（OBJ 以 mm 寫出，面有顏色時旁邊多一個同名 `.mtl`；GLB 依規格以公尺、Y 軸朝上），選填有限 `meshTolerance`（mm，至少 0.0001；過密網格的資源防護下限，越界明確拒絕）；STEP 不使用網格容差。

## 透過 Agent 組裝零件

若來源是組件照片，先依[從組件照片拆件與還原組立](../../docs/photo-to-cad.md#從組件照片拆件與還原組立)核對拆件、尺寸與配合，再建來源零件。

先把來源 `.3dbx` 放進 MCP 工作區。Agent 可用獨立的組合件工作階段，不必開啟 CAD 視窗。

1. 呼叫 `assembly_new`，再用 `assembly_query_elements` 依來源路徑取得參照。插入後可用 `component` 查詢特定實例。
2. 依工具公布的 JSON Schema 準備 `insertComponent`、`setFixed`、`setPlacements` 或 `insertMate`。配合支援平面重合、平面距離及圓柱同心。將查到的 `ref` 原樣傳入配合端點，並指定元件 ID。
3. 用 `assembly_apply_commands` 傳入 `dry_run: true`、`interference: true`、`preview: {"view":"isometric"}`。核對 PNG、姿態、自由度與干涉，再以相同命令正式套用。
4. 用 `assembly_inspect` 查詢已套用的結果，最後用 `assembly_save` 儲存新 `.3dba`。目的資料夾須已存在，來源 `.3dbx` 仍由組合件相對路徑參照。
5. 用 `assembly_open` 重新開啟同一工作區內的 `.3dba`，核對來源、配合與自由度。它會先重建零件及求解，通過後才切換工作階段。先儲存目前未儲存的組合件。
6. 用 `assembly_export` 輸出交付檔：`format: "step"` 寫 `.step`／`.stp`（每個來源零件一次、每個元件在求解後的位置、保留面顏色），`format: "bom_csv"` 寫 `.csv`（與 3D-Craft「零件表」相同的欄位，Excel 可直接開啟）。輸出的是目前已套用的組合件，不必先存檔；沒有元件、配合未解、副檔名與格式不符或檔案已存在都會拒絕。

> 請用 3D-Craft MCP 把定位板固定，將定位銷與左側孔設為同心，讓銷肩貼合板面。先查詢真實參照，再試建給我預覽、自由度及干涉結果。我確認後才儲存成 jig.3dba，再輸出 jig.step 和零件表 jig.csv。

最多 32 個元件、64 個配合，來源為直接引用的實體零件。App 建立的零組件陣列與鏡射可以開啟：複本列在 `patterns`（id 如 `pin@pattern1#2`），並計入 `totals`、干涉、預覽圖、運動研究、STEP 與零件表；元件加複本最多 256 個。複本跟著種子走，要移動或配合請用種子；AI 不能新增或修改陣列（[ADR 0305](../../docs/adr/0305-mcp-assembly-patterns.md)）。若干涉結果是 `incomplete`，檢查其中的 `unknown` 或 `failed`。配合成立後仍可能有干涉。各 Agent 的連線說明見[共用建模指引](../../docs/photo-to-cad.md)。

## 與 Agent 協作出工程圖（ADR 0256）

原則：工程圖要**完全定義**零件的每個尺寸，**滿足使用者的標註需求**，視圖、剖面與必要的標註由 agent 自主建立。

1. 先存零件（`part_save`）。`drawing_plan` 回傳六個方向的主視圖排名與理由，附三張縮圖和一句要問使用者的話，通常只問主視圖，或請使用者回「照建議」。
2. `drawing_create` 一次建好：主視圖、投影視圖、剖面（主視圖隱藏線占 20% 以上時，切線沿被隱藏的孔軸）、等角視圖、完全定義所需的所有尺寸，以及圖紙與比例。檔案存成 `.3dbd`，App 可以開啟。
3. 使用者用口語追加，可以隨時加：
   - `drawing_tolerance`：例如「Ø10 加 H7」「60 ±0.1」「+0.02/0」「max」。
   - `drawing_annotate`：表面粗糙度 Ra、幾何公差（附基準）、基準字母、註記。
   - `drawing_text_size`：全圖字高（2.5–5 mm，視圖標題取 10/7 倍）或個別項目。
4. 每次變更後立即存檔，並回傳自檢結果與整張圖紙的 PNG。自檢必須全部為零或空：
   - `coverage.complete`：完全定義。
   - `clutter.count`：文字壓字、文字被線穿過、尺寸線或引線互穿、尺寸線穿入其他視圖、視圖標題落在其他視圖內。
   - `glyphs.missing`：PDF 寫不出的字。
   - `text.outOfRange`：字高超出範圍。
   - `failed`：無法繪製的尺寸。
   - `outside`：超出圖框。
5. `drawing_export` 匯出 PDF、DXF 或 SVG。多頁工程圖：PDF 為單一檔案含全部頁；DXF／SVG 每頁一個檔（第 n 頁為 `名稱-n.dxf`），回傳的 `files` 列出全部。`drawing_inspect` 的尺寸、視圖與註記都帶 `page`（0 起算），`drawing_apply` 可用 `pageIndex` 指定頁。

字型依序尋找：`DRAWING_FONT`、Windows 的微軟正黑體、macOS 的蘋方、Linux 的文泉驛／文鼎、DejaVu。PDF 與圖片使用同一套字型和缺字替代規則，所以圖片上看到的就是 PDF 會寫出的內容。

## 新 CLI

先 `npm install` 及 `npm run mcp:build`，再使用：

```sh
npx 3d-craft headless --input script.json --inspect --output metrics.json
npx 3d-craft render --input script.json --camera isometric --output preview.png
npx 3d-craft export --input script.json --format step --output model.step
npx 3d-craft export --input script.json --format stl --meshTolerance 0.01 --output model.stl
```

`script.json` 是 `{ "commands": [...], "variables": {...} }`，與舊 CLI 共用原生命令。新 CLI 的輸出由 `--output` 決定，腳本不得另含 `outputs`。成功結束碼 0，失敗非 0。現有帶 `outputs` 的腳本仍使用下方舊 CLI。

驗證：`npm test -- apps/mcp/test --maxWorkers 1`；CI 在三個作業系統執行同套測試。

這個套件提供兩種用法：
- **MCP 伺服器**：給 Claude Code 等 AI 代理使用。
- **無頭 CLI**：執行 JSON 建模腳本，不需要視窗。

兩者都用應用程式本身的命令（`Command`）與幾何核心。兩者都不能執行任意程式碼。

## 建置

```bash
npm run mcp:build
```

產生 `apps/mcp/dist/server.mjs` 與 `apps/mcp/dist/cli.mjs`。

## 在 Claude Code 中使用

專案根目錄的 `.mcp.json` 已登記伺服器 `3d-craft`：
1. 先建置。
2. 在專案根目錄啟動 Claude Code。
3. 核准 `3d-craft` 伺服器。

零件只會讀寫在 `out/agent/`（`THREEDB_WORKSPACE`）。

### 從照片建模

使用其他 Agent 時，請參考[共用照片建模流程與 MCP 設定](../../docs/photo-to-cad.md)。

在 Claude Code 桌面版開啟本機的 3D-Craft 專案，附上物件的正面、側面或斜角照，接著在訊息開頭輸入 `/photo-to-cad`，再填上零件名稱與已知尺寸，例如：

```text
/photo-to-cad L 型支架，底板寬 60 mm、板厚 4 mm
```

Claude 會依照片與實測尺寸提出特徵，遇到無法判定的尺寸會請你確認。它會試跑並回傳模型預覽與量測。確認後才套用並儲存可編輯的 `.3dbx`，也可依要求匯出 STEP、STL 或 3MF。預設輸出在 `out/agent/`，可稍後再用 3D-Craft 開啟。只做獨立零件時，Claude Code 視窗就足夠。

先從板件、法蘭或支架開始。單張照片適合建立近似初稿，遮蔽的孔深、背面與製造公差需要另外提供（詳見 [共用照片建模流程](../../docs/photo-to-cad.md)）。

### 手動呼叫 MCP 工具
1. 讀 `command_reference`（`commands`、`types`、`example`）。
2. 用 `apply_commands` 加 `dry_run: true` 與 `preview: {}` 試跑。把截圖給使用者確認。
3. 確認後，不加 `dry_run` 再送一次。整批全部成功才保留。
4. 讀回答中的 `broken`、`after.mass`、`after.box`，與預期值比較。
5. 要選面或邊時，用 `query_elements` 查詢，再把 `ref` 原樣放進命令。
6. 用 `render_view` 看結果。用 `part_save` 存成 `.3dbx`，或用 `export_file` 輸出 STEP、STL、3MF、OBJ、GLB。

## 連到開啟中的零件（S3）

建置並啟動本機 MCP 伺服器後，呼叫 `live_status` 取得連線碼。在 3D-Craft 選「工具 → AI 控制」，貼上連線碼並按「連線」。狀態列會顯示連線與批次數。每批可一次復原，開啟另一零件或組合件後改為追蹤新文件。App 開著組合件時，`assembly_*` 工具操作的是該組合件（[ADR 0253](../../docs/adr/0253-ai-live-assembly.md)）：來源路徑相對於組合件所在資料夾，由 App 從專案資料夾讀取；批次先在伺服器求解，可行才送到 App 成為一筆復原步驟；`undo` 收回 Agent 的上一批；`assembly_new`／`assembly_open`／`assembly_save` 與零件工具此時拒絕，`assembly_export` 照常寫到工作區。編輯中（含組合件的 PropertyManager）、版本不符或工程圖會拒絕修改。關閉對話框不會斷線；請按「中斷連線」。

從 [GitHub Pages](https://chun-chieh-chang.github.io/3D-Craft/) 連線時，先在啟動 MCP 的環境設定 `THREEDB_LIVE_ORIGINS=https://chun-chieh-chang.github.io`，值只包含網站來源。重新啟動 MCP 並取得新連線碼。Chrome 若詢問網站是否可連線到本機，請允許該網站的回送網路存取。若已拒絕過，可在 Chrome 的該網站權限中重新設定。設定完成後再用「AI 控制」配對。[Chrome 的回送網路權限說明](https://developer.chrome.com/docs/modern-web-guidance/guides/security/local-network-access)

網頁可使用已在執行的本機 MCP。首次安裝或啟動 MCP 由使用者在本機完成。Chrome 權限拒絕與 MCP 沒有執行在目前介面都可能顯示「連線已關閉或無法建立」，可分別檢查網站權限及 `live_status`。

若要使用網頁的「偵測本機 MCP」，在 AI 客戶端的同一個 MCP 伺服器項目加入 `THREEDB_LIVE_PORT=38923` 和上述來源設定。頁面只檢查這個本機連接埠，有瀏覽器權限時會自動檢查。未授權時請點「偵測本機 MCP」，再依瀏覽器提示和頁面上的安裝步驟操作。偵測只確認服務是否回應，配對仍需 `live_status` 的連線碼。使用原本隨機連接埠的 MCP 可照常直接貼碼連線。

GUI 整合檢查：`npm run mcp:build` 後執行 `node scripts/verify-live.mjs`。另需完整 `npm run check` 與 `npm run verify:ui`；局部腳本不能代替全量驗收。

## 無頭 CLI 使用

```bash
npm run mcp:run -- apps/mcp/examples/disc.json --set R=40 --out out/disc
```

- 腳本的 `variables` 會變成文件變數。`--set` 依名稱替換；腳本沒有的名稱會被拒絕。
- `outputs` 可寫出報告（JSON）、截圖（PNG）、STL／STEP／3MF，以及 `.3dbx`。
- 結束碼：0 成功；1 腳本被拒絕（原因在 stderr）；2 命令列錯誤。

## 注意

- 單位是 mm 與度，模型的 y 軸朝上。
- 在基準面上的除料，要加 `reverse: true` 才會切進材料。
- 3MF 會把模型的 y 轉成檔案的 z，使零件在切片軟體中以相同方向站立。
- OCCT 的布林運算會持續佔用 heap（AGENTS.md §3.5）。伺服器超過門檻時會重新載入 kernel（ADR 0126）。
