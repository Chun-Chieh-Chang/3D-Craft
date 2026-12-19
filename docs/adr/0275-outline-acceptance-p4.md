# ADR 0275：二維輪廓驗收 P4（JPEG／向量 PDF 與網頁上傳比對）

日期：2026-12-06。狀態：**已實作、已推送（`b8b1e6f2`）**。本 ADR 接續 P0–P3 的精確 HLR 外輪廓、向量比對、MCP `part_outline_reference`／`part_verify_outline` 與重建流程指引。使用者已於 2026-12-05 核准 P4 範圍，不必再問。

## 1. 問題與現況

- P0–P3 讓 AI 客戶端能以 PNG 截圖建立參考 sidecar，再逐視圖比對零件的精確 HLR 外輪廓。一般使用者在網頁介面仍看不到這條路徑，只能走 MCP。
- P4 之前只有 PNG 參考；工程圖常以 JPEG 截圖或向量 PDF 交付，強制轉 PNG 會遺失向量精度。
- MCP 內的 sidecar 產生、校正、確認、比對邏輯若直接複製到網頁，兩端會各自演化；比對結果相同與否將無法證明。

## 2. 使用者裁決與範圍

| 項 | 裁決 |
| --- | --- |
| 格式 | 加入 JPEG 與**向量 PDF**；PDF 讀取繪圖運算子的路徑，不做點陣化 |
| 介面 | 網頁提供上傳、候選挑選、校正、確認與逐視圖比對面板 |
| 幾何 | 只看零件在指定視圖的精確 HLR 外輪廓；不拿圖片直接產生幾何 |
| 判定 | 沿用 P0 的一對一匹配、雙向 Chamfer／Hausdorff、容差帶外長度、未配對輪廓與 mismatch clusters |

## 3. 資料形狀與共用核心

### 3.1 共用核心落點

`packages/regen/src/outlineReferenceCore.ts` 持有與執行環境無關的規則：

- `RgbaImage`、`PixelCrop`、`OutlineCandidate`、`PixelModelPoint`、`OutlineCalibration`、`OutlineReference` 與 `OutlineExtractionOptions`。
- `extractOutlineFromImage(image, options, sha256)`：由已解碼的像素做 Otsu 門檻、連通分量、外邊界追蹤與簡化。
- `extractOutlineFromPaths(contours, width, height, options, sha256)`：由向量路徑建立候選；PDF 的 pseudo-raster 尺寸由宿主決定。
- `pdfVectorContours(operations, ops, view, scale)`：把 pdfjs 的 save／restore／transform／constructPath 運算子轉成封閉輪廓。宿主傳入 pdfjs 的運算子常數，核心不依賴 pdfjs。
- `calibrateOutlineReference`、`confirmOutlineReference`、`parseOutlineReference`、`candidateModelContours`：校正、確認與 sidecar 驗證規則只有一份。
- `packages/regen/src/outlineCompare.ts` 持有 `compareOutlineSets` 與預算常數；MCP 與 Web 都呼叫它。

### 3.2 宿主負責的部分

位元組解碼、雜湊與檔案 I/O 留在宿主：

- MCP `apps/mcp/src/outlineReference.ts` 用 Node `zlib` 解 PNG、`jpeg-js` 解 JPEG、`pdfjs-dist` legacy 讀向量 PDF，並用 `node:crypto` 算 SHA-256；它仍是 `apps/mcp` 的對外 API，舊測試與工具不需改_call site_。
- Web `apps/web/src/outlineAcceptance.ts` 用瀏覽器影像解碼 PNG、`jpeg-js` 解 JPEG、`pdfjs-dist` 瀏覽器 build 讀向量 PDF，並用 Web Crypto 算 SHA-256。
- 兩端都把 `sha256` 傳給共用核心，因此核心不需要 crypto API，也不需要在瀏覽器裡模擬 Node。

## 4. 網頁上傳比對介面

