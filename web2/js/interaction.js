window.Game = window.Game || {};

(function (G) {
  const {
    scene, camera, camState, syncCamera, renderer,
    raycaster, mouseNdc, groundPlane, hitPoint,
    state, pois, trees, logs, pits, arrows, enemies,
    flameInner, placePreviewRing,
    getFireRadiusCm, getCursorGrabRadiusCm
  } = G;

  const handInput = {
    x: 0, y: 1.4, z: 2.2,
    pinching: false,
    down: false,
    dragStartX: 0, dragStartZ: 0,
    leapActive: false,
    lastLeapTime: 0,
    handedness: 'right',
    fingerCurls: [0.15, 0.1, 0.1, 0.12, 0.15],
    pitch: 0, roll: 0, yaw: 0,
    carriedBuilding: null,
    history: []
  };

  function recordHandSample(x, y, z) {
    const now = performance.now();
    handInput.history.push({ t: now, x, y, z });
    while (handInput.history.length > 2 && now - handInput.history[0].t > 110) {
      handInput.history.shift();
    }
  }

  function getHandThrowVelocity() {
    if (handInput.history.length < 2) return { vx: 0, vy: 0, vz: 0, speed: 0 };
    const first = handInput.history[0];
    const last = handInput.history[handInput.history.length - 1];
    const dt = Math.max(0.016, (last.t - first.t) / 1000);
    const rawVx = (last.x - first.x) / dt;
    const rawVz = (last.z - first.z) / dt;
    const rawVy = (last.y - first.y) / dt;
    const speed = Math.hypot(rawVx, rawVz);
    if (speed < 1.2) return { vx: 0, vy: 0, vz: 0, speed: 0 };

    const maxSpd = 26;
    const scale = speed > maxSpd ? maxSpd / speed : 1.0;
    const vx = rawVx * scale;
    const vz = rawVz * scale;
    const vy = Math.min(8.5, Math.max(2.2, speed * 0.28 + Math.max(0, rawVy * 0.5)));
    return { vx, vy, vz, speed: Math.hypot(vx, vz) };
  }

  function canPlaceBuildingAt(poi, nx, nz) {
    if (Math.hypot(nx, nz) < 2.3 + poi.footprint) {
      return { valid: false, reason: '不能與中央營火重疊！' };
    }
    if (Math.hypot(nx, nz) > getFireRadiusCm() - 0.6) {
      return { valid: false, reason: '超出目前火光照亮範圍！' };
    }
    for (const other of pois) {
      if (other === poi || !other.unlocked) continue;
      const ox = other.id === 'travelerNpc' ? state.traveler.x : other.x;
      const oz = other.id === 'travelerNpc' ? state.traveler.z : other.z;
      if (Math.hypot(nx - ox, nz - oz) < poi.footprint + other.footprint) {
        return { valid: false, reason: `不能與【${other.name}】重疊！` };
      }
    }
    for (const tr of trees) {
      if (Math.hypot(nx - tr.x, nz - tr.z) < poi.footprint + 1.05) {
        return { valid: false, reason: '不能與常青松樹重疊！' };
      }
    }
    for (const pit of pits) {
      if (Math.hypot(nx - pit.x, nz - pit.z) < poi.footprint + 0.85) {
        return { valid: false, reason: '不能與陷坑陷阱重疊！' };
      }
    }
    return { valid: true, reason: '' };
  }

  function handleHandPress() {
    const hx = handInput.x;
    const hz = handInput.z;
    handInput.dragStartX = hx;
    handInput.dragStartZ = hz;
    handInput.history = [{ t: performance.now(), x: hx, y: handInput.y, z: hz }];

    if (!state.ignited && Math.hypot(hx, hz) <= 1.85) {
      state.ignited = true;
      state.heat = 20;
      flameInner.visible = true;
      G.playSfx('ignite');
      G.addLog('🔥 第一道火光燃起！照亮周圍 5.0 cm 安全桌面。', 'event');
      G.spawnFloatingText(0, 1.6, 0, '🔥 火光點燃！(5.0 cm)', '#fde68a');
      G.renderUpgradeList();
      return;
    }

    if (state.traveler.awake && Math.hypot(hx - state.traveler.x, hz - state.traveler.z) <= 1.0) {
      if (state.tutorialStep >= 1 && state.tutorialStep <= 4) {
        G.sayTraveler(G.TUTORIAL_STEPS[state.tutorialStep].bubble, 7);
      } else {
        G.sayTraveler('「繼續往迷霧深處探索並修復遠古傳送門吧！」', 6);
      }
      return;
    }

    if (state.ignited) {
      for (const tree of trees) {
        if (Math.hypot(hx - tree.x, hz - tree.z) <= 1.25) {
          if (tree.cooldown <= 0) {
            tree.cooldown = tree.maxCooldown;
            tree.shake = 1.0;
            G.playSfx('chop');
            const toCenter = Math.atan2(-tree.z, -tree.x);
            const count = Math.random() < 0.45 ? 2 : 1;
            for (let k = 0; k < count; k++) {
              const spread = (Math.random() - 0.5) * 1.1;
              const spd = 0.8 + Math.random() * 0.65;
              G.spawnWood(
                tree.x + Math.cos(toCenter + spread) * 0.55,
                tree.z + Math.sin(toCenter + spread) * 0.55,
                Math.cos(toCenter + spread) * spd,
                1.5 + Math.random() * 0.5,
                Math.sin(toCenter + spread) * spd
              );
            }
            if (state.tutorialStep === 1) G.setTutorialStep(2);
          }
          return;
        }
      }
    }

    if (state.tool === 'grab') {
      const grabR = getCursorGrabRadiusCm();

      let grabbedLogs = 0;
      logs.forEach(lg => {
        if (lg.carriedBySprite) return;
        if (Math.hypot(lg.x - hx, lg.z - hz) <= grabR) {
          lg.grabbed = true;
          lg.grabOffsetX = (lg.x - hx) * 0.35;
          lg.grabOffsetZ = (lg.z - hz) * 0.35;
          grabbedLogs++;
        }
      });
      if (grabbedLogs > 0) return;

      let grabbedEnemies = 0;
      enemies.forEach(en => {
        if (en.thrown) return;
        if (Math.hypot(en.x - hx, en.z - hz) <= grabR + 0.35) {
          if (en.grabbable) {
            en.grabbed = true;
            en.grabOffsetX = (en.x - hx) * 0.3;
            en.grabOffsetZ = (en.z - hz) * 0.3;
            grabbedEnemies++;
          } else {
            G.hitEnemiesAt(hx, hz, grabR + 0.4, 1, false);
            G.spawnFloatingText(en.x, 1.8, en.z, '🪨 太重抓不動！', '#fca5a5');
          }
        }
      });
      if (grabbedEnemies > 0) {
        G.spawnFloatingText(hx, 1.5, hz, `✊ 抓起 ${grabbedEnemies} 隻怪物（甩飛！）`, '#fde047');
        return;
      }

      for (const poi of pois) {
        if (!poi.unlocked || !poi.movable || poi.level < 1) continue;
        if (Math.hypot(hx - poi.x, hz - poi.z) <= poi.footprint) {
          handInput.carriedBuilding = poi;
          placePreviewRing.visible = true;
          placePreviewRing.position.set(poi.x, 0.05, poi.z);
          G.spawnFloatingText(poi.x, 1.9, poi.z, `🏗️ 搬移【${poi.name}】`, '#38bdf8');
          return;
        }
      }
    } else if (state.tool === 'claw') {
      G.playSfx('slash');
      G.hitEnemiesAt(hx, hz, 1.65, 2, false);
    } else if (state.tool === 'pit') {
      if (state.wood >= 3) {
        state.wood -= 3;
        const pitMesh = new THREE.Mesh(
          new THREE.RingGeometry(0.15, 0.85, 28),
          new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide })
        );
        pitMesh.rotation.x = -Math.PI / 2;
        pitMesh.position.set(hx, 0.04, hz);
        scene.add(pitMesh);
        pits.push({ mesh: pitMesh, x: hx, z: hz, charges: 3, radius: 0.85 });
        G.playSfx('build');
        G.addLog('🕳️ 配置了【陷坑陷阱】，可吞噬踏入的地面怪物！', 'event');
        G.spawnFloatingText(hx, 1.0, hz, '🕳️ 陷坑就緒 (3次)', '#38bdf8');
        if (state.tutorialStep === 4) G.setTutorialStep(5);
        G.renderUpgradeList();
      } else {
        G.spawnFloatingText(hx, 1.0, hz, '需要 3 🪵 建造陷坑', '#fca5a5');
      }
    }
  }

  function handleHandRelease() {
    const throwVel = getHandThrowVelocity();

    if (handInput.carriedBuilding) {
      const poi = handInput.carriedBuilding;
      handInput.carriedBuilding = null;
      placePreviewRing.visible = false;

      const check = canPlaceBuildingAt(poi, handInput.x, handInput.z);
      if (check.valid) {
        poi.x = handInput.x;
        poi.z = handInput.z;
        poi.meshRoot.position.set(poi.x, 0, poi.z);
        G.playSfx('build');
        G.addLog(`🏗️ 已將【${poi.name}】遷移至新位置！`, 'event');
        G.spawnFloatingText(poi.x, 1.8, poi.z, '✅ 安放完成！', '#4ade80');
      } else {
        poi.meshRoot.position.set(poi.x, 0, poi.z);
        G.playSfx('hit');
        G.spawnFloatingText(handInput.x, 1.8, handInput.z, `❌ ${check.reason}`, '#f87171');
      }
      return;
    }

    if (state.tool === 'grab') {
      logs.forEach(lg => {
        if (lg.grabbed) {
          lg.grabbed = false;
          lg.vx = throwVel.vx + (Math.random() - 0.5) * 0.45;
          lg.vz = throwVel.vz + (Math.random() - 0.5) * 0.45;
          lg.vy = throwVel.speed > 0.1 ? throwVel.vy : 0.4;
        }
      });

      enemies.forEach(en => {
        if (en.grabbed) {
          en.grabbed = false;
          en.thrown = true;
          if (throwVel.speed > 0.1) {
            en.vx = throwVel.vx * 1.15;
            en.vz = throwVel.vz * 1.15;
            en.vy = Math.max(2.6, throwVel.vy * 1.15);
          } else {
            en.vx = 0; en.vz = 0; en.vy = 0.5;
          }
        }
      });
    }

    if (state.tool === 'bow') {
      let dx = handInput.dragStartX - handInput.x;
      let dz = handInput.dragStartZ - handInput.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.35) {
        const d = Math.hypot(handInput.x, handInput.z) || 1;
        dx = handInput.x / d; dz = handInput.z / d;
      } else {
        dx /= dist; dz /= dist;
      }
      const arrowMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 0.9, 6),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8 })
      );
      arrowMesh.rotation.z = Math.PI / 2;
      arrowMesh.rotation.y = -Math.atan2(dz, dx);
      arrowMesh.position.set(handInput.dragStartX, 0.85, handInput.dragStartZ);
      scene.add(arrowMesh);
      arrows.push({
        mesh: arrowMesh,
        x: handInput.dragStartX, y: 0.85, z: handInput.dragStartZ,
        vx: dx * 18, vz: dz * 18, life: 1.5
      });
      G.playSfx('shoot');
    }
  }

  // 滑鼠指標事件
  let isPanningCam = false;
  let panLastScreenX = 0, panLastScreenY = 0;

  function updateMouseWorldPos(clientX, clientY) {
    if (handInput.leapActive && performance.now() - handInput.lastLeapTime < 1200) return;
    mouseNdc.x = (clientX / window.innerWidth) * 2 - 1;
    mouseNdc.y = -(clientY / window.innerHeight) * 2 + 1;
    raycaster.setFromCamera(mouseNdc, camera);
    if (raycaster.ray.intersectPlane(groundPlane, hitPoint)) {
      handInput.x = Math.max(-36, Math.min(36, hitPoint.x));
      handInput.z = Math.max(-36, Math.min(36, hitPoint.z));
      recordHandSample(handInput.x, handInput.y, handInput.z);
    }
  }

  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      isPanningCam = true;
      panLastScreenX = e.clientX;
      panLastScreenY = e.clientY;
      return;
    }

    updateMouseWorldPos(e.clientX, e.clientY);

    if (e.button === 2) {
      const grabR = getCursorGrabRadiusCm();
      let collected = 0;
      for (let i = logs.length - 1; i >= 0; i--) {
        if (Math.hypot(logs[i].x - handInput.x, logs[i].z - handInput.z) <= grabR) {
          scene.remove(logs[i].mesh);
          logs.splice(i, 1);
          collected++;
        }
      }
      if (collected > 0) {
        state.wood += collected;
        G.playSfx('chop');
        G.spawnFloatingText(handInput.x, 1.0, handInput.z, `+${collected} 🪵 入庫`, '#fde68a');
        G.renderUpgradeList();
      } else {
        isPanningCam = true;
        panLastScreenX = e.clientX;
        panLastScreenY = e.clientY;
      }
      return;
    }

    handInput.down = true;
    handInput.pinching = true;
    handleHandPress();
  });

  renderer.domElement.addEventListener('pointermove', (e) => {
    if (isPanningCam) {
      const dx = e.clientX - panLastScreenX;
      const dy = e.clientY - panLastScreenY;
      panLastScreenX = e.clientX;
      panLastScreenY = e.clientY;
      const panSpeed = camState.distance * 0.0014;
      camState.targetX = Math.max(-28, Math.min(28, camState.targetX - dx * panSpeed));
      camState.targetZ = Math.max(-28, Math.min(28, camState.targetZ - dy * panSpeed));
      syncCamera();
      return;
    }

    updateMouseWorldPos(e.clientX, e.clientY);

    if (handInput.down && state.tool === 'claw') {
      G.hitEnemiesAt(handInput.x, handInput.z, 1.45, 2, false);
    }
  });

  window.addEventListener('pointerup', () => {
    if (isPanningCam) { isPanningCam = false; return; }
    if (!handInput.down) return;
    handInput.down = false;
    handInput.pinching = false;
    handleHandRelease();
  });

  renderer.domElement.addEventListener('contextmenu', e => e.preventDefault());

  function selectTool(toolName) {
    state.tool = toolName;
    document.querySelectorAll('.tool-slot').forEach(el => {
      el.classList.toggle('selected', el.dataset.tool === toolName);
    });
  }
  document.querySelectorAll('.tool-slot').forEach(el => {
    el.addEventListener('click', () => selectTool(el.dataset.tool));
  });
  document.getElementById('btn-reset').addEventListener('click', () => location.reload());

  Object.assign(G, {
    handInput, recordHandSample, getHandThrowVelocity,
    canPlaceBuildingAt, handleHandPress, handleHandRelease, selectTool
  });
})(window.Game);