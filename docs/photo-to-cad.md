# 從 Agent 發起照片建模

先在 3D-Builder 專案根目錄執行 `npm run mcp:build`。在本機 Agent 附上照片和已知尺寸，並啟用本機 `3d-builder` MCP。建立獨立零件時由 Agent 回傳預覽和檔案，之後可開啟 `.3dbx` 繼續編輯。

## 給 Agent 的建模流程

1. 查看使用者附上的照片或指定的本機圖片。先列出可辨認的外形、實測尺寸與缺少的尺寸。以 mm 工作，遇到看不到的背面、孔深或無法定比例的視角，請使用者補資料。估計值須明列並經使用者同意。
   從工程圖建模時，先讀圖再建模（完整規則在 `command_reference` 主題 `rebuild`）：
   - 先讀標題欄與附註：單位（英制圖要換算並說明）、投影法（第一角或第三角）、通則公差、TYP、n PLCS、REF 等註記，以及每個視圖、剖面、詳圖與其比例。
   - 每個特徵的形狀至少從兩個視圖判斷，不能只看一個輪廓。一個視圖裡的 V 形或斜面，在沿軸的視圖是圓的就是圓錐，是直邊才是兩個平面。標 Ø、有中心線、端視圖為圓，就是繞軸的迴轉形狀，用旋轉（填料或除料，360°）建，不用直切。決定不了就列為估計值並問使用者。
   - 細部（尖端、溝槽、退刀處、凹點）從詳圖讀，放大來看，提交前先核對相減深度（例如階差扣掉邊緣高度）以及底部是圓弧／球冠還是平面；向量 PDF 拿讀到的數字和 PDF 內的文字核對。
   - 尺寸鏈要和它加總的總長核對。
   - **對稱與曲面補片策略**（動手前先判斷）：
     - 具三面對稱的零件優先只建 `1/8` 象限，再以三道 `mirror` 完成整體，避免在全部角落重複昂貴布林運算。
     - 若圖紙出現分模／接縫線、標題提示（如 `Surface-*`）或平面過渡至自由曲面的角隅補片，優先採用曲面建模（`offsetSurface` 設距離 `"0"` 原地複製面、`flatSurface` 直接吃封閉草圖或邊線迴圈、`fillSurface` 以 `edgeContinuity` 逐邊混配 G1 相切與 C0 接觸、`knit` 縫成實體，必要時再以 `setBody` 覆寫預設實體名稱），避免使用高耗時的拔模樣條拉伸或球體交集。
   - 提案時附特徵表：形狀、依據的視圖、每個尺寸讀自哪個視圖、不確定處。
   - 每道工序後，從原圖顯示該特徵的方向渲染模型（若各面皆有特徵則驗齊 6 個正交視圖），比對形狀而不只比數字。看細部時給 `render_view`（或 `apply_commands` 的 `preview`）`center`（模型座標 mm）與 `width`（mm），相當於原圖的詳圖。放大只是裁切畫面，前方的材料仍會擋住，要改從前方沒有東西的方向看。
   - 同時檢查 `apply_commands` 回傳的 `featureVolumes` 與 `featureMs`（以及 `after.rebuildMs`／`after.features[].ms`）：狀態 ok 但標 `noEffect`（體積沒變），或體積和解析公式差很多，就是沒做出想要的形狀；單一特徵若耗時數秒，應提早改採對稱（特徵鏡射／陣列可接續作為下一道鏡射或陣列的種子）或曲面策略，並可在 `dry_run` 傳入 `timeout_ms` 避免整批超時卡住工作階段。
   - 圖上寫在兩個面之間的角度（針尖、V 槽）核對時用 `includedAngle`，不是 `angle`：`angle` 量單一斜線對視圖水平或垂直的角度，35° 尖端每側只有 17.5°，當 `angle` 核對永遠不過。看每個回值的 `measuredOn`（量到哪些特徵、視圖哪個位置）確認沒有量到別處，配 `near`＋`within` 只量該處；圓錐直接從模型量，即使後續切削切掉斜線也量得到。每個角度在兩個視圖各核一次。
