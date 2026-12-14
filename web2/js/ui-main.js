window.Game = window.Game || {};

(function (G) {
  const {
    scene, camera, camState, syncCamera, renderer,
    fireLight, lightRing, mistMesh, keysHeld, projectToScreen,
    state, TUTORIAL_STEPS, pois, getFireRadiusCm, getCursorGrabRadiusCm, getCursorUpgradeCost, getPoiCost,
    flameOuter, flameInner, trees, travelerGroup, bubbleEl,
    handGroup, handRigRoot, fingerRigs, cursorRing, cursorRingMat, placePreviewRing, placePreviewMat,
    logs, sprites, pits, arrows, enemies, floatLabels,
    dropWoodMat, dropWoodHighlightMat, handInput, canPlaceBuildingAt
  } = G;

  // 日誌與教學系統
  const logPanel = document.getElementById('log-panel');
  function addLog(text, cls = '') {
    const div = document.createElement('div');
    div.className = `log-item ${cls}`;
    div.textContent = text;
    logPanel.prepend(div);
    while (logPanel.children.length > 6) logPanel.removeChild(logPanel.lastChild);
  }

  function sayTraveler(text, duration = 6) {
    state.traveler.bubbleText = text;
    state.traveler.bubbleTimer = duration;
    addLog(`🧑 旅人小人：${text}`, 'event');
  }

  function setTutorialStep(step) {
    if (state.tutorialStep >= step) return;
    state.tutorialStep = step;
    const card = document.getElementById('tutorial-card');
    if (step >= 1 && step <= 4) {
      const info = TUTORIAL_STEPS[step];
      card.style.display = 'block';
      document.getElementById('tut-title').textContent = info.title;
      document.getElementById('tut-body').textContent = info.body;
      sayTraveler(info.bubble, 8);
    } else if (step === 5) {
      card.style.display = 'none';
      state.wood += 10;
      state.soul += 2;
      G.playSfx('build');
      sayTraveler('「太棒了！你已掌握所有生存技巧，這些補給物資收下吧！」', 7);
      addLog('🎓 完成旅人基礎教學！獲得獎勵 +10 🪵 與 +2 🔮！', 'event');
      G.spawnFloatingText(state.traveler.x, 1.8, state.traveler.z, '🎓 教學完成！+10🪵 +2🔮', '#4ade80');
      renderUpgradeList();
    }
  }

  // 右側營地修復／升級面板
  function renderUpgradeList() {
    const list = document.getElementById('upgrade-list');
    list.innerHTML = '';

    const curLv = state.cursorGrabLv;
    const curMax = 6;
    const curCost = getCursorUpgradeCost();
    const curCard = document.createElement('div');
    curCard.className = 'card active-bld';
    curCard.innerHTML = `
      <div class="card-top">
        <span>⭕ 手掌聚力光環 Lv.${curLv}</span>
        <span style="font-size:11px; color:#fde68a;">半徑 ${getCursorGrabRadiusCm().toFixed(2)} cm</span>
      </div>
      <div class="card-desc">擴大準星抓取圈，一次抓起更多木頭或同時抓起多隻怪物甩飛。</div>
      <button class="card-btn" ${curLv >= curMax || state.wood < curCost ? 'disabled' : ''}>
        ${curLv >= curMax ? '已達最高等級' : `升級聚力光環 (${curCost} 🪵)`}
      </button>
    `;
    curCard.querySelector('button').onclick = () => {
      if (state.cursorGrabLv >= curMax || state.wood < curCost) return;
      state.wood -= curCost;
      state.cursorGrabLv++;
      G.playSfx('build');
      addLog(`⭕ 手掌聚力光環升級至 Lv.${state.cursorGrabLv}！`, 'event');
      renderUpgradeList();
    };
    list.appendChild(curCard);

    let unlockedCount = 0;
    pois.forEach(poi => {
      if (poi.unlocked) unlockedCount++;
      if (!poi.unlocked) return;

      const isRuin = poi.level === 0;
      const cost = getPoiCost(poi);
      const soulNeed = poi.soulCost || 0;
      const canAfford = state.wood >= cost && state.soul >= soulNeed;
      const isMax = poi.level >= poi.maxLevel;

      const card = document.createElement('div');
      card.className = `card ${isRuin ? 'ruin' : 'active-bld'}`;
      const badge = isRuin
        ? '<span style="color:#fca5a5; font-size:11px;">[廢棄·待修復]</span>'
        : `<span style="color:#86efac; font-size:11px;">Lv.${poi.level}/${poi.maxLevel}${poi.movable ? ' · 可搬移' : ''}</span>`;

      const btnLabel = isMax
        ? '已達最高等級'
        : (isRuin
            ? `🛠️ 修復遺跡 (${cost} 🪵${soulNeed ? ` + ${soulNeed} 🔮` : ''})`
            : `升級建築 (${cost} 🪵)`);

      card.innerHTML = `
        <div class="card-top">
          <span>${poi.name}</span>
          ${badge}
        </div>
        <div class="card-desc">${poi.desc}<br><strong style="color:#fde68a;">${poi.effectText(poi.level)}</strong></div>
        <button class="card-btn ${isRuin ? 'repair' : ''}" ${isMax || !canAfford ? 'disabled' : ''}>${btnLabel}</button>
      `;
      card.querySelector('button').onclick = () => {
        if (isMax || !canAfford) return;
        state.wood -= cost;
        state.soul -= soulNeed;
        const wasRuin = poi.level === 0;
        poi.level++;
        G.playSfx('build');
        if (wasRuin) {
          if (poi.ruinGrp) poi.ruinGrp.visible = false;
          if (poi.activeGrp) poi.activeGrp.visible = true;
          addLog(`🛠️ 修復完成！【${poi.name}】已恢復運作（抓起可自由移動位置）！`, 'event');
          G.spawnFloatingText(poi.x, 1.8, poi.z, '✨ 已修復啟用！', '#4ade80');
        } else {
          addLog(`⬆️ 【${poi.name}】升級至 Lv.${poi.level}！`, 'event');
        }
        if (poi.id === 'lumberHut' && poi.level === 1 && state.tutorialStep === 3) {
          setTutorialStep(4);
        }
        if (poi.id === 'spriteShrine') G.syncSprites();
        if (poi.id === 'ancientPortal' && poi.level >= 1) {
          sayTraveler('「遠古傳送門點亮了！永夜黑霧正在全面消散！」', 9);
        }
        renderUpgradeList();
      };
      list.appendChild(card);
    });

    document.getElementById('poi-progress').textContent = `已照亮 ${unlockedCount}/${pois.length}`;
  }

  Object.assign(G, { addLog, sayTraveler, setTutorialStep, renderUpgradeList });

  // 主動畫與物理循環
  let lastTime = performance.now();
  let uiTimer = 0;
  let waveTimer = 15;

  function animate(now) {
    const dt = Math.min(0.05, (now - lastTime) / 1000);
    lastTime = now;
    const t = now * 0.001;

    // 鍵盤鏡頭平移
    const keyPanSpd = camState.distance * 0.85 * dt;
    let camMoved = false;
    if (keysHeld['w'] || keysHeld['arrowup']) { camState.targetZ -= keyPanSpd; camMoved = true; }
    if (keysHeld['s'] || keysHeld['arrowdown']) { camState.targetZ += keyPanSpd; camMoved = true; }
    if (keysHeld['a'] || keysHeld['arrowleft']) { camState.targetX -= keyPanSpd; camMoved = true; }
    if (keysHeld['d'] || keysHeld['arrowright']) { camState.targetX += keyPanSpd; camMoved = true; }
    if (camMoved) {
      camState.targetX = Math.max(-28, Math.min(28, camState.targetX));
      camState.targetZ = Math.max(-28, Math.min(28, camState.targetZ));
      syncCamera();
    }

    // 3D 手掌位置與關節姿態插值
    const targetHandY = handInput.leapActive
      ? handInput.y
      : (handInput.pinching ? 0.72 : 1.38 + Math.sin(t * 3.5) * 0.06);
    handGroup.position.x += (handInput.x - handGroup.position.x) * Math.min(1, dt * 26);
    handGroup.position.y += (targetHandY - handGroup.position.y) * Math.min(1, dt * 22);
    handGroup.position.z += (handInput.z - handGroup.position.z) * Math.min(1, dt * 26);

    const targetScaleX = (handInput.leapActive && handInput.handedness === 'left') ? -1 : 1;
    handRigRoot.scale.x += (targetScaleX - handRigRoot.scale.x) * Math.min(1, dt * 18);

    const targetPitch = handInput.leapActive
      ? handInput.pitch
      : (handInput.pinching ? -0.18 : -0.06 + Math.sin(t * 2.4) * 0.03);
    const targetRoll = handInput.leapActive ? handInput.roll : 0.05;
    const targetYaw = handInput.leapActive ? handInput.yaw : 0;
    handRigRoot.rotation.x += (targetPitch - handRigRoot.rotation.x) * Math.min(1, dt * 18);
    handRigRoot.rotation.z += (targetRoll - handRigRoot.rotation.z) * Math.min(1, dt * 18);
    handRigRoot.rotation.y += (targetYaw - handRigRoot.rotation.y) * Math.min(1, dt * 18);

    let desiredCurls;
    if (handInput.leapActive && performance.now() - handInput.lastLeapTime < 1200) {
      desiredCurls = handInput.fingerCurls;
    } else if (handInput.pinching) {
      desiredCurls = [0.78, 0.92, 0.96, 0.96, 0.94];
    } else if (state.tool === 'bow') {
      desiredCurls = [0.45, 0.15, 0.85, 0.92, 0.92];
    } else if (state.tool === 'claw') {
      desiredCurls = [0.35, 0.42, 0.46, 0.44, 0.40];
    } else if (state.tool === 'pit') {
      desiredCurls = [0.55, 0.05, 0.88, 0.92, 0.94];
    } else {
      const breath = Math.sin(t * 2.8) * 0.03;
      desiredCurls = [0.16 + breath, 0.12 + breath, 0.15 + breath, 0.19 + breath, 0.23 + breath];
    }

    const lerpSpd = Math.min(1, dt * 20);
    fingerRigs.forEach((rig, idx) => {
      const curl = Math.max(0, Math.min(1, desiredCurls[idx] ?? 0.15));
      if (rig.isThumb) {
        rig.mcpPivot.rotation.y += ((rig.baseSplay - curl * 0.55) - rig.mcpPivot.rotation.y) * lerpSpd;
        rig.mcpPivot.rotation.x += ((-0.10 - curl * 0.42) - rig.mcpPivot.rotation.x) * lerpSpd;
        rig.pipPivot.rotation.x += ((-curl * 0.52) - rig.pipPivot.rotation.x) * lerpSpd;
        rig.dipPivot.rotation.x += ((-curl * 0.58) - rig.dipPivot.rotation.x) * lerpSpd;
      } else {
        rig.mcpPivot.rotation.x += ((-curl * 0.72) - rig.mcpPivot.rotation.x) * lerpSpd;
        rig.pipPivot.rotation.x += ((-curl * 0.95) - rig.pipPivot.rotation.x) * lerpSpd;
        rig.dipPivot.rotation.x += ((-curl * 0.68) - rig.dipPivot.rotation.x) * lerpSpd;
      }
    });

    const grabR = getCursorGrabRadiusCm();
    cursorRing.position.set(handInput.x, 0.04, handInput.z);
    cursorRing.scale.setScalar(grabR / 0.8);
    cursorRingMat.color.setHex(handInput.pinching ? 0xfbbf24 : 0xfde047);

    if (handInput.carriedBuilding) {
      const bld = handInput.carriedBuilding;
      bld.meshRoot.position.set(handInput.x, 0.55, handInput.z);
      placePreviewRing.position.set(handInput.x, 0.05, handInput.z);
      placePreviewRing.scale.setScalar(bld.footprint / 1.32);
      const check = canPlaceBuildingAt(bld, handInput.x, handInput.z);
      placePreviewMat.color.setHex(check.valid ? 0x4ade80 : 0xef4444);
    }

    // 遊戲邏輯更新
    const fireR = getFireRadiusCm();
    const portal = pois.find(p => p.id === 'ancientPortal');

    if (state.ignited) {
      state.elapsedSec += dt;
      state.day = 1 + Math.floor(state.elapsedSec / 90);

      const travPoi = pois.find(p => p.id === 'travelerNpc');
      const decayMult = Math.max(0.25, 1 - (travPoi ? travPoi.level * 0.1 : 0));
      if (!portal || portal.level === 0) {
        state.heat = Math.max(20, state.heat - 0.52 * decayMult * dt);
      } else {
        state.heat = Math.min(100, state.heat + 4 * dt);
      }

      if (state.comboTimer > 0) {
        state.comboTimer -= dt;
        if (state.comboTimer <= 0) state.comboKills = 0;
      }

      let newlyUnlocked = false;
      pois.forEach(poi => {
        if (!poi.unlocked && fireR >= poi.unlockRadiusCm) {
          poi.unlocked = true;
          newlyUnlocked = true;
          if (poi.autoWake && poi.id === 'travelerNpc') {
            poi.level = 1;
            state.traveler.awake = true;
            travelerGroup.visible = true;
            addLog('🧑 火光照亮了倒臥在荒野的【旅人小人】！他起身朝營火走來……', 'event');
            setTutorialStep(1);
          } else {
            poi.meshRoot.visible = true;
            addLog(`🔍 火光驅散迷霧，發現了廢棄的【${poi.name}】！`, 'event');
          }
        }
      });
      if (newlyUnlocked) renderUpgradeList();

      if (state.traveler.awake) {
        const dx = state.traveler.targetX - state.traveler.x;
        const dz = state.traveler.targetZ - state.traveler.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.15) {
          state.traveler.x += (dx / d) * 1.45 * dt;
          state.traveler.z += (dz / d) * 1.45 * dt;
          travelerGroup.position.set(state.traveler.x, Math.abs(Math.sin(t * 10)) * 0.08, state.traveler.z);
        } else {
          state.traveler.arrived = true;
          travelerGroup.position.y = Math.abs(Math.sin(t * 3)) * 0.03;
        }

        if (state.traveler.bubbleTimer > 0) {
          state.traveler.bubbleTimer -= dt;
          const scr = projectToScreen(state.traveler.x, 1.75, state.traveler.z);
          if (scr.visible && state.traveler.bubbleText) {
            bubbleEl.style.display = 'block';
            bubbleEl.style.left = `${scr.x}px`;
            bubbleEl.style.top = `${scr.y}px`;
            bubbleEl.textContent = state.traveler.bubbleText;
          } else {
            bubbleEl.style.display = 'none';
          }
        } else {
          bubbleEl.style.display = 'none';
        }
      }

      const hut = pois.find(p => p.id === 'lumberHut');
      if (hut && hut.level > 0) state.wood += hut.level * 0.6 * dt;

      const rack = pois.find(p => p.id === 'stokerRack');
      if (rack && rack.level > 0 && state.heat < 45 && state.wood >= 1) {
        state.wood -= 1;
        G.feedWoodToFire(1);
        addLog('⚙️ 自動添柴架將 1 根庫存木材滑入了火坑！');
      }

      sprites.forEach(sp => {
        if (!sp.carrying) {
          if (!sp.targetLog || !logs.includes(sp.targetLog) || sp.targetLog.grabbed) {
            sp.targetLog = logs.find(l => !l.grabbed && !l.carriedBySprite) || null;
          }
          if (sp.targetLog) {
            const dx = sp.targetLog.x - sp.x;
            const dz = sp.targetLog.z - sp.z;
            const d = Math.hypot(dx, dz);
            if (d < 0.35) {
              sp.carrying = true;
              sp.targetLog.carriedBySprite = true;
            } else {
              sp.x += (dx / d) * 2.4 * dt;
              sp.z += (dz / d) * 2.4 * dt;
            }
          }
        } else if (sp.targetLog && logs.includes(sp.targetLog)) {
          const d = Math.hypot(-sp.x, -sp.z);
          if (d < 0.75) {
            const idx = logs.indexOf(sp.targetLog);
            if (idx >= 0) {
              scene.remove(sp.targetLog.mesh);
              logs.splice(idx, 1);
            }
            sp.carrying = false;
            sp.targetLog = null;
            G.feedWoodToFire(1);
          } else {
            sp.x += (-sp.x / d) * 2.7 * dt;
            sp.z += (-sp.z / d) * 2.7 * dt;
            sp.targetLog.x = sp.x;
            sp.targetLog.z = sp.z;
            sp.targetLog.y = 0.55;
            sp.targetLog.mesh.position.set(sp.x, 0.55, sp.z);
          }
        } else {
          sp.carrying = false;
          sp.targetLog = null;
        }
        sp.mesh.position.set(sp.x, 0.38 + Math.sin(t * 6) * 0.06, sp.z);
      });

      if (!portal || portal.level === 0) {
        waveTimer -= dt;
        if (waveTimer <= 0) {
          waveTimer = Math.max(13, 24 - state.day * 1.2);
          G.spawnMonsterWave();
        }
      }
    }

    // 火焰與光圈更新
    const fScale = state.ignited ? (0.8 + (state.heat / 100) * 1.0) : 0.25;
    flameOuter.scale.set(fScale, fScale + Math.sin(t * 16) * 0.08, fScale);
    flameInner.scale.setScalar(fScale);
    fireLight.intensity = state.ignited ? (2.4 + (state.heat / 100) * 1.6) : 0.7;
    fireLight.distance = fireR * 2.4;

    lightRing.scale.setScalar(fireR / 5.0);
    if (portal && portal.level >= 1) {
      mistMesh.visible = false;
    } else {
      mistMesh.visible = true;
      mistMesh.scale.setScalar(fireR / 5.0);
    }

    // 據點與樹木 2D 標籤更新
    pois.forEach(poi => {
      if (!poi.unlocked) return;
      if (poi.animPart && poi.level >= 1) {
        poi.animPart.rotation.y += dt * 2.2;
        if (poi.id === 'lumberHut') poi.animPart.rotation.z += dt * 8;
      }
      const wx = poi.id === 'travelerNpc' ? state.traveler.x : poi.x;
      const wz = poi.id === 'travelerNpc' ? state.traveler.z : poi.z;
      const scr = projectToScreen(wx, 1.55, wz);
      if (scr.visible) {
        poi.tagEl.style.display = 'block';
        poi.tagEl.style.left = `${scr.x}px`;
        poi.tagEl.style.top = `${scr.y}px`;
        const isRuin = poi.level === 0;
        poi.tagEl.className = `world-tag ${isRuin ? 'ruin' : 'active'}`;
        poi.tagEl.textContent = isRuin ? `${poi.name} [廢棄·待修復]` : `${poi.name} Lv.${poi.level}`;
      } else {
        poi.tagEl.style.display = 'none';
      }
    });

    trees.forEach(tr => {
      if (tr.cooldown > 0) tr.cooldown = Math.max(0, tr.cooldown - dt);
      if (tr.shake > 0) tr.shake = Math.max(0, tr.shake - dt * 3.5);
      tr.cones.forEach((c, idx) => {
        c.rotation.z = Math.sin(t * 2 + tr.x) * 0.02 + Math.sin(tr.shake * 28) * 0.14 * tr.shake * (idx + 1) * 0.35;
      });

      if (tr.cooldown > 0) {
        const scr = projectToScreen(tr.x, 0.1, tr.z + 0.65);
        if (scr.visible) {
          tr.barEl.style.display = 'block';
          tr.barEl.style.left = `${scr.x}px`;
          tr.barEl.style.top = `${scr.y}px`;
          tr.fillEl.style.width = `${((tr.maxCooldown - tr.cooldown) / tr.maxCooldown) * 100}%`;
        } else {
          tr.barEl.style.display = 'none';
        }
      } else {
        tr.barEl.style.display = 'none';
      }
    });

    // 木頭、光矢、怪物與飄浮文字物理更新
    for (let i = logs.length - 1; i >= 0; i--) {
      const lg = logs[i];
      const inCursor = Math.hypot(lg.x - handInput.x, lg.z - handInput.z) <= grabR;
      lg.mesh.material = (inCursor || lg.grabbed) ? dropWoodHighlightMat : dropWoodMat;

      if (lg.grabbed) {
        lg.x += (handInput.x + lg.grabOffsetX - lg.x) * Math.min(1, dt * 24);
        lg.z += (handInput.z + lg.grabOffsetZ - lg.z) * Math.min(1, dt * 24);
        lg.y += (0.85 - lg.y) * Math.min(1, dt * 20);
        lg.mesh.position.set(lg.x, lg.y, lg.z);
        continue;
      }
      if (lg.carriedBySprite) continue;

      lg.x += lg.vx * dt;
      lg.y += lg.vy * dt;
      lg.z += lg.vz * dt;
      if (lg.y > 0.14) {
        lg.vy -= 9.8 * dt;
      } else {
        lg.y = 0.14;
        lg.vy = lg.vy < -0.6 ? -lg.vy * 0.25 : 0;
        lg.vx *= Math.pow(0.05, dt);
        lg.vz *= Math.pow(0.05, dt);
      }
      lg.mesh.position.set(lg.x, lg.y, lg.z);

      if (state.ignited && Math.hypot(lg.x, lg.z) <= 1.05 && lg.y <= 0.85) {
        scene.remove(lg.mesh);
        logs.splice(i, 1);
        G.feedWoodToFire(1);
      }
    }

    for (let i = arrows.length - 1; i >= 0; i--) {
      const ar = arrows[i];
      ar.x += ar.vx * dt;
      ar.z += ar.vz * dt;
      ar.life -= dt;
      ar.mesh.position.set(ar.x, ar.y, ar.z);
      let hit = false;
      for (let j = enemies.length - 1; j >= 0; j--) {
        if (Math.hypot(enemies[j].x - ar.x, enemies[j].z - ar.z) < 0.85) {
          G.damageEnemy(enemies[j], 3, '🏹 貫穿射擊 -3！');
          hit = true;
          break;
        }
      }
      if (hit || ar.life <= 0) {
        scene.remove(ar.mesh);
        arrows.splice(i, 1);
      }
    }

for (const en of [...enemies]) {
      if (!enemies.includes(en)) continue;
      en.wobble += dt * 7;

      if (en.grabbed) {
        en.x += (handInput.x + en.grabOffsetX - en.x) * Math.min(1, dt * 24);
        en.z += (handInput.z + en.grabOffsetZ - en.z) * Math.min(1, dt * 24);
        en.y += (1.05 - en.y) * Math.min(1, dt * 20);
        en.mesh.position.set(en.x, en.y, en.z);
        en.mesh.rotation.y += dt * 8;
        continue;
      }

      if (en.thrown) {
        en.x += en.vx * dt;
        en.y += en.vy * dt;
        en.z += en.vz * dt;
        en.vy -= 11.5 * dt;
        en.mesh.position.set(en.x, en.y, en.z);
        en.mesh.rotation.x += dt * 10;

        if (state.ignited && Math.hypot(en.x, en.z) <= 1.1 && en.y <= 1.2) {
          G.damageEnemy(en, 99, `🔥 篝火淨化！+${en.rewardSoul}🔮`);
          continue;
        }

        for (const other of [...enemies]) {
          if (other === en || !enemies.includes(other)) continue;
          if (Math.hypot(other.x - en.x, other.z - en.z) < 0.85) {
            G.damageEnemy(other, 2, '🎳 BODY COLLISION! -2');
            if (enemies.includes(en)) {
              G.damageEnemy(en, 2, '💥 連撞重擊 -2');
            }
            en.vx *= 0.4; en.vz *= 0.4;
            break;
          }
        }

        if (enemies.includes(en) && en.y <= en.baseH) {
          en.y = en.baseH;
          en.thrown = false;
          en.mesh.rotation.set(0, 0, 0);
          const impactSpd = Math.hypot(en.vx, en.vz);
          en.vx = 0; en.vy = 0; en.vz = 0;
          if (impactSpd > 2.2) {
            G.damageEnemy(en, 2, '💥 +20 TECHNIQUE! 摔落重擊 -2');
          }
        }
        continue;
      }

      const d = Math.hypot(en.x, en.z) || 1;
      en.x -= (en.x / d) * en.speed * dt;
      en.z -= (en.z / d) * en.speed * dt;
      en.y = en.baseH + Math.sin(en.wobble) * (en.flying ? 0.14 : 0.04);
      en.mesh.position.set(en.x, en.y, en.z);
      en.mesh.lookAt(0, en.y, 0);

      if (!en.flying) {
        let trapped = false;
        for (let p = pits.length - 1; p >= 0; p--) {
          const pit = pits[p];
          if (Math.hypot(en.x - pit.x, en.z - pit.z) <= pit.radius) {
            pit.charges--;
            G.damageEnemy(en, 99, `🕳️ 陷坑吞噬！+${en.rewardSoul}🔮`);
            if (pit.charges <= 0) {
              scene.remove(pit.mesh);
              pits.splice(p, 1);
            }
            trapped = true;
            break;
          }
        }
        if (trapped) continue;
      }

      if (d < 1.0) {
        scene.remove(en.mesh);
        const idx = enemies.indexOf(en);
        if (idx >= 0) enemies.splice(idx, 1);
        state.heat = Math.max(20, state.heat - 8);
        G.playSfx('hit');
        addLog(`⚠️ ${en.name} 吞噬了一部分營火熱度！`, 'danger');
        G.spawnFloatingText(0, 1.5, 0, '❄️ 熱度被吸走！', '#f87171');
      }
    }

    for (let i = floatLabels.length - 1; i >= 0; i--) {
      const fl = floatLabels[i];
      fl.y += 0.85 * dt;
      fl.life -= dt;
      const scr = projectToScreen(fl.x, fl.y, fl.z);
      if (scr.visible && fl.life > 0) {
        fl.el.style.left = `${scr.x}px`;
        fl.el.style.top = `${scr.y}px`;
        fl.el.style.opacity = String(Math.min(1, fl.life * 1.4));
      } else {
        fl.el.remove();
        floatLabels.splice(i, 1);
      }
    }

    // 定期刷新頂部 HUD 與熱度錶盤
    uiTimer += dt;
    if (uiTimer >= 0.15) {
      uiTimer = 0;
      const hutLv = pois.find(p => p.id === 'lumberHut')?.level || 0;
      document.getElementById('hud-day').textContent = `🕯️ 第 ${state.day} 天 · 永夜孤火`;
      document.getElementById('hud-wood').textContent = `🪵 ${Math.floor(state.wood)} (+${(hutLv * 0.6).toFixed(1)}/s)`;
      document.getElementById('hud-soul').textContent = `🔮 ${state.soul}`;
      document.getElementById('hud-radius').textContent = `🔥 ${fireR.toFixed(1)} cm`;
      const pct = Math.round(state.heat);
      document.getElementById('dial-pct').textContent = `${pct}%`;
      document.getElementById('dial-arc').setAttribute('stroke-dashoffset', String(220 - (220 * pct) / 100));
    }

    renderer.render(scene, camera);
    requestAnimationFrame(animate);
  }

  addLog('永夜籠罩桌面，點擊中央石圈點燃第一道火光……', 'event');
  renderUpgradeList();
  requestAnimationFrame(animate);
})(window.Game);