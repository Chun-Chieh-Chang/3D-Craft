# 3D-Craft 工作階段交接 (handoff.md)

> 本文件為 `3D-Craft`（自 `3D-Builder` 獨立演進之 Rust + 原生 64-bit C++ OCCT 漸進式後端 CAD 系統）的跨工作階段交接入口。歷史 `3D-Builder` 階段交接請見 [交接歷史](docs/handoff-history.md)，完整演進藍圖請見 [3D-Craft 系統演進與開發計畫](docs/3d-craft-roadmap.md)，每日交付與量測紀錄請見 [DEV_LOG.md](DEV_LOG.md)。

---

## 1. 目前進度摘要（2026-12-20）

- **已完成里程碑**：**Milestone 0（M0）**；**Milestone 1（M1）** 實作與 M1b 修正已完成，**驗收待兩件事**：真實殼層 E2E 量測（本機 WebView2 阻塞）與 GitHub Actions 首次實際執行。
- **Milestone 1（M1）＋ M1b — `CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器**：
  1. **協議 crate**：[native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs) 與 [native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs)：`CraftFrame` 編解碼（`3DCF` + Blob Table + MessagePack + 8-byte 對齊）、`$map`／`$undefined` 哨兵還原、`RpcError{name,message,code,params}`、`RpcProgress`；11 項單元測試全綠。
  2. **前端 `frame.ts`／`transport.ts`／`store.ts`**：[apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts) 型別還原鐵律與跨語言黃金向量（[apps/web/test/frame.test.ts](apps/web/test/frame.test.ts) 8 passed）；[apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts) 原生路由**預設關閉**、原生失敗即退回 WASM 並只回報一次、`init`/`setLocale`/`setBlobs`/`addBlob` 真正雙寫（回傳以 WASM 為準）、回應 id 比對與結構化錯誤還原（[apps/web/test/transport.test.ts](apps/web/test/transport.test.ts) 12 passed）；[apps/web/src/state/store.ts](apps/web/src/state/store.ts) 已改接。
  3. **子行程監理器**：[native/crates/craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)、[native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)、[native/crates/craft-host/src/pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)、[native/crates/craft-host/src/job_object.rs](native/crates/craft-host/src/job_object.rs)：常駐 worker 平時即有預熱待命行程、回覆後背景熱替換（真實 B-spline 布林驅動）、session 鏡像與回放、替換預算、崩潰復活、常駐取消命令 `craft_worker_cancel`、job channel 獨立（執行中可取消）、`FLAG_PROGRESS` 進度框多工、大框平行寫入；`craft-worker` 5 項 + `craft-host` 13 項整合測試全綠。
  4. **Tauri v2 Raw Binary IPC**：[apps/desktop/src-tauri/src/craft.rs](apps/desktop/src-tauri/src/craft.rs) 與 [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 註冊 `craft_invoke`、`craft_worker_cancel`、`craft_job_spawn`、`craft_job_cancel`、`craft_job_call`，進度框轉為 `craft://progress` 事件；桌面 crate `cargo check` 通過。
  5. **桌面接線與原生 CI**：新增 [apps/desktop/scripts/stage-native.mjs](apps/desktop/scripts/stage-native.mjs)（dev 與 release staging，worker + 46 個 DLL）、[.github/workflows/native-ci.yml](.github/workflows/native-ci.yml)（Windows fmt/clippy/test、三平台 `cargo check`、排程 `m0-bench`）；release workflow 新增安裝後 worker 啟動檢查。
  6. **量測**：release worker spawn+init 中位數 **23.49 ms**（P95 25.41 ms）、1 MiB `echoBlobs` 管道往返 **1.74 ms**（P95 4.08 ms）（`native/crates/craft-host/examples/spawn_cost.rs`）；真實殼層 E2E 腳本 [scripts/measure-desktop-e2e.mjs](scripts/measure-desktop-e2e.mjs) 就緒，但本機 `desktop.exe` 卡在 Tauri/tao 事件迴圈啟動（`app.run()` 後沒有任何 `RunEvent`、`setup` 從未執行、無 renderer 行程；以最小 Tauri 示範程式重現），**數據尚未取得**。
  7. **尚未驗收的兩件事（必讀）**：真實 WebView2 往返延遲（`< 8 ms` 門檻）尚未量到；`native-ci.yml` 與 release workflow 新步驟尚未在 GitHub 實際跑過。詳見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M1b 與 §6「M1b 執行結果與裁決紀錄」。**這兩件事完成前不得宣稱 M1 驗收完成；原生路由維持預設關閉（裁決 Q1）。**
  8. **2026-12-20 審查當時的缺口（已於 M1b 修正）**：桌面模式只送原生未雙寫、release CI 不隨附 worker、job 執行中不能取消、常駐 worker 崩潰不重生、`msgpackr` 型別值域流失、`< 8 ms` 僅 Node 編解碼等，完整清單見 roadmap §6。