2. 由 Agent 建議加工法與工序，使用者確認後才建模。工程圖建模同樣適用。使用者只要外形或不在意加工時，略過本步，照設計意圖建模。
   - Agent 主動提出加工法（車、銑、鈑金、射出、3D 列印等）、毛胚形式與理由，並至少列一個替代方案及其取捨。設備、數量、材料會改變建議時才追問。
   - 列出工序表：工序號、工法、該工序做出的特徵、裝夾面或加工基準。照片和圖紙通常看不出順序，推定的項目要標明「推定」。
3. 呼叫 `live_status` 與 `part_summary` 確認目標。預設建立獨立零件。若正在控制 CAD 視窗，請使用者先中斷連線。若獨立工作階段已有零件，先確認是否可切換，因為 `part_new` 會關閉目前零件而不儲存。
4. 用 `command_reference` 確認命令格式。以原生草圖、尺寸與特徵建模。特徵樹要像人建的一樣好讀（[ADR 0254](adr/0254-feature-tree-names-estimates.md)）：
   - 主要尺寸寫成變數（`addVariable`），特徵的尺寸引用變數；所有新建或修改的草圖都必須以正規幾何關係與驅動尺寸（`distance`、`distanceX`、`distanceY`、`radius`、`diameter`、`angle`）達到完全定義（`dof: 0`），**嚴禁以空白 `constraints: []` 或 `fix`／`block` 取代工程尺寸**（`apply_commands` 正式提交與 `part_verify_against_2d` 都會攔截）。
   - 估計值用標記，不寫進名稱：變數或特徵設 `estimate: true`（`setVariable`、`setFeatureNote`），名稱不加「估」「est」「（估）」。使用者給了實測值後改值並取消標記。
   - 相同的特徵只建一個，再用陣列（環狀陣列：`mode: 'circular'`）或鏡射複製，例如兩條排屑溝、兩組開口槽。環狀陣列的軸要是參考軸（`refAxis`，例如前基準面與右基準面相交就是 Y 軸）或直線邊，不能直接用原點的軸。除料可以放心陣列（[ADR 0257](adr/0257-pattern-of-cuts.md)）；圓角、導角這類可能同時加減材料的特徵，在形狀複雜的本體上陣列仍可能失敗，失敗時改為各自建立。
   - 特徵名稱不可重複；重複時命令會被拒絕並建議可用的名稱。
   - 建完用 `arrange` 的 `folders` 依區域分資料夾，例如「柄部」「排屑溝」「刀頭」。
   - 有工序表時，特徵順序照工序排，資料夾改依工序分，例如「10 車削」「20 銑削」；用 `setFeatureNote` 的 `comment` 記裝夾面或刀具，`tag` 記工法。
   - 建模做不到照工序排時（特徵依賴、加料造形、陣列失敗等），以幾何正確為先，在該特徵的 `comment` 寫明實際加工順序，並告訴使用者。
   - 程式沒有毛胚、裝夾與刀具的模型，不檢查刀具可達性、內角半徑或夾持。回報時照實說明，不得宣稱已驗證可加工。
   - 把工作交給其他 Agent 時，交辦內容要附上本步的要求與已確認的工序表。

   將指令批次交給 `apply_commands`，設定 `dry_run: true`、`preview: {}`。核對 `broken`、`after.box` 與已知尺寸。若失敗，依錯誤修正，再試跑。若要選取試跑才會生成的邊面，先確認分階段建模，每階段各自預覽與確認。
5. 回傳實際產生的 PNG、量測、估計值和未知特徵。無法渲染時回報原因。收到確認後，核對目標零件，用相同指令正式套用。僅在 `committed` 為真時，用 `part_save` 存到 MCP 工作區內的相對路徑，預設使用新檔名。依要求用 `cad_export_manufacturing` 匯出並回報實際路徑。

