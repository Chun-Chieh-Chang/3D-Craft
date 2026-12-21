# ADR 0304：曲面建模人體工學升級（草圖平坦曲面、逐邊填補連續性與縫織實體預設命名）

日期：2026-12-21。狀態：**已實作並完成驗收（2026-12-21）**。零件格式由 v97 升至 **v98**（純可選欄位擴充，既有檔案無須轉換即可載入，組合件與工程圖 Schema 不變）。

## 1. 背景與動機

在實際以三面對稱曲面補片建立圓角骰子（`SolidWorks Surface-DICE` 實測案例）時，發現三處顯著的曲面建模摩擦：

1. **`flatSurface` 僅接受既有本體邊線**：當草圖外輪廓與目標面邊界相切時，`trimSurface`（`BRepFeat_SplitShape`）會因無法圍出內部區域而失敗，迫使每個面都要走 `flatSurface → extendSurface → trimSurface` 三步繞路（單一象限多出 9 個特徵）。
2. **`fillSurface` 僅支援整片單一連續性**：底層 OCCT `BRepFill_Filling` 本就逐邊呼叫 `Add(edge, face, GeomAbs_G1)` 或 `Add(edge, GeomAbs_C0)`，但 Schema 與引擎將其鎖死為整片 `tangent` 或整片 `contact`。三面對稱象限角隅補片需要三條樣條邊與外側平面保持 **G1 相切**、三條對稱面導角邊維持 **C0 接觸**。
3. **`knit` 閉合成實體後沿用首片曲面的特徵名稱**：`knit` 保留第一個輸入曲面本體的 `body.id` 以維持既有持久參照，導致未手動 `setBody` 命名的實體在特徵樹與 `part_summary` 中顯示第一個曲面特徵名（例如「對稱面 Z=0」），而非縫織特徵本身。

## 2. 設計決策

### 2.1 `flatSurface` 支援直接由封閉草圖建立（`FlatSurfaceFeature.sketch?: Id`）
- **Schema（v98）**：在 `FlatSurfaceFeature` 新增可選 `sketch?: Id`，維持 `edges: Ref[]` 以保持舊檔相容。
- **互斥約束與依賴鏈**：命令層（`insertFeature`／`setFlatSurface`）與引擎強制 `sketch` 與非空 `edges` 互斥（同時給出立即拒絕，不靜默忽略其一）；`sketch` 必須存在且位於此特徵之前（`sketchBefore`），並完整接入 `dag.ts`（`parents = [feature.sketch]`）、`PropertyManager.tsx` 與 `help.*`。
- **幾何建構**：`Kernel.flatSurfaceFromSketch(frame, regions)` 重用經過驗證的 `this.profile(...)`（`BRepBuilderAPI_MakeFace` 含外環與內孔迴圈），不經布林或投影分割；`faceOrigins` 以各區域外環最小圖元 ID 命名，確保拓樸元素名稱與 `topology` 長度逐一對齊。

### 2.2 `fillSurface` 支援逐邊連續性（`FillSurfaceFeature.edgeContinuity?: FillContinuity[]`）
- **Schema（v98）**：新增 `FillContinuity = 'contact' | 'tangent'` 與可選陣列 `edgeContinuity?: FillContinuity[]`。缺省時完全沿用既有 `continuity` 整片語意。
- **嚴格檢核**：命令層與引擎檢核 `edgeContinuity.length === edges.length` 及元素合法性；同一條邊重複選取且指定衝突連續性時顯式拒絕；若某邊在 `edgeContinuity` 中明確要求 `'tangent'` 卻沒有單一相鄰支持面（`faces.length !== 1`），立即拋出錯誤而非靜默降級為 `'contact'`。
- **核心與容差**：逐邊組裝 `support` 陣列傳入 `Kernel.fillSurface`，凡至少有一條邊啟用相切即檢查 `FILL_TANGENT_TOLERANCE` 並回報 G0／G1 誤差。

### 2.3 `knit` 閉合成實體之預設顯示名稱（不變動持久 `body.id`）
- 保持 `BodyState.id = first.id`，確保所有既有 `.3dbx` 檔案的本體與面名稱參照 100% 相容。
- 於 `Regenerator` 以 `solidOrigin: Map<Id, Id>` 記錄由 `knit` 閉合轉為實體的 `body.id -> knitFeature.id`；當本體為實體且使用者未以 `setBody` 自訂名稱時，預設顯示名稱改取該 `knit` 特徵名稱，且在後續 `mirror`、除料等特徵修改該實體後仍持續保留。若縫織結果仍為開放殼（`surface: true`）則維持原曲面名稱。

## 3. 驗證策略

- **單元與整合測試**：
  - `tests/phase4b/surfaces.test.ts`：`flatSurfaceFromSketch`（含單環矩形、帶圓孔平面、多區域、空區域拒絕、`liveShapes` 守恆）與 `fillSurface` 混合 `G1 + C0` 逐邊約束（對照全 `contact` 實測切線誤差）。
  - `tests/phase4b/surface-edit-features.test.ts`：`flatSurface` 草圖模式（含草圖尺寸變更連動、與 `knit` 縫合成實體、DAG 依賴、v98 序列化往返、開放草圖與 `sketch + edges` 混給拒絕）、`fillSurface` 逐邊連續性（正例、長度不符、非法值、缺相鄰支持面明確拒絕）、`knit` 閉合成實體後預設顯示名為 `knit` 特徵名（含後續除料後保留、開放殼維持原名、使用者 `setBody` 優先覆蓋）。
- **靜態與建置守門**：`npm -w @3db/mcp run build` 與 `npm run prepush`（`typecheck`、`lint:rules`、`lint:deps`、`lint:i18n`、`lint:repo`）全數通過。
