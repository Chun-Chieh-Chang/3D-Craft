# ADR 1001：worker 的回覆通道與 stdout 分離

日期：2026-12-22。狀態：**已實作**。原生路由仍預設關閉（裁決 Q1）。

## 1. 背景

`craft-worker` 以 stdout 管道送出 `[u32 長度][CraftFrame]`，共享緩衝區（ADR 1000）的長度也走這裡。OCCT 的預設訊息輸出器寫 `std::cout`，也就是同一條管道。

修正前以真實 worker 重現：故意寫 stdout 之後，host 回報 `KernelCrash: worker exited: bad frame length 2021161080`（`0x78787878`，即 `xxxx`）。`IGESControl_Reader` 每讀一個檔案都會印一行 `Total number of loaded entities N.`，正常的檔案也一樣，所以不修的話 M2 的第一次 IGES 讀取就會失敗。

## 2. 決定

1. **worker 一開始就接管管道**（`craft-worker/src/channel.rs`）：複製原本的 stdout handle 作為私有通道，再把 C 執行期的 fd 1 與 `STD_OUTPUT_HANDLE` 導向 `NUL`。**2026-12-22 更正（ADR 1002）**：Windows 改為導向 worker 自己的一條管道，由一個執行緒讀出後丟棄，不再用 `NUL`。原因是在讀檔 job 的 AppContainer 內，CI 的 Windows Server 拒絕開啟 `NUL`，worker 會在 init 前就以代碼 1 結束；本機 Windows 11 允許，所以本機測不到。之後 `std::cout`、`printf`、`println!` 與直接寫標準輸出 handle 都碰不到回覆。
2. **OCCT 訊息隨回覆傳回**：移除預設輸出器，改裝收集器。`RpcResponse` 新增 `messages`（`gravity`、`text`）與 `messages_dropped`，屬於引發它的那一次呼叫；沒有訊息時不寫這兩個欄位，資料框與以前相同。每次最多 200 則、每則 1000 位元組，超過的只計數。和 OCCT 自己的輸出器一樣，不收 trace。文字是 OCCT 的英文原文，供診斷用，不直接給使用者看。

## 3. 沒有採用的做法

- **另外繼承一條管道**（roadmap 原案）：效果相同，但 host 要自訂行程建立方式，並防止其他子行程意外繼承。
- **只換掉 OCCT 的輸出器**：擋不住其他程式庫或除錯用的 `printf`。

## 4. 限制

- 接管發生在 `main` 開頭。DLL 載入時就輸出的文字仍會進入管道；目前的 DLL 沒有這種輸出，若日後出現，第一個回覆就會壞掉，所有整合測試都會失敗。
- 測試方法 `stdoutProbe`、`messageProbe`、`igesReadProbe` 不是產品功能。`igesReadProbe` 只收檔案內容、不收路徑，所以頁面不能用它讀取任意檔案。正式的 `probeIges` 尚未實作。
- 讀檔 worker 的降權與 fuzz 是另一項 M2 前提，尚未處理。

## 5. 驗證

`craft-host/tests/reply_channel.rs`、`craft-host/tests/shared_buffers.rs` 與 `scripts/verify-shared-buffers.mjs`；數字見 `DEV_LOG.md` 2026-12-22。
