# ADR 1008：引擎行程（沙箱內的 Node、TS 引擎與原生綁定）

日期：2026-12-24。狀態：**引擎行程與監理器已實作並測試；桌面版還沒有啟用**，頁面的呼叫仍由 WASM 回答。

依 [ADR 1006](1006-q12-in-process-ts-engine-probe.md) 的做法 B 與路線圖 M3 工作項目 2。

## 1. 要回答的問題

[ADR 1002](1002-file-job-sandbox-and-fuzz.md) 的 AppContainer 讀不到使用者檔案、沒有網路、不能開其他行程。Node、TS 引擎與原生綁定在裡面能不能跑？

**可以，沙箱的權限沒有放寬。** 遇到兩個障礙，都是 Node 往上層資料夾找東西：

1. 它逐層檢查檔案路徑上的每個資料夾，讀 `D:\` 被拒（`EPERM lstat 'D:\'`）。以 `--preserve-symlinks-main` 與 `--preserve-symlinks` 略過。
2. 它往上找最近的 `package.json`，找到沙箱不准讀的那一份。Node 22 會略過；**Node 24 與 26 直接結束**（`ERR_INVALID_PACKAGE_CONFIG`）。引擎資料夾裡放一份自己的 `package.json`，搜尋就停在那裡。本機用 Node 22 沒有發現，CI 第一次執行（Node 26）才抓到；之後以 Node 24 在本機重現並確認修正。

量測（i3-12100，同一個孔零件，各 10 次取中位數）：

| | 沙箱外 | 沙箱內 |
|---|---:|---:|
| 啟動到 `init` 完成 | 219 ms | 244 ms |
| 第一個 `buildPart`（讀檔、解草圖、建實體、網格化） | 72 ms | 80 ms |
| 第二個 `buildPart` | 32 ms | 34 ms |

兩邊的量測程式不同（沙箱外為 Node，沙箱內為 Rust 監理器），所以只能說代價約 25 ms 啟動加計算的幾個百分點，不能再細分。專用記憶體：閒置 113 MiB，建兩次零件後 226 MiB。監理器平時保留一個備用行程，所以要算兩份。

## 2. 做法

- **引擎**（`native/engine/main.ts`）：直接打包 `apps/web/src/worker/kernel.worker.ts`，不改它，因為它每週要跟上游同步。打包時把 `comlink` 換成一個小替身，核心換成原生綁定；草圖求解器仍是 WASM，內嵌在 `engine.mjs`。所以 `KernelApi` 的方法與頁面用的是同一份程式。
- **通訊**：與 `craft-worker` 相同的 `CraftFrame` 管道。`frame.ts` 新增 `packBlobs`／`unpackBlobs`，搬運任何深度的 typed array。`buildPart` 的階段回呼不能跨行程，改以進度訊息送出。
- **標準輸出**：沿用 [ADR 1001](1001-worker-reply-channel.md) 的原則。綁定的 `silenceStdout` 把 OCCT 的輸出導到丟棄用的管道，JavaScript 的 `console` 改走 stderr。
- **封裝**：`npm run native:engine` 把引擎、綁定、OCCT 的 DLL 與 `node.exe` 放進 `native/target/engine/`（139 MiB，其中 Node 83 MiB）。沙箱只能讀這個資料夾裡的檔案。`EngineProgram.node` 可以指向別處，打包桌面版時能共用已隨附的 `mcp/node.exe`。
- **監理器**：`Supervisor::with_engine` 以引擎回答常駐呼叫；一次性 job 仍用 `craft-worker`。
  - 常駐引擎也在沙箱內，因為它會解析文件裡的匯入本體，也就是 ADR 1002 §6 的「BinTools 隔離」。
  - 專用記憶體上限 4 GiB，等於 WASM 核心能定址的上限。
- **沙箱行程一律有 stderr 管道**：沒有時 Node 會去開 `NUL`，而 ADR 1002 記錄過 Windows Server 的容器不允許。預設讀出後丟棄，設定 `CRAFT_WORKER_STDERR` 時轉給主程式。

## 3. 監理器的兩個改動

1. **備用行程死了卻被升為現用**（既有缺陷，`craft-worker` 也有）：備用行程閒置時自己結束，監理器不知道，現用行程崩潰時仍把它換上，下一次呼叫就失敗。現在會問作業系統行程是否還在。
2. **引擎回報 `KernelCrash` 時換行程**：草圖求解器是 WASM，它陷阱之後行程還活著，但不能再用。只對引擎啟用。

## 4. 驗證

- **答案**（`tests/native-parity/engine.probe.ts`）：四個已存檔零件的 `rebuild` 與 WASM 對照，特徵狀態、面名與邊名相同，面指紋相差 ≤ 1e-9，體積相同到小數 6 位；另有一個工程圖視圖確認有線條，沒有與 WASM 逐線對照。
- **監理器**（`native/crates/craft-host/tests/engine_process.rs`，都在沙箱內）：
  - 真的存取違規、真的 WASM 陷阱、取消、從外部強殺，各在有與沒有備用行程時各做一次：那次呼叫回報 `KernelCrash`；下一次由新行程回答，語言、匯入資料與保留的零件鍵都還在，重建結果逐位相同。
  - 丟失後到下一個零件完成約 80～140 ms。這**不含**重建整份文件：幾何不會自動恢復，頁面要重送。
  - 高水位替換、關閉後不留行程與資料夾、印出的文字不混入回覆。
- **突變**：拿掉第 3 節的任一項，測試轉紅。
- **CI**：`native-binding.yml` 會封裝引擎並執行 `npm run verify:engine`。

## 5. 限制

- **桌面版沒有接上**：沒有打包進安裝檔，`EngineTransport` 的路由也沒改。
- **不支援共用記憶體**（[ADR 1000](1000-shared-buffers-page-to-worker.md)）：引擎拒絕 `mapShared`，大型資料走管道。切換路由之前要量，不夠快再補。
- **`-0` 會變成 `0`**：MessagePack 把整數值的浮點數寫成整數；數值相等，正負號丟失。typed array 內的不受影響。
- **一次回答最多 16,384 個 typed array**，超過會明確報錯；沒有用大型工程圖量過會不會碰到。
- **引擎的 `KernelCrash` 之後，重送文件由頁面負責**，這一段屬路線圖 M3 工作項目 3。
- 只有 Windows。
