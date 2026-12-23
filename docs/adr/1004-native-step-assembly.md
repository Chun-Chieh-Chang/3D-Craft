# ADR 1004：組件 STEP 由原生讀檔 job 解析

日期：2026-12-23。狀態：**已實作**（桌面版）。瀏覽器版行為不變。

## 1. 背景

「輸入 STEP 組件」（F2.8）讀出檔案的產品樹，每個零件產品寫成一個零件檔，內含該零件形狀的 STEP（`stepAssemblyPlan`，`packages/io/src/stepAssembly.ts`）。零件檔之後由 WASM 重建，所以原生版交出的計畫必須與 WASM 版相同：產品、名稱、元件與位姿、顏色，以及 WASM 讀得出同一形狀的零件 STEP。

Roadmap M2 第 3 項。OCCT 的讀檔器在讀檔 job 裡執行（AppContainer、4 GiB 上限，ADR 1002）。

## 2. 決定（使用者裁決 2026-12-23）

1. **零件 STEP 照 WASM 版寫**：AP214、毫米，封閉的環面與球面切成兩半（`seamless`，2026-10-27 eDrawings 的修正）。C++ 照搬 `exportStep` 的步驟（`write_step_part`）。不切的話，同一個檔案在兩個版本匯入後的面數與面名稱會不同。
2. **名稱轉碼在 Rust 做**（`craft-worker/src/step_text.rs`）：以 Big5 或 Windows-1252 寫成原始位元組的舊檔名稱，以及寫出時的 `\X2\` 跳脫，照 `stepText.ts` 的規則。解碼用 `encoding_rs`，與瀏覽器的 `TextDecoder` 同為 WHATWG 規格。頁面只傳語言對應的編碼名稱（`LEGACY_ENCODING`，已移到 `@3db/i18n`，兩個引擎共用）與「未命名{n}」的字樣。大檔案因此不必在頁面的主執行緒上掃一遍。
3. **原生無法回答就交給 WASM**（比照 ADR 1003）：拒絕、崩潰、無法啟動、回覆格式不對，都改由 WASM 讀，訊息也由它提供。不設時限，WASM 版也沒有。回覆在頁面上逐項檢查（`stepAssemblyPlanOf`），不合格式就整份不用。
4. **選檔時先備好讀檔 job**（`prepareFileJob`），與 IGES 相同。

## 3. 量測

**雙引擎比對**（`tests/native-parity/step-assembly.probe.ts`，在讀檔 job 內執行；兩種語言共 22 個情況）：

| 情況 | 結果 |
|---|---|
| 巢狀與旋轉、上色（含環面）、15 個元件的金樣夾具、單一零件、無名產品、Big5／UTF-8／帶 BOM 的原始位元組名稱 | 計畫相同（數值到 1e-12）；零件 STEP 匯回 WASM 後面數相同，體積與面積差 0 |
| 零件 STEP 的 DATA 段 | 40 個中有 38 個逐字相同。另外 2 個是同一個整圈環面零件在兩種語言下各一次：一個座標的第 13 位有效數字不同（`6.009028645002` 對 `…001`），來自切開環面時兩種建置的浮點差 |
| 截斷的檔案、不是 STEP 的檔案 | 兩邊都拒絕 |

突變：sRGB 取整、拿掉環面切分、不去 BOM、平移分量對調，四項都使比對轉紅。

**大型檔案**（1951 個不同的零件產品，116.5 MB，產生方式見 `DEV_LOG.md` 同日）：

| | 耗時 | 記憶體 |
|---|---|---|
| 原生（讀檔 job，經 `Supervisor` 的呼叫路徑） | 32.3 s | 峰值私有位元組 959 MiB、工作集 923 MiB |
| WASM（Node，同一份 OCCT） | 39.6 s | Heap 128 → 1520 MiB |

兩邊的計畫相同，1950 個零件 STEP 的 DATA 段全部逐字相同。

**更正 roadmap 的前提**：M2 寫「載入 > 100 MB 大型組件 STEP 無崩潰」，隱含 WASM 讀不了這麼大的檔案。這個 116.5 MB 的檔案 WASM 也讀得完，原生只快約 19%。這個樣本沒有證明「突破 WASM 記憶體上限」。要證明需要更大的檔案，或實際讓 WASM 失敗的使用者檔案。

## 4. 驗證

- `apps/web/test/native-step-assembly.test.ts`：轉換、語言對應的編碼、拒絕、沒有殼層、8 種格式錯誤的回覆。
- `native/crates/craft-host/tests/sandbox_jobs.rs`：`a_file_job_reads_an_assembly_step` 以真正的讀檔 job 讀 `tests/fixtures/step/assembly-big5.step`（名稱為 Big5 原始位元組）；`only_a_file_job_reads_files` 加入 `readStepAssembly`。
- `step_text.rs` 的單元測試；`cargo clippy --workspace --all-targets -D warnings`、`cargo fmt`。
- 既有的 `step-assembly-files`、`step-assembly-colors`、`step-names-codepage` 與 `transport.test.ts`。

## 5. 限制

- **沒有在真實殼層量**：116.5 MB 是在 `Supervisor` 層量的，沒有經過 Tauri 的 `craft_job_call`（頁面把整個檔案傳給 Rust）。
- **非剛體元件的拒絕沒有樣本**：本程式寫不出帶鏡射的組件，兩邊的拒絕都只看程式碼。
- **多個頂層形狀**（檔案沒有命名的組件）沒有樣本。
- ~~兩個引擎共有的缺陷：零件檔的面顏色依「切開前」的面順序記錄，零件 STEP 卻是切開後的形狀。~~ **2026-12-23 已修**，見第 6 節。

## 6. 修正：切開的面也帶著顏色（2026-12-23，使用者指示）

**缺陷**（早於本 ADR，兩個引擎都有）：計畫的面顏色依「讀進來的形狀」編號，零件 STEP 卻是封閉面切開後的形狀，匯入時依零件 STEP 的面順序命名（`import1:f<k>`）。檔案裡有完整的環面或球面時，面數變多、編號錯開。重現：整圈環面（藍）加一個方塊（頂面紅），零件重建後 10 個面中，環面四片只有一片是藍的，紅色落在別的面上。

**修法**：顏色跟著切分走。`exportStep` 新增 `seamColors`（不寫進檔案），依 `seamless` 的 `piecesOf` 把每個面的顏色交給它切成的每一片，按寫出形狀的面順序排列；計畫的 `faceColors` 與 `faceCount` 改為「寫出的零件」的。原生 `write_step_part` 同樣用 `ShapeBuild_ReShape::Value` 對應。

**驗證**：
- `tests/phase3/step-assembly-colors.test.ts` 新增一項：依重建後每個面的幾何（環面、方塊頂面）判斷該有的顏色，逐面比對。修正前失敗；把計畫改回未對應的顏色，也失敗。
- 雙引擎比對的整圈環面情況加上方塊一面的顏色，計畫仍相同。原生突變兩項（不對應、不追切片）都轉紅。
- 既有的 STEP 組件測試、`native-step-assembly.test.ts`、`sandbox_jobs.rs` 都通過。`recognize-part3-default.test.ts` 因缺使用者的 part-3 檔案而略過，沒有驗到。
