"""
Pure ctypes bindings for Ultraleap LeapC.dll (verified against LeapC.h v5.x / #pragma pack(1)).

Automatically locates LeapC.dll in priority order:
  1. ./bin/LeapC.dll
  2. C:\\Program Files\\Ultraleap\\LeapSDK\\lib\\x64\\LeapC.dll
  3. Steam Ultraleap installation directories (common paths, libraryfolders.vdf, service path)
"""

from __future__ import annotations

import ctypes
from ctypes import (
    POINTER,
    Structure,
    Union,
    byref,
    c_bool,
    c_char_p,
    c_float,
    c_int32,
    c_int64,
    c_uint8,
    c_uint32,
    c_uint64,
    c_void_p,
)
import os
from pathlib import Path
import re
from typing import Optional

# =============================================================================
# Enumerations & Constants (from LeapC.h)
# =============================================================================

eLeapRS_Success = 0x00000000
eLeapRS_Timeout = 0xE2010004
eLeapRS_InsufficientBuffer = 0xE2010003
eLeapRS_NotConnected = 0xE2010005

def leap_succeeded(rs: int) -> bool:
    return (rs & 0x80000000) == 0


# eLeapPolicyFlag
eLeapPolicyFlag_BackgroundFrames = 0x00000001
eLeapPolicyFlag_Images = 0x00000002
eLeapPolicyFlag_OptimizeHMD = 0x00000004
eLeapPolicyFlag_AllowPauseResume = 0x00000008
eLeapPolicyFlag_MapPoints = 0x00000080
eLeapPolicyFlag_OptimizeScreenTop = 0x00000100

# eLeapTrackingMode
eLeapTrackingMode_Desktop = 0
eLeapTrackingMode_HMD = 1
eLeapTrackingMode_ScreenTop = 2
eLeapTrackingMode_Unknown = 3

# eLeapValueType
eLeapValueType_Unknown = 0
eLeapValueType_Boolean = 1
eLeapValueType_Int32 = 2
eLeapValueType_Float = 3
eLeapValueType_String = 4

# eLeapPerspectiveType
eLeapPerspectiveType_invalid = 0
eLeapPerspectiveType_stereo_left = 1
eLeapPerspectiveType_stereo_right = 2
eLeapPerspectiveType_mono = 3

# eLeapHandType
eLeapHandType_Left = 0
eLeapHandType_Right = 1

# eLeapImageFormat
eLeapImageFormat_UNKNOWN = 0
eLeapImageFormat_IR = 0x317249
eLeapImageFormat_RGBIr_Bayer = 0x49425247

# eLeapEventType
eLeapEventType_None = 0
eLeapEventType_Connection = 1
eLeapEventType_ConnectionLost = 2
eLeapEventType_Device = 3
eLeapEventType_DeviceFailure = 4
eLeapEventType_Policy = 5
eLeapEventType_Tracking = 0x100
eLeapEventType_ImageRequestError = 0x101
eLeapEventType_ImageComplete = 0x102
eLeapEventType_LogEvent = 0x103
eLeapEventType_DeviceLost = 0x104
eLeapEventType_ConfigResponse = 0x105
eLeapEventType_ConfigChange = 0x106
eLeapEventType_DeviceStatusChange = 0x107
eLeapEventType_DroppedFrame = 0x108
eLeapEventType_Image = 0x109
eLeapEventType_PointMappingChange = 0x10A
eLeapEventType_TrackingMode = 0x10B
eLeapEventType_LogEvents = 0x10C
eLeapEventType_HeadPose = 0x10D
eLeapEventType_Eyes = 0x10E
eLeapEventType_IMU = 0x10F

LEAP_DISTORTION_MATRIX_N = 64


# =============================================================================
# Packed Data Structures (#pragma pack(1) in LeapC.h)
# =============================================================================

LEAP_CONNECTION = c_void_p
LEAP_DEVICE = c_void_p
LEAP_CALIBRATION = c_void_p


class LEAP_CONNECTION_CONFIG(Structure):
    _pack_ = 1
    _fields_ = [
        ("size", c_uint32),
        ("flags", c_uint32),
        ("server_namespace", c_char_p),
        ("tracking_origin", c_int32),
    ]


