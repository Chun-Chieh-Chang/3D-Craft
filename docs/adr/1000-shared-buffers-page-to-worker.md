# ADR 1000：頁面與原生 worker 共用 WebView2 共享緩衝區

日期：2026-12-22。狀態：**已實作**。原生路由原預設關閉（裁決 Q1），2026-12-22 起在桌面版開啟。目前只有 `init`、`setLocale`、`setBlobs`、`addBlob`、`echoBlobs` 走原生，前四項雙寫、回傳 WASM 的答案。

3D-Craft 自己的 ADR 從 1000 起（裁決 Q13）。

## 1. 背景

M1 要求 4.8 MB 的網格資料經 `WebView2 ↔ Tauri ↔ craft-worker` 往返 **< 8 ms**。真實殼層實測中位數是 113～147 ms（`DEV_LOG.md` 2026-12-22）：

- 約 95% 花在 WebView2 的自訂協定，加大 `wry` 的讀取緩衝區沒有改善。
- host ↔ worker 的管道約 8 ms，光這一段就用完整個額度。

所以兩段都要避開，不能只改其中一段。

## 2. 決定

頁面與 `craft-worker` 映射**同一塊**記憶體，指令只傳長度：

1. 殼層以 `CreateSharedBuffer` 建請求、回覆各一塊 32 MiB，交給頁面（`craft_shared_open`）。
2. 頁面把請求框直接編碼進請求緩衝區，呼叫 `craft_invoke_shared(epoch, len)`。
3. host 把兩個 section 的控制代碼複製到 worker（`mapShared`），再以管道送出長度（`callShared`）。
4. worker 就地解碼、執行，並把回覆框直接編碼進回覆緩衝區，管道只回長度。

框的格式不變，仍是 `CraftFrame`。

### 何時不走共享緩衝區

- 資料小於 64 KiB：原路徑約 1.5 ms，已夠快。
- 請求框大於 32 MiB，或不是 Windows：走原本的 `craft_invoke`。
- 一次性工作（`craft_job_call`）不變。

## 3. 必須成立的規則

- **「拒絕」表示沒有執行，「回覆」表示可能執行過。** `craft_invoke_shared` 只在 worker 確定沒有執行時才拒絕，頁面因此可以安全地改走 `craft_invoke`。worker 中途死亡、回覆放不下，都是回覆，不會重跑。
- **回覆放不下時由管道帶回**，不重新執行。
- **先複製再驗證**：`decode_shared` 先複製標頭、blob 表與中繼資料，只驗證並讀取這份複本。頁面在驗證後改寫也不能讓讀取越界。blob 內容仍就地讀取，內容若被改寫只會影響數值，不影響記憶體安全。
- **worker 第一次使用時才映射**，每個 worker 記住自己映射的 epoch。熱替換、崩潰與取消後的新 worker 不需要另外的步驟。
- **頁面的呼叫依序進行**：只有一對緩衝區，worker 也一次只服務一個呼叫。這也保證小的 `addBlob` 不會超越前面大的 `setBlobs`。參數在呼叫當下就編碼，之後改動不影響已送出的內容。
- **重新載入換新的一對**：新的 epoch 取代舊的，舊的在最後一個使用中的呼叫結束後，回到 UI 執行緒關閉。
- **殼層與 worker 退出 Windows 省電排程（EcoQoS），WebView2 不動。** host 啟動 worker 時對自己與該 worker 設定（`craft-host/src/power.rs`），所以沒有用到原生 worker 時不多耗電。設定失敗只會變慢，不算錯誤。
- **`mapShared`、`callShared` 只有 host 能送**，頁面送來的一律拒絕。

## 4. 驗證

`scripts/verify-shared-buffers.mjs` 在 release 真實殼層驅動產品的 `EngineTransport`，每次比對全部內容。退出省電排程後連跑三次，全數通過，計時不再固定排程：

| 項目 | 結果 |
|---|---|
| 4.8 MB 往返中位數（N=200，9 輪） | 5.2～5.8 ms（P95 6.1～7.5 ms） |
| 小呼叫中位數（9 輪） | 1.4～1.5 ms |
| 同上，WebView2 強制省電（N=100，9 輪） | 5.5～7.1 ms（P95 8.1～9.4 ms）；小呼叫 1.4～1.7 ms |
| 1,000 次後的 `PrivateUsage` 成長 | host 0.1 MiB、worker 0.4 MiB |
| 20 個同時呼叫、剛好等於容量、超過容量 8 bytes | 內容一致 |
| 崩潰、取消、熱替換後的下一次呼叫 | 成功 |
| 重新載入 10 次 | 都恢復；位址空間成長 0（對照組：一對緩衝區為 64～66 MiB） |

損壞的框、錯誤的長度、閒置時死亡、回覆不重跑，由 `native/crates/craft-host/tests/shared_buffers.rs` 以真實 worker 行程驗證。

## 5. 已知限制

- **WebView2 仍可能被降到省電排程。** 強制把它的行程全部降速時，4.8 MB 往返中位數為 5.5～7.1 ms（達標），但 P95 為 8.1～9.4 ms。退出省電排程之前，整個程式一起被降速時中位數為 8.2～8.4 ms（不達標）。
- 超過 32 MiB 的框仍走原路徑，約 830 ms。
- 使用中占用 64 MiB 的共享記憶體。
- 本 ADR 完成時管道仍使用 stdout；之後已由 [ADR 1001](1001-worker-reply-channel.md) 分離。
