# 3D-Craft 工作階段交接 (handoff.md)

> 本文件為 `3D-Craft`（自 `3D-Builder` 獨立演進之 Rust + 原生 64-bit C++ OCCT 漸進式後端 CAD 系統）的跨工作階段交接入口。歷史 `3D-Builder` 階段交接請見 [交接歷史](docs/handoff-history.md)，完整演進藍圖請見 [3D-Craft 系統演進與開發計畫](docs/3d-craft-roadmap.md)，每日交付與量測紀錄請見 [DEV_LOG.md](DEV_LOG.md)。

---

## 已停止開發（2027-01-02，先讀這一節）

> **本專案已於 2027-01-02 停止開發。** 後續開發在 [3D-Builder](https://github.com/Chun-Chieh-Chang/3D-Builder) 進行。實測顯示以 Rust 與原生 OCCT 重寫沒有讓桌面版變快；與 Rust 無關的改善已搬回 3D-Builder（[PR](https://github.com/Chun-Chieh-Chang/3D-Builder/pull/93)）。

- 決定與量測：[決策報告](docs/design/rust-rewrite-decision.md)。
- 每週上游同步與 M5 剩下的工作一併停止。
- 沒有搬走的工作：桌面版安全政策（ADR 1007）、隔離讀檔（ADR 1002～1004）、原生引擎（ADR 1006、1008）。需要時從本版本庫取用。
- 接手請到 3D-Builder，讀它的 `handoff.md` 與 `AGENTS.md`。

以下為停止前的紀錄。

## 停止前的位置與下一步（2026-12-27）

**開發在原本的電腦（i3-12100）繼續**（使用者 2026-12-24 指示），另一台須停手。同一時間只在一台電腦上改這個專案；要換電腦時，準備步驟在本節最後。

### 2026-12-27 裁決（八題全選 A）

- **M5 開工**，先做工作項 1「安裝檔與發佈流程」：解除 2026-12-20 安裝檔暫緩（Q1）。
- ~~**512 MiB 高水位門檻重新量**：布林 2000 次、逐次讀記憶體（Q2）~~ **2026-12-27 已量**：螺牙布林 2000 次逐次讀 `wasmMemory`，128.0 MiB 起點、全程 +0.0 MiB、未觸發重啟；門檻暫維持 512 MiB（2000 次內看不到成長，不是零洩漏的證明）。
- **M2「對照 100% 一致」改條文**：只要求正常檔一致，10 個損壞檔另列已知差異（Q3）。
- **DFM「≥ 4x」門檻取消**（Q4）；**上游凍結點（Q13）取消**，上游照常開發（Q5）。
- ~~**下一個 session 起手**：先做每週上游同步（Q7），再確認 `BRepBuilderAPI_Copy` 五處可結案（Q6）~~ **2026-12-27 皆已完成**：上游同步到 `bf262574`（ADR 0318～0323、Part schema 102）；五處 `BRepBuilderAPI_Copy` 量測對照 +30.8～+228.8 MiB、現行 +0.0 MiB，已結案。
- Q8：重啟候選維持現有紀錄，不另立備忘。

**位置**：M0、M1 完成；M2 的工作完成（「對照 100% 一致」依 2026-12-27 修訂條文收尾）；M3 的探針全部量完，綁定與引擎行程完成，已接上桌面版但預設關閉。

**2026-12-24 量到的**（[ADR 1006](docs/adr/1006-q12-in-process-ts-engine-probe.md) §9、§10）：

| 驗收項 | 原門檻 | 探針實測 |
|---|---|---|
| M3 多視圖（換原生加分給多個行程，對 WASM 單行程） | ≥ 3x | 1.56～2.25x；其中 WASM 只分工就有 1.26～1.82x |
| M5 `bench:agent` 總時間 | ≥ 3x | 1.015x；引擎本身快 2.10x，但只佔總時間 2.9% |

**使用者裁決（2026-12-24）改驗收對象**：M3 改為六個零件分工後的倍數，幾何平均 ≥ 1.8x、每個 ≥ 1.4x（探針 1.99x、1.56x）；M5 改為引擎時間 ≥ 1.8x（探針 2.10x）。兩項都未勾。（2026-12-26：M3 其餘項目暫停；M5 的引擎時間一項隨 M5 改寫取消。）roadmap 的 M3／M4 已依「沿用 TS 引擎、只換底層 OCCT」重寫，工期未估。

**2026-12-25 完成**（總結見 `DEV_LOG.md` 同日，細節見 ADR 1008 §17、§18）：慢視圖的多邊形法；布林、複製與移動留下的記憶體。兩批都先在分支跑 CI 完整測試，通過後才進 `main`。

### M4 停在這裡（使用者裁決 2026-12-26）

**不把 M4 做完，引擎保持預設關閉。** 接下來做「其他待辦」中不依賴原生引擎的項目；「接著做」第 1～6 項以繼續走原生為前提，全部暫停。

**Windows 實測結果**（[ADR 1008](docs/adr/1008-engine-process.md) §22；倍數是 WASM 時間除以原生時間，小於 1 表示原生較慢，六個零件幾何平均）：

| 編輯 → 四個視圖 | 目前的原生版 | ＋一次讀完 | ＋一次讀完＋換配置器 |
|---|---:|---:|---:|
| 現在的路由 | 0.65x | 0.77x | 0.81x |
| 只由原生引擎重建（M4 做完後的樣子） | 0.73x | 0.77x | 0.83x |

**理由**：慢在重建本身（0.76x）。只有隱藏線很重的零件（`sds-plus-bit`）略快，1.05～1.07x。兩個方案都沒有進產品。

日後若要重啟原生路線，第一個候選是減少重建裡零碎的小呼叫。要追平，「編輯 → 四個視圖」的原生時間還得再少約 17%；能不能做到沒有證據，開工前先用探針量。

### 先由使用者決定（2026-12-27 已全部裁決）

1. **M2「對照 100% 一致」**：~~未通過~~ **2026-12-27 裁決（Q3）改條文**：只要求正常檔一致，334 個 IGES 中的 10 個損壞檔另列為已知差異（1 個原生通過而 WASM 拒絕、4 個 WASM 通過而原生拒絕、5 個 WASM 無限迴圈而原生拒絕）。正常檔與組件 STEP 全部一致。原 2026-12-24 裁決「仍不同就不算通過」由本裁決取代。
2. ~~**M4 是否值得做完**~~：**2026-12-26 使用者裁決不做完。** 當時的資料：引擎大多只快 1.2～1.5x，主要好處是啟動（91 對 854 ms）與記憶體（59 對 311 MiB）。Windows 驗證已完成（2026-12-26），桌面版仍比 WASM 慢，見上方。
3. ~~**DFM「≥ 4x」**~~：**2026-12-27 裁決（Q4）取消**。原條文假設以 Rust 多執行緒重寫，新路線不重寫，沒有實測支持；M4 已停止，前提不存在。
4. ~~**上游的凍結點**（Q13：自 M4 開工起上游只收缺陷修正）~~：**2026-12-27 裁決（Q5）取消**，上游照常開發；3D-Craft 仍每週同步一次。

**綁定已完成**（2026-12-24，ADR 1006 §11、§12）：成員補齊、有守門測試，正式位置在 `native/binding/`，由 CI 建置。kernel 新用成員而守門轉紅時：`node scripts/occt-members.mjs --write`，再 `npm run native:binding`、`npm run verify:binding`。

### 接著做（2026-12-26 起暫停：以繼續走原生為前提）

1. **引擎維持關閉（2026-12-24 量過，[ADR 1008](docs/adr/1008-engine-process.md) §8）**：以 `CRAFT_ENGINE=1` 才啟用。編輯到四個視圖為 0.69x（較慢），只有隱藏線很重的 `sds-plus-bit` 快約 1.1～1.2 倍；整台壓床的記憶體尖峰 5.9 GB 對 4.3 GB。第 2～6 項都以「繼續走原生」為前提，2026-12-26 已裁決停止，因此一併暫停。
   - 驗收開關：`npm run dev -w @3db/web -- --port 5391 --strictPort`，在 `apps/desktop/src-tauri` 執行 `cargo build`，再 `node scripts/verify-engine-desktop.mjs`。
   - 發行流程新增的「安裝後的引擎能建零件」還沒有在 CI 跑過。
2. **崩潰與重開**：引擎崩潰後，頁面目前是關掉引擎、改用 WASM，還不會重開。4 個測試檔會讓原生行程崩潰，其中 `BRepOffsetAPI_MakeOffset.Perform` 只有原生會；量重開後恢復文件的時間。
3. **記憶體**：定義原生的指標與高水位條件（對應 174 項 WASM 堆積斷言），以及原生版的崩潰測試。
4. **查差異**：`loft` 一項、`sds-plus-bit` 的網格數與隱藏線段數。
5. 切換路由，順序見 roadmap M3。
6. **產品接上原生引擎之後**（使用者裁決 2026-12-24）：不整個重寫引擎，只把在產品路徑上量到的熱點，個別改成 Rust 或 C++。做法見 roadmap M3 工作項目 8。

### 其他待辦

可直接做（不必等決定，建議依此順序）：

1. ~~本機 3 項辨識測試失敗的根因~~：2026-12-25 已查明並修正（見下方第二點）。
2. ~~其餘的記憶體成長~~：距離、隱藏線、樣條拔模 2026-12-25 已修正（ADR 1008 §19）；建零件再網格化與前面各項的共同根因 2026-12-26 查明：libcascade 3.0.2 的 `delete()` 大多是空的，已升級到 3.1.0（§20）。升級後剩下的成長（切螺紋、精確圓角）是我們自己忘了刪物件，同日修正（§21）。
3. ~~**仍用 `BRepBuilderAPI_Copy` 的五處**（偏移面、加厚、合併圓角碎面、精確圓角）~~：**2026-12-27 量測並結案**（`packages/kernel/test/copy-builder-heap.test.ts`）：各處 `freesNothing` 對照 +30.8～+228.8 MiB，現行 +0.0 MiB、`liveShapes` 不變；不必改寫。
4. ~~**高水位門檻 512 MiB**~~：**2026-12-27 重測完成**（`tests/phase8/heap-threshold-boolean.test.ts`）：螺牙布林 2000 次、逐次讀 `wasmMemory.buffer.byteLength`，128.0 MiB 起點、每 200 次皆 +0.0 MiB，`shouldRestartHeap` 從未觸發；門檻暫維持 512 MiB。

其他：


- `bench:agent` 的錄製目前只在這台電腦的 `out/agent-bench/`。M5 改寫後驗收不再需要它，重啟原生路線時才要納入版本庫。
- ~~辨識測試種子 18、78、88 在這台電腦失敗~~：2026-12-25 查明並修正（[ADR 1009](docs/adr/1009-recognition-volume-rule-and-fixed-shuffle.md)）。測試的洗牌隨 Node 版本改變，兩邊測的是不同零件；另修正辨識的體積積分。
- 正式模式的桌面程式：建模、工程圖中文字、楷體 PDF、STEP 匯出再開啟已由自動操作通過（2026-12-29）。**系統的開檔與存檔視窗還沒有人操作過**。
- 工程圖字型：開啟舊圖時若字型載不到，要到匯出 PDF 才會警告；下載字型時沒有進度提示。
- 第 3 節的安全待辦（BinTools 隔離、三個 worker 仍可 `eval`）與 512 MiB 高水位門檻的長時間量測。
- 每週一次上游同步；上次是 2026-12-27，帶進 3D-Builder `22165670..bf262574`（ADR 0318～0323、Part Schema 102、Assembly 9、Drawing 53）。
- `lint:repo` 的重複檔案檢查會受本機換行符號影響：2026-12-23 本機通過、CI 失敗（`e85e4806`，已由 `fc5bd52b` 修正檔案，檢查腳本未改）。

**2026-12-28**：`verify:ui` 唯一的失敗（運動研究影片顏色）已修正，見 `DEV_LOG.md` 同日。上游 3D-Builder 的 `film.ts` 有同樣的程式，下次同步時不要蓋掉這個修正。已連同 2026-12-27 的上游同步併入 `main`（`5c780a47`），GitHub 檢查全過。

**已查明（2026-12-28 記為未解，2026-12-29 找到原因）**：併入後的完整 `verify:ui` 第一輪 332／334，兩項偶爾失敗；電腦空閒時各連跑 10 次，20 次全過。`manual-browser-projects.js` 是等滿 10 秒，與電腦忙碌相符。`manual-drawing-save-before-fit.js` 第 1 步的「找不到檔案」在 2026-12-29 又出現 3 次。原因在測試腳本：存檔視窗比點擊晚一點才出現，電腦忙碌時，腳本在檔案建立之前就去讀它。不是產品缺陷，也不是第 1 步，而是第 2 步（紀錄的編號從 0 起算）。修正是等檔案出現再讀，另行提交。跑完整 `verify:ui` 前，先確認沒有其他工作階段在跑測試。

**下一個里程碑是 M5，第一步是修好安裝檔與發佈流程**（現況跑不完，原因見 roadmap M5「已查到的事實」）。**2026-12-27 裁決（Q1）開工、解除 2026-12-20 安裝檔暫緩**；同日已把工作流程的路徑改為 `3D-Craft`、升級改選填、補上與 3D-Builder v0.19.0 的並存檢查。版本號起點已裁決為 `v0.1.0`（D1）。

**2026-12-29（M5 工作項 1、2 完成）**：安裝檔流程以 0.1.0 在 GitHub 完整通過（run 52514386466），含新增的「打開安裝後的桌面程式」（`scripts/verify-installed-desktop.mjs`）；MCP 安裝驗收通過，並加入中文加空格的路徑（run 52518108471）。**未驗**：原地升級（要等有前一版）、Windows 帳號本身是中文、由真實 AI 客戶端操作。正式發行（標籤與 GitHub Release）要使用者決定。

**2026-12-29（M5 工作項 3：自動操作已通過，系統視窗待人工確認）**：安裝後的程式六步全過（run 52521638517）。過程中找到的三個介面問題已修正並併入 `main`（`4c26b594`）：工具列文字被截、匯出按鈕超出面板、新專案一建立就提醒備份。**下一步**：由使用者操作一次系統的開檔與存檔視窗；之後是工作項 5「發行前總檢查」。**待使用者決定**：第一次選楷體時會先詢問字型權限，回答之前選字型沒有作用；英文介面在 1280 寬時，「Modeling」分頁需要捲軸（原本就有）。

### 重跑探針／換電腦

1. 需要 Windows、Node 22（量測用 22.22.2）、Rust、Visual Studio Build Tools（C++）。`npm ci`、`npm run setup:hooks`、`node scripts/setup-native-deps.mjs`，再跑 `npm run prepush`。
2. `node scratch/route-speed/setup.mjs` 建置綁定（同 `npm run native:binding`）並打包探針。綁定的成員清單是 `tests/native-parity/occt-members.json`。
3. 視圖分工：`node scratch/route-speed/pool.mjs <native|wasm> <輸出.json> [零件,零件]`，列表用 `pool-tab.mjs`。改了 `pool.ts` 或 `native-oc.ts` 要重跑第 2 步。
4. `bench:agent` 重播：`node scratch/route-speed/build-server.mjs`，再 `node scratch/route-speed/replay.mjs <wasm|native> <輸出.json> <嘗試資料夾>…`，列表用 `replay-tab.mjs`。起始工作區要放在執行資料夾旁的 `_start/<題目>`，`npm run bench:agent` 不會自己留。這次的逐字稿在 `out/agent-bench/`，不在版本庫。
5. 倍數只能在同一台電腦上比較。`scratch/` 仍被忽略，新增檔案要用 `git add -f`。

---

## 0. 接手先讀：2026-12-21 上游同步與驗證狀態

> 本節是逐日紀錄；各里程碑目前的狀態見第 1 節，下一步見第 3 節（兩節皆於 2026-12-23 依本節更新）。衝突時以 `git log origin/main` 為準。

- **第一次上游同步已完成並推送**（`origin/main`，見 `git log`）：3D-Builder 與 3D-Craft 的分出點是上游 `ea1ec1a7`；帶進 `ea1ec1a7..87e7dfae` 中的 6 個程式提交，略過 5 個（兩個版本號提升、兩個發行紀錄、一則上游寫給 3D-Craft 的備忘）。（之後的同步見第 1 節。）上游之後只多一個純文件提交 `332bd9b9`，不需帶進來。細節見 `DEV_LOG.md` 2026-12-21 第一次上游同步一節。
- **Schema 版號跟上游**：Part v98、Assembly v9、Drawing v51；3D-Craft 自己的 ADR 從 `1000` 起（裁決 Q13，細則見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) M4 規模節第 5 項，已新增「同步後的原生對照檢查」：同步動到 kernel／regen／protocol 時須跑原生對照測試；`tests/native-parity/` 目前只有 BinTools 探針，M4a 前須先建成方法級對照）。
- **本輪驗證結果（對象：同步後的程式，提交 `9d8bb06d`）**：
  1. `npm run prepush`（型別檢查與四項 lint）通過，推送時 hook 也通過，未使用 `--no-verify`。
  2. 完整 `npm run verify:ui`：**305／305 通過**。第一輪有 1 項失敗：`tests/e2e/phase3-worker-crash.js`。它在同步**之前**的 `0bf15fa` 也失敗，原因是 M1 把 worker 移到 `store.transport` 之後，腳本仍攔 `store.remote`／`store.worker`；已改成在 `transport.call` 注入故障、以 `store.transport.worker` 判斷 worker 是否被換掉，單獨重跑通過。
  3. GitHub `Repository integrity`：Windows、Ubuntu、macOS 三平台通過、`deploy-pages` 通過。macOS 第一次是 GitHub 沒分配到 runner（job 被取消、一步都沒跑），重跑後通過。`full-suite` 與 `section-offset-cost` 是**跳過**（不是通過），Native CI 也沒有被這次推送觸發。
  4. **完整 `npm test`：未完成判定。** 在同步工作樹對 `9d8bb06d` 啟動後，結果出來前已見 1 項紅燈：`tests/phase8/recognize-shared-blend-rebuild.test.ts` 的 window-rounds fuzz seed 88（「同樣指令、同樣實體、較少重建」，約 29 秒後失敗）。AGENTS.md 2026-11-26 記過這個種子在 CI 上會變動。**尚未判定是否由這次同步引入，也不得標為「既有」**（AGENTS.md §3.6）：接手後先單獨重跑該檔，再在同步前的 `0bf15fa` 乾淨 worktree 重跑同一檔，結果相同才算既有；否則追到引入它的提交並修掉。