- **已完成里程碑（前段）**：**Milestone 0（M0）— 專案基準化、原生工具鏈打通與垂直效能實證**（6 項 Go / No-Go 指標全數通過，詳見 [DEV_LOG.md](DEV_LOG.md) 與 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M0）。
  1. **儲存庫基準與品質門檻**：`npm ci`、`npm run setup:hooks`、`npm run docs:sync`、`npm run prepush`（`typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo`）全綠。
  2. **預編譯無頭 OCCT `V8_0_1` + oneTBB `2022.0.0` SDK**：鎖定上游 commit `b8f597c677811d1f9f4d8a97f5ae2825c0353a42`（與 `libcascade@3.0.2` 完全同源），透過 [scripts/setup-native-deps.mjs](scripts/setup-native-deps.mjs) 與 [native/deps/deps-lock.json](native/deps/deps-lock.json) 進行 SHA-256 驗證佈署（預編譯包解壓約 `3.06 秒`，亦支援 `--build-from-source` 自源碼重編）。
  3. **原生核心 Crate 落地**：
     - [native/crates/craft-occt-sys/Cargo.toml](native/crates/craft-occt-sys/Cargo.toml)：`cxx` + CMake `RelWithDebInfo`（強制 `/MD`、`/fp:precise`、`/Z7`，編譯期 `#error` 阻斷 `_DEBUG`/`/MDd`），啟用 `OSD::SetSignal(false)`、`BOPAlgo_Options::SetParallelMode(true)`、`OCCT_GUARD` 三層例外攔截與 64-bit 世代 `ShapeSlot` 註冊表。
     - [native/crates/craft-kernel/Cargo.toml](native/crates/craft-kernel/Cargo.toml)：非 `Copy` RAII `ShapeHandle`、Win32 `PrivateUsage` 真實 OS 記憶體探針（含 32 MiB `VirtualAlloc`/`VirtualFree` 真值測試）、多核 `sweep_located_distances` 與三大垂直基準測試 [native/crates/craft-kernel/tests/m0_vertical_bench.rs](native/crates/craft-kernel/tests/m0_vertical_bench.rs)。
  4. **三大垂直基準實測結果（同機對照 WASM `libcascade@3.0.2`）**：
     - **基準 1（4 線 6 圈螺牙布林 × 20）**：耗時為 WASM 之 **`40.08%`（`2.49x` 加速）**；體積與自適應表面積相對誤差 **`< 1e-13`**；Win32 `PrivateUsage` 成長 **`+164.06 MiB`**（對照 WASM 線性記憶體暴增 **`+3,184.50 MiB`**，相差 **19.4 倍**）。
     - **基準 2（5 份公開 STEP + TBB 平行細網格化 `6.89M` 三角形 × 10 輪）**：耗時為 WASM 之 **`25.65%`（`3.90x` 加速）**；5 份 STEP 體積、表面積與拓樸計數 **9 位小數完全一致**。
     - **基準 3（閉合樣條凸輪對 `Located` + `DistShapeShape` 2,000 / 12,720 格）**：耗時為 WASM 之 **`25.53%`（`3.92x`）** / **`25.76%`（`3.88x` 加速）**；距離總和相對誤差 **`7.65e-15`**；12,720 格 `PrivateUsage` 僅 **`+1.14 MiB`**。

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

## 3. 下一階段任務：補完 M1 驗收（兩件事），再進入 Milestone 2（M2）