- 新命令 `outline-check` 放在「評估／品質」群組。入口只在零件文件、已有本體且 Kernel 已啟動時可用。
- `apps/web/src/components/OutlineCheckPanel.tsx` 是圖形區面板，反覆使用既有 `.measure-panel` 版型。它有上傳、候選預覽、視圖、取樣間距、容差、鏡像旗標、校正點表、勾選候選、比對與報告。
- 候選預覽以 SVG 多邊形疊在圖片上；向量 PDF 沒有點陣預覽，直接以 SVG 顯示候選輪廓。
- 校正至少需要兩組像素／模型對應點，並可宣告鏡像。未校正不能確認；未勾選候選不能比對。
- 報告失敗只顯示原因與量測，不修改零件；與 MCP 的語意一致。

## 5. Worker API

- `KernelApi.outlineContours(dir, up)` 回傳 `number[][] | null`，格式是封閉的平面折線 `[x0,y0,x1,y1,…]`，單位 mm、視圖座標 x 右 y 上。
- Worker 對 `lastResult?.body?.shape` 呼叫 `kernel.projectView(shape, { dir, up }, { outline: true })`。這是 P0 既有的精確 HLR 與材料分類路徑，不是新的近似演算法。
- 沒有本體時丟出既有 `worker.noBodyExport`；沒有外輪廓時回傳 `null`，由面板顯示訊息。
- Web 端用 `viewVectors(view)` 把正視、俯視等名稱轉成 `dir`／`up`，與工程圖的路徑一致。

## 6. 候選設計與取捨

| 方案 | 取捨 | 結果 |
| --- | --- | --- |
| A：把抽出與校正全搬進 `@3db/regen`，連解碼也一起做 | 共用最多，但要把 Node `zlib`／`Buffer` 與 pdfjs 的 Node build 塞進瀏覽器套件，且 `pdfjs-dist` 會進所有 consumer 的 bundle | 不採 |
| B：Web 自己寫一份抽出與校正，只共用比對 | 改動最小，但兩端候選與校正規則會漂移，且 P4 的「同一套驗收」主張無法證明 | 不採 |
| C：抽出／校正／比對進共用核心，解碼與 I/O 留宿主 | 多一層 adapter，但每一端只處理自己有的 API；比對與候選規則只有一份 | **採用** |

PDF 仍由兩端各自呼叫 pdfjs，因為 Node legacy build 與瀏覽器 build 的載入方式不同；真正的路徑解析已抽到 `pdfVectorContours`，不是兩份邏輯。

## 7. 驗收條件

- `apps/mcp/test/outline-formats.test.ts`、`outline-tools.test.ts`、`instructions-2d-flow.test.ts` 全部通過；JPEG 與向量 PDF 走過 extract → calibrate → confirm → verify。
- `packages/regen/src/outlineReferenceCore.ts` 的共用規則由既有 MCP 測試 indirect 覆蓋；新增 Web 流程以瀏覽器acceptance量測。
- `tests/e2e/outline-p4-ui.js`：以 100 × 50 mm 板件與程式產生的 PNG 參考，在網頁面板完成校正與比對，報告為通過且 Hausdorff 小於 0.5 mm；面板可關閉。
- `npm run typecheck`、`npm run prepush`、`npm run build` 通過；完整 `npm test` 與 CI 結果另記於 DEV_LOG。

## 8. 已知限制

- 網頁上傳的 PNG 由瀏覽器解碼，MCP 由 Node `zlib` 解碼；兩者使用同一共用抽出規則，但色彩管理不同的極端圖片仍可能得到不同門檻。懷疑差異時以 MCP 的 sidecar 為準。
- 校正點須來自圖面尺寸，不能用猜測的比例；面板不接受非有限數字，也不會四捨五入使用者輸入。
- 平滑接續仍可能把一條輪廓拆成多圈；報告如實列出未配對，不自動聯集。
