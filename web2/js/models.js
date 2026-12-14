window.Game = window.Game || {};

(function (G) {
  const { scene, labelLayer, pois } = G;

  // 1. 中央石圈營火
  const campfireGroup = new THREE.Group();
  scene.add(campfireGroup);

  const stoneMat = new THREE.MeshStandardMaterial({ color: 0x6b7280, roughness: 0.85 });
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2;
    const st = new THREE.Mesh(new THREE.DodecahedronGeometry(0.24, 0), stoneMat);
    st.position.set(Math.cos(ang) * 0.92, 0.14, Math.sin(ang) * 0.92);
    st.castShadow = true; st.receiveShadow = true;
    campfireGroup.add(st);
  }

  const logWoodMat = new THREE.MeshStandardMaterial({ color: 0x5c3419, roughness: 0.9 });
  for (let i = 0; i < 3; i++) {
    const charLog = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 1.05, 7), logWoodMat);
    charLog.position.y = 0.14;
    charLog.rotation.z = Math.PI / 2;
    charLog.rotation.y = (i * Math.PI) / 3;
    campfireGroup.add(charLog);
  }

  const flameOuter = new THREE.Mesh(
    new THREE.ConeGeometry(0.45, 1.25, 7),
    new THREE.MeshBasicMaterial({ color: 0xf97316 })
  );
  flameOuter.position.y = 0.72;
  flameOuter.scale.setScalar(0.25);
  campfireGroup.add(flameOuter);

  const flameInner = new THREE.Mesh(
    new THREE.ConeGeometry(0.26, 0.78, 6),
    new THREE.MeshBasicMaterial({ color: 0xfef08a })
  );
  flameInner.position.y = 0.56;
  flameInner.visible = false;
  campfireGroup.add(flameInner);

  // 2. 15 棵外圍常青松樹
  const treeCoords = [
    [-6.2, -1.2], [6.4, -0.8], [-4.8, 5.2], [5.1, 4.9], [-8.8, -5.2],
    [9.5, -2.2], [-10.5, 2.5], [10.8, 6.2], [-3.2, -9.4], [4.5, -10.8],
    [-14.2, -8.5], [14.6, -9.2], [-15.8, 4.2], [16.4, 3.8], [7.8, 16.5]
  ];
  const trees = [];
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x5c3a21, roughness: 0.9 });
  const leafMats = [
    new THREE.MeshStandardMaterial({ color: 0x1e3a29, roughness: 0.85 }),
    new THREE.MeshStandardMaterial({ color: 0x274c35, roughness: 0.85 }),
    new THREE.MeshStandardMaterial({ color: 0x315e42, roughness: 0.85 })
  ];

  treeCoords.forEach(([tx, tz]) => {
    const grp = new THREE.Group();
    grp.position.set(tx, 0, tz);
    grp.scale.setScalar(0.9 + Math.random() * 0.28);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.24, 0.85, 7), trunkMat);
    trunk.position.y = 0.42;
    trunk.castShadow = true;
    grp.add(trunk);

    const cones = [];
    for (let layer = 0; layer < 3; layer++) {
      const cone = new THREE.Mesh(
        new THREE.ConeGeometry(0.95 - layer * 0.22, 1.05 - layer * 0.14, 7),
        leafMats[layer]
      );
      cone.position.y = 1.05 + layer * 0.62;
      cone.castShadow = true;
      grp.add(cone);
      cones.push(cone);
    }
    scene.add(grp);

    const barEl = document.createElement('div');
    barEl.className = 'tree-cd-bar';
    barEl.style.display = 'none';
    const fillEl = document.createElement('div');
    fillEl.className = 'tree-cd-fill';
    barEl.appendChild(fillEl);
    labelLayer.appendChild(barEl);

    trees.push({
      x: tx, z: tz, group: grp, cones,
      cooldown: 0, maxCooldown: 1.6, shake: 0,
      barEl, fillEl
    });
  });

  // 3. 旅人小人 3D 模型
  const travelerGroup = new THREE.Group();
  travelerGroup.position.set(G.state.traveler.x, 0, G.state.traveler.z);
  travelerGroup.visible = false;
  scene.add(travelerGroup);

  const cloakMesh = new THREE.Mesh(
    new THREE.ConeGeometry(0.38, 0.82, 8),
    new THREE.MeshStandardMaterial({ color: 0x475569, roughness: 0.85 })
  );
  cloakMesh.position.y = 0.41;
  cloakMesh.castShadow = true;
  travelerGroup.add(cloakMesh);

  const scarfMesh = new THREE.Mesh(
    new THREE.TorusGeometry(0.24, 0.07, 6, 12),
    new THREE.MeshStandardMaterial({ color: 0xdc2626 })
  );
  scarfMesh.rotation.x = Math.PI / 2;
  scarfMesh.position.y = 0.78;
  travelerGroup.add(scarfMesh);

  const headMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.28, 12, 12),
    new THREE.MeshStandardMaterial({ color: 0xfde68a })
  );
  headMesh.position.y = 1.02;
  headMesh.castShadow = true;
  travelerGroup.add(headMesh);

  const hatMesh = new THREE.Mesh(
    new THREE.ConeGeometry(0.34, 0.45, 8),
    new THREE.MeshStandardMaterial({ color: 0x78350f })
  );
  hatMesh.position.y = 1.36;
  travelerGroup.add(hatMesh);

  // 4. 五座專屬建築的雙形態（Lv.0 廢棄遺跡 vs Lv.1+ 修復完整建築）
  function createBuildingMeshes(poi) {
    const root = new THREE.Group();
    root.position.set(poi.x, 0, poi.z);
    root.visible = false;
    scene.add(root);

    const ruinGrp = new THREE.Group();
    const activeGrp = new THREE.Group();
    root.add(ruinGrp, activeGrp);
    activeGrp.visible = false;

    const rotWoodMat = new THREE.MeshStandardMaterial({ color: 0x44403c, roughness: 0.95 });
    const rustIronMat = new THREE.MeshStandardMaterial({ color: 0x52525b, roughness: 0.8, metalness: 0.5 });
    const mossStoneMat = new THREE.MeshStandardMaterial({ color: 0x3f4e3c, roughness: 0.95 });
    const webMat = new THREE.MeshBasicMaterial({ color: 0xe5e7eb, wireframe: true, transparent: true, opacity: 0.35 });

    let animPart = null;

    if (poi.id === 'lumberHut') {
      const base = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.95, 1.3), rotWoodMat);
      base.position.y = 0.47; base.rotation.y = 0.08;
      const brokenRoof = new THREE.Mesh(new THREE.ConeGeometry(1.2, 0.7, 4), rotWoodMat);
      brokenRoof.position.set(0.15, 1.1, 0); brokenRoof.rotation.set(0.15, Math.PI / 4, -0.24);
      const web = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 1.2), webMat);
      web.position.set(0, 0.8, 0.7);
      ruinGrp.add(base, brokenRoof, web);

      const aBase = new THREE.Mesh(new THREE.BoxGeometry(1.55, 1.05, 1.35), new THREE.MeshStandardMaterial({ color: 0x92400e }));
      aBase.position.y = 0.52; aBase.castShadow = true;
      const aRoof = new THREE.Mesh(new THREE.ConeGeometry(1.28, 0.8, 4), new THREE.MeshStandardMaterial({ color: 0xb91c1c }));
      aRoof.position.y = 1.42; aRoof.rotation.y = Math.PI / 4; aRoof.castShadow = true;
      const win = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.36, 0.08), new THREE.MeshBasicMaterial({ color: 0xfef08a }));
      win.position.set(0, 0.55, 0.68);
      const saw = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.36, 0.05, 12), new THREE.MeshStandardMaterial({ color: 0xd1d5db, metalness: 0.8 }));
      saw.rotation.x = Math.PI / 2; saw.position.set(0.95, 0.42, 0.2);
      animPart = saw;
      activeGrp.add(aBase, aRoof, win, saw);

    } else if (poi.id === 'stokerRack') {
      const rail1 = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.14, 0.45), rotWoodMat);
      rail1.position.set(-0.2, 0.35, 0); rail1.rotation.z = -0.35;
      const hopper = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.25, 0.6, 6), rustIronMat);
      hopper.position.set(0.4, 0.3, 0.2); hopper.rotation.z = 0.55;
      ruinGrp.add(rail1, hopper);

      const chute = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.16, 0.52), new THREE.MeshStandardMaterial({ color: 0xb45309, metalness: 0.6 }));
      chute.position.y = 0.52; chute.rotation.z = -0.22; chute.castShadow = true;
      const gear = new THREE.Mesh(new THREE.TorusGeometry(0.34, 0.08, 6, 10), new THREE.MeshStandardMaterial({ color: 0xfbbf24, metalness: 0.75 }));
      gear.position.set(0, 0.42, 0.32);
      const emberSlot = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.25, 0.45), new THREE.MeshBasicMaterial({ color: 0xf97316 }));
      emberSlot.position.set(-0.6, 0.22, 0);
      animPart = gear;
      activeGrp.add(chute, gear, emberSlot);

    } else if (poi.id === 'spriteShrine') {
      for (let k = 0; k < 3; k++) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.32, 1.15, 0.32), mossStoneMat);
        const a = (k / 3) * Math.PI * 2;
        pillar.position.set(Math.cos(a) * 0.65, 0.45, Math.sin(a) * 0.65);
        pillar.rotation.set(0.35, a, 0.42);
        ruinGrp.add(pillar);
      }
      for (let k = 0; k < 3; k++) {
        const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.3, 1.25, 0.3), new THREE.MeshStandardMaterial({ color: 0x64748b }));
        const a = (k / 3) * Math.PI * 2;
        pillar.position.set(Math.cos(a) * 0.72, 0.62, Math.sin(a) * 0.72);
        pillar.castShadow = true;
        activeGrp.add(pillar);
      }
      const crystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.36, 0), new THREE.MeshBasicMaterial({ color: 0x34d399 }));
      crystal.position.y = 1.25;
      animPart = crystal;
      activeGrp.add(crystal);

    } else if (poi.id === 'alchemyEngine') {
      const boiler = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.62, 0.9, 10), rustIronMat);
      boiler.position.y = 0.45; boiler.rotation.x = 0.18;
      const bentPipe = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.08, 6, 12, Math.PI), rustIronMat);
      bentPipe.position.set(0.3, 0.95, 0); bentPipe.rotation.z = 0.5;
      ruinGrp.add(boiler, bentPipe);

      const aBoiler = new THREE.Mesh(new THREE.CylinderGeometry(0.55, 0.65, 1.05, 12), new THREE.MeshStandardMaterial({ color: 0xd97706, metalness: 0.7 }));
      aBoiler.position.y = 0.52; aBoiler.castShadow = true;
      const vat = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.7, 10), new THREE.MeshBasicMaterial({ color: 0x4ade80 }));
      vat.position.set(0, 1.25, 0);
      const coilRing = new THREE.Mesh(new THREE.TorusGeometry(0.62, 0.06, 8, 20), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
      coilRing.rotation.x = Math.PI / 2; coilRing.position.y = 1.45;
      animPart = coilRing;
      activeGrp.add(aBoiler, vat, coilRing);

    } else if (poi.id === 'ancientPortal') {
      const leftP = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.75, 0.45), new THREE.MeshStandardMaterial({ color: 0x1e1b4b }));
      leftP.position.set(-0.95, 0.87, 0);
      const rightP = new THREE.Mesh(new THREE.BoxGeometry(0.45, 1.05, 0.45), new THREE.MeshStandardMaterial({ color: 0x1e1b4b }));
      rightP.position.set(0.95, 0.52, 0); rightP.rotation.z = -0.14;
      ruinGrp.add(leftP, rightP);

      const obsMat = new THREE.MeshStandardMaterial({ color: 0x312e81, metalness: 0.5 });
      const aLeft = new THREE.Mesh(new THREE.BoxGeometry(0.46, 2.2, 0.46), obsMat);
      aLeft.position.set(-0.95, 1.1, 0);
      const aRight = new THREE.Mesh(new THREE.BoxGeometry(0.46, 2.2, 0.46), obsMat);
      aRight.position.set(0.95, 1.1, 0);
      const aTop = new THREE.Mesh(new THREE.BoxGeometry(2.45, 0.42, 0.52), obsMat);
      aTop.position.set(0, 2.3, 0);
      const vortex = new THREE.Mesh(
        new THREE.CircleGeometry(0.88, 24),
        new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.72 })
      );
      vortex.position.set(0, 1.15, 0);
      animPart = vortex;
      activeGrp.add(aLeft, aRight, aTop, vortex);
    }

    const tagEl = document.createElement('div');
    tagEl.className = 'world-tag ruin';
    tagEl.style.display = 'none';
    labelLayer.appendChild(tagEl);

    poi.meshRoot = root;
    poi.ruinGrp = ruinGrp;
    poi.activeGrp = activeGrp;
    poi.animPart = animPart;
    poi.tagEl = tagEl;
  }

  pois.forEach(p => {
    if (p.id !== 'travelerNpc') {
      createBuildingMeshes(p);
    } else {
      const tagEl = document.createElement('div');
      tagEl.className = 'world-tag active';
      tagEl.style.display = 'none';
      labelLayer.appendChild(tagEl);
      p.tagEl = tagEl;
    }
  });

  const bubbleEl = document.createElement('div');
  bubbleEl.className = 'npc-bubble';
  bubbleEl.style.display = 'none';
  labelLayer.appendChild(bubbleEl);

  // 5. 擬真皮膚 3D 虛擬手掌（程序化皮膚紋理 + 指甲 + 三節關節骨架 + 手腕前臂）
  function createRealisticSkinTextures() {
    const size = 256;
    const colorCanvas = document.createElement('canvas');
    colorCanvas.width = size; colorCanvas.height = size;
    const ctx = colorCanvas.getContext('2d');

    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#efc2a4');
    grad.addColorStop(0.5, '#e6ae8b');
    grad.addColorStop(1, '#d99874');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 2400; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const r = 0.6 + Math.random() * 1.8;
      ctx.fillStyle = i % 3 === 0
        ? 'rgba(210, 118, 98, 0.08)'
        : (i % 3 === 1 ? 'rgba(255, 226, 204, 0.09)' : 'rgba(176, 114, 82, 0.07)');
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.strokeStyle = 'rgba(165, 102, 74, 0.16)';
    ctx.lineWidth = 1.2;
    for (let row = 36; row < size; row += 48) {
      ctx.beginPath();
      ctx.moveTo(0, row);
      ctx.bezierCurveTo(size * 0.33, row + 3, size * 0.66, row - 3, size, row + 1);
      ctx.stroke();
    }

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size; bumpCanvas.height = size;
    const bctx = bumpCanvas.getContext('2d');
    bctx.fillStyle = '#808080';
    bctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 4500; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const shade = Math.random() > 0.5 ? 142 : 112;
      bctx.fillStyle = `rgb(${shade},${shade},${shade})`;
      bctx.fillRect(x, y, 1.5, 1.5);
    }
    bctx.strokeStyle = 'rgba(90, 90, 90, 0.35)';
    bctx.lineWidth = 1.4;
    for (let row = 36; row < size; row += 48) {
      bctx.beginPath();
      bctx.moveTo(0, row);
      bctx.lineTo(size, row);
      bctx.stroke();
    }

    const map = new THREE.CanvasTexture(colorCanvas);
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
    return { map, bumpMap };
  }

  const skinTex = createRealisticSkinTextures();
  const skinMat = new THREE.MeshStandardMaterial({
    map: skinTex.map, bumpMap: skinTex.bumpMap, bumpScale: 0.008,
    color: 0xffffff, emissive: 0x3b180c, emissiveIntensity: 0.28,
    roughness: 0.56, metalness: 0.02, transparent: true, opacity: 0.93
  });
  const knuckleMat = new THREE.MeshStandardMaterial({
    map: skinTex.map, bumpMap: skinTex.bumpMap, bumpScale: 0.006,
    color: 0xf4baa0, emissive: 0x451a0c, emissiveIntensity: 0.3,
    roughness: 0.52, transparent: true, opacity: 0.93
  });
  const nailMat = new THREE.MeshStandardMaterial({
    color: 0xfbe2d8, emissive: 0x3a1c16, emissiveIntensity: 0.15,
    roughness: 0.22, metalness: 0.05, transparent: true, opacity: 0.95
  });

  const handGroup = new THREE.Group();
  handGroup.position.set(0, 1.4, 2.2);
  scene.add(handGroup);

  const handRigRoot = new THREE.Group();
  handGroup.add(handRigRoot);

  const palmShape = new THREE.Shape();
  palmShape.moveTo(-0.20, -0.32);
  palmShape.lineTo(0.20, -0.32);
  palmShape.quadraticCurveTo(0.28, -0.05, 0.27, 0.24);
  palmShape.quadraticCurveTo(0.0, 0.30, -0.27, 0.22);
  palmShape.quadraticCurveTo(-0.31, -0.06, -0.20, -0.32);

  const palmGeo = new THREE.ExtrudeGeometry(palmShape, {
    depth: 0.11, bevelEnabled: true, bevelSegments: 4, steps: 1, bevelSize: 0.045, bevelThickness: 0.045
  });
  palmGeo.rotateX(Math.PI / 2);
  palmGeo.translate(0, 0.055, 0);
  const palmMesh = new THREE.Mesh(palmGeo, skinMat);
  palmMesh.castShadow = true;
  handRigRoot.add(palmMesh);

  const thenarPad = new THREE.Mesh(new THREE.SphereGeometry(0.145, 14, 12), skinMat);
  thenarPad.scale.set(0.95, 0.58, 1.35);
  thenarPad.position.set(-0.15, -0.045, 0.08);
  thenarPad.rotation.y = 0.35;
  handRigRoot.add(thenarPad);

  const wristJoint = new THREE.Mesh(new THREE.SphereGeometry(0.18, 14, 12), skinMat);
  wristJoint.scale.set(1.18, 0.62, 1.0);
  wristJoint.position.set(0, 0.0, 0.34);
  handRigRoot.add(wristJoint);

  const forearmMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.175, 0.205, 0.68, 16), skinMat);
  forearmMesh.rotation.x = Math.PI / 2;
  forearmMesh.scale.set(1.18, 1.0, 0.64);
  forearmMesh.position.set(0, 0.01, 0.66);
  forearmMesh.castShadow = true;
  handRigRoot.add(forearmMesh);

  function createArticulatedFinger(spec) {
    const mcpPivot = new THREE.Group();
    mcpPivot.position.set(spec.x, spec.y, spec.z);
    mcpPivot.rotation.set(spec.basePitch || 0, spec.splay || 0, spec.roll || 0);

    mcpPivot.add(new THREE.Mesh(new THREE.SphereGeometry(spec.r0 * 1.06, 12, 10), knuckleMat));

    const seg1 = new THREE.Mesh(new THREE.CylinderGeometry(spec.r1, spec.r0, spec.l1, 12), skinMat);
    seg1.rotation.x = -Math.PI / 2;
    seg1.position.z = -spec.l1 * 0.5;
    seg1.castShadow = true;
    mcpPivot.add(seg1);

    const pipPivot = new THREE.Group();
    pipPivot.position.set(0, 0, -spec.l1);
    mcpPivot.add(pipPivot);
    pipPivot.add(new THREE.Mesh(new THREE.SphereGeometry(spec.r1 * 1.04, 12, 10), knuckleMat));

    const seg2 = new THREE.Mesh(new THREE.CylinderGeometry(spec.r2, spec.r1, spec.l2, 12), skinMat);
    seg2.rotation.x = -Math.PI / 2;
    seg2.position.z = -spec.l2 * 0.5;
    seg2.castShadow = true;
    pipPivot.add(seg2);

    const dipPivot = new THREE.Group();
    dipPivot.position.set(0, 0, -spec.l2);
    pipPivot.add(dipPivot);
    dipPivot.add(new THREE.Mesh(new THREE.SphereGeometry(spec.r2 * 1.03, 12, 10), knuckleMat));

    const seg3 = new THREE.Mesh(new THREE.CylinderGeometry(spec.r3, spec.r2, spec.l3, 12), skinMat);
    seg3.rotation.x = -Math.PI / 2;
    seg3.position.z = -spec.l3 * 0.5;
    seg3.castShadow = true;
    dipPivot.add(seg3);

    const tipCap = new THREE.Mesh(new THREE.SphereGeometry(spec.r3, 12, 10), skinMat);
    tipCap.scale.set(1.0, 0.85, 1.15);
    tipCap.position.set(0, 0, -spec.l3);
    dipPivot.add(tipCap);

    const nail = new THREE.Mesh(new THREE.SphereGeometry(spec.r3 * 0.88, 10, 8), nailMat);
    nail.scale.set(0.92, 0.26, 1.35);
    nail.position.set(0, spec.r3 * 0.72, -spec.l3 * 0.76);
    dipPivot.add(nail);

    handRigRoot.add(mcpPivot);
    return { mcpPivot, pipPivot, dipPivot, isThumb: !!spec.isThumb, baseSplay: spec.splay || 0 };
  }

  const fingerSpecs = [
    { isThumb: true,  x: -0.27, y: -0.035, z: 0.06,  splay: 0.68, roll: 0.42, basePitch: -0.10, l1: 0.16, l2: 0.14, l3: 0.12, r0: 0.056, r1: 0.050, r2: 0.045, r3: 0.040 },
    { isThumb: false, x: -0.21, y:  0.005, z: -0.25, splay:  0.07, l1: 0.21, l2: 0.15, l3: 0.12, r0: 0.048, r1: 0.042, r2: 0.037, r3: 0.032 },
    { isThumb: false, x: -0.07, y:  0.012, z: -0.27, splay:  0.01, l1: 0.23, l2: 0.17, l3: 0.13, r0: 0.050, r1: 0.044, r2: 0.039, r3: 0.033 },
    { isThumb: false, x:  0.07, y:  0.008, z: -0.26, splay: -0.04, l1: 0.21, l2: 0.16, l3: 0.12, r0: 0.047, r1: 0.041, r2: 0.036, r3: 0.031 },
    { isThumb: false, x:  0.20, y: -0.005, z: -0.22, splay: -0.11, l1: 0.17, l2: 0.12, l3: 0.10, r0: 0.041, r1: 0.035, r2: 0.031, r3: 0.027 }
  ];
  const fingerRigs = fingerSpecs.map(createArticulatedFinger);

  // 準星抓取光圈與建築放置預覽圈
  const cursorRingMat = new THREE.MeshBasicMaterial({ color: 0xfde047, side: THREE.DoubleSide, transparent: true, opacity: 0.7 });
  const cursorRing = new THREE.Mesh(new THREE.RingGeometry(0.76, 0.85, 48), cursorRingMat);
  cursorRing.rotation.x = -Math.PI / 2;
  cursorRing.position.y = 0.04;
  scene.add(cursorRing);

  const placePreviewMat = new THREE.MeshBasicMaterial({ color: 0x4ade80, side: THREE.DoubleSide, transparent: true, opacity: 0.75 });
  const placePreviewRing = new THREE.Mesh(new THREE.RingGeometry(1.25, 1.42, 48), placePreviewMat);
  placePreviewRing.rotation.x = -Math.PI / 2;
  placePreviewRing.position.y = 0.05;
  placePreviewRing.visible = false;
  scene.add(placePreviewRing);

  Object.assign(G, {
    campfireGroup, flameOuter, flameInner, trees, travelerGroup, bubbleEl,
    handGroup, handRigRoot, fingerRigs, cursorRing, cursorRingMat, placePreviewRing, placePreviewMat
  });
})(window.Game);