class LEAP_DEVICE_REF(Structure):
    _pack_ = 1
    _fields_ = [
        ("handle", c_void_p),
        ("id", c_uint32),
    ]


class _LEAP_VARIANT_VALUE(Union):
    _pack_ = 1
    _fields_ = [
        ("boolValue", c_bool),
        ("iValue", c_int32),
        ("fValue", c_float),
        ("strValue", c_char_p),
    ]


class LEAP_VARIANT(Structure):
    _pack_ = 1
    _anonymous_ = ("_val",)
    _fields_ = [
        ("type", c_int32),
        ("_val", _LEAP_VARIANT_VALUE),
    ]


class LEAP_CONNECTION_EVENT(Structure):
    _pack_ = 1
    _fields_ = [("flags", c_uint32)]


class LEAP_CONNECTION_LOST_EVENT(Structure):
    _pack_ = 1
    _fields_ = [("flags", c_uint32)]


class LEAP_DEVICE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("flags", c_uint32),
        ("device", LEAP_DEVICE_REF),
        ("status", c_uint32),
    ]


class LEAP_DEVICE_FAILURE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("status", c_uint32),
        ("hDevice", LEAP_DEVICE),
    ]


class LEAP_DEVICE_STATUS_CHANGE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("device", LEAP_DEVICE_REF),
        ("last_status", c_uint32),
        ("status", c_uint32),
    ]


class LEAP_POLICY_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("reserved", c_uint32),
        ("current_policy", c_uint32),
    ]


class LEAP_TRACKING_MODE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("reserved", c_uint32),
        ("current_tracking_mode", c_int32),
    ]


class LEAP_CONFIG_RESPONSE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("requestID", c_uint32),
        ("value", LEAP_VARIANT),
    ]


class LEAP_CONFIG_CHANGE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("requestID", c_uint32),
        ("status", c_bool),
    ]


class LEAP_FRAME_HEADER(Structure):
    _pack_ = 1
    _fields_ = [
        ("reserved", c_void_p),
        ("frame_id", c_int64),
        ("timestamp", c_int64),
    ]


class LEAP_IMAGE_PROPERTIES(Structure):
    _pack_ = 1
    _fields_ = [
        ("type", c_int32),
        ("format", c_int32),
        ("bpp", c_uint32),
        ("width", c_uint32),
        ("height", c_uint32),
        ("x_scale", c_float),
        ("y_scale", c_float),
        ("x_offset", c_float),
        ("y_offset", c_float),
    ]


class LEAP_DISTORTION_POINT(Structure):
    _pack_ = 1
    _fields_ = [
        ("x", c_float),
        ("y", c_float),
    ]


class LEAP_DISTORTION_MATRIX(Structure):
    _pack_ = 1
    _fields_ = [
        ("matrix", (LEAP_DISTORTION_POINT * LEAP_DISTORTION_MATRIX_N) * LEAP_DISTORTION_MATRIX_N),
    ]


class LEAP_IMAGE(Structure):
    _pack_ = 1
    _fields_ = [
        ("properties", LEAP_IMAGE_PROPERTIES),
        ("matrix_version", c_uint64),
        ("distortion_matrix", POINTER(LEAP_DISTORTION_MATRIX)),
        ("data", c_void_p),
        ("offset", c_uint32),
    ]


class LEAP_IMAGE_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("info", LEAP_FRAME_HEADER),
        ("image", LEAP_IMAGE * 2),
        ("calib", LEAP_CALIBRATION),
    ]


class LEAP_VECTOR(Structure):
    _pack_ = 1
    _fields_ = [
        ("x", c_float),
        ("y", c_float),
        ("z", c_float),
    ]


class LEAP_QUATERNION(Structure):
    _pack_ = 1
    _fields_ = [
        ("x", c_float),
        ("y", c_float),
        ("z", c_float),
        ("w", c_float),
    ]


class LEAP_BONE(Structure):
    _pack_ = 1
    _fields_ = [
        ("prev_joint", LEAP_VECTOR),
        ("next_joint", LEAP_VECTOR),
        ("width", c_float),
        ("rotation", LEAP_QUATERNION),
    ]