**第一步（M1 驗收收尾）**：M1b 八項中第 1～5、7、8 項已完成並有測試證據（見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M1b）。剩下兩件事：
1. **真實殼層 E2E 量測（阻塞中）**：在一台桌面殼層能正常啟動的實機上，先 `npm run build -w @3db/web`、`node apps/desktop/scripts/stage-native.mjs --dev`、建置 debug `desktop.exe`，啟動 Vite dev server（`http://127.0.0.1:5391`），再執行 `npm run measure:desktop-e2e -- --n 200 --warmup 10`（腳本：[scripts/measure-desktop-e2e.mjs](scripts/measure-desktop-e2e.mjs)，輸出 `out/e2e-desktop.json`），把中位數與 P95 寫入 `DEV_LOG.md`。本機目前 `desktop.exe` 卡在 **Tauri/tao 事件迴圈啟動**（`app.run()` 後沒有任何 `RunEvent`，`setup` 從未執行、無 renderer 行程；以不含 M1b 程式碼的最小 Tauri 示範程式重現；同殼層的 Edge headless 可正常渲染，Job Object 無限制），需先在可啟動桌面殼層的實機執行或釐清此環境問題。量到 `< 8 ms` 與否都依數據決定是否需要共用記憶體。完整診斷見 `DEV_LOG.md` 2026-12-20 M1b 第 4 節。
2. **GitHub Actions 首次實際執行**：推送後確認 `native-ci.yml`（Windows fmt/clippy/test、三平台 `cargo check`）與 `windows-release-package.yml` 新增的「安裝後 worker 啟動」步驟通過。

**第二步：Milestone 2（M2）— 第一批高 ROI 原生化（`ProbeApi`、`JobApi` 與大型 STEP 組件解析）**，依 roadmap §4 M2 規格，並先完成該節「M2 前置探針與硬性前提」（第 1 天的 `BinTools` 跨引擎互通探針、Node → 原生測試驅動、錯誤 `code` 契約、平行確定性規則）。已定裁決：探針失敗則先做 3 個自足方法、`motionSweep` 延後至 M4（Q6）；M4 時程待實測重估並於 M4b 結束決策（Q7）；Web 版功能凍結只修 bug（Q8）。

1. **`ProbeApi.probeIges`**：於 Ephemeral `craft-worker` 透過記憶體串流執行 `IGESControl_Reader` + `repairImport`，逾時由 `craft-host` 直接 OS kill。
2. **`JobApi.motionSweep`**：以 `BinTools::Read` 從 `MotionPartData.shape` 載入各零件，逐格位姿一律使用 `Located(TopLoc_Location)` 共用 `TShape`（AABB 粗篩 + `BRepExtrema_DistShapeShape` 為主，`BRepAlgoAPI_Common` 僅在確有接觸且需干涉體積時觸發），並以 `rayon` 平行化、經 Tauri Event 回報 `progress(value)`。
3. **`KernelApi.readStepAssembly`**：原生 64-bit `STEPCAFControl_Reader` 解析大型組件樹、產品名稱轉碼（Big5／Windows-1252 舊檔相容）、sRGB 色彩與非剛體變換攔截。
4. **`JobApi.recognizeFeatures`**：移植匯入實體特徵辨識與近似重建管線（含 `approximateSplines` 與 `BudgetError` 守門）。
5. **Go / No-Go**：WASM 與 Native 雙跑黃金對照 100% 一致（最小間隙距離誤差 ≤ `1e-6` mm）；`probeIges` 冷啟探測 < 40 ms、60 影格樣條 `motionSweep` 加速 ≥ 4x；> 100 MB STEP 無崩潰解析且每次 Job 結束後 `PrivateUsage` 淨增長 < 2 MiB。

---

## 4. 強制防禦提醒（必讀）

- 嚴格遵守 [AGENTS.md](AGENTS.md) 全量紅隊與零代理指標規範：
  - 原生記憶體守門一律以 `craft_kernel::mem::process_memory()`（`PrivateUsage`）且 `initial > 0` 為準，不得以 `live_shapes() == 0` 宣稱無底層記憶體滯留。
  - 文件內 Markdown 連結僅能指向已納入 Git 版本庫追蹤之檔案（`native/target/`、`native/.deps/`、`out/` 等一律使用行內反引號）。
