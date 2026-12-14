window.Game = window.Game || {};

(function (G) {
  const { state, camState, handInput, recordHandSample, getFireRadiusCm, getCursorGrabRadiusCm } = G;

  window.LeapBridge = {
    updateHand(wx, wy, wz, isPinching, gesture, handPose) {
      handInput.leapActive = true;
      handInput.lastLeapTime = performance.now();
      handInput.x = wx;
      handInput.y = Math.max(0.35, wy);
      handInput.z = wz;
      recordHandSample(handInput.x, handInput.y, handInput.z);

      if (handPose) {
        if (handPose.handedness) handInput.handedness = handPose.handedness;
        if (Array.isArray(handPose.fingerCurls) && handPose.fingerCurls.length === 5) {
          handInput.fingerCurls = handPose.fingerCurls;
        }
        if (typeof handPose.pitch === 'number') handInput.pitch = handPose.pitch;
        if (typeof handPose.roll === 'number') handInput.roll = handPose.roll;
        if (typeof handPose.yaw === 'number') handInput.yaw = handPose.yaw;
      }

      if (gesture && ['grab', 'bow', 'claw', 'pit'].includes(gesture) && state.tool !== gesture) {
        G.selectTool(gesture);
      }
      if (isPinching && !handInput.pinching) {
        handInput.pinching = true;
        G.handleHandPress();
      } else if (!isPinching && handInput.pinching) {
        handInput.pinching = false;
        G.handleHandRelease();
      }
      refreshLeapBadge();
    },
    setTool(toolName) {
      if (['grab', 'bow', 'claw', 'pit'].includes(toolName)) G.selectTool(toolName);
    },
    getState() {
      return {
        ignited: state.ignited,
        heat: state.heat,
        wood: Math.floor(state.wood),
        soul: state.soul,
        fireRadiusCm: getFireRadiusCm(),
        cursorGrabRadiusCm: getCursorGrabRadiusCm(),
        tool: state.tool
      };
    },
    disconnect() {
      handInput.leapActive = false;
      refreshLeapBadge();
    }
  };

  const leapBtn = document.getElementById('btn-leap-status');
  let leapWs = null;
  let leapWsConnected = false;

  function refreshLeapBadge() {
    if (handInput.leapActive) {
      leapBtn.textContent = '🟢 Leap Motion 追蹤中';
      leapBtn.classList.add('active');
    } else if (leapWsConnected) {
      leapBtn.textContent = '🟡 Leap 已連線（請伸手）';
      leapBtn.classList.add('active');
    } else {
      leapBtn.textContent = '🖐️ Leap 未連線（點此重連）';
      leapBtn.classList.remove('active');
    }
  }

  function connectLeapWebSocket() {
    if (leapWs && (leapWs.readyState === WebSocket.OPEN || leapWs.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const endpoints = [
      'ws://127.0.0.1:6437/v6.json',
      'ws://localhost:6437/v6.json',
      'ws://127.0.0.1:6438/v6.json',
      'ws://127.0.0.1:6439/v6.json',
      'ws://127.0.0.1:6437/v7.json',
      'ws://127.0.0.1:6437/',
      'ws://127.0.0.1:9739/connect'
    ];
    let epIndex = 0;

    function tryNextEndpoint() {
      if (epIndex >= endpoints.length) {
        leapWsConnected = false;
        refreshLeapBadge();
        setTimeout(connectLeapWebSocket, 4000);
        return;
      }
      const url = endpoints[epIndex++];
      try {
        const ws = new WebSocket(url);
        leapWs = ws;
        ws.onopen = () => {
          leapWsConnected = true;
          ws.send(JSON.stringify({ background: true }));
          ws.send(JSON.stringify({ enableGestures: true }));
          refreshLeapBadge();
          G.addLog(`🟢 已成功連線至本機 Leap Motion (${url})！`, 'event');
        };
        ws.onmessage = (event) => {
          try {
            const raw = JSON.parse(event.data);
            const frame = raw.tracking_frame || raw;
            if (!frame.hands || frame.hands.length === 0) return;
            const hand = frame.hands[0];
            const palm = hand.palmPosition || (hand.palm && hand.palm.position);
            if (!palm) return;

            const px = Array.isArray(palm) ? palm[0] : palm.x;
            const py = Array.isArray(palm) ? palm[1] : palm.y;
            const pz = Array.isArray(palm) ? palm[2] : palm.z;

            const scaleXZ = 0.14;
            const wx = camState.targetX + px * scaleXZ;
            const wz = camState.targetZ + pz * scaleXZ;
            const wy = Math.max(0.35, Math.min(3.5, (py - 70) * 0.012));

            const pinch = hand.pinchStrength ?? hand.pinch_strength ?? 0;
            const grab = hand.grabStrength ?? hand.grab_strength ?? 0;
            const isPinching = pinch > 0.72 || grab > 0.78;

            const dir = Array.isArray(hand.direction) ? hand.direction : [0, 0, -1];
            const pNorm = Array.isArray(hand.palmNormal) ? hand.palmNormal : [0, -1, 0];
            const pitch = Math.max(-0.55, Math.min(0.55, Math.asin(Math.max(-1, Math.min(1, dir[1])))));
            const roll = Math.max(-0.65, Math.min(0.65, -Math.asin(Math.max(-1, Math.min(1, pNorm[0])))));
            const yaw = Math.max(-0.7, Math.min(0.7, -Math.atan2(dir[0], -dir[2])));

            const fingerCurls = [0.1, 0.1, 0.1, 0.1, 0.1];
            let extendedCount = 0;
            if (Array.isArray(frame.pointables)) {
              const handPts = frame.pointables.filter(pt => pt.handId === hand.id);
              handPts.forEach((pt, idx) => {
                const fType = typeof pt.type === 'number' ? pt.type : idx;
                if (pt.extended) extendedCount++;
                if (fType >= 0 && fType < 5) {
                  if (Array.isArray(pt.direction)) {
                    const dot = pt.direction[0] * dir[0] + pt.direction[1] * dir[1] + pt.direction[2] * dir[2];
                    const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
                    fingerCurls[fType] = Math.max(0, Math.min(1, angle / 2.2));
                  } else {
                    fingerCurls[fType] = pt.extended ? 0.08 : 0.85;
                  }
                }
              });
            } else if (Array.isArray(hand.digits)) {
              hand.digits.forEach((dg, idx) => {
                if (dg.is_extended) extendedCount++;
                if (idx < 5) fingerCurls[idx] = dg.is_extended ? 0.08 : 0.85;
              });
            }

            let autoGesture = state.tool;
            if (!isPinching) {
              if (extendedCount === 1) autoGesture = 'bow';
              else if (extendedCount === 3) autoGesture = 'claw';
              else if (extendedCount >= 4) autoGesture = 'grab';
            }

            window.LeapBridge.updateHand(wx, wy, wz, isPinching, autoGesture, {
              handedness: hand.type === 'left' ? 'left' : 'right',
              fingerCurls, pitch, roll, yaw
            });
          } catch (_) {}
        };
        ws.onclose = () => {
          if (leapWsConnected) {
            leapWsConnected = false;
            handInput.leapActive = false;
            refreshLeapBadge();
            setTimeout(connectLeapWebSocket, 4000);
          } else {
            tryNextEndpoint();
          }
        };
        ws.onerror = () => {
          if (location.protocol === 'https:' && !window._leapHttpsWarned) {
            window._leapHttpsWarned = true;
            G.addLog('⚠️ 目前為 HTTPS 預覽網頁，瀏覽器會封鎖本機 ws://6437，請下載 HTML 到本機雙擊開啟！', 'danger');
          }
        };
      } catch (_) {
        tryNextEndpoint();
      }
    }

    tryNextEndpoint();
  }

  leapBtn.addEventListener('click', () => {
    if (!leapWsConnected) {
      connectLeapWebSocket();
      G.spawnFloatingText(handInput.x, 1.3, handInput.z, '🔄 嘗試連線 Leap Motion...', '#38bdf8');
    } else {
      window.LeapBridge.updateHand(handInput.x, 0.72, handInput.z, true, state.tool);
      G.spawnFloatingText(handInput.x, 1.3, handInput.z, '🖐️ Leap 捏合脈衝', '#fde047');
      setTimeout(() => {
        window.LeapBridge.updateHand(handInput.x, 1.35, handInput.z, false, state.tool);
      }, 240);
    }
  });

  connectLeapWebSocket();
  G.refreshLeapBadge = refreshLeapBadge;
})(window.Game);