- **2026-12-22 更新（取代上面第 4 項的待辦）**：seed 88 在 `3bb6c5f` 單檔、`0bf15fa` 單檔、`3bb6c5f` 完整 `npm test` 三次皆通過，**未能重現、根因未查明**，再出現時須保留完整失敗訊息再追。完整 `npm test`：7249 通過、1 失敗、30 跳過；失敗項 `packages/io/test/names.test.ts` 是改名提交 `a0aeaa2` 漏改測試，期望值已修正（單檔 4／4），修正後未重跑完整測試。詳見 `DEV_LOG.md` 2026-12-22。
- **2026-12-22 更新：M1 `< 8 ms` 已通過**（第 1、3 節已於 2026-12-23 依此更新）。共享緩衝區已接入產品（[ADR 1000](docs/adr/1000-shared-buffers-page-to-worker.md)），release 真實殼層 4.8 MB 往返中位數 5.3～5.5 ms（接入前 113～147 ms）。驗收指令 `node scripts/verify-shared-buffers.mjs`，需先開 dev server 並建好 release 殼層與 worker。殼層與 worker 已依使用者裁決退出 Windows 省電排程；WebView2 被強制省電時中位數 5.5～7.1 ms（達標），P95 8.1～9.4 ms。**原生路由 2026-12-22 起開啟**（使用者裁決）：只在桌面版生效，目前只有 `init`／`setLocale`／`setBlobs`／`addBlob` 雙寫（回傳 WASM 答案）與 `echoBlobs` 走原生，任何原生失敗即在本次執行退回 WASM 並提示一次。已在真實殼層（debug）確認原生啟用、呼叫成功、失敗會退回、關閉後無殘留 worker；M1 的高水位重啟與頁面端崩潰兩項 Go 仍未在真實殼層勾選。詳見 `DEV_LOG.md` 2026-12-22。
- **2026-12-22 完整回歸**：完整 `npm test`（2026-12-22，未提交時的本次程式碼，4 個 worker）：636 個測試檔全部通過，**7261 項通過、0 失敗、30 跳過**（跳過的不算通過）。以可接續的執行器 `node out/dashboard/run-tests.mjs` 執行（逐檔落盤，未納入版本庫）：前 3 個檔完成後刻意中斷再接續，其餘 633 個檔接續後約 57 分鐘跑完，期間程式碼指紋未變。
- **2026-12-22 本機三項紅燈的判定（未解決根因，不是程式退步）**：在**新建 worktree 並各自 `npm ci`** 的環境單獨重跑，`tests/phase8/recognize-multi-window-fuzz-1.test.ts` seed 18（體積誤差 1.683e-6）與 `recognize-multi-window-fuzz-2.test.ts` seed 78（3.981e-6）都超出 `RECOGNIZE_TOLERANCE = 1e-6`；數字在測試剛加入的 `104ab473`（2026-11-18）、同步前的 `0bf15fa`、同步後的 `9d8bb06d` **逐位相同**，所以沒有「開始失敗的提交」可追，也不是這次同步引入的。`recognize-shared-blend-rebuild` seed 88 在同樣環境於 `9d8bb06d` 失敗（「更少重建」），於 `0bf15fa` 失敗但訊息是「seed 88: no part」（兩邊失敗位置不同，未查）。**對照**：GitHub `full-suite`（Ubuntu，8 分片＋`section-offset-cost`）對 `ff750d10` 全部通過（run 51033705789；該 run 的 macOS 工作因 GitHub 沒分配到 runner 而取消，不是測試失敗）；上游 3D-Builder 的排程 `full-suite` 同樣全過；另一個工作階段在主資料夾的完整 `npm test` 也是 0 失敗（見上一條）。**尚未查明**：為何在新建 worktree 的 `npm ci` 環境失敗、而 CI 與主資料夾環境通過；我沒有比對兩邊 `node_modules`（例如 libcascade／planegcs 的實際版本與雜湊），也沒有把這歸因到 OS 或 CPU。接手若要在本機把完整測試跑到全綠而遇到這三項，先比對 `node_modules` 再追，不要放寬門檻（AGENTS.md §3.3），也不要標為「既有」略過（§3.6）。 **2026-12-25 更正：根因已找到並修正，見 ADR 1009。**
- **2026-12-22 完整品牌更名已推送（`c94eea6a`）**：自 3D-Builder 側工作階段移交接手。MCP 啟動器改為 `apps/desktop/scripts/3d-craft-mcp.rs`（產出 `3d-craft-mcp.exe`），CLI 改為 `packages/cli/bin/3d-craft.mjs`（bin 名 `3d-craft`），其餘產品字串一併改名；上游網址與歷史紀錄保留 3D-Builder。依使用者裁決：`AGENTS.md` 只改標題；`windows-release-package.yml` 只改產物名稱（見第 3 節第 5 項）；`docs/archive/*`、`docs/adr/*`、`DEV_LOG.md` 舊條目等歷史紀錄，以及指上游本身的句子一律保留（約 235 處，改了會失真，也增加每週同步的衝突）。`packages/io/test/zip.test.ts` 期望 `hello 3D-Builder` 是正確的：夾具 `python-zipfile.zip` 是 CPython 寫的位元組，不得改寫。**驗證（皆對 `c94eea6a`）**：`prepush` 通過；本機 `apps`＋`packages` 177 檔全過；GitHub `Repository integrity` 三平台通過；手動觸發的 `full-suite` 8 分片＋`section-offset-cost` 全過（run 51047616298）；完整 `verify:ui` **305／305**；手動觸發的 Native CI 三平台通過（run 51067002247，macOS 第一次因 GitHub 沒分配到 runner 被取消，重跑後通過）。唯一未驗證：Windows 封裝 workflow（依 12-20 裁決暫緩，未觸發）。主資料夾另有兩個未追蹤檔 `decision-questionnaire.html`、`docs/next-decisions.html`，不屬本次更名，未提交（2026-12-23 已依使用者指示刪除，內容是 12-20 的過時問卷）。
- **接手後建議順序**：
  1. 資料通道與 stdout 已分開（2026-12-22，[ADR 1001](docs/adr/1001-worker-reply-channel.md)；OCCT 訊息改隨 `RpcResponse.messages` 傳回）。讀檔 job 的 AppContainer 降權與 `CraftFrame` fuzz 已完成（2026-12-22，[ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md)）；`native-fuzz.yml` 首跑成功（run 51079298829）。首次推送後 Native CI 在 Windows Server 上三項讀檔 job 測試失敗：容器內開不了 `NUL`，worker 在 init 前結束。已改為 worker 自己的管道加讀出丟棄的執行緒（`3517f7e6`），CI 上四項全過。`3517f7e6` 的 Native CI 三平台、Repository integrity 三平台、Native fuzz 全過；Repository integrity 的 Windows 一度在「Headless CAD protocol…」步驟超過 15 分鐘上限（平常 240～400 秒），重跑即過，該提交只改原生 worker 與文件；macOS 兩度沒分配到 runner，重跑後通過。桌面版原生路由已開啟（`4e7b3167`）。**2026-12-23 補強**：讀檔 job 不能啟動其他程式、有專用資料夾、記憶體超限會回報原因；讀檔方法只在容器內執行（新方法必須列入 `method::reads_files`）；`craft_job_call` 的 job 編號改放 `craft-job` 標頭；每晚另讀 2000 個損壞的 IGES 與 BinTools（`native-fuzz.yml` 的 `file-jobs`，2026-12-23 手動執行通過，run 51215364544）。M2 下一項是正式的 `probeIges`：它要用 `JobKind::ReadsFiles`，而且要先量降權後的啟動成本（中位數約 27～32 ms）是否還能達到 `< 40 ms`。（2026-12-23 查明：本機啟動要 109～132 ms，主因是 SentinelOne 與 ESET 檢查每個新行程。已改為預先啟動備用的讀檔 job：有備用時讀小型 IGES 中位數 9.9～12.0 ms；連續讀檔時補位來不及，仍約 109～122 ms。`probeIges` 接線時要在開啟檔案對話框時呼叫 `Supervisor::prepare_file_job`，目前還沒有呼叫端。）待辦「BinTools 隔離」（更正：常駐 worker 目前不解析 BinTools，只存放）與 Tauri capability／`csp: null` 尚未處理。
     **2026-12-23：`probeIges` 已接線**（桌面版，[ADR 1003](docs/adr/1003-native-iges-probe-on-trial.md)）：原生先試讀，重建失敗就自動撤回匯入。建置桌面版後要自行把新的 `native/target/release/craft-worker.exe` 複製到 `desktop.exe` 旁邊，否則新方法會被當成拒絕、悄悄退回 WASM。M2 接下來是 `readStepAssembly` 與 `motionSweep` 的距離計算。
     **2026-12-23：`readStepAssembly` 已接線**（桌面版，[ADR 1004](docs/adr/1004-native-step-assembly.md)）：原生計畫與 WASM 相同（22 個情況、116.5 MB／1951 個零件皆相同）；原生無法回答時由 WASM 讀。116.5 MB 的檔案 WASM 也讀得完（原生 32.3 s、WASM 39.6 s），roadmap「> 100 MB」那一項的前提沒有被證明，待使用者裁決。另發現兩個引擎共有的既有缺陷：整圈環面或球面上色時，零件檔的面顏色落錯面，同日已修（ADR 1004 第 6 節）。M2 剩 `motionSweep` 的距離計算。
     **2026-12-23：`motionSweep` 不在 M2 做，移到 M4**（[ADR 1005](docs/adr/1005-motion-sweep-native-deferred.md)，使用者裁決）：每一步的步長、退回與接觸停止都要用上一格的距離，不能整批送原生；每格只有一對、WASM 距離 1.9–3.7 ms，跟一次 IPC 往返（約 2 ms）差不多，逐格呼叫原生不會變快；重的樣條組件距離佔 99%，原生重算同一批距離也只快 1.58–1.77 倍，roadmap 的「≥ 4x」（來自 M0 跨影格多核吞吐量）照現行算法不成立；使用者已把 M4 的目標改為重型 60 步掃描 ≥ 1.5x（餘裕小，以多輪中位數判定，輕的零件不在範圍）。M2 的原生化到此為止；剩「> 100 MB」前提（ADR 1004）待使用者裁決。剖析探針 `tests/native-parity/motion-profile.probe.ts`。
  2. 其餘 M2 開工前提見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §7。
