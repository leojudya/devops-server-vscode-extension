# DevOps Server Agent

[![Build and release](https://github.com/leojudya/devops-server-vscode-extension/actions/workflows/build.yml/badge.svg)](https://github.com/leojudya/devops-server-vscode-extension/actions/workflows/build.yml)
[![GitHub Release](https://img.shields.io/github/v/release/leojudya/devops-server-vscode-extension)](https://github.com/leojudya/devops-server-vscode-extension/releases/latest)
[![License MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

從 VS Code 側欄查看地端 Azure DevOps Server 2022 的工作項目、Pull Request 與建置。可以直接操作，也可以把需求、驗收條件、PR 討論或錯誤訊息交給自己選用的 Agent，或把材料整理成待處理的 Bug、Task 等工作項目。**不需安裝 Codex**。

## 快速開始

1. 從 [GitHub Releases](https://github.com/leojudya/devops-server-vscode-extension/releases/latest) 下載最新的 `.vsix`。在桌面版 VS Code 1.105 以上執行 **Extensions: Install from VSIX...**，選取下載的檔案。
2. 開啟信任的專案資料夾，按活動列的 DevOps 圖示，選 **設定連線**，或從命令選擇區執行 **DevOps Server: 設定連線**。
3. 分別輸入 Collection URL（例如 `https://devops.example.com/tfs/DefaultCollection`）、Team Project **名稱**，再選 **Windows 整合驗證** 或 **個人存取權杖 (PAT)**。若主機未使用 `/tfs`，保留實際部署的路徑即可。網址不要加專案或 `_apis`。
4. 按 **Ctrl+Alt+D**（macOS **Cmd+Alt+D**），輸入 `#42`、`42` 或標題關鍵字。直接按 Enter 可列出指派給你的項目。
5. 開啟工作項目，點 **建立分支** 可從目前 HEAD 建立並切換到本機分支。按 **加到 Chat** 會直接把整理成可讀文字的內容放進 Copilot Chat，不需再從整份 JSON 複製；或按 **交給 Agent** 選擇工具。檢查變更、測試並自行推送分支後，執行 **DevOps Server: 建立 Pull Request**，也能由 Agent 提議建立草稿。
6. 在編輯器選取材料後按右鍵 **DevOps Server: 從材料建立工作項目**，或按側欄標題的 **＋** 後貼上材料，讓 Agent 判斷適合的類型（例如 Bug 或 Task）、整理標題、描述、驗收條件與重現步驟。呼叫 `#adoCreate` 建立前會先顯示確認視窗。

## 選擇驗證方式

- **Windows 整合驗證** 適合已登入公司 AD 的 Windows 使用者。確認精靈顯示的伺服器和專案後，按「使用 Windows 登入」。系統會使用執行擴充套件主機的 Windows 帳號，不需輸入或儲存網域密碼、PAT。伺服器需已啟用 Windows 驗證，協定由 Windows 與伺服器協商（Negotiate / Kerberos 或 NTLM）。
- **個人存取權杖 (PAT)** 適用於 Windows、macOS 和 Linux。選擇此方式後再輸入 PAT。從 v0.1.x 升級時可沿用已保存的 PAT。
- **切換方式** 請重新執行「DevOps Server: 設定連線」。只有驗證成功才會替換目前工作區的設定，並停止先前的 MCP 服務。取消或驗證失敗會保留原連線。兩種方式不會自動互換。

Windows 整合驗證使用系統的 Windows PowerShell 5.1 和 .NET，以目前 Windows 身分直接存取指定的 Collection，不使用代理伺服器，也不跟隨 HTTP 重新導向。遠端開發時以擴充套件主機的位置及帳號為準。若主機在 WSL、Linux 容器或 Linux SSH 上，請選 PAT，或在本機 Windows 視窗開啟專案。

兩種方式都會以 WIQL 測試工作項目讀取權限。Windows 使用者需有相應的 DevOps 專案權限。PAT 至少需要 **Work Items (Read)**。依使用功能再加上 **Code (Read)** 和 **Build (Read)**。建立工作項目、留言與變更狀態需要 **Work Items (Read & write)**，建立 PR 需要 **Code (Read & write)** 與相應的儲存庫權限。每個工作區保存一組連線，重新設定會取代它。使用 **移除連線** 清除目前工作區的記錄。

## 選擇 Agent

| 入口 | 使用方式 |
| --- | --- |
| VS Code Chat | 在工作項目、PR 或建置按 **加到 Chat**（側欄行內按鈕、右鍵選單或詳細資料頁），或從「交給 Agent」選 VS Code Chat。內容會整理成標題、狀態、連結與各欄位文字，確認草稿後送出。也能貼上材料請 Agent 使用 `#adoCreate` 建立待處理工作項目。使用支援工具呼叫的模型，並在 Chat 工具選單啟用 DevOps 工具。 |
| 標準 MCP 用戶端 | 執行「管理本機 MCP 服務」，透過 Streamable HTTP 呼叫全部九個工具。 |
| Claude Code、Codex CLI | 選擇已安裝的 CLI，在確認任務後開啟整合終端機。需可由 PATH 啟動 `claude` 或 `codex`，Windows 需要原生 .exe。 |
| 其他 IDE 助理或聊天工具 | 點「複製任務」取得含專案連結、需求和驗收條件的可讀文字。貼入任一 Agent 對話即可。 |

CLI 任務由程序引數傳遞。CLI 與其他獨立助理如要直接操作 DevOps，需另外接上 MCP。側欄本身不需要 AI 帳號。請遵循組織的資料使用規範，確認工作項目、程式碼及建置錯誤可交給所選服務。

### MCP 設定

1. 在目前 VS Code 視窗執行 **DevOps Server: 管理本機 MCP 服務**，確認專案後啟用。
2. 透過「複製 MCP 設定」取得含 `mcpServers.devops` 的 JSON，將該項目合併到用戶端的私人設定。如果用戶端使用其他格式，可分開複製網址與 Bearer 金鑰。傳輸方式選 Streamable HTTP，HTTP 標頭設為 `Authorization: Bearer <本次金鑰>`。
3. 確認用戶端列出 `devopsServer_Item` 等工具。只有收到金鑰的用戶端能存取。金鑰有讀取權限，請勿提交到 Git、貼給模型或公開轉發連接埠。
4. 再次執行同一命令可停止服務。關閉或重載 VS Code 視窗、移除或重新設定連線時，舊網址與金鑰失效，下次需重新複製。

MCP 預設關閉。啟用後只綁定擴充套件主機的 `127.0.0.1`，適用於同一主機上可設定 HTTP 標頭的桌面或 CLI 用戶端。遠端工作區的主機可能是 SSH、WSL 或容器端。拒絕含 Origin 的瀏覽器請求。

### 常用指令

| VS Code Chat | MCP | 行為 |
| --- | --- | --- |
| `#adoSearch` | `devopsServer_Search` | 搜尋標題或我的未完成項目，最多 50 筆 |
| `#adoItem` | `devopsServer_Item` | 讀取工作項目的 rev、描述、驗收條件與重現步驟 |
| `#adoPRs` | `devopsServer_PRs` | 列出最多 20 個進行中的 PR |
| `#adoPR` | `devopsServer_PR` | 查看分支、描述與最多 20 筆討論 |
| `#adoBuilds` | `devopsServer_Builds` | 最近 20 筆建置 |
| `#adoBuild` | `devopsServer_Build` | 查看建置來源及失敗步驟 |
| `#adoUpdate` | `devopsServer_Update` | 依 id 與 rev 留言或改狀態 |
| `#adoCreate` | `devopsServer_Create` | 依類型建立待處理工作項目（例如 Bug 或 Task），送出前確認 |
| `#adoCreatePR` | `devopsServer_CreatePR` | 使用已推送的分支建立 PR，預設為草稿 |

可以直接對 Agent 說「讀取工作項目 42，依驗收條件修正程式，跑測試並整理變更摘要。先讓我確認，再將結果留言到工作項目。」也可以說「查詢最近失敗的建置，對照本機提交和錯誤訊息，找出需要補的測試。」或「把下面這段錯誤紀錄整理成 Bug，列出標題、重現步驟與驗收條件，先讓我確認再建立工作項目。」

## 連線與操作限制

- 使用 [Azure DevOps Server REST API 7.0](https://learn.microsoft.com/en-us/azure/devops/integrate/concepts/rest-api-versioning?view=azure-devops)。遇到 401 或 403，請檢查目前的 Windows 身分、網域連線、伺服器驗證設定或 PAT 存取範圍，以及專案權限。
- 連線保存在 VS Code SecretStorage。建議使用 HTTPS。HTTP 會要求明確確認，傳輸沒有加密。內部 CA 請安裝在擴充套件主機信任的憑證存放區。遇到 302 或 HTML 登入頁，請檢查 VPN 和 Collection 路徑。
- 所有透過本擴充套件送出的遠端寫入都需要在 VS Code 確認。若工作項目版本已變更，請先重新讀取。Git 推送、合併與部署由使用者自行管理。
- 「我的工作項目」會排除 Closed、Done、Removed、Resolved、Completed，其他自訂狀態可用標題或 ID 搜尋。建置診斷取自 Timeline，不下載完整紀錄。長任務和工具結果會標註截斷處。

## 開發與驗證

開發與主機測試需要 Node.js 24.5 以上與 Git，執行 `npm ci` 後按 F5，或在終端機執行下列命令。

```sh
npm test
npm run test:host
npm run package
npm run test:vsix
```

主機測試會使用獨立設定檔、測試用 PAT、本機模擬的 REST 伺服器和獨立 MCP 用戶端，不操作正式專案。Windows 測試另使用本機 HTTP.sys 服務驗證目前登入身分，需有建立 localhost 監聽的權限。可用 `VSCODE_EXECUTABLE_PATH` 指定桌面版 VS Code 執行檔。Linux 無畫面環境可使用 `xvfb-run -a npm run test:vsix`。實機驗收可先用唯讀 PAT 核對已知工作項目、PR 與建置，再在測試專案確認寫入權限與流程。

## 貢獻與發版

歡迎開 Issue 或 Pull Request。回報連線問題時請附上 VS Code 與 DevOps Server 的版本、操作步驟和已遮蔽敏感資料的錯誤訊息。不要貼上 PAT、MCP 金鑰、內網網址或真實工作項目內容。

每個 PR、推送到 `main` 的提交和手動執行的 [GitHub Actions](https://github.com/leojudya/devops-server-vscode-extension/actions/workflows/build.yml) 都會執行測試、建立 VSIX、在 Linux 和 Windows 的 VS Code 中安裝同一份 VSIX 驗證，並保留 `extension` 成品 14 天。Dependabot 每週一台北時間 09:00 檢查 npm 與 GitHub Actions 更新。

維護者可在版本更新合併到 `main` 且測試通過後，於該提交執行下列命令發版。先以 `npm version patch --no-git-tag-version` 或相應的 minor、major 指令準備版本更新，並將 `package.json` 和 `package-lock.json` 一起提交。

```sh
tag="v$(node -p 'require("./package.json").version')"
git tag "$tag"
git push origin "$tag"
```

標籤必須與套件版本一致，格式為 `vMAJOR.MINOR.PATCH`。通過檢查後，GitHub Release 會附上測試過的 VSIX 和 `SHA256SUMS`。下載兩個檔案後，可在同一目錄執行 `sha256sum --check SHA256SUMS` 核對。

## 授權

本專案採用 [MIT License](LICENSE)。隨附的第三方套件授權收錄在 VSIX 的 `dist/THIRD_PARTY_NOTICES.txt`。
