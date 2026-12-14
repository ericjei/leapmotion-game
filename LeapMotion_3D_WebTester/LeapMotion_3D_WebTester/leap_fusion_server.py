"""
LeapC + MediaPipe Dual-Thread Sensor Fusion WebSocket Server (ws://127.0.0.1:6437)
Compatible with web/campfire.html, web/index.html, and web/test.html (LeapJS v6.json).

Features:
  1. Pure ctypes LeapC.dll bindings with auto-discovery and BackgroundFrames + Images policies
     plus LeapSaveConfigValue(background_app_mode=2, images_mode=2).
  2. Fisheye undistortion (via LeapC 64x64 distortion matrix) + CLAHE contrast enhancement
     on mono IR frames, feeding a dedicated MediaPipe HandLandmarker worker thread.
  3. Sensor fusion & One-Euro anti-jitter filtering:
     - 3D (X, Y, Z) anchored to LeapC; smoothly falls back to MediaPipe 3D unprojection when
       LeapC confidence < 0.45 or LeapC tracking drops out.
     - Weighted fusion of pinchStrength, grabStrength, and 5-finger curl/extension.
     - Outputs LeapJS v6.json frames over ws://127.0.0.1:6437.
  4. Real-time OpenCV comparison monitor drawing Green (LeapC native) and Cyan (MediaPipe)
     skeletons overlaid on the undistorted IR image.
"""

from __future__ import annotations

import argparse
import asyncio
from collections import deque
import ctypes
from dataclasses import dataclass, field
import json
import math
from pathlib import Path
import threading
import time
from typing import Any, Optional
import urllib.request

import cv2
import mediapipe as mp
from mediapipe.tasks.python import vision
from mediapipe.tasks.python.core import base_options
import numpy as np
import websockets

import leapc_ctypes as lc


# =============================================================================
# Configuration Constants
# =============================================================================

BASE_DIR = Path(__file__).resolve().parent
MODEL_PATH = BASE_DIR / "models" / "hand_landmarker.task"
MODEL_URL = (
    "https://storage.googleapis.com/mediapipe-models/"
    "hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task"
)

WS_HOST = "127.0.0.1"
WS_PORT = 6437

OUT_SIZE = 512            # Rectilinear square image size for MediaPipe & OpenCV monitor
FOV_TAN = 2.0             # Half-FOV tangent range [-2.0, +2.0] (~127 deg)
CONF_FALLBACK_THRESH = 0.45
PINCH_LEAP_WEIGHT = 0.60
PINCH_MP_WEIGHT = 0.40
CURL_LEAP_WEIGHT = 0.60
CURL_MP_WEIGHT = 0.40

FINGER_LANDMARK_INDICES = [
    (1, 2, 3, 4),      # 0: Thumb
    (5, 6, 7, 8),      # 1: Index
    (9, 10, 11, 12),   # 2: Middle
    (13, 14, 15, 16),  # 3: Ring
    (17, 18, 19, 20),  # 4: Pinky
]

HAND_CONNECTIONS = [
    (0, 1), (1, 2), (2, 3), (3, 4),
    (0, 5), (5, 6), (6, 7), (7, 8),
    (5, 9), (9, 10), (10, 11), (11, 12),
    (9, 13), (13, 14), (14, 15), (15, 16),
    (13, 17), (0, 17), (17, 18), (18, 19), (19, 20),
]


# =============================================================================
# One-Euro Anti-Jitter Filter
# =============================================================================

class OneEuroFilter:
    """Adaptive low-pass filter: suppresses micro-jitter at rest, low lag on fast motion."""

    def __init__(self, min_cutoff: float = 1.6, beta: float = 0.025, d_cutoff: float = 1.0):
        self.min_cutoff = min_cutoff
        self.beta = beta
        self.d_cutoff = d_cutoff
        self._x_prev: Optional[np.ndarray] = None
        self._dx_prev: Optional[np.ndarray] = None
        self._t_prev: Optional[float] = None

    @staticmethod
    def _alpha(cutoff: float, dt: float) -> float:
        tau = 1.0 / (2.0 * math.pi * max(cutoff, 1e-4))
        return 1.0 / (1.0 + tau / max(dt, 1e-4))

    def reset(self) -> None:
        self._x_prev = None
        self._dx_prev = None
        self._t_prev = None

    def filter(self, value: np.ndarray, timestamp: float) -> np.ndarray:
        x = np.asarray(value, dtype=np.float64)
        if self._x_prev is None or self._t_prev is None:
            self._x_prev = x.copy()
            self._dx_prev = np.zeros_like(x)
            self._t_prev = timestamp
            return x

        dt = max(1e-4, min(0.2, timestamp - self._t_prev))
        self._t_prev = timestamp

        dx = (x - self._x_prev) / dt
        a_d = self._alpha(self.d_cutoff, dt)
        dx_hat = a_d * dx + (1.0 - a_d) * self._dx_prev

        speed = float(np.linalg.norm(dx_hat))
        cutoff = self.min_cutoff + self.beta * speed
        a = self._alpha(cutoff, dt)
        x_hat = a * x + (1.0 - a) * self._x_prev

        self._x_prev = x_hat
        self._dx_prev = dx_hat
        return x_hat


# =============================================================================
# Data Snapshots
# =============================================================================

@dataclass
class LeapHandSnapshot:
    hand_id: int
    hand_type: str  # "left" or "right"
    confidence: float
    visible_time_sec: float
    pinch_distance: float
    pinch_strength: float
    grab_strength: float
    palm_pos: np.ndarray            # (3,) mm
    stabilized_palm_pos: np.ndarray # (3,) mm
    palm_vel: np.ndarray            # (3,) mm/s
    palm_normal: np.ndarray         # (3,)
    palm_dir: np.ndarray            # (3,)
    palm_width: float
    digits_joints: list[np.ndarray] # 5 x (5, 3): [carp, mcp, pip, dip, tip]
    digits_extended: list[bool]
    digits_curl: list[float]
    digits_width: list[float]
    wrist_pos: np.ndarray           # (3,)
    elbow_pos: np.ndarray           # (3,)
    arm_width: float


@dataclass
class MediaPipeHandSnapshot:
    handedness: str
    score: float
    landmarks_2d: np.ndarray        # (21, 2) normalized [0..1] in undistorted image
    world_landmarks_mm: np.ndarray  # (21, 3) metric relative coordinates in mm
    palm_2d: np.ndarray             # (2,)
    palm_tan_size: float
    pinch_strength: float
    grab_strength: float
    curls: list[float]              # 5 values in [0, 1]
    extended: list[bool]


@dataclass
class FusedHandState:
    hand_id: int
    hand_type: str
    source_mode: str                # "LeapC" | "Fused" | "MediaPipe"
    confidence: float
    leap_confidence: float
    mp_score: float
    palm_pos: np.ndarray
    stabilized_palm_pos: np.ndarray
    palm_vel: np.ndarray
    palm_normal: np.ndarray
    palm_dir: np.ndarray
    pinch_strength: float
    leap_pinch: float
    mp_pinch: float
    grab_strength: float
    curls: list[float]
    extended: list[bool]
    digits_joints: list[np.ndarray] # 5 x (5, 3)
    digits_width: list[float]
    wrist_pos: np.ndarray
    elbow_pos: np.ndarray
    arm_width: float
    visible_time_sec: float


# =============================================================================
# Fisheye Undistortion, CLAHE & 3D <-> 2D Projection
# =============================================================================