class LEAP_DIGIT(Structure):
    _pack_ = 1
    _fields_ = [
        ("finger_id", c_int32),
        ("bones", LEAP_BONE * 4),
        ("is_extended", c_uint32),
    ]


class LEAP_PALM(Structure):
    _pack_ = 1
    _fields_ = [
        ("position", LEAP_VECTOR),
        ("stabilized_position", LEAP_VECTOR),
        ("velocity", LEAP_VECTOR),
        ("normal", LEAP_VECTOR),
        ("width", c_float),
        ("direction", LEAP_VECTOR),
        ("orientation", LEAP_QUATERNION),
    ]


class LEAP_HAND(Structure):
    _pack_ = 1
    _fields_ = [
        ("id", c_uint32),
        ("flags", c_uint32),
        ("type", c_int32),
        ("confidence", c_float),
        ("visible_time", c_uint64),
        ("pinch_distance", c_float),
        ("grab_angle", c_float),
        ("pinch_strength", c_float),
        ("grab_strength", c_float),
        ("palm", LEAP_PALM),
        ("digits", LEAP_DIGIT * 5),
        ("arm", LEAP_BONE),
    ]


class LEAP_TRACKING_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("info", LEAP_FRAME_HEADER),
        ("tracking_frame_id", c_int64),
        ("nHands", c_uint32),
        ("pHands", POINTER(LEAP_HAND)),
        ("framerate", c_float),
    ]


class LEAP_LOG_EVENT(Structure):
    _pack_ = 1
    _fields_ = [
        ("severity", c_int32),
        ("timestamp", c_int64),
        ("message", c_char_p),
    ]


class _LEAP_MSG_UNION(Union):
    _pack_ = 1
    _fields_ = [
        ("pointer", c_void_p),
        ("connection_event", POINTER(LEAP_CONNECTION_EVENT)),
        ("connection_lost_event", POINTER(LEAP_CONNECTION_LOST_EVENT)),
        ("device_event", POINTER(LEAP_DEVICE_EVENT)),
        ("device_status_change_event", POINTER(LEAP_DEVICE_STATUS_CHANGE_EVENT)),
        ("policy_event", POINTER(LEAP_POLICY_EVENT)),
        ("device_failure_event", POINTER(LEAP_DEVICE_FAILURE_EVENT)),
        ("tracking_event", POINTER(LEAP_TRACKING_EVENT)),
        ("tracking_mode_event", POINTER(LEAP_TRACKING_MODE_EVENT)),
        ("log_event", POINTER(LEAP_LOG_EVENT)),
        ("log_events", c_void_p),
        ("config_response_event", POINTER(LEAP_CONFIG_RESPONSE_EVENT)),
        ("config_change_event", POINTER(LEAP_CONFIG_CHANGE_EVENT)),
        ("dropped_frame_event", c_void_p),
        ("image_event", POINTER(LEAP_IMAGE_EVENT)),
    ]


class LEAP_CONNECTION_MESSAGE(Structure):
    _pack_ = 1
    _anonymous_ = ("_u",)
    _fields_ = [
        ("size", c_uint32),
        ("type", c_int32),
        ("_u", _LEAP_MSG_UNION),
        ("device_id", c_uint32),
    ]


class LEAP_DEVICE_INFO(Structure):
    _pack_ = 1
    _fields_ = [
        ("size", c_uint32),
        ("status", c_uint32),
        ("caps", c_uint32),
        ("pid", c_uint32),
        ("baseline", c_uint32),
        ("serial_length", c_uint32),
        ("serial", c_void_p),
        ("h_fov", c_float),
        ("v_fov", c_float),
        ("range", c_uint32),
    ]


class LEAP_VERSION(Structure):
    _pack_ = 1
    _fields_ = [
        ("major", c_int32),
        ("minor", c_int32),
        ("patch", c_int32),
    ]


# =============================================================================
# LeapC.dll Auto-Discovery & Function Binding
# =============================================================================

