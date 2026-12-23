# STEP 樣本

| 檔案 | 來源 | 用途 |
|---|---|---|
| `plate-with-hole.step` | 本程式輸出（2026-09-28，OCCT 8.0.1）：40×30×10 的板，R4 貫穿孔 | `tests/phase1/import.test.ts` 的金樣：固定這個檔案輸入後每個面的名稱與幾何 |

| `faces-only.step` | `tests/support/stepSamples.ts` 的 `facesOnly()`（2026-10-08）：20×10×5 方塊的六個面，沒有實體 | 瀏覽器腳本 `tests/e2e/phase3-direct-edit.js` 的「輸入修復」（`npm run verify:ui` 在 5393 埠提供） |
| `gapped.step` | 同上的 `gapped(0.05)`：頂面抬高 0.05 mm，與側面接不上 | 同上：預設容差縫不起來、縫合容差 0.1 縫得起來 |
| `spline-outline.step` | 本程式輸出（2026-11-07，OCCT 8.0）：寬 28.72 的開放樣條輪廓伸長 20，體積 17016.96 | 瀏覽器腳本 `tests/e2e/phase8-recognize-spline.js` 與 `apps/mcp/test/recognize.test.ts`：精確伸長，不勾近似也以 NURBS 精確重建（C1） |
| `spline-outline-near.step` | 本程式輸出（2026-11-11，OCCT 8.0）：`tests/phase8/recognize-approximate.test.ts` 的 `near(open(GENTLE))`，頂部輪廓一個內部樣條點移 1e-8 mm 後放樣，體積 16705.47 | 同上兩處：不是精確伸長，沒有精確的 B-spline 截面；不勾近似即拒絕，勾了以雙圓弧近似（ADR 0243） |
| `assembly-big5.step` | 本程式輸出（2026-12-23，OCCT 8.0）：組件「夾具」，元件 夾具A<1>（方塊，一個面紅色）、夾具B<1>（圓柱，繞 z 轉 90°、x 30）、夾具B<2>；寫出後把名稱的 `\X2\` 跳脫改回 Big5 原始位元組，模仿 SolidWorks 2020 | `native/crates/craft-host/tests/sandbox_jobs.rs` 的 `a_file_job_reads_an_assembly_step`：原生 `readStepAssembly` 在讀檔 job 內讀它（ADR 1004） |

輸入的面依「檔案讀進來的順序」命名（`<特徵>:f<k>`）。如果日後升級幾何核心改變了這個順序，金樣測試會先失敗，
而不是讓使用者零件裡的參考默默指到別的面。這些檔案不可修改；需要新情境時另外新增。

使用者提供的 SolidWorks STEP 樣本（1F 驗收用）之後也放在這裡。
