window.Game = window.Game || {};

(function (G) {
  const { scene, labelLayer, state, pois, ENEMY_TYPES, getFireRadiusCm } = G;

  const logs = [];
  const sprites = [];
  const pits = [];
  const arrows = [];
  const enemies = [];
  const floatLabels = [];

  const dropWoodMat = new THREE.MeshStandardMaterial({ color: 0x92400e, roughness: 0.85 });
  const dropWoodHighlightMat = new THREE.MeshStandardMaterial({
    color: 0xd97706, emissive: 0xfbbf24, emissiveIntensity: 0.45
  });

  function spawnWood(x, z, vx, vy, vz) {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.72, 7), dropWoodMat);
    mesh.rotation.z = Math.PI / 2;
    mesh.position.set(x, 0.25, z);
    mesh.castShadow = true;
    scene.add(mesh);
    logs.push({
      mesh, x, y: 0.25, z,
      vx, vy, vz,
      rotY: Math.random() * Math.PI,
      grabbed: false,
      grabOffsetX: 0, grabOffsetZ: 0,
      carriedBySprite: false
    });
  }

  function spawnFloatingText(x, y, z, text, color = '#fde68a') {
    const el = document.createElement('div');
    el.className = 'float-pop';
    el.style.color = color;
    el.textContent = text;
    labelLayer.appendChild(el);
    floatLabels.push({ el, x, y, z, life: 1.15 });
  }

  function syncSprites() {
    const shrine = pois.find(p => p.id === 'spriteShrine');
    const target = shrine ? shrine.level : 0;
    while (sprites.length < target) {
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 10),
        new THREE.MeshBasicMaterial({ color: 0x34d399 })
      );
      const ang = (sprites.length / Math.max(1, target)) * Math.PI * 2;
      const sx = shrine.x + Math.cos(ang) * 0.9;
      const sz = shrine.z + Math.sin(ang) * 0.9;
      mesh.position.set(sx, 0.35, sz);
      scene.add(mesh);
      sprites.push({ mesh, x: sx, z: sz, targetLog: null, carrying: false });
    }
  }

  function feedWoodToFire(count = 1) {
    const alchemy = pois.find(p => p.id === 'alchemyEngine');
    const mult = 1 + (alchemy ? alchemy.level * 0.25 : 0);
    state.heat = Math.min(100, state.heat + 11 * count * mult);
    state.wood += count;
    G.playSfx('fuel');
    spawnFloatingText(0, 1.5, 0, `🔥 +${count} 添柴升溫`, '#fb923c');
    if (state.tutorialStep === 2) G.setTutorialStep(3);
    G.renderUpgradeList();
  }

  function spawnMonsterWave() {
    const fireR = getFireRadiusCm();
    const waveCount = Math.min(5, 2 + Math.floor(state.day / 2));
    for (let i = 0; i < waveCount; i++) {
      const pool = state.day === 1 ? [0, 0, 2] : [0, 1, 2, 3];
      const spec = ENEMY_TYPES[pool[Math.floor(Math.random() * pool.length)]];
      const ang = Math.random() * Math.PI * 2;
      const dist = fireR + 2.2 + Math.random() * 2.5;

      const grp = new THREE.Group();
      const body = new THREE.Mesh(
        spec.flying ? new THREE.OctahedronGeometry(0.38, 0) : new THREE.DodecahedronGeometry(0.38, 0),
        new THREE.MeshStandardMaterial({ color: spec.color, roughness: 0.7 })
      );
      body.castShadow = true;
      const eyeL = new THREE.Mesh(new THREE.SphereGeometry(0.06, 6, 6), new THREE.MeshBasicMaterial({ color: spec.rim }));
      const eyeR = eyeL.clone();
      eyeL.position.set(-0.12, 0.1, 0.32);
      eyeR.position.set(0.12, 0.1, 0.32);
      grp.add(body, eyeL, eyeR);
      grp.scale.setScalar(spec.scale);

      const baseH = spec.flying ? 1.15 : 0.42;
      const ex = Math.cos(ang) * dist;
      const ez = Math.sin(ang) * dist;
      grp.position.set(ex, baseH, ez);
      scene.add(grp);

      enemies.push({
        ...spec,
        mesh: grp,
        x: ex, y: baseH, z: ez,
        baseH,
        hp: spec.hp,
        maxHp: spec.hp,
        grabbed: false,
        grabOffsetX: 0, grabOffsetZ: 0,
        thrown: false,
        vx: 0, vy: 0, vz: 0,
        wobble: Math.random() * 6
      });
    }
    G.addLog(`⚠️ 迷霧深處湧出 ${waveCount} 隻暗影怪物逼近營地！`, 'danger');
  }

  function damageEnemy(en, dmg, labelOverride = '') {
    en.hp -= dmg;
    G.playSfx('hit');
    if (en.hp <= 0) {
      const idx = enemies.indexOf(en);
      if (idx >= 0) {
        scene.remove(en.mesh);
        enemies.splice(idx, 1);
      }
      state.soul += en.rewardSoul;
      state.comboKills++;
      state.comboTimer = 3.5;
      const msg = labelOverride || (state.comboKills >= 2
        ? `🔥 ${state.comboKills}連擊！+${en.rewardSoul}🔮`
        : `✨ 擊敗${en.name} +${en.rewardSoul}🔮`);
      spawnFloatingText(en.x, 1.5, en.z, msg, '#c084fc');
      if (state.tutorialStep === 4) G.setTutorialStep(5);
      G.renderUpgradeList();
    } else {
      spawnFloatingText(en.x, 1.4, en.z, labelOverride || `💥 -${dmg}`, '#fca5a5');
    }
  }

  function hitEnemiesAt(wx, wz, radius, dmg, isArrow = false) {
    for (let i = enemies.length - 1; i >= 0; i--) {
      const en = enemies[i];
      if (Math.hypot(en.x - wx, en.z - wz) <= radius) {
        let actualDmg = dmg;
        if (en.id === 'shield' && !isArrow && dmg < 3) {
          actualDmg = 1;
        }
        const pushAng = Math.atan2(en.z, en.x);
        en.x += Math.cos(pushAng) * 0.7;
        en.z += Math.sin(pushAng) * 0.7;
        damageEnemy(en, actualDmg);
      }
    }
  }

  Object.assign(G, {
    logs, sprites, pits, arrows, enemies, floatLabels,
    dropWoodMat, dropWoodHighlightMat,
    spawnWood, spawnFloatingText, syncSprites,
    feedWoodToFire, spawnMonsterWave, damageEnemy, hitEnemiesAt
  });
})(window.Game);