def _steam_library_roots() -> list[Path]:
    roots: list[Path] = []
    candidates = [
        Path(r"C:\Program Files (x86)\Steam"),
        Path(r"C:\Program Files\Steam"),
        Path(r"D:\steam"),
        Path(r"D:\Steam"),
        Path(r"D:\SteamLibrary"),
        Path(r"E:\SteamLibrary"),
    ]
    # Try Windows registry for SteamPath
    try:
        import winreg
        for root_key in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
            for sub in (r"Software\Valve\Steam", r"Software\WOW6432Node\Valve\Steam"):
                try:
                    with winreg.OpenKey(root_key, sub) as k:
                        val, _ = winreg.QueryValueEx(k, "SteamPath")
                        if val:
                            candidates.insert(0, Path(val))
                except OSError:
                    pass
    except Exception:
        pass

    seen = set()
    for c in candidates:
        if c.exists() and str(c).lower() not in seen:
            seen.add(str(c).lower())
            roots.append(c)
            vdf = c / "steamapps" / "libraryfolders.vdf"
            if vdf.exists():
                try:
                    text = vdf.read_text(encoding="utf-8", errors="ignore")
                    for m in re.findall(r'"path"\s+"([^"]+)"', text):
                        p = Path(m.replace("\\\\", "\\"))
                        if p.exists() and str(p).lower() not in seen:
                            seen.add(str(p).lower())
                            roots.append(p)
                except OSError:
                    pass
    return roots


def find_leapc_dll(base_dir: Optional[Path] = None) -> Path:
    """
    Search for LeapC.dll in priority order:
      1. ./bin/LeapC.dll (relative to base_dir / CWD)
      2. C:\\Program Files\\Ultraleap\\LeapSDK\\lib\\x64\\LeapC.dll
      3. Steam Ultraleap installation directory
    """
    search_bases = []
    if base_dir is not None:
        search_bases.append(Path(base_dir))
    search_bases.append(Path(__file__).resolve().parent)
    search_bases.append(Path.cwd())

    candidates: list[Path] = []
    for b in search_bases:
        candidates.append(b / "bin" / "LeapC.dll")
        candidates.append(b / "LeapC.dll")

    candidates.extend([
        Path(r"C:\Program Files\Ultraleap\LeapSDK\lib\x64\LeapC.dll"),
        Path(r"C:\Program Files\Ultraleap\TrackingService\bin\LeapC.dll"),
    ])

    for steam_root in _steam_library_roots():
        common = steam_root / "steamapps" / "common"
        for folder_name in ("Ultraleap Gemini", "Ultraleap", "Leap Motion"):
            base = common / folder_name
            candidates.extend([
                base / "LeapSDK" / "lib" / "x64" / "LeapC.dll",
                base / "LeapSDK" / "leapc_cffi" / "LeapC.dll",
                base / "TrackingService" / "bin" / "LeapC.dll",
                base / "OpenXR" / "LeapC.dll",
            ])

    for path in candidates:
        if path.is_file():
            return path.resolve()

    raise FileNotFoundError(
        "Could not locate LeapC.dll in ./bin/LeapC.dll, "
        r"C:\Program Files\Ultraleap\LeapSDK\lib\x64\LeapC.dll, or Steam Ultraleap folders."
    )


