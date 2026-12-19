# 3D-Craft 工作階段交接 (handoff.md)

> 本文件為 `3D-Craft`（自 `3D-Builder` 獨立演進之 Rust + 原生 64-bit C++ OCCT 漸進式後端 CAD 系統）的跨工作階段交接入口。歷史 `3D-Builder` 階段交接請見 [交接歷史](docs/handoff-history.md)，完整演進藍圖請見 [3D-Craft 系統演進與開發計畫](docs/3d-craft-roadmap.md)，每日交付與量測紀錄請見 [DEV_LOG.md](DEV_LOG.md)。

---

## 1. 目前進度摘要（2026-12-19）

- **已完成里程碑**：**Milestone 0（M0）— 專案基準化、原生工具鏈打通與垂直效能實證**（6 項 Go / No-Go 指標全數通過，詳見 [DEV_LOG.md](DEV_LOG.md) 與 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M0）。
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

## 3. 下一階段任務：Milestone 1（M1）— `CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器

請依循 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §2.2、§2.5 與 §4 **Milestone 1（M1）** 規格執行：

1. **新增 `craft-protocol` 與前端 `frame.ts`**：
   - 實作 `CraftFrame`（`Magic "3DCF" + HeaderFlags + HeaderLen + BlobTable + MessagePack Envelope + 8-byte 對齊 Raw Buffers`）。
   - 完整支援 `protocol.ts` 中所有原生 JS `Map<K, V>` 與 6 組 `MeshData` `TypedArray` 零拷貝視圖切分與往返測試。
2. **新增 `craft-worker` 與 `craft-host` 子行程監理器**：
   - 常駐 `KernelWorker` 雙緩衝預熱替換（Warm-Standby Hot-Swap）：當 Win32 `PrivateUsage` 超過啟動基準 `+ 1.5 GiB` 且無進行中請求時無縫切換並回收舊行程。
   - 一次性 `EphemeralWorker` 獨立子行程執行可取消 `JobApi`（取消時直接終止子行程，0 殘留執行緒與記憶體）。
   - Windows Job Object（`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`）確保 Tauri 主程式退出或異常終止時 **0 孤兒 `craft-worker.exe` 行程**。
3. **掛載 Tauri v2 Raw Binary IPC 與前端 `EngineTransport`**：
   - 於 [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 註冊 `craft_invoke`（回傳 `tauri::ipc::Response`）、`craft_job_spawn`、`craft_job_cancel`。
   - 於 `apps/web/src/worker/transport.ts` 實作方法級雙引擎路由器與 `shadowVerify` 對照鉤子，先接通 `init()`、`setLocale()`、`setBlobs()` / `addBlob()` 雙寫同步，並驗證 100,000 三角形 `MeshData`（約 4.8 MiB）單趟往返延遲 `< 8 ms` 且既有桌面／Web 功能 **0 回歸**。

---

## 4. 強制防禦提醒（必讀）

- 嚴格遵守 [AGENTS.md](AGENTS.md) 全量紅隊與零代理指標規範：
  - 原生記憶體守門一律以 `craft_kernel::mem::process_memory()`（`PrivateUsage`）且 `initial > 0` 為準，不得以 `live_shapes() == 0` 宣稱無底層記憶體滯留。
  - 文件內 Markdown 連結僅能指向已納入 Git 版本庫追蹤之檔案（`native/target/`、`native/.deps/`、`out/` 等一律使用行內反引號）。
