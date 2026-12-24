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
- **不支援共用記憶體**（[ADR 1000](1000-shared-buffers-page-to-worker.md)）：引擎拒絕 `mapShared`，大型資料走管道。已量過，不需要補（第 6 節）。
- **`-0` 會變成 `0`**：MessagePack 把整數值的浮點數寫成整數；數值相等，正負號丟失。typed array 內的不受影響。
- **一次回答最多 16,384 個 typed array**，超過會明確報錯；第 6 節的零件都沒有碰到。
- **引擎的 `KernelCrash` 之後，重送文件由頁面負責**，這一段屬路線圖 M3 工作項目 3。
- 只有 Windows。

## 6. 資料傳輸：引擎不需要共用記憶體（2026-12-24 量測）

資料要走兩段：頁面 ↔ 殼層，殼層 ↔ 引擎。兩段分開量（i3-12100，中位數；引擎先算好答案並留住，再單獨傳，所以不含計算）。

**殼層 ↔ 引擎（管道，沙箱內，release 殼層，15 次）**：答案由引擎傳回。

| 大小 | 1 MB | 4.8 MB | 16 MB | 32 MB | 64 MB |
|---|---:|---:|---:|---:|---:|
| 管道 | 1.5 ms | 4.4 ms | 13.9 ms | 25.7 ms | 61.2 ms |

**頁面 ↔ 殼層（release 真實桌面殼層，`craft-worker` 回送，往返）**：

| 大小 | 60 KB | 200 KB | 400 KB | 1 MB | 4.8 MB | 23.3 MB |
|---|---:|---:|---:|---:|---:|---:|
| 一般指令 | 3.1 ms | 6.1 ms | 10.6 ms | 25.8 ms | 110 ms | 519 ms |
| 其中只送不回 | 2.7 ms | 4.8 ms | 7.8 ms | 18.4 ms | 76 ms | 352 ms |
| 共用緩衝區 | — | 1.7 ms | 1.9 ms | 2.6 ms | 5.2 ms | 17 ms |

**真實答案的大小**：四個零件（`locating-plate`、`sds-plus-bit`、`upper-sheet-metal-enclosure`、`astm-d695-mold`）的 `buildPart`、`rebuild`、`drawingViews`（三個視圖加等角塗彩）、`drawingFeatures`，全部在 **53～388 KB**。管道 0.6～9.1 ms，頁面解碼 0.1～3.8 ms；同一批答案的計算是 28 ms～13.8 s。最慢的是 `drawingFeatures`（235 KB，9.1 ms）：它沒有陣列，時間花在編碼與解碼文字和數字，**共用記憶體省不到這一段**。

**決定**：

1. **引擎不補 `mapShared`。** 真實答案的管道時間不到 10 ms，而且主要不是搬運。
2. **瓶頸在頁面 ↔ 殼層。** 資料到 MB 級時，一般指令比管道慢一個數量級。補法是由殼層居中：頁面與殼層照舊用共用緩衝區，殼層再經管道與引擎交換。引擎不用改。以 23.3 MB 的答案估計，由約 190 ms 降到約 30 ms（由上表相加，還沒實作）。
3. **頁面選路徑的條件要改。** `nativeExchange.ts` 只看**請求**是否達 64 KiB；引擎的呼叫通常請求小、答案大，照現在的條件都會走一般指令。
4. 第 2、3 點不是切換路由的前提：400 KB 的答案走一般指令，回程約 4 ms（往返減去只送）。匯入大型檔案時才明顯，例如 12 MB 的 STEP 只送就約 180 ms（依比例估計），每個檔案一次。

**沒有涵蓋的**：
- 超過 388 KB 的真實引擎答案沒有量到。12 MB 的整台壓床（`sheet-press-assembly.step`，網格 23.3 MB）當成**單一零件**匯入時，引擎重建約兩分鐘後碰到 4 GiB 上限而結束；WASM 做同一件也漲到 3.5 GiB，停止時尚未完成。原因是重建把上百個實體逐一布林合併，不是原生引擎造成的。以組件開啟時每個零件分開建，不走這條路。
- 23.3 MB 的頁面一段只量 4 次。
- ADR 1000 的「4.8 MB 往返 < 8 ms」是對 `craft-worker` 驗收的；引擎經管道去回約 8 ms，再加頁面一段，達不到這個數字。沒有真實呼叫會把 4.8 MB 送去又送回。
