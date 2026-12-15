web/
├── campfire.html          # 主入口頁面（精簡 HTML 骨架、HUD 容器與腳本載入順序）
├── css/
│   └── style.css          # 全域介面樣式（狀態列、熱度錶盤、工具列、日誌與建造卡片）
└── js/
    ├── config.js          # 遊戲核心狀態、教學劇本、6 大據點資料、4 種怪物規格與數值公式
    ├── audio.js           # Web Audio API 合成音效引擎（點火、砍樹、射擊、斬擊、建造）
    ├── scene.js           # Three.js 舞台、鏡頭平移縮放、光照、迷霧邊界環與 3D 座標投影
    ├── models.js          # 3D 模型建構（營火、松樹、旅人、雙形態建築、擬真皮膚 3D 手掌）
    ├── entities.js        # 動態實體池（木頭物理、搬運精靈、陷坑、光矢、怪物 AI 與傷害判定）
    ├── interaction.js     # 滑鼠與鍵盤操作、手勢抓取甩飛物理、建築防重疊驗證與武器觸發
    ├── leap-bridge.js     # Leap Motion WebSocket 自動連線、手部關節解析與 LeapBridge API
    └── ui-main.js         # HUD 數據刷新、右側建造／修復面板渲染、事件日誌與主動畫迴圈