class UndistortCalibrator:
    """Handles LeapC distortion_matrix remapping, CLAHE enhancement, and 3D<->2D math."""

    def __init__(self, out_size: int = OUT_SIZE, fov_tan: float = FOV_TAN):
        self.out_size = out_size
        self.fov_tan = fov_tan
        self.matrix_version: int = 0
        self.raw_w: int = 0
        self.raw_h: int = 0
        self.x_scale: float = 0.125
        self.y_scale: float = 0.125
        self.x_offset: float = 0.5
        self.y_offset: float = 0.5
        self.ext_cam_to_world = np.eye(4, dtype=np.float64)
        self.ext_cam_to_world[0, 3] = -20.0
        self.ext_world_to_cam = np.linalg.inv(self.ext_cam_to_world)
        self.map_x: Optional[np.ndarray] = None
        self.map_y: Optional[np.ndarray] = None
        self.clahe = cv2.createCLAHE(clipLimit=2.5, tileGridSize=(8, 8))

    def update_calibration(
        self,
        matrix_version: int,
        raw_w: int,
        raw_h: int,
        x_scale: float,
        y_scale: float,
        x_offset: float,
        y_offset: float,
        dm_64x64: np.ndarray,
        extrinsic_col_major: Optional[np.ndarray] = None,
    ) -> None:
        if (
            matrix_version == self.matrix_version
            and raw_w == self.raw_w
            and raw_h == self.raw_h
            and self.map_x is not None
        ):
            return

        self.matrix_version = matrix_version
        self.raw_w = raw_w
        self.raw_h = raw_h
        self.x_scale = x_scale if abs(x_scale) > 1e-6 else 0.125
        self.y_scale = y_scale if abs(y_scale) > 1e-6 else 0.125
        self.x_offset = x_offset
        self.y_offset = y_offset

        if extrinsic_col_major is not None and len(extrinsic_col_major) == 16:
            m = np.asarray(extrinsic_col_major, dtype=np.float64).reshape((4, 4)).T
            if abs(np.linalg.det(m)) > 1e-6:
                self.ext_cam_to_world = m
                self.ext_world_to_cam = np.linalg.inv(m)

        # Flip row axis so row 0 corresponds to top of raw image (-Z / ray_z < 0)
        dm_flip = dm_64x64[::-1, :, :].astype(np.float32)

        coords = (np.arange(self.out_size, dtype=np.float32) + 0.5) / self.out_size
        gx_1d = ((coords - 0.5) * 2.0 * self.fov_tan * self.x_scale + self.x_offset) * 63.0
        gy_1d = ((coords - 0.5) * 2.0 * self.fov_tan * self.y_scale + self.y_offset) * 63.0
        grid_x, grid_y = np.meshgrid(gx_1d, gy_1d)

        raw_uv = cv2.remap(
            dm_flip,
            grid_x,
            grid_y,
            interpolation=cv2.INTER_LINEAR,
            borderMode=cv2.BORDER_CONSTANT,
            borderValue=(-1.0, -1.0),
        )
        self.map_x = (raw_uv[:, :, 0] * float(raw_w)).astype(np.float32)
        self.map_y = (raw_uv[:, :, 1] * float(raw_h)).astype(np.float32)

    def undistort_and_enhance(self, raw_gray: np.ndarray, use_clahe: bool = True) -> tuple[np.ndarray, np.ndarray]:
        if self.map_x is not None and self.map_y is not None:
            undist = cv2.remap(
                raw_gray,
                self.map_x,
                self.map_y,
                interpolation=cv2.INTER_LINEAR,
                borderMode=cv2.BORDER_CONSTANT,
                borderValue=0,
            )
        else:
            undist = cv2.resize(raw_gray, (self.out_size, self.out_size), interpolation=cv2.INTER_LINEAR)

        enhanced = self.clahe.apply(undist) if use_clahe else undist
        return undist, enhanced

    def project_world_to_pixel(self, xyz_mm: np.ndarray) -> Optional[tuple[int, int]]:
        p_w = np.array([xyz_mm[0], xyz_mm[1], xyz_mm[2], 1.0], dtype=np.float64)
        p_c = self.ext_world_to_cam @ p_w
        if p_c[1] <= 5.0:
            return None
        rx = p_c[0] / p_c[1]
        rz = p_c[2] / p_c[1]
        nx = (rx / self.fov_tan) * 0.5 + 0.5
        ny = (rz / self.fov_tan) * 0.5 + 0.5
        px = int(round(nx * self.out_size))
        py = int(round(ny * self.out_size))
        return px, py

    def norm_to_tangent(self, nx: float, ny: float) -> tuple[float, float]:
        rx = (nx - 0.5) * 2.0 * self.fov_tan
        rz = (ny - 0.5) * 2.0 * self.fov_tan
        return rx, rz

    def unproject_norm_to_world(self, nx: float, ny: float, y_cam_mm: float) -> np.ndarray:
        rx, rz = self.norm_to_tangent(nx, ny)
        p_c = np.array([rx * y_cam_mm, y_cam_mm, rz * y_cam_mm, 1.0], dtype=np.float64)
        p_w = self.ext_cam_to_world @ p_c
        return p_w[:3]


# =============================================================================
# MediaPipe Parallel Vision Thread
# =============================================================================

def ensure_hand_landmarker_model(model_path: Path = MODEL_PATH) -> Path:
    if model_path.is_file() and model_path.stat().st_size > 100_000:
        return model_path
    model_path.parent.mkdir(parents=True, exist_ok=True)
    print(f"[MediaPipe] Downloading hand_landmarker.task to {model_path} ...")
    urllib.request.urlretrieve(MODEL_URL, str(model_path))
    print(f"[MediaPipe] Model downloaded ({model_path.stat().st_size} bytes).")
    return model_path


def _joint_curl_from_points(pts: np.ndarray) -> float:
    """Compute normalized curl [0..1] across a 4-point finger chain."""
    v1 = pts[1] - pts[0]
    v2 = pts[2] - pts[1]
    v3 = pts[3] - pts[2]
    total_angle = 0.0
    pairs = ((v1, v2), (v2, v3))
    for a, b in pairs:
        na = float(np.linalg.norm(a))
        nb = float(np.linalg.norm(b))
        if na > 1e-6 and nb > 1e-6:
            cos_t = float(np.clip(np.dot(a, b) / (na * nb), -1.0, 1.0))
            total_angle += math.acos(cos_t)
    # 0 rad -> 0.0 (straight), >= 2.2 rad (~126 deg total bend) -> 1.0 (curled)
    return float(np.clip(total_angle / 2.2, 0.0, 1.0))


