# 產品現況與能力邊界

> **本專案已於 2027-01-02 停止開發。** 後續開發在 [3D-Builder](https://github.com/Chun-Chieh-Chang/3D-Builder) 進行。實測顯示以 Rust 與原生 OCCT 重寫沒有讓桌面版變快；與 Rust 無關的改善已搬回 3D-Builder（[PR](https://github.com/Chun-Chieh-Chang/3D-Builder/pull/93)）。

更新日期：2026-11-05。現況以本檔維護；版本與可重算數量見[自動盤點](repository-inventory.md)，每次交付的證據見[DEV_LOG](../DEV_LOG.md)。此處不將舊階段文件的測試數冒充本版全量結果。

## 交付與驗收分開

Phase 0–7範圍已有開發成果；原Phase 0–2閘門按當時較低範圍通過，3a–7仍是有條件通過。2026-10-23已有公開STEP樣本、FreeCAD匯入與DXF／PDF外部應用程式探針，不能再說完全沒有真實檔案驗證；也不能因此宣稱SolidWorks特徵歷史相容或製造認證。FreeCAD同樣使用OCCT，並非獨立幾何核心基準。

目前Web版與Windows Tauri殼共用同一前端建置及文件模型。Web版推送到main且[Linux與Windows檢查](../.github/workflows/repository-integrity.yml)全部通過後，自動發布到GitHub Pages（https://chun-chieh-chang.github.io/3D-Craft/）；Firefox、Safari不能存取電腦上的資料夾，組合件與工程圖改用「瀏覽器內專案」（存在瀏覽器的儲存空間，可匯出／匯入.zip備份），Chrome、Edge兩種都能用；這兩種瀏覽器本身尚未實機驗證，僅以Chrome移除對應API模擬（[ADR0233](adr/0233-browser-projects-and-pages.md)）。組合件、工程圖或零件可連同用到的所有檔案打包成單一`.3dbp`帶走；解開到已有同名檔的資料夾時，內容相同的略過、不同的逐一勾選是否取代（[ADR0234](adr/0234-pack-and-go.md)）。Linux雲端可驗Web與原生WASM；本輪未建置或操作Windows桌面安裝檔，未宣稱macOS／Linux桌面版認證。`.sldprt`／原生SolidWorks特徵樹不在目前讀取範圍。

## 已交付功能與仍有的邊界

| 類別 | 已存在 | 邊界／依據 |
|---|---|---|
| 零件建模 | 草圖驅動拉伸／旋轉／掃出／疊層拉伸、圓角／導角、薄殼、多本體與曲面；伸長除料可選「保留輪廓內」：在終止型態掃到的範圍內只留輪廓內的材料、拿掉輪廓外的，範圍外不動，拔模供給錐度 | 經文件命令與原生核心重建；輸入失敗須回報，不能以圖形假冒幾何；「保留輪廓內」目前只做伸長除料，不做旋轉除料與掃出除料；[ADR0231](adr/0231-keep-inside-extrude-cut.md)、[ADR0232](adr/0232-keep-inside-reach.md)；[藍圖](blueprint.md)與ADR |
| 草圖關係 | 批次拘束、等距／比例、對稱、端點／內外相切、橢圓與Bézier G1、修復診斷；關係不能靠把直線壓成一個點來滿足，會轉動或移動，壓不出來就拒絕並說明（[ADR0211](adr/0211-relations-do-not-shrink-lines.md)）；智慧型尺寸可點兩條線真的交叉的地方，尺寸放下時才建立點與交點關係（[ADR0212](adr/0212-line-crossing-as-dimension-reference.md)，不含延長線交點與圓弧交點）；已經成立的同心／同心同徑不再被提供或要求，被拒絕時說明是「已被決定」還是「過多定義」（[ADR0213](adr/0213-relations-that-already-hold.md)） | 不含一般樣條G2或最小衝突集合；[ADR0195](adr/0195-sketch-constraint-expansion.md)；會被求解器拒絕的限制條件按鈕經試算後隱藏（[ADR0216](adr/0216-trial-filtered-relation-buttons.md)，右鍵選單除外） |
| 草圖與模型輪廓 | 曲面視輪廓可抓取與選取，草圖線可與之共線／平行，多餘的水平／垂直一次取代 | 端面圓側看的線段與橢圓輪廓不提供抓取；[ADR0217](adr/0217-sketch-relations-to-face-outlines.md) |
| 匯入 DXF 到草圖 | ASCII DXF 的線、弧、圓、橢圓、聚合線、樣條、文字匯入編輯中的草圖；圖塊展開、單位換算、選圖層、構造線、端點合併 | 已用其他 CAD 存出的 67 個公開 DXF（R12–2018；AutoCAD 格式、LibreCAD、QCAD）驗證，11 個納入固定測試，非使用者自己的圖；不讀二進位 DXF、DWG、尺寸、剖面線；部分橢圓與有理樣條近似 ≤ 0.001 mm；[ADR0219](adr/0219-dxf-import-into-sketch.md) |
| 齒輪／齒條 | 參數式直齒齒輪、直齒齒條 | 不含斜齒、內齒、變位、滾刀齒根或運動結合；[ADR0193](adr/0193-gear-and-rack-builders.md) |
| 選面圓角／導角 | 可預選面、多面與邊混選，重建時展開有效邊界；正式「螺紋入口錐面」工具 | 已重現原模型的自由曲面邊導角限制；可由孔口邊／面直接建立可編輯加工錐面；需唯一同軸圓弧，不能推測任意曲線孔口；[ADR0205](adr/0205-thread-entrance-tool.md)；圓角結果的最大容差超過最小半徑的 0.25 倍時拒絕並說明，不讓 `BRepCheck` 看不見的破孔流入（[ADR0214](adr/0214-fillet-tolerance-gate.md)，導角尚未檢查） |
| 模型互動 | 浮動參數、合法運算式預覽、建構拉伸拖曳／跨平面反向／對稱 | 操控器限有原生終端面的給定深度／對稱第一方向；運算式深度不強制覆寫；[ADR0203](adr/0203-floating-editor-assembly-source-and-live-extrusion.md) |
| 組合件編輯 | 雙擊／右鍵來源零件草圖或特徵，儲存返回後更新來源實例 | 同時一份文件，不是組合件就地編輯；直接特徵編輯限3dbx；[ADR0203](adr/0203-floating-editor-assembly-source-and-live-extrusion.md) |
| 組合件運動研究 | 組合件頁籤「運動研究」：以距離／角度配合或繞軸有號角度（可轉多圈，軸與方向在畫面上點選）驅動，起訖可輸入或以研究內的預覽拖曳讀取，逐格接續求解並檢查碰撞與餘隙，時間軸播放與往返，接觸那一格兩個零組件標紅，支援建立／修改／刪除研究；MCP 支援 `insertMotion`／`setMotion`／`deleteMotions` 與 `assembly_inspect({ motion })` 掃描（含 Live Link）；研究存在組合件檔（Schema 9） | 陣列與鏡射複本不檢查碰撞；尚無影片輸出；只做運動學，不做重力、彈簧、接觸力；[ADR0301](adr/0301-assembly-motion-study.md) |
| 顯示 | 固定工作平面的網格、正確深度、右鍵與系統選項同步、參考面共原點、隱藏恢復、透明塗彩 | 同一零件的三預設面共自身原點，實例保留位姿，自訂面保留偏移；[ADR0202](adr/0202-viewport-grid-and-hidden-recovery.md)、[ADR0197](adr/0197-transparent-shaded-view.md) |
| 工程圖 | 新建預設第三角法、選取模式可拖曳／編輯視圖標籤與連動比例範本、多圖頁、孔／螺紋標註、樣式預設、側視引線、公差等級註記、解析錐面側視倒角標註與模型連動、尺寸線／文字拖曳、尺寸線可畫在視圖上（箭頭直接接觸輪廓、不畫延伸線）、延伸線從可見輪廓引出、圓心／端點／中點／圓四分點提示與持久參照、組合件解析輪廓選取、固定像素高亮與畫布線寬、R↔Ø切換與去重 | 螺紋規格不從真實螺旋拓樸反推；公差等級註記不是極限尺寸求值；[ADR0185](adr/0185-drawing-thread-leaders-defaults-tolerances.md)、[ADR0192](adr/0192-dimension-line-drag.md)、[ADR0206](adr/0206-drawing-dimension-interaction.md)、[ADR0207](adr/0207-component-hatches-and-view-captions.md)、[ADR0208](adr/0208-drawing-reference-points.md)、[ADR0209](adr/0209-conical-chamfer-dimensions.md)、[ADR0227](adr/0227-dimension-line-on-view.md) |
| 投影參照與偏差 | 實際顯示 HLR 直線參照、自由曲線投影取點；剖切／細部／折斷共用幾何；單一及批次非對稱／單向偏差 | 投影簽名匹配目前輪廓，幾何變更失配需重選；不從自由曲線猜 R／Ø／倒角；偏差仍行內排版；[ADR0210](adr/0210-projected-references-and-asymmetric-tolerances.md) |
| 剖面與剖面線 | 一般／斜向／階梯／對正／局部剖面，分零件實例填線、線距與角度 | 目前自動分件樣式，未提供逐件手動樣式；裁剪／放大繼承與母視圖限制仍有效；[ADR0198](adr/0198-section-hatch-regions-and-style.md)、[ADR0207](adr/0207-component-hatches-and-view-captions.md) |
| 鈑金 | 多道與局部展開、相容的展開加工／摺回、原生展平尺寸與折彎表 | 封閉基材與單一本體；未展開曲面／變截面斜向加工／加料拒絕；任意STEP轉鈑金未開放；[ADR0199](adr/0199-sheet-manufacturing-workflow.md)、[ADR0200](adr/0200-sheet-partial-unfold-curved-machining.md) |
| 圖示與選單 | SolidCraft授權圖示＋完整文字；依任務分組的頁籤下拉（零件：建模／草圖／曲面／鈑金／檢查／管理／檢視）、頂列檔案選單、Ctrl+K指令搜尋、放不下的頁籤收進「更多」、鍵盤操作 | 保留按頁籤名稱下拉，未做常駐工具列；釘選與自訂未做；草圖拘束與檢視控制的Adapter未做；[ADR0201](adr/0201-solidcraft-icons-and-menu-design.md)、[ADR0270](adr/0270-menu-layout-and-command-search.md) |
| 輸出與驗證 | STEP、IGES（零件，輸入與輸出）、SVG、DXF、PDF；公開樣本與外部應用程式探針 | AutoCAD／SHX、使用者製造基準與實體列印未認證；IGES 只以本程式寫出的檔與模糊測試驗證，尚無他牌 CAD 樣本，使用者已在 eDrawings 確認產品輸出（含切半與顏色）正確（[ADR0220](adr/0220-iges-exchange.md)）；[自動驗收](automated-acceptance.md) |
| AI 代理（MCP） | 本機 MCP 伺服器以命令白名單建立／修改零件、組合件與工程圖、量測、查詢、輸出 PNG／3MF／STEP／PDF 等；「工具 → AI 控制」輸入連線碼即可讓 AI 連到執行中的零件或組合件視窗，批次為一次復原步驟；桌面版內建免 Node.js 的 sidecar MCP 設定與工作資料夾複製，F1 說明與 [桌面 README](../apps/desktop/README.md) 提供 ASD-STE100 步驟引導（[安裝後驗收](mcp-clean-acceptance.md)） | 只連本機 127.0.0.1，需連線碼並檢查 Origin 與單一 app；即時控制支援零件與組合件（限重合、同心與距離配合，來源 `.3dbx` 須在專案資料夾內），不支援工程圖，編輯交易中與版本不一致一律拒絕；不執行任意程式碼，不新增 Schema；[ADR0237](adr/0237-ai-agent-mcp-server.md)、[ADR0238](adr/0238-ai-live-gui.md)、[ADR0253](adr/0253-ai-live-assembly.md) |

## 待辦與已知問題

- 草圖互動已完成[比較盤點與改進計畫](design/sketch-interaction/plan.md)：19項缺口／待量測項，優先選取消歧、建立時精確輸入、修改預覽、畫布輪廓選取；已核准執行，P0第一批有選取候選／Tab、工具狀態及取消預覽修正；P1第一批（2026-10-30）可在畫直線／中心線、圓、邊角／中心矩形時於游標旁輸入長度與角度、Ø／R、寬高，產生驅動尺寸並一次復原（槽／多邊形未含）；詳[驗收表](design/sketch-interaction/acceptance.md)。既有吸附、拘束及診斷保留，來源與外部版本限制見計畫。

- 工程圖尺寸對照後續：平面直邊導角參數隨模型重建求值、文字自由二維偏移、持久交點／虛交點參照及跨尺寸對齊磁吸。當前文字沿線／角度弧獨立拖曳，圓心、端點、中點、圓四分點與完整圓柱輪廓點已驗，舊格式v24／30／31零件與組合件冷啟動量測通過，尚未取得使用者實際舊工程圖；原生兩完整圓邊界錐面的側視倒角已連動模型數字與引線（ADR0209），其他平面直邊導角仍需真實形狀投影及實際端點，並確認可編輯註記值；不能宣稱全面辨識三維導角或與SW完全等效。依據見[ADR0206](adr/0206-drawing-dimension-interaction.md)。
- 連動陣列事後群組編輯、其他特徵操控器、組合件就地編輯仍為後續工作；不得把規劃標為已完成。
- 兩項`context-menus.test.ts`舊失敗已於2026-10-26處理：清單納入伸展；移動案例補上真實的草圖編輯狀態，並保留閒置狀態應拒絕指令的斷言。實際瀏覽器驗證右鍵子選單與線段兩端移動通過，並納入CI；沒有移除產品的啟用檢查。歷史與修正見[ADR0201](adr/0201-solidcraft-icons-and-menu-design.md)。
- 螺紋導角：取得原檔重現原生起始解失敗後，已完成正式「特徵→螺紋入口錐面」。選平面孔口或其內邊，工具辨識原生內輪廓，建立持久中心、附著草圖及錐孔，一次取消／復原；多孔面需選邊消歧，缺圓弧或外緣不猜軸。原始零件與合成模型都透過正式工具驗證；孔徑／入口直徑／夾角／深度及方向可編輯，工序提示區分先導角再切牙與加牙後修整。沿任意螺旋邊等距導角仍受OCCT限制，不能混稱修復；[ADR0205](adr/0205-thread-entrance-tool.md)。
- OCCT布林／投影的WASM Heap成長與Worker回收邊界見[AGENTS](../AGENTS.md)及[ADR0126](adr/0126-worker-heap-recycling.md)；handles不是零洩漏證據。
- 獨立幾何核心驗收（[ADR 0295](adr/0295-usd-brep-independent-verification.md)）：已建置 NVIDIA `usd-brep`（SMLib）Phase 1 驗收探針（`npm run verify:usd-brep`，17 件語料於 Windows W1 實測 `14 pass / 0 fail / 3 inconclusive`，負對照開放殼攔截，圓角／導角／螺牙／壓花／疊層拉伸／鈑金體積相對差 ≤ `3.11e-7`）與 Phase 2 跨核心能力基準（`npm run bench:usd-brep`），雲端獨立 CI workflow（Windows 與 Linux）已於 run `#49107111028` 雙平台通過；此探針驗證輸出 STEP 前的同份 B-Rep 實體，不宣稱 STEP 檔語法已通過非 OCCT 讀取器驗證。規劃見[usd-brep 獨立核心驗收計畫](usd-brep-verification-plan.md)。
- 私有樣本與本機資料不在版本庫；本機Windows仍需拉取正式提交、重啟與強制重新整理。雲端通過不等同使用者本機已驗收。

## 本輪清理的驗證範圍

2026-10-26清理盤點覆蓋全部本地追蹤／待提交文件與資源；當批實際執行200項新／相關核心、6項瀏覽器流程，未重跑全套。新增[三平台CI](../.github/workflows/repository-integrity.yml)後，使用者於同日後續追查確認三平台「通過」。此為使用者提供的結果，代理未取得run ID／各平台log：API查詢Forbidden、公開頁面404。後續新增右鍵測試至矩陣的版本，仍以新一輪CI實際結果為準。GitHub API查詢wiki被403拒絕，wiki Git查詢未取得可存取倉庫，故僅能確認本地沒有wiki；未修改或假稱同步遠端wiki。
