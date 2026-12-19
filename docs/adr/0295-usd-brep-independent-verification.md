# ADR 0295：以 NVIDIA `usd-brep`（SMLib）建立獨立幾何核心驗收與跨核心能力基準

日期：2026-12-13  
狀態：已實作，並完成本機 Windows（W1）與雲端 GitHub Actions（run `#49107111028`，`verify-windows` 與 `verify-linux` 雙平台）全數通過。

## 背景與問題

- 既有外部驗證（FreeCAD）與本專案同樣採用 OCCT 核心，無法提供獨立幾何核心基準（見[產品現況](../project-state.md)）。
- 圓角與導角的薄弱拓樸可能繞過 OCCT 自身的 `BRepCheck_Analyzer`（[ADR 0214](0214-fillet-tolerance-gate.md) 僅涵蓋圓角容差閘門，未涵蓋導角）。
- 自由曲面零件（螺牙、壓花、漸開線齒輪、疊層拉伸）除少數具封閉式面積積分外，缺乏第二套獨立核心的體積與表面積真值（[AGENTS](../../AGENTS.md) §2.1）。
- 針對 OCCT 已知硬限制（如 [ADR 0205](0205-thread-entrance-tool.md) 螺紋孔口導角、[AGENTS](../../AGENTS.md) §3.5 B-spline 布林記憶體成長），缺乏可重複執行的跨核心實測基準。

## 決策

導入 NVIDIA 開源的 `usd-brep`（Apache 2.0，底層為 SMLib NURBS 核心，固定 commit `9701dd0cf4b8f4fe379290b3032e9407deb220df`、PyPI wheel `1.0.2`）作為開發與 CI 端獨立外部驗收與基準工具，**不隨產品散佈**，亦**不取代 OCCT 作為 Web-first 核心**。

### 1. 資料管線與誠實邊界

- 新增 `Kernel.exportBrep(id)`（[kernel.ts](../../packages/kernel/src/kernel.ts)），經與 `exportStep` 相同的 `portableShape` 與 `seamless` 處理後以 `BRepTools.Write` 輸出 OCCT ASCII `.brep`。
- 透過 NVIDIA 獨立解析器 `occt_to_usd`（不連結 OCCT）轉為 OpenUSD `BrepArray`，再交由 SMLib 執行未修復（`heal=False`）的 `validate_geometry_file(level=2)`（`SmBrep::AssertValid`）與 `is_manifold_solid()`，並獨立積分體積與表面積（`relative_accuracy=1e-6`）。
- **明確邊界**：`usd-brep` 沒有 STEP／IGES 讀取器，本探針驗證的是「準備輸出為 STEP 的同一個 B-Rep 實體」在獨立核心下的有效性與量值，**不能**單獨宣稱 STEP 檔語法已通過非 OCCT 讀取器驗證。

### 2. 雙重有效性閘門、容差基準與四分類規則

- **雙重有效性閘門**：Spike 實測證實去一面開放殼在 `AssertValid` 回報 `OK`（因合法開放曲面本體屬有效拓樸），但由 `is_manifold_solid() == false` 攔截；因此正式探針強制同時檢查兩者，且固定納入 `02_negative_open_shell` 負對照組（未攔截則整份報告作廢）。
- **真值存在性防呆（AGENTS §3.1）**：所有正例皆先斷言 `ourVolume > 0`、`smlibVolume > 0`、`brepCount >= 1`，禁止 `?? 0` 退化。
- **鎖定容差（AGENTS §3.3，寫入後不得放寬）**：
  - `analytic` 層級：體積與面積相對差 `≤ 1e-6`。
  - `freeform` 層級：體積與面積相對差 `≤ 1e-5`。
  - 拓樸計數（面／邊／頂點）：記錄於報告，不作失敗條件（因週期面接縫合併規則不同）。
- **四分類規則（`ours` / `translator` / `smlib` / `inconclusive`）**：
  - `inconclusive` 獨立計數，**絕不併入 `pass`**。
  - 實測 17 件語料時，確認 `occt_to_usd` 在「直接由單一封閉圓拉伸而成的圓柱內孔」會產生固定特徵的接縫迴圈錯位（`Edge/Edge Gap` + `U Dir gap ≈ 2πR` + `V Dir gap == 孔深` + 相應 `Bad Loop Connection Vertex`／`SmVertex`），而 OCCT `BRepCheck` 有效、SMLib `is_manifold_solid == true`，且直齒輪體積與解析積分吻合至 `2.7e-15`（本專案）與 `6.9e-10`（SMLib）。此類僅歸為 `inconclusive / translator`。