class LeapCApi:
    """ctypes wrapper around LeapC.dll."""

    def __init__(self, dll_path: Optional[Path] = None, base_dir: Optional[Path] = None):
        self.dll_path = Path(dll_path) if dll_path else find_leapc_dll(base_dir=base_dir)
        dll_dir = str(self.dll_path.parent)
        if hasattr(os, "add_dll_directory"):
            self._dll_dir_handle = os.add_dll_directory(dll_dir)
        self.lib = ctypes.WinDLL(str(self.dll_path))
        self._bind_functions()

    def _bind_functions(self) -> None:
        lib = self.lib

        lib.LeapGetNow.argtypes = []
        lib.LeapGetNow.restype = c_int64

        lib.LeapCreateConnection.argtypes = [POINTER(LEAP_CONNECTION_CONFIG), POINTER(LEAP_CONNECTION)]
        lib.LeapCreateConnection.restype = c_uint32

        lib.LeapOpenConnection.argtypes = [LEAP_CONNECTION]
        lib.LeapOpenConnection.restype = c_uint32

        lib.LeapCloseConnection.argtypes = [LEAP_CONNECTION]
        lib.LeapCloseConnection.restype = None

        lib.LeapDestroyConnection.argtypes = [LEAP_CONNECTION]
        lib.LeapDestroyConnection.restype = None

        lib.LeapPollConnection.argtypes = [LEAP_CONNECTION, c_uint32, POINTER(LEAP_CONNECTION_MESSAGE)]
        lib.LeapPollConnection.restype = c_uint32

        lib.LeapSetPolicyFlags.argtypes = [LEAP_CONNECTION, c_uint64, c_uint64]
        lib.LeapSetPolicyFlags.restype = c_uint32

        lib.LeapSetTrackingMode.argtypes = [LEAP_CONNECTION, c_int32]
        lib.LeapSetTrackingMode.restype = c_uint32

        lib.LeapSaveConfigValue.argtypes = [LEAP_CONNECTION, c_char_p, POINTER(LEAP_VARIANT), POINTER(c_uint32)]
        lib.LeapSaveConfigValue.restype = c_uint32

        lib.LeapRequestConfigValue.argtypes = [LEAP_CONNECTION, c_char_p, POINTER(c_uint32)]
        lib.LeapRequestConfigValue.restype = c_uint32

        lib.LeapGetDeviceList.argtypes = [LEAP_CONNECTION, POINTER(LEAP_DEVICE_REF), POINTER(c_uint32)]
        lib.LeapGetDeviceList.restype = c_uint32

        lib.LeapOpenDevice.argtypes = [LEAP_DEVICE_REF, POINTER(LEAP_DEVICE)]
        lib.LeapOpenDevice.restype = c_uint32

        lib.LeapCloseDevice.argtypes = [LEAP_DEVICE]
        lib.LeapCloseDevice.restype = None

        lib.LeapGetDeviceInfo.argtypes = [LEAP_DEVICE, POINTER(LEAP_DEVICE_INFO)]
        lib.LeapGetDeviceInfo.restype = c_uint32

        lib.LeapPixelToRectilinear.argtypes = [LEAP_CONNECTION, c_int32, LEAP_VECTOR]
        lib.LeapPixelToRectilinear.restype = LEAP_VECTOR

        lib.LeapRectilinearToPixel.argtypes = [LEAP_CONNECTION, c_int32, LEAP_VECTOR]
        lib.LeapRectilinearToPixel.restype = LEAP_VECTOR

        lib.LeapCameraMatrix.argtypes = [LEAP_CONNECTION, c_int32, POINTER(c_float)]
        lib.LeapCameraMatrix.restype = None

        lib.LeapExtrinsicCameraMatrix.argtypes = [LEAP_CONNECTION, c_int32, POINTER(c_float)]
        lib.LeapExtrinsicCameraMatrix.restype = None

        lib.LeapDistortionCoeffs.argtypes = [LEAP_CONNECTION, c_int32, POINTER(c_float)]
        lib.LeapDistortionCoeffs.restype = None

        if hasattr(lib, "LeapScaleOffsetMatrix"):
            lib.LeapScaleOffsetMatrix.argtypes = [LEAP_CONNECTION, c_int32, POINTER(c_float)]
            lib.LeapScaleOffsetMatrix.restype = None

        if hasattr(lib, "LeapGetVersion"):
            lib.LeapGetVersion.argtypes = [LEAP_CONNECTION, c_int32, POINTER(LEAP_VERSION)]
            lib.LeapGetVersion.restype = c_uint32

    def save_config_int32(self, conn: LEAP_CONNECTION, key: str, value: int) -> tuple[int, int]:
        var = LEAP_VARIANT()
        var.type = eLeapValueType_Int32
        var.iValue = int(value)
        req_id = c_uint32(0)
        rs = self.lib.LeapSaveConfigValue(conn, key.encode("utf-8"), byref(var), byref(req_id))
        return rs, req_id.value