- **在其他電腦重現驗證的注意事項**：
  - `verify:ui` 預設佔用 `5391`、`9333`、`5393` 三個埠，若已有別的 dev server 佔用 `5391`，harness 會誤用它並讓一批腳本瞬間失敗卻仍以 exit 0 結束；用 `VERIFY_UI_ORIGIN`、`VERIFY_UI_DEBUG_PORT`、`VERIFY_UI_SAMPLES_PORT` 改用自己的埠，並確認結果行數是 305。
  - 在 worktree 裡不要搬動已 `npm ci` 的資料夾：`node_modules/@3db/*` 的連結存絕對路徑，搬動後會解析到別的目錄，型別檢查會出現兩份不同的 `Kernel`。需要搬動就重建連結，或重新 `npm ci`。
  - `git push` 前 hook 會檢查**整個工作樹**，不是只檢查要推送的提交；工作樹有別的未提交修改時，用乾淨的 worktree 推送。

---

## 1. 目前進度摘要（2026-12-26）

> 第 0 節是逐日的交接紀錄；本節只寫各里程碑**目前**的狀態。兩者衝突時以 `git log origin/main` 與 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) 為準。

- **M0：完成。** 6 項 Go／No-Go 全數通過（見下方「M0 交付」）。
- **M1：Go／No-Go 四項全部勾選**（2026-12-23）。Windows release package 依裁決暫緩（第 3 節）。
  - `< 8 ms` **已在真實殼層通過**（2026-12-22，[ADR 1000](docs/adr/1000-shared-buffers-page-to-worker.md) 共享緩衝區）：release、經產品的 `transport.ts`，4.8 MB 往返中位數 5.3～5.5 ms（接入前 113～147 ms）。驗收指令 `node scripts/verify-shared-buffers.mjs`。早先「本機 Tauri/tao 事件迴圈阻塞、改由使用者在實機量」的敘述已不成立。
  - **原生路由 2026-12-22 起開啟**（使用者裁決）：只在桌面版生效。`init`／`setLocale`／`setBlobs`／`addBlob` 雙寫（回傳 WASM 的答案），`echoBlobs` 走原生；任何原生失敗即在本次執行退回 WASM 並提示一次。
  - **高水位重啟與崩潰強殺**：2026-12-23 在真實殼層通過（`node scripts/verify-m1-resilience.mjs`，release，3 輪；建置方式寫在腳本開頭，殼層要載入本專案自己的 dev server 埠）。崩潰 → `KernelCrash` 後下一次呼叫由新行程回答；取消 job → `JobStopped`／`cancelled`；強殺殼層後 worker 殘留 0。高水位以兩半證據合併判定（使用者裁決）：真實布林 400 次在 512 MiB 門檻下沒有觸發替換（記憶體在 base 之上 25～239 MiB 來回），所以「布林能驅動替換」用 host 整合測試（門檻 8 MiB）證明，替換本身在真實殼層用 `retainProbe` 推過門檻量測。腳本的布林段會判為 FAIL，這是預期的量測結果。詳見 roadmap §4 M1 與 `DEV_LOG.md` 同日。
  - Native CI 各次執行結果（含曾經的失敗與修正）見第 0 節與 `DEV_LOG.md`。