可將下列文字與照片一起送出：

> 請讀取專案的 docs/photo-to-cad.md，使用 3d-builder MCP 依照流程建模。底板寬 60 mm、板厚 4 mm。請建議加工方式並給我工序表。看不清楚的孔徑、孔距與背面請先問我。先給我預覽和尺寸，確認後才儲存 .3dbx。

## 從組件照片拆件與還原組立

準備組裝狀態的照片、不同方向的視角和一個已知實測尺寸。能安全拆開時，補交拆開的零件與接合處近照。先用視覺模型讀圖，將證據整理成零件清單，再用 [Anatomy](https://github.com/wheresryan22/anatomy) 的等角插圖呈現拆件關係。Anatomy 會依提供的規格繪製示意，精確尺寸、特徵與配合由 3D-Builder 建立及求解。

1. **建立拆件清單。** 對每個零件類型記錄 `partId`、名稱、數量、照片與對應區域、已知尺寸、未知項目。用獨立的 `instanceId` 標識每個實例，例如同一支銷的 `pin-left` 和 `pin-right`。可見的接縫列為拆件依據。遮蔽的分界、孔深、螺紋、墊片及扣件另列待核對，避免用零件外觀推定數量或規格。
2. **出拆解示意。** 若客戶端有 Anatomy skill，以拆件清單作為插圖輸入，標出零件 ID、實例 ID、方向及待核對區域。沒有安裝 Anatomy 時，仍可先交付有照片編號的拆件清單，等使用者核對後再建模。示意圖的間距僅供解說。若沒有真實拆裝順序的證據，標為「拆解示意」。
3. **逐件特徵化。** 用上節的照片建模流程，由草圖、尺寸與原生特徵建立每種已確認的零件。依據清單檢查幾何預覽和實測尺寸，將同型零件共用一份 `.3dbx`，把不同尺寸、左右手或不同孔位的零件各自建檔。估計值沿用 `estimate: true`。缺少定位或配合的關鍵尺寸時，請使用者補量或確認可採用的估值。
4. **還原組立。** 預設使用獨立的 MCP 組合件工作階段。以已知基準固定第一件，以實例 ID 指定每個配合端點。用 `assembly_query_elements` 取得實際面參照，將確認的平面貼合、平面距離或圓柱同心交給 `assembly_apply_commands` 試跑，附上 `dry_run: true`、`interference: true` 及 `preview: {"view":"isometric"}`。檢查相對位姿、配合、剩餘自由度與干涉。保留設計上預期的自由度，並回報無法判定的干涉。若某個孔位或配合方式仍有多個候選，先列出差異讓使用者確認。MCP 首版的工具範圍及路徑規則見[組裝零件指引](../apps/mcp/README.md#透過-agent-組裝零件)。
5. **儲存並重開核對。** 按使用者確認的方案套用批次，將原生 `.3dba` 與來源 `.3dbx` 保存在同一交付資料夾樹。用 `assembly_open` 重開並重新求解，核對來源檔、實例數量、配合與姿態。可依需求附組立 PNG、BOM 和 STEP。需要以真實 CAD 位姿產生互動拆解頁時，在 3D-Builder 設定爆炸步驟，再用「檔案 → 輸出互動拆解示意」。

例如，照片中看到一塊底板和兩支同型定位銷時，底板有一個 `partId`，定位銷有一個 `partId` 和兩個 `instanceId`。每支銷的配合都要指向底板上各自查到的孔壁。若照片只看見銷頭，仍需確認銷徑、有效長度、孔徑及肩部是否貼合板面。組立後沿用同一份實例對照表核對 BOM 和預覽。

> 請依 3D-Builder 的照片拆件與還原組立流程處理這組照片。先列零件、數量、照片依據與待量尺寸，並用 Anatomy 呈現拆解示意。經我確認零件與配合後，試建可編輯的 `.3dbx` 與 `.3dba`，回傳預覽、自由度、干涉及重開核對結果。

## 設定本機 MCP

在支援本機 stdio 的客戶端，加入名為 `3d-builder` 的伺服器。指令是 `node`，第一個參數是已建置的 `apps/mcp/dist/server.mjs` 絕對路徑。將 `THREEDB_WORKSPACE` 設為 `out/agent` 的絕對路徑。以下 PowerShell 指令以目前專案路徑註冊 Codex：

```powershell
$project = (Get-Location).Path
codex mcp add 3d-builder --env "THREEDB_WORKSPACE=$project/out/agent" -- node "$project/apps/mcp/dist/server.mjs"
```

- **Claude Code**：使用專案的 `.mcp.json`，附照後執行 `/photo-to-cad`。
- **Codex**：註冊後重新開啟本機工作階段，附照並使用上方提示詞。若跳出 MCP 工具核准，先核對再允許該次呼叫。[MCP 設定](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)
- **OpenCode**：使用 `opencode.json` 的本機伺服器設定。1.x 將伺服器放在 `mcp` 下，V2 放在 `mcp.servers` 下。伺服器設 `type: "local"`、`command: ["node", "<server.mjs 絕對路徑>"]`，環境變數寫在 `environment`。[MCP 設定](https://opencode.ai/docs/mcp-servers)
- **TRAE、Qoder、Antigravity**：在各自的本機 MCP 設定加入相同指令、參數與環境變數。[TRAE](https://forum.trae.cn/t/topic/65) · [Qoder](https://docs.qoder.com/cli/mcp-servers) · [Antigravity](https://antigravity.google/docs/mcp)
- **WorkBuddy、Kiro、Cline、Agnes Code、MiniMax Code**：依各客戶端的本機 MCP 介面加入該伺服器。[WorkBuddy](https://open.workbuddy.cn/docs/connector) · [Kiro](https://kiro.dev/docs/mcp/configuration/) · [Cline](https://docs.cline.bot/mcp/mcp-overview) · [Agnes Code](https://agnescode.agnes-ai.cn/docs/getting-started/using-extensions/) · [MiniMax Code](https://github.com/MiniMax-AI/minimax-code/blob/main/docs/examples.md)

第一次使用可先請 Agent 呼叫 `part_summary`。接著附上實照，確認模型能讀圖、工具能回傳預覽。各客戶端的這兩項能力需要分別驗證。

如果客戶端使用 `mcpServers` 格式，可合併以下範例。請把路徑改為自己的安裝位置。

```json
{
  "mcpServers": {
    "3d-builder": {
      "command": "node",
      "args": ["D:/Self-developed_Apps/G3/3D-Builder/apps/mcp/dist/server.mjs"],
      "env": {
        "THREEDB_WORKSPACE": "D:/Self-developed_Apps/G3/3D-Builder/out/agent"
      }
    }
  }
}
```

以下是 OpenCode 1.x 的設定範例。將路徑改成安裝位置，合併到既有 `opencode.json` 的 `mcp` 設定。若為 V2，將 `3d-builder` 放入 `mcp.servers`。

```json
{
  "mcp": {
    "3d-builder": {
      "type": "local",
      "command": ["node", "D:/Self-developed_Apps/G3/3D-Builder/apps/mcp/dist/server.mjs"],
      "environment": {
        "THREEDB_WORKSPACE": "D:/Self-developed_Apps/G3/3D-Builder/out/agent"
      }
    }
  }
}
```

本機 OpenCode 1.17.4 已用隔離設定驗證連線。若目前設定執行 `opencode mcp list` 出現 `no such table: data_migration`，請先處理 OpenCode 的資料庫問題，再執行該指令確認伺服器狀態。