### 3. Windows 目標環境與 CI 架構

- [verify-usd-brep.mjs](../../scripts/verify-usd-brep.mjs) 與 [bench-usd-brep.mjs](../../scripts/bench-usd-brep.mjs) 以 Windows PowerShell 單一指令（`npm run verify:usd-brep`、`npm run bench:usd-brep`）為主入口，同時支援：
  - **W1（WSL2 無縫橋接）**：Windows 本機未設定原生路徑時自動呼叫 WSL2 Ubuntu 的建置產物，免裝 Visual Studio。
  - **W2（純原生 Windows／Linux）**：透過 `OCCT_TO_USD`、`USD_BREP_PYTHON`、`OMNISOLID_PLUGIN_PATH` 絕對路徑直接執行。
- **Windows 雙行程隔離**：針對 `usd-brep` KNOWN_ISSUES GitHub #15（Windows 上 `usd_brep` 與 PyPI `usd-core` 同行程衝突），幾何驗證與可選的 `USD_BREP_SCHEMA_VALIDATOR` 強制分屬不同子行程。
- 獨立 CI workflow [usd-brep-verification.yml](../../.github/workflows/usd-brep-verification.yml)（手動＋每週排程，不阻塞 `prepush`）涵蓋 `windows-2022` 與 `ubuntu-latest`，快取固定 commit 的 `occt_to_usd` 獨立 bundle（已解開 Packman 符號連結並保留 `omniSolid/resources` 與 OpenUSD `plugin/` 佈局）。

## 2026-12-13 實機驗證證據（Windows W1 模式）

1. **單元測試**：`npm test -- packages/kernel/test/export-brep.test.ts` 通過（2/2，含 handle 與 Emscripten FS 零殘留斷言）。
2. **Phase 1（`npm run verify:usd-brep`，17 件語料，報告 `out/usd-brep-acceptance.json`）**：
   - `pass = 14`、`fail = 0`、`inconclusive = 3`（`05_golden_v_block`、`07_fixture_bracket`、`15_feature_spur_gear`，皆屬上述 `occt_to_usd` 封閉圓柱內孔接縫迴圈限制）。
   - 負對照 `02_negative_open_shell` 成功攔截（`assertValid=true, isManifoldSolid=false`）。
   - 實測相對誤差：解析方塊／邊導角／薄殼 `0.00e+0`、圓角＋導角交會 `2.23e-10`、B-spline 內螺牙 `1.69e-8`、螺旋壓花 `9.43e-9`、疊層拉伸 `7.10e-10`、公開 OSF 鈑金殼 `3.24e-10`、SDS-plus 鑽頭 `1.33e-7`。
3. **Phase 2（`npm run bench:usd-brep`，報告 `out/usd-brep-benchmark.json`）**：
   - B-spline 內螺牙連續 100 次布林切除（2.35s）：SMLib 原生 `VmRSS` 由 `59.22` 增至 `158.72 MiB`（`+99.5 MiB`，平均 `0.995 MiB/次`，約為 OCCT WASM `~8.324 MiB/次` 的 1/8.4，但仍非 0）。
   - ADR 0205 內螺牙 5 邊同時導角：SMLib `fillet_edges(xsect_type=0, radius=0.2)` 同樣失敗（`SM_ERR 1001`），而基準方塊導角成功（`manifold=true, vol=5942.12`），證實 ADR 0205 專用錐面工具的架構判斷。

## 後續與暫緩項目

- OpenUSD 輸出（面向 4）依 YAGNI 暫緩，待有明確下游使用端再依 [usd-brep-verification-plan.md](../usd-brep-verification-plan.md) Phase 3 啟動。
- 雲端雙平台 CI（commit `55a8ff38`，run `#49107111028`）：`verify-windows`（3m17s，純原生 Windows W2）與 `verify-linux`（2m45s）全數綠燈通過，產物 `usd-brep-reports-windows` 與 `usd-brep-reports-linux` 已上傳；同期 `Repository integrity`（run `#49107111546`）亦通過。