- **M2：依計畫的原生化已全部完成或移出。** 2026-12-24 核對：`probeIges < 40 ms` 補勾；「對照 100% 一致」原未通過（損壞的 IGES 檔兩個引擎判定不同），**2026-12-27 裁決（Q3）改條文**：只要求正常檔一致，10 個損壞檔另列已知差異（見最前面的決定 1）。 Go／No-Go「> 100 MB」一項 2026-12-23 已在真實桌面版通過（ADR 1004 §3.1）。
  - day-1 `BinTools` 跨引擎互通探針通過（2026-12-20，提交 `978fa5a5`）：6/6 樣本體積／表面積差 `0`，質心最大差 `4.72e-18` mm。
  - 開工前提：資料通道與 stdout 分離（[ADR 1001](docs/adr/1001-worker-reply-channel.md)）、讀檔 job 的 AppContainer 降權與 fuzz（[ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md)）。
  - `probeIges` 已接線（[ADR 1003](docs/adr/1003-native-iges-probe-on-trial.md)）；`readStepAssembly` 已接線（[ADR 1004](docs/adr/1004-native-step-assembly.md)），整圈環面／球面的面顏色錯位已於同日修正。
  - `motionSweep` **移到 M4**（[ADR 1005](docs/adr/1005-motion-sweep-native-deferred.md)）：每一步都依賴上一格的距離，只能逐格呼叫；原生單次距離只快約 1.6 倍。M4 目標已由使用者改為 ≥ 1.5x。
  - `recognizeFeatures` 移到 M4b 之後（裁決 Q11）。
  - **「> 100 MB 大型組件 STEP」已裁決並通過**：116.5 MB 在真實桌面版讀完 10 次、取消 3 次，無崩潰；常駐 worker −0.04 MiB；殼層第一個 job 算暖機，之後每次最多 +1.09 MiB 且持平（使用者裁決的判法）。「突破 WASM 上限」從條文拿掉：WASM 也讀得完，兩邊都限 4 GiB（ADR 1004 §3.1、§5）。
