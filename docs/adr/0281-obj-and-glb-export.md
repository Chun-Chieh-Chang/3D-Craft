# ADR 0281：OBJ 與 GLB 輸出

日期：2026-12-11。狀態：已實作；外部檢視器未實機確認（見「未完成」）。

## 問題

模型只能輸出 STEP、IGES、STL、3MF（MCP）。算圖軟體、網頁 3D 檢視器與 AR 常用 OBJ、GLB，且需要顏色，STL 沒有。

使用者決定（2026-12-11）：OBJ 與 GLB 都帶顏色；範圍為零件、組合件與 MCP。

## 決策

1. **自己寫兩個寫出器**（`packages/io/src/meshExport.ts`），不用 three.js 的匯出器：Worker 與 MCP 不載入 three，且讓 three 的讀取器保持為獨立的驗證者。
2. **一個場景兩種寫法**：網格（頂點、法向量、依顏色分組的三角形）與放置它的節點。零件每個本體一個物件；組合件每個零組件一個物件，同一零件只網格化一次。
3. **顏色**：沿用 `faceColors`（C14.2）。未指定的面用 `#bcc3cc`。GLB 的色彩因子依規格轉成線性值；一種顏色一個材質，`metallicFactor 0`、雙面（曲面本體只有一面）。
4. **單位**：GLB 依 glTF 2.0 為公尺、Y 軸朝上（本程式的上方），不提供選項。OBJ 沒有單位，對話框可選 mm 或 inch；MCP 固定 mm。
5. **OBJ 的 `.mtl`**：只在有面指定顏色時產生；App 下載時兩檔打包成 ZIP。MCP 把 `.mtl` 寫在 `.obj` 旁；已存在且不是本程式寫的 `.mtl` 則拒絕，兩個檔都不寫。
6. **不輸出**：參考本體、輸入的網格（與 STL 相同）、壓縮的零組件。
7. 沒有三角形、顏色不是 `#rrggbb`、單位不認得時拋錯。不改檔案格式版本。

## 驗證

- `tests/phase8/mesh-export.test.ts`：以 three.js 的 `GLTFLoader`、`OBJLoader`、`MTLLoader` 讀回。三個金樣零件的三角形數相同、體積差 < 2e-3、法向量朝外；每個三角形的顏色與其面相同；組合件（含旋轉與鏡像零件）位置與體積正確；GLB 容器的長度、對齊、min／max、索引範圍。
- `apps/mcp/test/e2e.test.ts`：GLB、無色 OBJ、有色 OBJ + MTL、重複輸出、不覆寫別人的 `.mtl`。
- `tests/e2e/phase8-mesh.js`：兩個對話框、公尺／mm／inch、ZIP、組合件。

## 未完成

- 沒有用 Blender、Windows 3D 檢視器、AR 檢視器等實際開啟；沒有跑 Khronos glTF Validator。
- 沒有 OBJ、GLB 匯入。MCP 的 `assembly_export` 仍只有 STEP 與零件表。
- 組合件的結構是扁平的（子組合件的零組件以路徑命名），不是 glTF 的父子節點。