class MediaPipeWorker:
    """Dedicated background thread running MediaPipe HandLandmarker on enhanced IR frames."""

    def __init__(self, calibrator: UndistortCalibrator):
        self.calibrator = calibrator
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._pending_frame: Optional[tuple[int, np.ndarray]] = None
        self._latest_hands: list[MediaPipeHandSnapshot] = []
        self._latest_ts: float = 0.0
        self._fps_times: deque[float] = deque(maxlen=30)
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._last_video_ms = 0

    def start(self) -> None:
        model_path = ensure_hand_landmarker_model()
        options = vision.HandLandmarkerOptions(
            base_options=base_options.BaseOptions(model_asset_path=str(model_path)),
            running_mode=vision.RunningMode.VIDEO,
            num_hands=2,
            min_hand_detection_confidence=0.35,
            min_hand_presence_confidence=0.35,
            min_tracking_confidence=0.35,
        )
        self._detector = vision.HandLandmarker.create_from_options(options)
        self._running = True
        self._thread = threading.Thread(target=self._run_loop, name="MediaPipeWorker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        with self._cond:
            self._running = False
            self._cond.notify_all()
        if self._thread is not None:
            self._thread.join(timeout=2.0)
        if hasattr(self, "_detector"):
            self._detector.close()

    def submit_frame(self, enhanced_gray: np.ndarray) -> None:
        ts_ms = int(time.perf_counter() * 1000)
        with self._cond:
            self._pending_frame = (ts_ms, enhanced_gray)
            self._cond.notify()

    def get_latest(self) -> tuple[list[MediaPipeHandSnapshot], float, float]:
        with self._lock:
            fps = 0.0
            if len(self._fps_times) >= 2:
                span = self._fps_times[-1] - self._fps_times[0]
                if span > 1e-3:
                    fps = (len(self._fps_times) - 1) / span
            return list(self._latest_hands), self._latest_ts, fps

    def _run_loop(self) -> None:
        while True:
            with self._cond:
                while self._running and self._pending_frame is None:
                    self._cond.wait(timeout=0.1)
                if not self._running:
                    break
                ts_ms, gray = self._pending_frame
                self._pending_frame = None

            if ts_ms <= self._last_video_ms:
                ts_ms = self._last_video_ms + 1
            self._last_video_ms = ts_ms

            rgb = cv2.cvtColor(gray, cv2.COLOR_GRAY2RGB)
            mp_img = mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb)
            res = self._detector.detect_for_video(mp_img, ts_ms)

            snapshots: list[MediaPipeHandSnapshot] = []
            num = len(res.hand_landmarks)
            for idx in range(num):
                lms2d = res.hand_landmarks[idx]
                pts2d = np.array([[lm.x, lm.y] for lm in lms2d], dtype=np.float64)

                if idx < len(res.hand_world_landmarks) and len(res.hand_world_landmarks[idx]) == 21:
                    wlms = res.hand_world_landmarks[idx]
                    pts3d = np.array([[w.x, w.y, w.z] for w in wlms], dtype=np.float64) * 1000.0
                else:
                    pts3d = np.column_stack([pts2d * 100.0, np.zeros(21, dtype=np.float64)])

                h_label = "right"
                h_score = 0.8
                if idx < len(res.handedness) and len(res.handedness[idx]) > 0:
                    cat = res.handedness[idx][0]
                    h_label = (cat.category_name or "Right").lower()
                    h_score = float(cat.score)

                # Palm scale & pinch strength from 3D world landmarks (fallback to 2D)
                palm_scale_3d = float(np.linalg.norm(pts3d[9] - pts3d[0]))
                if palm_scale_3d > 10.0:
                    pinch_dist = float(np.linalg.norm(pts3d[4] - pts3d[8]))
                    ratio = pinch_dist / palm_scale_3d
                else:
                    palm_scale_2d = max(1e-4, float(np.linalg.norm(pts2d[9] - pts2d[0])))
                    ratio = float(np.linalg.norm(pts2d[4] - pts2d[8])) / palm_scale_2d

                mp_pinch = float(np.clip(1.0 - (ratio - 0.24) / 0.44, 0.0, 1.0))

                curls: list[float] = []
                for f_idx, (i0, i1, i2, i3) in enumerate(FINGER_LANDMARK_INDICES):
                    if f_idx == 0:
                        # Thumb: use landmarks 1, 2, 3, 4 and tip-to-pinky-MCP proximity
                        c_ang = _joint_curl_from_points(pts3d[[1, 2, 3, 4]])
                        thumb_cross = float(np.linalg.norm(pts3d[4] - pts3d[17])) / max(palm_scale_3d, 20.0)
                        c_prox = float(np.clip(1.0 - (thumb_cross - 0.55) / 0.65, 0.0, 1.0))
                        curl = 0.55 * c_ang + 0.45 * c_prox
                    else:
                        # Include wrist->MCP->PIP->DIP->TIP for stronger curl response
                        curl_mcp = _joint_curl_from_points(pts3d[[0, i0, i1, i2]])
                        curl_pip = _joint_curl_from_points(pts3d[[i0, i1, i2, i3]])
                        curl = max(curl_pip, 0.5 * curl_mcp + 0.5 * curl_pip)
                    curls.append(float(np.clip(curl, 0.0, 1.0)))

                extended = [c < 0.45 for c in curls]
                mp_grab = float(np.mean(curls[1:5]))

                rx0, rz0 = self.calibrator.norm_to_tangent(pts2d[0, 0], pts2d[0, 1])
                rx9, rz9 = self.calibrator.norm_to_tangent(pts2d[9, 0], pts2d[9, 1])
                palm_tan_size = float(math.hypot(rx9 - rx0, rz9 - rz0))
                palm_2d = 0.5 * (pts2d[0] + pts2d[9])

                snapshots.append(
                    MediaPipeHandSnapshot(
                        handedness=h_label,
                        score=h_score,
                        landmarks_2d=pts2d,
                        world_landmarks_mm=pts3d,
                        palm_2d=palm_2d,
                        palm_tan_size=palm_tan_size,
                        pinch_strength=mp_pinch,
                        grab_strength=mp_grab,
                        curls=curls,
                        extended=extended,
                    )
                )

            now = time.perf_counter()
            with self._lock:
                self._latest_hands = snapshots
                self._latest_ts = now
                self._fps_times.append(now)


# =============================================================================
# LeapC Polling Thread
# =============================================================================

def _vec_to_np(v: lc.LEAP_VECTOR) -> np.ndarray:
    return np.array([float(v.x), float(v.y), float(v.z)], dtype=np.float64)