- **M3：綁定與引擎行程完成，其餘暫停**（2026-12-26）。已接上桌面版但預設關閉，Go／No-Go 都未勾選。
- **M4：停止**（使用者裁決 2026-12-26）。Windows 桌面版實測仍比 WASM 慢（[ADR 1008](docs/adr/1008-engine-process.md) §22）。
- **M5：已開工（2026-12-27 裁決 Q1）**，先做工作項 1「安裝檔與發佈流程」。2026-12-26 已改寫成不依賴原生引擎：安裝檔與發佈流程、MCP 安裝驗收、正式版實際操作、記憶體量測、發行前總檢查（roadmap M5）。使用者裁決 3D-Craft 獨立安裝，與 3D-Builder 並存。
- **Windows release package：解除暫緩（2026-12-27 裁決 Q1）**，隨 M5 工作項 1 處理。

### M1／M1b 交付（`CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器）

1. **協議 crate**：[native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs) 與 [native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs)：`CraftFrame` 編解碼（`3DCF` + Blob Table + MessagePack + 8-byte 對齊）、`$map`／`$undefined` 哨兵還原、`RpcError{name,message,code,params}`、`RpcProgress`。
2. **前端 `frame.ts`／`transport.ts`／`store.ts`**：[apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts) 型別還原鐵律與跨語言黃金向量（[apps/web/test/frame.test.ts](apps/web/test/frame.test.ts)）；[apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts) 桌面版原生路由（2026-12-22 起開啟）、原生失敗即退回 WASM 並只回報一次、雙寫（回傳以 WASM 為準）、回應 id 比對與結構化錯誤還原（[apps/web/test/transport.test.ts](apps/web/test/transport.test.ts)）；[apps/web/src/state/store.ts](apps/web/src/state/store.ts) 已改接。
3. **子行程監理器**：[native/crates/craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)、[native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)、[native/crates/craft-host/src/pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)、[native/crates/craft-host/src/job_object.rs](native/crates/craft-host/src/job_object.rs)：預熱待命行程、回覆後背景熱替換、session 鏡像與回放、替換預算、崩潰復活、常駐取消 `craft_worker_cancel`、job channel 獨立（執行中可取消）、`FLAG_PROGRESS` 進度框多工、大框平行寫入。讀檔 job 的降權與預先啟動見 ADR 1002。
4. **Tauri v2 Raw Binary IPC**：[apps/desktop/src-tauri/src/craft.rs](apps/desktop/src-tauri/src/craft.rs) 與 [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 註冊 `craft_invoke`、`craft_worker_cancel`、`craft_job_spawn`、`craft_job_cancel`、`craft_job_call`，進度框轉為 `craft://progress` 事件；共享緩衝區命令見 ADR 1000。
5. **桌面接線與原生 CI**：[apps/desktop/scripts/stage-native.mjs](apps/desktop/scripts/stage-native.mjs)（dev 與 release staging，worker + OCCT DLL）、[.github/workflows/native-ci.yml](.github/workflows/native-ci.yml)（Windows fmt/clippy/test、Linux 與 Windows `cargo check`、可手動勾選的 `m0-bench`）。CI 曾修過的三個根因（Cargo 1.100 測試執行檔位置、OCCT 快取在失敗時不保存、build script `OUT_DIR` 深度）見 `DEV_LOG.md` 2026-12-20。
6. **量測**：release worker spawn+init 中位數 **23.49 ms**（P95 25.41 ms）、1 MiB `echoBlobs` 管道往返 **1.74 ms**（P95 4.08 ms）（`native/crates/craft-host/examples/spawn_cost.rs`，2026-12-20）。讀檔 job 降權後啟動中位數約 27～32 ms；本機的防護軟體使實際啟動達 109～132 ms，因此改為預先啟動備用 job（ADR 1002）。真實殼層往返見上方 M1 第一點。

### M0 交付（專案基準化、原生工具鏈打通與垂直效能實證）

6 項 Go／No-Go 指標全數通過，詳見 [DEV_LOG.md](DEV_LOG.md) 與 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M0。

1. **儲存庫基準與品質門檻**：`npm ci`、`npm run setup:hooks`、`npm run docs:sync`、`npm run prepush`（`typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo`）全綠。
2. **預編譯無頭 OCCT `V8_0_1` + oneTBB `2022.0.0` SDK**：鎖定上游 commit `b8f597c677811d1f9f4d8a97f5ae2825c0353a42`（與 `libcascade@3.0.2` 完全同源），透過 [scripts/setup-native-deps.mjs](scripts/setup-native-deps.mjs) 與 [native/deps/deps-lock.json](native/deps/deps-lock.json) 進行 SHA-256 驗證佈署（預編譯包解壓約 `3.06 秒`，亦支援 `--build-from-source` 自源碼重編）。
3. **原生核心 Crate 落地**：
   - [native/crates/craft-occt-sys/Cargo.toml](native/crates/craft-occt-sys/Cargo.toml)：`cxx` + CMake `RelWithDebInfo`（強制 `/MD`、`/fp:precise`、`/Z7`，編譯期 `#error` 阻斷 `_DEBUG`/`/MDd`），啟用 `OSD::SetSignal(false)`、`BOPAlgo_Options::SetParallelMode(true)`、`OCCT_GUARD` 三層例外攔截與 64-bit 世代 `ShapeSlot` 註冊表。
   - [native/crates/craft-kernel/Cargo.toml](native/crates/craft-kernel/Cargo.toml)：非 `Copy` RAII `ShapeHandle`、Win32 `PrivateUsage` 真實 OS 記憶體探針（含 32 MiB `VirtualAlloc`/`VirtualFree` 真值測試）、多核 `sweep_located_distances` 與三大垂直基準測試 [native/crates/craft-kernel/tests/m0_vertical_bench.rs](native/crates/craft-kernel/tests/m0_vertical_bench.rs)。
4. **三大垂直基準實測結果（同機對照 WASM `libcascade@3.0.2`）**：
   - **基準 1（4 線 6 圈螺牙布林 × 20）**：耗時為 WASM 之 **`40.08%`（`2.49x` 加速）**；體積與自適應表面積相對誤差 **`< 1e-13`**；Win32 `PrivateUsage` 成長 **`+164.06 MiB`**（對照 WASM 線性記憶體暴增 **`+3,184.50 MiB`**，相差 **19.4 倍**）。
   - **基準 2（5 份公開 STEP + TBB 平行細網格化 `6.89M` 三角形 × 10 輪）**：耗時為 WASM 之 **`25.65%`（`3.90x` 加速）**；5 份 STEP 體積、表面積與拓樸計數 **9 位小數完全一致**。
   - **基準 3（閉合樣條凸輪對 `Located` + `DistShapeShape` 2,000 / 12,720 格）**：耗時為 WASM 之 **`25.53%`（`3.92x`）** / **`25.76%`（`3.88x` 加速）**；距離總和相對誤差 **`7.65e-15`**；12,720 格 `PrivateUsage` 僅 **`+1.14 MiB`**。**注意**：這是整批影格分給多核的吞吐量；單次距離原生只快約 1.6 倍，逐格依序的運動掃描用不到這個倍數（ADR 1005）。

---

## 2. 本機原生環境建置與驗證指令

1. **準備／驗證預編譯 OCCT `V8_0_1` SDK**：
   ```powershell
   node scripts/setup-native-deps.mjs
   ```
2. **執行原生單元測試（快速驗證，`< 10 秒`）**：
   ```powershell
   cmd.exe /d /c '"C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cargo test --manifest-path native/Cargo.toml --lib'
   ```
3. **執行完整三大垂直基準測試（Release 組態，約 `6.5 分鐘`）**：
   ```powershell
   cmd.exe /d /c '"C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cargo test --manifest-path native/Cargo.toml --release -- --nocapture'
   ```
4. **推送前儲存庫全量守門**：
   ```powershell
   npm run docs:sync
   npm run prepush
   ```

> **Windows 工具鏈注意事項**：
> - 本機全域 Python `Scripts\cmake.exe` 為失效 shim，`scripts/setup-native-deps.mjs` 與 `craft-occt-sys/build.rs` 已自動偵測並切換至 `native/.deps/tools/` 內建之可攜式 CMake `3.31.6` + Ninja `1.12.1`。
> - MSVC 編譯統一採用 `CMP0141=NEW` 與 `Embedded`（`/Z7`）除錯資訊格式，避免沙盒或平行建置時 `mspdbsrv.exe` RPC 失敗（`C1902`）。

---

## 3. 下一步（2026-12-23 的紀錄）

> **2026-12-26 更新**：原生路線（M3 其餘項目與 M4）已停止。接下來做什麼，以最前面「其他待辦」為準；本節第 4 項的 M3 內容只留作紀錄，安全待辦與上游同步仍有效。

M2 依計畫的原生化已收尾（第 1 節）。接下來依序：

1. ~~**M1 剩下兩項 Go，在真實殼層驗證**~~ 2026-12-23 已通過（第 1 節）。留下一項評估門檻用的待辦（不屬 M1 Go）：長時間真實負載（例如布林 2000 次、逐次讀記憶體）是否會到 512 MiB 的高水位門檻。
2. ~~**待使用者裁決：M2 的「> 100 MB 大型組件 STEP」一項**~~ 2026-12-23 已裁決並在真實桌面版通過（ADR 1004 §3.1）。重量：`node scripts/measure-desktop-step-assembly.mjs --file <大檔>`，前置條件寫在腳本開頭。
3. **安全待辦（roadmap §4 M2「不可信檔案的隔離」）**：
   - ~~Tauri 自訂命令以 capability 限制允許的視窗來源，並重新評估 `csp: null`~~ 2026-12-23 已完成（[ADR 1007](docs/adr/1007-desktop-command-acl-and-csp.md)）。worker 的政策同日補上（ADR 1007 §5）。留下兩項：(a) 載入 OCCT 的 `kernel`／`job`／`probe` 三個 worker 仍可 `eval`（embind 需要；要禁止得換 `-sDYNAMIC_EXECUTION=0` 編譯的 OCCT），但不能連到其他主機；新增載入 OCCT 的 worker 時要加進 `worker_csp.rs` 的 `EVAL_WORKERS`；(b) 正式模式殼層尚未從介面實際操作建模、工程圖中文字、STEP 匯入。新增 Tauri 命令時，`build.rs` 的 `COMMANDS` 與 `capabilities/default.json` 要一起改，`desktop-capability.test.ts` 會比對。
   - 「BinTools 隔離」：常駐 worker 目前只存放 BinTools、不解析。第一個會解析它的常駐方法動工前，先量「把解碼移進沙箱」對 M1 延遲的影響。
   - **CI 不再跑 macOS（使用者裁決，2026-12-23）**：沒有 Mac 開發者，`repository-integrity.yml` 與 `native-ci.yml` 都只留 Linux 與 Windows；網頁版在這兩個平台通過後就部署。不得再宣稱支援或已驗證 macOS；`1b431efe` 起的修改沒有在 macOS 測過，也不再補測。
4. **下一個里程碑**：開工前先讀 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §7（第二輪審查）。
   - **M3（2026-12-23 開工，使用者裁決）**：先做 Q12 的 1 週「同行程 TS 引擎＋原生核心」探針（至 2026-12-30），兩種做法都量：B＝N-API 提供與 WASM 相同的 OCCT 類別介面、`kernel.ts` 不改；A＝逐方法重寫。探針成立就不寫 `BuiltPartSnapshot` 快取橋。匯出與 `autoDrawing` 留在 WASM 等 M4（§1.2 二擇一選 (b)）。終止條件見 roadmap M3 開頭。
     **2026-12-23 探針完成**（[ADR 1006](docs/adr/1006-q12-in-process-ts-engine-probe.md)）：B 在 `thread.test.ts` 成立（`kernel.ts` 不改 24/24；啟動 91 對 854 ms）；A 的閉包 1,570 行，手寫 `massProps` 逐位元相同。**使用者已裁決採用 B（2026-12-23，ADR 1006 §8）**：沿用 TS 引擎、只換底層。真實零件上原生只快約 1.2～1.5 倍，M3「≥ 3x」只換底層達不到。視圖分工與 `bench:agent` 已量，M3／M4 已重寫（2026-12-24，見最前面）；探針程式在 `scratch/q12/`。`motionSweep`（ADR 1005，目標 ≥ 1.5x）的路線也取決於它。
     **同日擴大到全套件**（ADR 1006 §7）：全量綁定 256 類別、704 成員、手寫 2 項；剩下的失敗全部歸類（WASM 堆積 174、WASM 陷阱 6、純 WASM 也失敗 3、`loft` 行為差異 1），另 4 個檔原生崩潰（3 處是 WASM 本就陷阱的地方）。同行程方案只能放在沙箱 worker。路線已裁決（見上）。
   - **上游同步**（裁決 Q13）：每週一次，下一次從上游 `22165670` 之後開始；動到 kernel／regen／protocol 時要跑原生對照（第 0 節）。
5. **Windows release package（暫緩）**：依使用者 2026-12-20 指示，待專案完成後再按需求處理；2026-12-22 品牌更名依使用者裁決**只改了產物名稱**（安裝檔 `3D-Craft_<版本>_x64-setup.exe`、啟動器 `3d-craft-mcp.exe`）；安裝目錄 `%LOCALAPPDATA%\3D-Builder` 與前版升級測試（舊安裝檔名 `3D-Builder_…`、「沿用既有安裝路徑」）**未改**，因此 `.github/workflows/windows-release-package.yml` 第 141 行目前是 `3D-Builder/3d-craft-mcp.exe` 這種新舊混合路徑，且新安裝檔預設裝到 `%LOCALAPPDATA%\3D-Craft`，識別碼也已是 `app.3dcraft.desktop`，升級前提可能已不成立。屆時須一併重新設計安裝目錄與升級路徑、完成發行驗收，並手動觸發一次此 workflow；本階段不執行，也未觸發驗證。

---

## 4. 強制防禦提醒（必讀）

- 嚴格遵守 [AGENTS.md](AGENTS.md) 全量紅隊與零代理指標規範：
  - 原生記憶體守門一律以 `craft_kernel::mem::process_memory()`（`PrivateUsage`）且 `initial > 0` 為準，不得以 `live_shapes() == 0` 宣稱無底層記憶體滯留。
  - 文件內 Markdown 連結僅能指向已納入 Git 版本庫追蹤之檔案（`native/target/`、`native/.deps/`、`out/` 等一律使用行內反引號）。
