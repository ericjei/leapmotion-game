window.Game = window.Game || {};

(function (G) {
  const container = document.getElementById('canvas-container');
  const labelLayer = document.getElementById('label-layer');

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x09090d);
  scene.fog = new THREE.FogExp2(0x08080c, 0.018);

  const camera = new THREE.PerspectiveCamera(44, window.innerWidth / window.innerHeight, 0.5, 160);
  const camState = {
    targetX: 0,
    targetZ: 0,
    distance: 18.5,
    minDist: 10,
    maxDist: 38
  };

  function syncCamera() {
    camera.position.set(
      camState.targetX,
      camState.distance * 0.76,
      camState.targetZ + camState.distance * 0.68
    );
    camera.lookAt(camState.targetX, 0, camState.targetZ);
  }
  syncCamera();

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  container.appendChild(renderer.domElement);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // 光照系統
  const ambientLight = new THREE.AmbientLight(0x3a3e58, 0.72);
  scene.add(ambientLight);

  const handFillLight = new THREE.DirectionalLight(0xffedd5, 0.55);
  handFillLight.position.set(6, 18, 10);
  scene.add(handFillLight);

  const fireLight = new THREE.PointLight(0xff922b, 2.6, 14, 1.3);
  fireLight.position.set(0, 1.8, 0);
  fireLight.castShadow = true;
  fireLight.shadow.mapSize.width = 1024;
  fireLight.shadow.mapSize.height = 1024;
  scene.add(fireLight);

  // 80x80 cm 桌面荒野草地與網格刻度
  const tableMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(80, 80, 48, 48),
    new THREE.MeshStandardMaterial({ color: 0x3b3526, roughness: 0.92, metalness: 0.04 })
  );
  tableMesh.rotation.x = -Math.PI / 2;
  tableMesh.receiveShadow = true;
  scene.add(tableMesh);

  const gridHelper = new THREE.GridHelper(80, 80, 0x5c533c, 0x262219);
  gridHelper.position.y = 0.01;
  gridHelper.material.transparent = true;
  gridHelper.material.opacity = 0.25;
  scene.add(gridHelper);

  // 火光照射刻度環與濃黑迷霧環
  const lightRing = new THREE.Mesh(
    new THREE.RingGeometry(4.92, 5.05, 64),
    new THREE.MeshBasicMaterial({ color: 0xfbbf24, side: THREE.DoubleSide, transparent: true, opacity: 0.48 })
  );
  lightRing.rotation.x = -Math.PI / 2;
  lightRing.position.y = 0.03;
  scene.add(lightRing);

  const mistMesh = new THREE.Mesh(
    new THREE.RingGeometry(5.0, 55, 64, 4),
    new THREE.MeshBasicMaterial({ color: 0x050508, side: THREE.DoubleSide, transparent: true, opacity: 0.95 })
  );
  mistMesh.rotation.x = -Math.PI / 2;
  mistMesh.position.y = 0.08;
  scene.add(mistMesh);

  // 鏡頭快捷鍵與滾輪縮放
  const keysHeld = {};
  window.addEventListener('keydown', (e) => {
    keysHeld[e.key.toLowerCase()] = true;
    if (e.key === '1') G.selectTool('grab');
    if (e.key === '2') G.selectTool('bow');
    if (e.key === '3') G.selectTool('claw');
    if (e.key === '4') G.selectTool('pit');
    if (e.code === 'Space') {
      e.preventDefault();
      camState.targetX = 0;
      camState.targetZ = 0;
      syncCamera();
    }
  });
  window.addEventListener('keyup', (e) => {
    keysHeld[e.key.toLowerCase()] = false;
  });

  document.getElementById('btn-center-cam').addEventListener('click', () => {
    camState.targetX = 0;
    camState.targetZ = 0;
    syncCamera();
  });

  renderer.domElement.addEventListener('wheel', (e) => {
    e.preventDefault();
    camState.distance = Math.max(
      camState.minDist,
      Math.min(camState.maxDist, camState.distance + e.deltaY * 0.012)
    );
    syncCamera();
  }, { passive: false });

  // 3D 世界座標轉螢幕 2D 座標
  const projVec = new THREE.Vector3();
  function projectToScreen(wx, wy, wz) {
    projVec.set(wx, wy, wz);
    projVec.project(camera);
    return {
      x: (projVec.x * 0.5 + 0.5) * window.innerWidth,
      y: (-projVec.y * 0.5 + 0.5) * window.innerHeight,
      visible: projVec.z < 1
    };
  }

  Object.assign(G, {
    container, labelLayer, scene, camera, camState, syncCamera, renderer,
    fireLight, lightRing, mistMesh, keysHeld, projectToScreen,
    raycaster: new THREE.Raycaster(),
    mouseNdc: new THREE.Vector2(),
    groundPlane: new THREE.Plane(new THREE.Vector3(0, 1, 0), 0),
    hitPoint: new THREE.Vector3()
  });
})(window.Game);