class LeapCWorker:
    """Polls LeapC.dll in a dedicated thread without blocking WebSocket or MediaPipe."""

    def __init__(
        self,
        calibrator: UndistortCalibrator,
        mp_worker: MediaPipeWorker,
        dll_path: Optional[Path] = None,
    ):
        self.api = lc.LeapCApi(dll_path=dll_path, base_dir=BASE_DIR)
        self.calibrator = calibrator
        self.mp_worker = mp_worker

        self._conn = lc.LEAP_CONNECTION()
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._lock = threading.Lock()

        self.connected = False
        self.policy_mask = 0
        self.device_serial = "Unknown"
        self.use_clahe = True

        self._latest_leap_hands: list[LeapHandSnapshot] = []
        self._latest_tracking_ts: float = 0.0
        self._latest_undist_gray: Optional[np.ndarray] = None
        self._latest_enh_gray: Optional[np.ndarray] = None
        self._latest_raw_gray: Optional[np.ndarray] = None
        self._tracking_times: deque[float] = deque(maxlen=60)
        self._last_mp_submit_ts = 0.0

    def start(self) -> None:
        rs = self.api.lib.LeapCreateConnection(None, ctypes.byref(self._conn))
        if not lc.leap_succeeded(rs):
            raise RuntimeError(f"LeapCreateConnection failed: 0x{rs:08X}")
        rs = self.api.lib.LeapOpenConnection(self._conn)
        if not lc.leap_succeeded(rs):
            raise RuntimeError(f"LeapOpenConnection failed: 0x{rs:08X}")

        self._running = True
        self._thread = threading.Thread(target=self._poll_loop, name="LeapCWorker", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._running = False
        if self._conn:
            try:
                self.api.lib.LeapCloseConnection(self._conn)
            except Exception:
                pass
        if self._thread is not None:
            self._thread.join(timeout=2.0)
        if self._conn:
            try:
                self.api.lib.LeapDestroyConnection(self._conn)
            except Exception:
                pass

    def get_latest_tracking(self) -> tuple[list[LeapHandSnapshot], float, float]:
        with self._lock:
            fps = 0.0
            if len(self._tracking_times) >= 2:
                span = self._tracking_times[-1] - self._tracking_times[0]
                if span > 1e-3:
                    fps = (len(self._tracking_times) - 1) / span
            return list(self._latest_leap_hands), self._latest_tracking_ts, fps

    def get_latest_images(self) -> tuple[Optional[np.ndarray], Optional[np.ndarray], Optional[np.ndarray]]:
        with self._lock:
            undist = self._latest_undist_gray.copy() if self._latest_undist_gray is not None else None
            enh = self._latest_enh_gray.copy() if self._latest_enh_gray is not None else None
            raw = self._latest_raw_gray.copy() if self._latest_raw_gray is not None else None
            return undist, enh, raw

    def _apply_policies_and_config(self) -> None:
        flags = lc.eLeapPolicyFlag_BackgroundFrames | lc.eLeapPolicyFlag_Images
        rs_pol = self.api.lib.LeapSetPolicyFlags(self._conn, flags, 0)
        rs_bg, req_bg = self.api.save_config_int32(self._conn, "background_app_mode", 2)
        rs_im, req_im = self.api.save_config_int32(self._conn, "images_mode", 2)
        print(
            f"[LeapC] Policies set (rs=0x{rs_pol:X}); "
            f"background_app_mode=2 (rs=0x{rs_bg:X}, req={req_bg}), "
            f"images_mode=2 (rs=0x{rs_im:X}, req={req_im})"
        )

    def _handle_device_event(self, dev_ref: lc.LEAP_DEVICE_REF) -> None:
        h_dev = lc.LEAP_DEVICE()
        if not lc.leap_succeeded(self.api.lib.LeapOpenDevice(dev_ref, ctypes.byref(h_dev))):
            return
        try:
            info = lc.LEAP_DEVICE_INFO()
            info.size = ctypes.sizeof(lc.LEAP_DEVICE_INFO)
            info.serial_length = 1
            buf = ctypes.create_string_buffer(1)
            info.serial = ctypes.addressof(buf)
            rs = self.api.lib.LeapGetDeviceInfo(h_dev, ctypes.byref(info))
            if rs == lc.eLeapRS_InsufficientBuffer and info.serial_length > 0:
                buf = ctypes.create_string_buffer(info.serial_length)
                info.serial = ctypes.addressof(buf)
                rs = self.api.lib.LeapGetDeviceInfo(h_dev, ctypes.byref(info))
            if lc.leap_succeeded(rs):
                self.device_serial = buf.value.decode("utf-8", errors="replace")
                print(f"[LeapC] Device attached: {self.device_serial} (PID=0x{info.pid:04X})")
        finally:
            self.api.lib.LeapCloseDevice(h_dev)

    def _handle_tracking_event(self, ev: lc.LEAP_TRACKING_EVENT) -> None:
        hands: list[LeapHandSnapshot] = []
        for i in range(ev.nHands):
            h = ev.pHands[i]
            digits_joints: list[np.ndarray] = []
            digits_extended: list[bool] = []
            digits_curl: list[float] = []
            digits_width: list[float] = []

            for d_idx in range(5):
                digit = h.digits[d_idx]
                b = digit.bones
                pts = np.array(
                    [
                        _vec_to_np(b[0].prev_joint),
                        _vec_to_np(b[1].prev_joint),
                        _vec_to_np(b[2].prev_joint),
                        _vec_to_np(b[3].prev_joint),
                        _vec_to_np(b[3].next_joint),
                    ],
                    dtype=np.float64,
                )
                digits_joints.append(pts)
                digits_extended.append(bool(digit.is_extended))
                digits_width.append(float(b[1].width) if b[1].width > 1.0 else 16.0)

                # Joint curl across proximal->intermediate->distal
                curl = _joint_curl_from_points(pts[1:5])
                if not digit.is_extended and curl < 0.45:
                    curl = max(curl, 0.55)
                digits_curl.append(curl)

            hands.append(
                LeapHandSnapshot(
                    hand_id=int(h.id),
                    hand_type="left" if h.type == lc.eLeapHandType_Left else "right",
                    confidence=float(h.confidence),
                    visible_time_sec=float(h.visible_time) * 1e-6,
                    pinch_distance=float(h.pinch_distance),
                    pinch_strength=float(h.pinch_strength),
                    grab_strength=float(h.grab_strength),
                    palm_pos=_vec_to_np(h.palm.position),
                    stabilized_palm_pos=_vec_to_np(h.palm.stabilized_position),
                    palm_vel=_vec_to_np(h.palm.velocity),
                    palm_normal=_vec_to_np(h.palm.normal),
                    palm_dir=_vec_to_np(h.palm.direction),
                    palm_width=float(h.palm.width) if h.palm.width > 1.0 else 80.0,
                    digits_joints=digits_joints,
                    digits_extended=digits_extended,
                    digits_curl=digits_curl,
                    digits_width=digits_width,
                    wrist_pos=_vec_to_np(h.arm.next_joint),
                    elbow_pos=_vec_to_np(h.arm.prev_joint),
                    arm_width=float(h.arm.width) if h.arm.width > 1.0 else 54.0,
                )
            )

        now = time.perf_counter()
        with self._lock:
            self._latest_leap_hands = hands
            self._latest_tracking_ts = now
            self._tracking_times.append(now)

    def _handle_image_event(self, ev: lc.LEAP_IMAGE_EVENT) -> None:
        im = ev.image[0]
        props = im.properties
        w, h, bpp = int(props.width), int(props.height), int(props.bpp)
        if not im.data or w <= 0 or h <= 0 or bpp != 1:
            return

        byte_count = w * h * bpp
        buf_ptr = ctypes.cast(int(im.data) + int(im.offset), ctypes.POINTER(ctypes.c_uint8 * byte_count))
        raw_gray = np.ctypeslib.as_array(buf_ptr.contents).reshape((h, w)).copy()

        if im.distortion_matrix and im.matrix_version != self.calibrator.matrix_version:
            dm_ptr = ctypes.cast(im.distortion_matrix, ctypes.POINTER(ctypes.c_float * (64 * 64 * 2)))
            dm = np.ctypeslib.as_array(dm_ptr.contents).reshape((64, 64, 2)).copy()
            ext = (ctypes.c_float * 16)()
            self.api.lib.LeapExtrinsicCameraMatrix(self._conn, lc.eLeapPerspectiveType_stereo_left, ext)
            self.calibrator.update_calibration(
                matrix_version=int(im.matrix_version),
                raw_w=w,
                raw_h=h,
                x_scale=float(props.x_scale),
                y_scale=float(props.y_scale),
                x_offset=float(props.x_offset),
                y_offset=float(props.y_offset),
                dm_64x64=dm,
                extrinsic_col_major=np.array(list(ext), dtype=np.float64),
            )

        undist, enhanced = self.calibrator.undistort_and_enhance(raw_gray, use_clahe=self.use_clahe)

        with self._lock:
            self._latest_raw_gray = raw_gray
            self._latest_undist_gray = undist
            self._latest_enh_gray = enhanced

        # Feed MediaPipe thread at up to ~60 Hz to keep CPU lean while staying responsive
        now = time.perf_counter()
        if now - self._last_mp_submit_ts >= 0.015:
            self._last_mp_submit_ts = now
            self.mp_worker.submit_frame(enhanced)

    def _poll_loop(self) -> None:
        msg = lc.LEAP_CONNECTION_MESSAGE()
        while self._running:
            rs = self.api.lib.LeapPollConnection(self._conn, 100, ctypes.byref(msg))
            if rs == lc.eLeapRS_Timeout:
                continue
            if not lc.leap_succeeded(rs):
                time.sleep(0.01)
                continue

            mtype = msg.type
            if mtype == lc.eLeapEventType_Connection:
                self.connected = True
                self._apply_policies_and_config()
            elif mtype == lc.eLeapEventType_ConnectionLost:
                self.connected = False
            elif mtype == lc.eLeapEventType_Policy:
                self.policy_mask = int(msg.policy_event.contents.current_policy)
            elif mtype == lc.eLeapEventType_Device:
                self._handle_device_event(msg.device_event.contents.device)
            elif mtype == lc.eLeapEventType_Tracking:
                self._handle_tracking_event(msg.tracking_event.contents)
            elif mtype == lc.eLeapEventType_Image:
                self._handle_image_event(msg.image_event.contents)


# =============================================================================
# Sensor Fusion & LeapJS v6.json Serializer
# =============================================================================

class _HandFilterState:
    def __init__(self) -> None:
        self.palm_filter = OneEuroFilter(min_cutoff=1.8, beta=0.03)
        self.pinch_filter = OneEuroFilter(min_cutoff=2.2, beta=0.02)
        self.grab_filter = OneEuroFilter(min_cutoff=2.0, beta=0.02)
        self.curl_filter = OneEuroFilter(min_cutoff=2.2, beta=0.02)
        self.calibrated_palm_len_mm: float = 82.0
        self.last_y_cam_mm: float = 200.0
        self.prev_palm_pos: Optional[np.ndarray] = None
        self.prev_ts: Optional[float] = None
        self.first_seen_ts: float = time.perf_counter()


class SensorFusionEngine:
    """Combines LeapC 3D skeletons with MediaPipe IR vision landmarks."""

    def __init__(self, calibrator: UndistortCalibrator):
        self.calibrator = calibrator
        self._filters: dict[str, _HandFilterState] = {}
        self._frame_seq = 0
        self._start_ts = time.perf_counter()

    def _get_filter(self, key: str) -> _HandFilterState:
        if key not in self._filters:
            self._filters[key] = _HandFilterState()
        return self._filters[key]

    def _build_mp_3d_hand(
        self,
        mp_hand: MediaPipeHandSnapshot,
        fstate: _HandFilterState,
    ) -> tuple[np.ndarray, list[np.ndarray], np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        """Unproject MediaPipe 2D palm + align 3D world landmarks into Leap world mm."""
        y_cam = fstate.calibrated_palm_len_mm / max(mp_hand.palm_tan_size, 0.08)
        y_cam = float(np.clip(0.65 * y_cam + 0.35 * fstate.last_y_cam_mm, 55.0, 520.0))
        fstate.last_y_cam_mm = y_cam

        palm_world = self.calibrator.unproject_norm_to_world(
            float(mp_hand.palm_2d[0]),
            float(mp_hand.palm_2d[1]),
            y_cam,
        )

        # Map MediaPipe world landmarks (x=right, y=down-in-img=+Z, z=towards-cam=-Y) to Leap world
        w3d = mp_hand.world_landmarks_mm
        palm_center_mp = 0.5 * (w3d[0] + w3d[9])
        rel = w3d - palm_center_mp
        mapped = np.column_stack([rel[:, 0], -rel[:, 2], rel[:, 1]]) + palm_world

        digits_joints: list[np.ndarray] = []
        for f_idx, (i0, i1, i2, i3) in enumerate(FINGER_LANDMARK_INDICES):
            if f_idx == 0:
                carp = mapped[0]
                pts = np.vstack([carp, mapped[[1, 2, 3, 4]]])
            else:
                carp = 0.65 * mapped[0] + 0.35 * mapped[i0]
                pts = np.vstack([carp, mapped[[i0, i1, i2, i3]]])
            digits_joints.append(pts)

        wrist = mapped[0]
        dir_vec = mapped[9] - mapped[0]
        n_dir = float(np.linalg.norm(dir_vec))
        palm_dir = dir_vec / n_dir if n_dir > 1e-4 else np.array([0.0, 0.0, -1.0])

        v_index = mapped[5] - mapped[0]
        v_pinky = mapped[17] - mapped[0]
        normal = np.cross(v_index, v_pinky)
        n_norm = float(np.linalg.norm(normal))
        palm_normal = normal / n_norm if n_norm > 1e-4 else np.array([0.0, -1.0, 0.0])
        if palm_normal[1] > 0:
            palm_normal = -palm_normal

        elbow = wrist - palm_dir * 200.0
        return palm_world, digits_joints, palm_dir, palm_normal, wrist, elbow

    def fuse(
        self,
        leap_hands: list[LeapHandSnapshot],
        leap_ts: float,
        mp_hands: list[MediaPipeHandSnapshot],
        mp_ts: float,
    ) -> list[FusedHandState]:
        now = time.perf_counter()
        leap_fresh = (now - leap_ts) < 0.25 and len(leap_hands) > 0
        mp_fresh = (now - mp_ts) < 0.35 and len(mp_hands) > 0

        active_leap = leap_hands if leap_fresh else []
        active_mp = mp_hands if mp_fresh else []

        # Match MediaPipe hands to LeapC hands by 2D projected palm distance
        used_mp: set[int] = set()
        pairs: list[tuple[Optional[LeapHandSnapshot], Optional[MediaPipeHandSnapshot]]] = []

        for lh in active_leap:
            proj = self.calibrator.project_world_to_pixel(lh.palm_pos)
            best_idx: Optional[int] = None
            best_dist = 0.22  # normalized image distance threshold
            if proj is not None:
                l_norm = np.array([proj[0] / self.calibrator.out_size, proj[1] / self.calibrator.out_size])
                for m_idx, mh in enumerate(active_mp):
                    if m_idx in used_mp:
                        continue
                    d = float(np.linalg.norm(l_norm - mh.palm_2d))
                    if d < best_dist:
                        best_dist = d
                        best_idx = m_idx
            if best_idx is not None:
                used_mp.add(best_idx)
                pairs.append((lh, active_mp[best_idx]))
            else:
                pairs.append((lh, None))

        for m_idx, mh in enumerate(active_mp):
            if m_idx not in used_mp:
                pairs.append((None, mh))

        fused_list: list[FusedHandState] = []
        seen_keys: set[str] = set()

        for pair_idx, (lh, mh) in enumerate(pairs[:2]):
            if lh is not None:
                hand_type = lh.hand_type
                hand_id = lh.hand_id
            else:
                hand_type = mh.handedness if mh is not None else "right"
                hand_id = 9000 + pair_idx

            fkey = f"{hand_type}_{pair_idx}"
            seen_keys.add(fkey)
            fstate = self._get_filter(fkey)

            # Calibrate physical palm size whenever LeapC confidence is healthy
            if lh is not None and lh.confidence >= CONF_FALLBACK_THRESH and mh is not None:
                p_c = self.calibrator.ext_world_to_cam @ np.append(lh.palm_pos, 1.0)
                if p_c[1] > 30.0 and mh.palm_tan_size > 0.05:
                    est_len = float(p_c[1]) * mh.palm_tan_size
                    fstate.calibrated_palm_len_mm = float(
                        np.clip(0.9 * fstate.calibrated_palm_len_mm + 0.1 * est_len, 55.0, 120.0)
                    )
                    fstate.last_y_cam_mm = float(p_c[1])

            # 3D position fusion weight
            if lh is not None and mh is not None:
                if lh.confidence >= CONF_FALLBACK_THRESH:
                    w_leap_pos = 1.0
                    mode = "Fused"
                else:
                    w_leap_pos = float(np.clip(lh.confidence / CONF_FALLBACK_THRESH, 0.0, 1.0))
                    mode = "Fused(MP+)"
            elif lh is not None:
                w_leap_pos = 1.0
                mode = "LeapC"
            else:
                w_leap_pos = 0.0
                mode = "MediaPipe"

            if mh is not None:
                mp_palm, mp_digits, mp_dir, mp_norm, mp_wrist, mp_elbow = self._build_mp_3d_hand(mh, fstate)
            else:
                mp_palm = mp_digits = mp_dir = mp_norm = mp_wrist = mp_elbow = None

            if lh is not None and (w_leap_pos >= 0.999 or mp_palm is None):
                raw_palm = lh.palm_pos
                raw_digits = lh.digits_joints
                raw_dir = lh.palm_dir
                raw_norm = lh.palm_normal
                raw_wrist = lh.wrist_pos
                raw_elbow = lh.elbow_pos
                arm_w = lh.arm_width
                d_widths = lh.digits_width
                vis_sec = lh.visible_time_sec
            elif lh is not None and mp_palm is not None:
                raw_palm = w_leap_pos * lh.palm_pos + (1.0 - w_leap_pos) * mp_palm
                raw_digits = [
                    w_leap_pos * lh.digits_joints[i] + (1.0 - w_leap_pos) * mp_digits[i]
                    for i in range(5)
                ]
                raw_dir = w_leap_pos * lh.palm_dir + (1.0 - w_leap_pos) * mp_dir
                raw_norm = w_leap_pos * lh.palm_normal + (1.0 - w_leap_pos) * mp_norm
                raw_wrist = w_leap_pos * lh.wrist_pos + (1.0 - w_leap_pos) * mp_wrist
                raw_elbow = w_leap_pos * lh.elbow_pos + (1.0 - w_leap_pos) * mp_elbow
                arm_w = lh.arm_width
                d_widths = lh.digits_width
                vis_sec = lh.visible_time_sec
            else:
                assert mp_palm is not None and mp_digits is not None
                raw_palm = mp_palm
                raw_digits = mp_digits
                raw_dir = mp_dir
                raw_norm = mp_norm
                raw_wrist = mp_wrist
                raw_elbow = mp_elbow
                arm_w = 54.0
                d_widths = [20.0, 17.0, 17.0, 16.0, 14.0]
                vis_sec = now - fstate.first_seen_ts

            # Smooth 3D palm position with One-Euro filter; shift joints by delta to preserve bone lengths
            filtered_palm = fstate.palm_filter.filter(raw_palm, now)
            palm_delta = filtered_palm - raw_palm
            filtered_digits = [dj + palm_delta for dj in raw_digits]

            if fstate.prev_palm_pos is not None and fstate.prev_ts is not None:
                dt = max(1e-3, now - fstate.prev_ts)
                palm_vel = (filtered_palm - fstate.prev_palm_pos) / dt
            else:
                palm_vel = lh.palm_vel if lh is not None else np.zeros(3, dtype=np.float64)
            fstate.prev_palm_pos = filtered_palm.copy()
            fstate.prev_ts = now

            # Weighted fusion for pinchStrength, grabStrength, and 5-finger curl
            if lh is not None and mh is not None:
                leap_w = PINCH_LEAP_WEIGHT if lh.confidence >= CONF_FALLBACK_THRESH else 0.30
                mp_w = 1.0 - leap_w
                raw_pinch = leap_w * lh.pinch_strength + mp_w * mh.pinch_strength
                raw_grab = leap_w * lh.grab_strength + mp_w * mh.grab_strength
                c_leap_w = CURL_LEAP_WEIGHT if lh.confidence >= CONF_FALLBACK_THRESH else 0.30
                c_mp_w = 1.0 - c_leap_w
                raw_curls = np.array(
                    [c_leap_w * lh.digits_curl[i] + c_mp_w * mh.curls[i] for i in range(5)],
                    dtype=np.float64,
                )
            elif lh is not None:
                raw_pinch = lh.pinch_strength
                raw_grab = lh.grab_strength
                raw_curls = np.array(lh.digits_curl, dtype=np.float64)
            else:
                assert mh is not None
                raw_pinch = mh.pinch_strength
                raw_grab = mh.grab_strength
                raw_curls = np.array(mh.curls, dtype=np.float64)

            fused_pinch = float(np.clip(fstate.pinch_filter.filter(np.array([raw_pinch]), now)[0], 0.0, 1.0))
            fused_grab = float(np.clip(fstate.grab_filter.filter(np.array([raw_grab]), now)[0], 0.0, 1.0))
            fused_curls = np.clip(fstate.curl_filter.filter(raw_curls, now), 0.0, 1.0).tolist()
            fused_extended = [c < 0.45 for c in fused_curls]

            def _unit(v: np.ndarray, fallback: list[float]) -> np.ndarray:
                n = float(np.linalg.norm(v))
                return v / n if n > 1e-6 else np.array(fallback, dtype=np.float64)

            fused_list.append(
                FusedHandState(
                    hand_id=hand_id,
                    hand_type=hand_type,
                    source_mode=mode,
                    confidence=float(lh.confidence if lh is not None else (mh.score if mh else 0.0)),
                    leap_confidence=float(lh.confidence) if lh is not None else 0.0,
                    mp_score=float(mh.score) if mh is not None else 0.0,
                    palm_pos=filtered_palm,
                    stabilized_palm_pos=filtered_palm,
                    palm_vel=palm_vel,
                    palm_normal=_unit(raw_norm, [0.0, -1.0, 0.0]),
                    palm_dir=_unit(raw_dir, [0.0, 0.0, -1.0]),
                    pinch_strength=fused_pinch,
                    leap_pinch=float(lh.pinch_strength) if lh is not None else 0.0,
                    mp_pinch=float(mh.pinch_strength) if mh is not None else 0.0,
                    grab_strength=fused_grab,
                    curls=fused_curls,
                    extended=fused_extended,
                    digits_joints=filtered_digits,
                    digits_width=d_widths,
                    wrist_pos=raw_wrist + palm_delta,
                    elbow_pos=raw_elbow + palm_delta,
                    arm_width=arm_w,
                    visible_time_sec=vis_sec,
                )
            )

        for old_k in list(self._filters.keys()):
            if old_k not in seen_keys:
                self._filters.pop(old_k, None)

        return fused_list

    def to_leapjs_v6_frame(self, fused_hands: list[FusedHandState], fps: float) -> dict[str, Any]:
        self._frame_seq += 1
        ts_us = int((time.perf_counter() - self._start_ts) * 1_000_000)

        hands_json: list[dict[str, Any]] = []
        pointables_json: list[dict[str, Any]] = []

        for h in fused_hands:
            palm_list = [round(float(x), 3) for x in h.palm_pos]
            dir_list = [round(float(x), 4) for x in h.palm_dir]
            norm_list = [round(float(x), 4) for x in h.palm_normal]
            vel_list = [round(float(x), 2) for x in h.palm_vel]
            wrist_list = [round(float(x), 3) for x in h.wrist_pos]
            elbow_list = [round(float(x), 3) for x in h.elbow_pos]

            side = np.cross(h.palm_dir, h.palm_normal)
            n_side = float(np.linalg.norm(side))
            side = side / n_side if n_side > 1e-6 else np.array([1.0, 0.0, 0.0])

            sphere_radius = max(32.0, 95.0 - h.grab_strength * 55.0)
            sphere_center = [
                round(float(h.palm_pos[i] + h.palm_normal[i] * sphere_radius * 0.65), 3)
                for i in range(3)
            ]

            digits_json: list[dict[str, Any]] = []
            for f_idx in range(5):
                pts = h.digits_joints[f_idx]
                f_dir = pts[4] - pts[3]
                n_fd = float(np.linalg.norm(f_dir))
                f_dir = f_dir / n_fd if n_fd > 1e-6 else h.palm_dir

                carp = [round(float(x), 3) for x in pts[0]]
                mcp = [round(float(x), 3) for x in pts[1]]
                pip = [round(float(x), 3) for x in pts[2]]
                dip = [round(float(x), 3) for x in pts[3]]
                tip = [round(float(x), 3) for x in pts[4]]
                length = float(
                    np.linalg.norm(pts[2] - pts[1])
                    + np.linalg.norm(pts[3] - pts[2])
                    + np.linalg.norm(pts[4] - pts[3])
                )

                pt_id = h.hand_id * 10 + f_idx
                pointables_json.append(
                    {
                        "bases": [
                            [[1, 0, 0], [0, 1, 0], [0, 0, 1]] for _ in range(4)
                        ],
                        "btipPosition": tip,
                        "carpPosition": carp,
                        "dipPosition": dip,
                        "direction": [round(float(x), 4) for x in f_dir],
                        "extended": bool(h.extended[f_idx]),
                        "handId": h.hand_id,
                        "id": pt_id,
                        "length": round(length, 2),
                        "mcpPosition": mcp,
                        "pipPosition": pip,
                        "stabilizedTipPosition": tip,
                        "timeVisible": round(h.visible_time_sec, 3),
                        "tipPosition": tip,
                        "tipVelocity": vel_list,
                        "tool": False,
                        "touchDistance": 0.5,
                        "touchZone": "none",
                        "type": f_idx,
                        "width": round(float(h.digits_width[f_idx]), 2),
                        "curl": round(float(h.curls[f_idx]), 4),
                    }
                )
                digits_json.append(
                    {
                        "finger_id": pt_id,
                        "is_extended": bool(h.extended[f_idx]),
                        "curl": round(float(h.curls[f_idx]), 4),
                    }
                )

            hands_json.append(
                {
                    "id": h.hand_id,
                    "type": h.hand_type,
                    "confidence": round(float(h.confidence), 4),
                    "palmPosition": palm_list,
                    "stabilizedPalmPosition": palm_list,
                    "palmVelocity": vel_list,
                    "palmNormal": norm_list,
                    "direction": dir_list,
                    "pinchStrength": round(float(h.pinch_strength), 4),
                    "grabStrength": round(float(h.grab_strength), 4),
                    "pinchDistance": round(float(np.linalg.norm(h.digits_joints[0][4] - h.digits_joints[1][4])), 2),
                    "sphereCenter": sphere_center,
                    "sphereRadius": round(sphere_radius, 2),
                    "timeVisible": round(h.visible_time_sec, 3),
                    "palmWidth": 80.0,
                    "wrist": wrist_list,
                    "elbow": elbow_list,
                    "armBasis": [
                        [round(float(x), 4) for x in side],
                        [round(float(x), 4) for x in (-h.palm_normal)],
                        [round(float(x), 4) for x in (-h.palm_dir)],
                    ],
                    "armWidth": round(float(h.arm_width), 2),
                    "digits": digits_json,
                    "s": 1.0,
                    "r": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
                    "t": [0, 0, 0],
                    "fusionSource": h.source_mode,
                }
            )

        return {
            "id": self._frame_seq,
            "timestamp": ts_us,
            "currentFrameRate": round(float(fps), 2),
            "hands": hands_json,
            "pointables": pointables_json,
            "gestures": [],
            "interactionBox": {
                "center": [0.0, 200.0, 0.0],
                "size": [235.0, 235.0, 235.0],
            },
            "r": [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
            "s": 1.0,
            "t": [0, 0, 0],
        }


# =============================================================================
# WebSocket Server (ws://127.0.0.1:6437)
# =============================================================================

class LeapWebSocketServer:
    """Asyncio WebSocket broadcaster compatible with LeapJS v6.json clients."""

    def __init__(self, host: str = WS_HOST, port: int = WS_PORT):
        self.host = host
        self.port = port
        self._clients: set[Any] = set()
        self._clients_lock = threading.Lock()
        self._loop: Optional[asyncio.AbstractEventLoop] = None
        self._thread: Optional[threading.Thread] = None
        self._ready = threading.Event()
        self._startup_error: Optional[Exception] = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="LeapWSServer", daemon=True)
        self._thread.start()
        self._ready.wait(timeout=5.0)
        if self._startup_error is not None:
            raise self._startup_error

    def stop(self) -> None:
        if self._loop is not None and self._loop.is_running():
            self._loop.call_soon_threadsafe(self._loop.stop)
        if self._thread is not None:
            self._thread.join(timeout=2.0)

    def client_count(self) -> int:
        with self._clients_lock:
            return len(self._clients)

    def broadcast_json(self, payload: str) -> None:
        if self._loop is None or not self._loop.is_running():
            return
        with self._clients_lock:
            if not self._clients:
                return
            clients = list(self._clients)

        async def _send_all() -> None:
            dead = []
            for ws in clients:
                try:
                    await ws.send(payload)
                except Exception:
                    dead.append(ws)
            if dead:
                with self._clients_lock:
                    for ws in dead:
                        self._clients.discard(ws)

        asyncio.run_coroutine_threadsafe(_send_all(), self._loop)

    async def _handler(self, websocket: Any) -> None:
        with self._clients_lock:
            self._clients.add(websocket)
        try:
            await websocket.send(json.dumps({"serviceVersion": "5.20.0-fusion", "version": 6}))
            async for _msg in websocket:
                # Accept LeapJS control commands (background, enableGestures, focused)
                pass
        except Exception:
            pass
        finally:
            with self._clients_lock:
                self._clients.discard(websocket)

    def _run(self) -> None:
        self._loop = asyncio.new_event_loop()
        asyncio.set_event_loop(self._loop)

        async def _serve() -> None:
            try:
                async with websockets.serve(
                    self._handler,
                    self.host,
                    self.port,
                    compression=None,
                    max_queue=4,
                ):
                    print(f"[WebSocket] Listening on ws://{self.host}:{self.port}/v6.json")
                    self._ready.set()
                    while True:
                        await asyncio.sleep(1.0)
            except Exception as exc:
                self._startup_error = exc
                self._ready.set()

        try:
            self._loop.run_until_complete(_serve())
        except Exception:
            pass
        finally:
            self._loop.close()


# =============================================================================
# OpenCV Live Monitor Drawing
# =============================================================================

def draw_monitor_frame(
    canvas: np.ndarray,
    calibrator: UndistortCalibrator,
    leap_hands: list[LeapHandSnapshot],
    mp_hands: list[MediaPipeHandSnapshot],
    fused_hands: list[FusedHandState],
    leap_fps: float,
    mp_fps: float,
    ws_clients: int,
    use_clahe: bool,
) -> np.ndarray:
    h_img, w_img = canvas.shape[:2]

    # 1. Draw LeapC Native Skeleton in GREEN (0, 255, 0)
    for lh in leap_hands:
        palm_px = calibrator.project_world_to_pixel(lh.palm_pos)
        if palm_px is not None:
            cv2.circle(canvas, palm_px, 6, (0, 255, 0), -1)

        wrist_px = calibrator.project_world_to_pixel(lh.wrist_pos)
        elbow_px = calibrator.project_world_to_pixel(lh.elbow_pos)
        if wrist_px and elbow_px:
            cv2.line(canvas, wrist_px, elbow_px, (0, 180, 0), 2)

        mcp_pixels: list[Optional[tuple[int, int]]] = []
        for f_idx, dj in enumerate(lh.digits_joints):
            pts_px = [calibrator.project_world_to_pixel(dj[j]) for j in range(5)]
            mcp_pixels.append(pts_px[1])
            start_j = 1 if f_idx > 0 else 0
            for j in range(start_j, 4):
                if pts_px[j] is not None and pts_px[j + 1] is not None:
                    cv2.line(canvas, pts_px[j], pts_px[j + 1], (0, 255, 0), 2)
            for j in range(1, 5):
                if pts_px[j] is not None:
                    cv2.circle(canvas, pts_px[j], 3, (0, 255, 0), -1)

        for a, b in ((1, 2), (2, 3), (3, 4)):
            if mcp_pixels[a] and mcp_pixels[b]:
                cv2.line(canvas, mcp_pixels[a], mcp_pixels[b], (0, 220, 0), 1)
        if wrist_px and mcp_pixels[1]:
            cv2.line(canvas, wrist_px, mcp_pixels[1], (0, 200, 0), 1)
        if wrist_px and mcp_pixels[4]:
            cv2.line(canvas, wrist_px, mcp_pixels[4], (0, 200, 0), 1)

    # 2. Draw MediaPipe Vision Skeleton in CYAN (255, 255, 0 in BGR)
    for mh in mp_hands:
        pts_px = [
            (int(round(mh.landmarks_2d[i, 0] * w_img)), int(round(mh.landmarks_2d[i, 1] * h_img)))
            for i in range(21)
        ]
        for a, b in HAND_CONNECTIONS:
            cv2.line(canvas, pts_px[a], pts_px[b], (255, 255, 0), 2)
        for p in pts_px:
            cv2.circle(canvas, p, 3, (255, 255, 0), -1)

    # 3. HUD Overlay
    panel_h = 104 + max(1, len(fused_hands)) * 42
    overlay = canvas.copy()
    cv2.rectangle(overlay, (8, 8), (w_img - 8, min(h_img - 8, panel_h)), (12, 14, 18), -1)
    cv2.addWeighted(overlay, 0.68, canvas, 0.32, 0, canvas)

    cv2.putText(
        canvas,
        f"LeapC: {leap_fps:5.1f} Hz | MP IR: {mp_fps:4.1f} Hz | WS Clients: {ws_clients}",
        (16, 28),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.5,
        (235, 235, 235),
        1,
        cv2.LINE_AA,
    )
    cv2.putText(
        canvas,
        "GREEN: LeapC Native   CYAN: MediaPipe IR   [C] CLAHE: "
        + ("ON" if use_clahe else "OFF")
        + "   [Q] Quit",
        (16, 50),
        cv2.FONT_HERSHEY_SIMPLEX,
        0.44,
        (180, 240, 255),
        1,
        cv2.LINE_AA,
    )

    if not fused_hands:
        cv2.putText(
            canvas,
            "Waiting for hand above sensor...",
            (16, 78),
            cv2.FONT_HERSHEY_SIMPLEX,
            0.5,
            (140, 180, 220),
            1,
            cv2.LINE_AA,
        )
    else:
        y_off = 76
        for fh in fused_hands[:2]:
            p = fh.palm_pos
            ext_str = "".join("1" if e else "0" for e in fh.extended)
            cv2.putText(
                canvas,
                f"[{fh.hand_type.upper()}] {fh.source_mode} | Conf:{fh.leap_confidence:.2f} | "
                f"XYZ:({p[0]:+.0f},{p[1]:.0f},{p[2]:+.0f})mm",
                (16, y_off),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.45,
                (110, 255, 140),
                1,
                cv2.LINE_AA,
            )
            cv2.putText(
                canvas,
                f"  Pinch:{fh.pinch_strength:.2f} (L:{fh.leap_pinch:.2f}/MP:{fh.mp_pinch:.2f}) | "
                f"Grab:{fh.grab_strength:.2f} | Ext(TIMRP):{ext_str}",
                (16, y_off + 19),
                cv2.FONT_HERSHEY_SIMPLEX,
                0.43,
                (255, 240, 140),
                1,
                cv2.LINE_AA,
            )
            y_off += 42

    return canvas


# =============================================================================
# Main Application Loop
# =============================================================================

def main() -> None:
    parser = argparse.ArgumentParser(description="LeapC + MediaPipe Dual-Thread Fusion Server")
    parser.add_argument("--dll", type=Path, default=None, help="Explicit path to LeapC.dll")
    parser.add_argument("--host", type=str, default=WS_HOST, help="WebSocket bind host")
    parser.add_argument("--port", type=int, default=WS_PORT, help="WebSocket bind port")
    parser.add_argument("--headless", action="store_true", help="Disable OpenCV monitor window")
    parser.add_argument("--max-seconds", type=float, default=0.0, help="Auto-exit after N seconds (0 = forever)")
    args = parser.parse_args()

    calibrator = UndistortCalibrator(out_size=OUT_SIZE, fov_tan=FOV_TAN)
    mp_worker = MediaPipeWorker(calibrator=calibrator)
    leap_worker = LeapCWorker(calibrator=calibrator, mp_worker=mp_worker, dll_path=args.dll)
    fusion_engine = SensorFusionEngine(calibrator=calibrator)
    ws_server = LeapWebSocketServer(host=args.host, port=args.port)

    start_time = time.perf_counter()
    last_broadcast_ts = 0.0
    win_name = "LeapC (Green) vs MediaPipe IR (Cyan) - Sensor Fusion Monitor"

    try:
        print(f"[Init] LeapC.dll located at: {leap_worker.api.dll_path}")
        mp_worker.start()
        leap_worker.start()
        ws_server.start()

        while True:
            now = time.perf_counter()
            if args.max_seconds > 0 and (now - start_time) >= args.max_seconds:
                break

            leap_hands, leap_ts, leap_fps = leap_worker.get_latest_tracking()
            mp_hands, mp_ts, mp_fps = mp_worker.get_latest()
            fused_hands = fusion_engine.fuse(leap_hands, leap_ts, mp_hands, mp_ts)

            # Broadcast at ~90 Hz
            if now - last_broadcast_ts >= 0.011:
                last_broadcast_ts = now
                eff_fps = leap_fps if leap_fps > 0 else mp_fps
                frame_dict = fusion_engine.to_leapjs_v6_frame(fused_hands, eff_fps)
                ws_server.broadcast_json(json.dumps(frame_dict, separators=(",", ":")))

            if not args.headless:
                undist, enh, _raw = leap_worker.get_latest_images()
                base_img = enh if enh is not None else undist
                if base_img is None:
                    canvas = np.zeros((OUT_SIZE, OUT_SIZE, 3), dtype=np.uint8)
                else:
                    canvas = cv2.cvtColor(base_img, cv2.COLOR_GRAY2BGR)

                canvas = draw_monitor_frame(
                    canvas=canvas,
                    calibrator=calibrator,
                    leap_hands=leap_hands,
                    mp_hands=mp_hands,
                    fused_hands=fused_hands,
                    leap_fps=leap_fps,
                    mp_fps=mp_fps,
                    ws_clients=ws_server.client_count(),
                    use_clahe=leap_worker.use_clahe,
                )
                cv2.imshow(win_name, canvas)
                key = cv2.waitKey(10) & 0xFF
                if key in (ord("q"), ord("Q"), 27):
                    break
                elif key in (ord("c"), ord("C")):
                    leap_worker.use_clahe = not leap_worker.use_clahe
                if cv2.getWindowProperty(win_name, cv2.WND_PROP_VISIBLE) < 1:
                    break
            else:
                time.sleep(0.01)
    except OSError as exc:
        print(f"[Error] Network/WebSocket bind failed ({exc}). Is port {args.port} already in use?")
    except KeyboardInterrupt:
        pass
    finally:
        print("[Shutdown] Stopping server and threads...")
        if not args.headless:
            cv2.destroyAllWindows()
        ws_server.stop()
        leap_worker.stop()
        mp_worker.stop()
        print("[Shutdown] Clean exit.")


if __name__ == "__main__":
    main()
