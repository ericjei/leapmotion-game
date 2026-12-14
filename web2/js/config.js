window.Game = window.Game || {};

(function (G) {
  G.state = {
    ignited: false,
    heat: 20,           // 熱度 20 保證 5.0 cm 光圈
    wood: 0,
    soul: 0,            // 噩夢燃料
    elapsedSec: 0,
    day: 1,
    tool: 'grab',
    cursorGrabLv: 1,
    comboKills: 0,
    comboTimer: 0,
    storyStage: 0,
    tutorialStep: 0,    // 0:未開始, 1:砍樹, 2:抓丟進火, 3:修復木屋, 4:擊退怪物, 5:已完成
    traveler: {
      awake: false,
      x: -4.4, z: -3.6,
      targetX: -1.65, targetZ: 0.75,
      arrived: false,
      bubbleText: '',
      bubbleTimer: 0
    }
  };

  G.TUTORIAL_STEPS = {
    1: {
      title: '🧑 旅人教學 (1/4)：採集林木',
      body: '移動手掌點擊外圍的【常青松樹】砍伐木頭（每棵樹有 1.6 秒冷卻條）。',
      bubble: '「先點擊火光邊緣的松樹砍些木頭吧！」'
    },
    2: {
      title: '🧑 旅人教學 (2/4)：聚力抓取與添柴',
      body: '在【✊ 聚力抓取】模式下按住左鍵（或捏合）抓起地面木頭，甩進中央石圈營火擴大光明！',
      bubble: '「用光圈框住木頭捏起來，直接甩進篝火裡！」'
    },
    3: {
      title: '🧑 旅人教學 (3/4)：修復廢棄遺跡',
      body: '火光達 9.5 cm 會照亮【伐木小屋】遺跡，在右下角花費 8 🪵 修復它（修好後可自由搬移位置）。',
      bubble: '「火光更亮了！把東北方的廢棄伐木小屋修好吧！」'
    },
    4: {
      title: '🧑 旅人教學 (4/4)：守護營火與抓甩怪物',
      body: '黑霧怪物來襲！可直接用【✊ 聚力抓取】捏起怪物甩飛撞擊，或切換【🏹 光矢 / ⚔️ 焰爪 / 🕳️ 陷坑】迎戰。',
      bubble: '「小心迷霧暗影！直接用巨手抓起牠們甩飛或射擊！」'
    }
  };

  G.getFireRadiusCm = function () {
    if (!G.state.ignited) return 2.8;
    return 5.0 + (Math.max(0, G.state.heat - 20) / 80) * 21.5;
  };

  G.getCursorGrabRadiusCm = function () {
    return 0.85 + (G.state.cursorGrabLv - 1) * 0.35;
  };

  G.getCursorUpgradeCost = function () {
    return Math.round(6 * Math.pow(1.65, G.state.cursorGrabLv - 1));
  };

  G.pois = [
    {
      id: 'travelerNpc', name: '旅人小人',
      desc: '首位被火光吸引的荒野旅人，火光達 5.8 cm 自動喚醒並提供基礎教學與熱度守護',
      x: -4.4, z: -3.6, unlockRadiusCm: 5.8,
      unlocked: false, level: 0, maxLevel: 5, baseCost: 6, costScale: 1.5, autoWake: true, movable: false,
      footprint: 0.9,
      effectText: (lv) => lv === 0 ? '🔥 火光達 5.8 cm 自動喚醒' : `營帳 Lv.${lv} · 熱度衰減 -${lv * 10}%`
    },
    {
      id: 'lumberHut', name: '伐木小屋',
      desc: '塌陷的原木小屋遺跡，修復後自動砍伐林木並持續產出木材',
      x: 7.2, z: -5.8, unlockRadiusCm: 9.5,
      unlocked: false, level: 0, maxLevel: 5, baseCost: 8, costScale: 1.6, movable: true,
      footprint: 1.45,
      effectText: (lv) => lv === 0 ? '🛠️ 修復廢棄木屋 (8 🪵)' : `木屋 Lv.${lv} · 木材 +${(lv * 0.6).toFixed(1)}/秒`
    },
    {
      id: 'stokerRack', name: '自動添柴架',
      desc: '斷裂的蒸汽齒輪投柴滑軌，修復後在熱度低時自動投入庫存木材',
      x: -1.5, z: -12.8, unlockRadiusCm: 13.0,
      unlocked: false, level: 0, maxLevel: 3, baseCost: 14, costScale: 1.8, movable: true,
      footprint: 1.35,
      effectText: (lv) => lv === 0 ? '🛠️ 修復蒸汽滑軌 (14 🪵)' : `滑軌 Lv.${lv} · 自動添柴運作中`
    },
    {
      id: 'spriteShrine', name: '搬運小精靈祭壇',
      desc: '傾倒長滿青苔的符文巨石陣，修復後召喚小精靈自動搬運地面木頭',
      x: -12.6, z: 9.8, unlockRadiusCm: 16.5,
      unlocked: false, level: 0, maxLevel: 4, baseCost: 22, costScale: 1.7, movable: true,
      footprint: 1.45,
      effectText: (lv) => lv === 0 ? '🛠️ 修復符文祭壇 (22 🪵)' : `祭壇 Lv.${lv} · 召喚 ${lv} 隻搬運精靈`
    },
    {
      id: 'alchemyEngine', name: '科學煉金機',
      desc: '碎裂的特斯拉黃銅線圈實驗台，修復後大幅提升每根木頭燃燒熱度',
      x: 15.2, z: 12.8, unlockRadiusCm: 20.5,
      unlocked: false, level: 0, maxLevel: 5, baseCost: 32, costScale: 1.8, movable: true,
      footprint: 1.45,
      effectText: (lv) => lv === 0 ? '🛠️ 修復煉金實驗台 (32 🪵)' : `煉金機 Lv.${lv} · 燃燒熱度 +${lv * 25}%`
    },
    {
      id: 'ancientPortal', name: '古蹟傳送門',
      desc: '斷裂的遠古黑曜石星光拱門，修復後驅散整片永夜迷霧（終章）',
      x: 0.0, z: 24.5, unlockRadiusCm: 25.0,
      unlocked: false, level: 0, maxLevel: 1, baseCost: 60, soulCost: 10, costScale: 1.0, movable: true,
      footprint: 1.75,
      effectText: (lv) => lv === 0 ? '🛠️ 修復遠古拱門 (60 🪵 + 10 🔮)' : '✨ 傳送門已啟用 · 永夜驅散'
    }
  ];

  G.getPoiCost = function (poi) {
    return Math.round(poi.baseCost * Math.pow(poi.costScale, poi.level));
  };

  G.ENEMY_TYPES = [
    { id: 'crawler', name: '暗影爬行爪', hp: 2, speed: 1.25, color: 0x18181b, rim: 0xef4444, scale: 0.85, flying: false, grabbable: true, rewardSoul: 1 },
    { id: 'shield',  name: '迷霧盾衛',   hp: 4, speed: 0.85, color: 0x1e293b, rim: 0x38bdf8, scale: 1.15, flying: false, grabbable: true, rewardSoul: 2 },
    { id: 'moth',    name: '噬火飛蛾',   hp: 2, speed: 1.35, color: 0x3b0764, rim: 0xe879f9, scale: 0.95, flying: true,  grabbable: true, rewardSoul: 2 },
    { id: 'golem',   name: '黑曜巨像',   hp: 9, speed: 0.55, color: 0x09090b, rim: 0xf59e0b, scale: 1.65, flying: false, grabbable: false, rewardSoul: 4 }
  ];
})(window.Game);