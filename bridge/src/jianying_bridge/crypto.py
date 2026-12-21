"""Zero-dependency AES-256-GCM codec for Jianying Pro v6.0–v12.0+ draft files.

Uses `cryptography` when available and falls back to Windows CNG (`bcrypt.dll`)
via `ctypes` so the bridge requires no extra runtime packages on Windows.
"""

from __future__ import annotations

import base64
import ctypes
import hashlib
import os
import re
import secrets

KEY_CHUNK_POSITIONS = (0, 7, 20, 33, 40, 47, 59, 66, 76, 89, 99, 127)
KEY_ALPHABET = "0123456789ABCDEFGHIJabcdefghij"
MIN_PLAIN_BYTES_FOR_ALL_CHUNKS = 47
_B64_RE = re.compile(r"^[A-Za-z0-9+/=]+$")


def _make_backend():
    try:
        from cryptography.exceptions import InvalidTag  # type: ignore
        from cryptography.hazmat.primitives.ciphers.aead import AESGCM  # type: ignore

        def _enc(key: bytes, iv: bytes, plain: bytes) -> bytes:
            return AESGCM(key).encrypt(iv, plain, None)

        def _dec(key: bytes, iv: bytes, ct_and_tag: bytes) -> bytes:
            try:
                return AESGCM(key).decrypt(iv, ct_and_tag, None)
            except InvalidTag as exc:
                raise ValueError("Invalid AES-GCM authentication tag") from exc

        return _enc, _dec
    except ImportError:
        pass

    if os.name != "nt":
        raise RuntimeError("Install cryptography for AES-256-GCM on non-Windows hosts")

    class _AuthCipherInfo(ctypes.Structure):
        _fields_ = [
            ("cbSize", ctypes.c_uint32),
            ("dwInfoVersion", ctypes.c_uint32),
            ("pbNonce", ctypes.c_void_p),
            ("cbNonce", ctypes.c_uint32),
            ("pbAuthData", ctypes.c_void_p),
            ("cbAuthData", ctypes.c_uint32),
            ("pbTag", ctypes.c_void_p),
            ("cbTag", ctypes.c_uint32),
            ("pbMacContext", ctypes.c_void_p),
            ("cbMacContext", ctypes.c_uint32),
            ("cbAAD", ctypes.c_uint32),
            ("cbData", ctypes.c_uint64),
            ("dwFlags", ctypes.c_uint32),
        ]

    bcrypt = ctypes.windll.bcrypt

    def _cng(key: bytes, iv: bytes, data: bytes, decrypt: bool, tag: bytes = b"") -> bytes:
        h_alg = ctypes.c_void_p()
        h_key = ctypes.c_void_p()
        status = bcrypt.BCryptOpenAlgorithmProvider(ctypes.byref(h_alg), "AES", None, 0)
        if status != 0:
            raise OSError(f"BCryptOpenAlgorithmProvider failed: 0x{status & 0xFFFFFFFF:08x}")
        try:
            mode = ctypes.create_unicode_buffer("ChainingModeGCM")
            status = bcrypt.BCryptSetProperty(
                h_alg, "ChainingMode", mode, ctypes.sizeof(mode), 0
            )
            if status != 0:
                raise OSError(f"BCryptSetProperty(GCM) failed: 0x{status & 0xFFFFFFFF:08x}")

            key_buf = ctypes.create_string_buffer(key, len(key))
            status = bcrypt.BCryptGenerateSymmetricKey(
                h_alg, ctypes.byref(h_key), None, 0, key_buf, len(key), 0
            )
            if status != 0:
                raise OSError(
                    f"BCryptGenerateSymmetricKey failed: 0x{status & 0xFFFFFFFF:08x}"
                )
            try:
                iv_buf = ctypes.create_string_buffer(iv, len(iv))
                tag_buf = (
                    ctypes.create_string_buffer(tag, 16)
                    if decrypt
                    else ctypes.create_string_buffer(16)
                )
                info = _AuthCipherInfo()
                info.cbSize = ctypes.sizeof(info)
                info.dwInfoVersion = 1
                info.pbNonce = ctypes.addressof(iv_buf)
                info.cbNonce = len(iv)
                info.pbTag = ctypes.addressof(tag_buf)
                info.cbTag = 16

                in_buf = (
                    ctypes.create_string_buffer(data, len(data))
                    if data
                    else ctypes.create_string_buffer(1)
                )
                out_buf = ctypes.create_string_buffer(len(data) if data else 1)
                cb_result = ctypes.c_uint32(0)
                fn = bcrypt.BCryptDecrypt if decrypt else bcrypt.BCryptEncrypt
                status = fn(
                    h_key,
                    in_buf,
                    len(data),
                    ctypes.byref(info),
                    None,
                    0,
                    out_buf,
                    len(data),
                    ctypes.byref(cb_result),
                    0,
                )
                if status != 0:
                    op = "Decrypt" if decrypt else "Encrypt"
                    raise ValueError(f"BCrypt{op} failed: 0x{status & 0xFFFFFFFF:08x}")
                out = out_buf.raw[: cb_result.value]
                return out if decrypt else out + tag_buf.raw[:16]
            finally:
                bcrypt.BCryptDestroyKey(h_key)
        finally:
            bcrypt.BCryptCloseAlgorithmProvider(h_alg, 0)

    def _enc(key: bytes, iv: bytes, plain: bytes) -> bytes:
        return _cng(key, iv, plain, decrypt=False)

    def _dec(key: bytes, iv: bytes, ct_and_tag: bytes) -> bytes:
        if len(ct_and_tag) < 16:
            raise ValueError("Ciphertext too short")
        return _cng(key, iv, ct_and_tag[:-16], decrypt=True, tag=ct_and_tag[-16:])

    return _enc, _dec


_aes_gcm_encrypt, _aes_gcm_decrypt = _make_backend()


def looks_encrypted(raw: bytes) -> bool:
    try:
        s = raw.decode("ascii").strip()
    except UnicodeDecodeError:
        return False
    if len(s) < 132 or s[0] in "{[":
        return False
    return bool(_B64_RE.match(s))


def derive_key_material(seed: bytes) -> str:
    """Derive a deterministic 48-char key+IV in Jianying's 30-char alphabet."""
    buf = hashlib.sha256(seed + b":k0").digest() + hashlib.sha256(seed + b":k1").digest()
    return "".join(KEY_ALPHABET[b % len(KEY_ALPHABET)] for b in buf[:48])


def decode(raw: bytes) -> tuple[bytes, bool]:
    """Decode a Jianying draft file into UTF-8 JSON bytes.

    Returns `(plain_utf8_bytes, was_encrypted)`. Plaintext JSON passes through
    with `was_encrypted=False`. Raises `ValueError` on corrupted or opaque bytes.
    """
    stripped = raw.lstrip(b"\xef\xbb\xbf").strip()
    if not stripped:
        raise ValueError("Empty draft payload")
    if stripped[0:1] in (b"{", b"["):
        return stripped, False
    if not looks_encrypted(raw):
        raise ValueError("Opaque non-JSON payload")

    s = raw.decode("ascii").strip()
    mask = bytearray(len(s))
    chunks: list[str] = []
    for pos in KEY_CHUNK_POSITIONS:
        if pos + 4 > len(s):
            raise ValueError("Encrypted draft payload too short")
        chunks.append(s[pos : pos + 4])
        mask[pos : pos + 4] = b"\x01\x01\x01\x01"

    key_bytes = "".join(chunks).encode("ascii")
    b64 = "".join(ch for ch, m in zip(s, mask, strict=True) if not m)
    payload = base64.b64decode(b64, validate=True)
    plain = _aes_gcm_decrypt(key_bytes[:32], key_bytes[32:48], payload)
    return plain, True


def encode(plain: bytes, *, key_material: str | None = None, seed: bytes | None = None) -> bytes:
    """Encode UTF-8 JSON bytes into Jianying's native AES-256-GCM format."""
    if key_material is None:
        if seed is not None:
            key_material = derive_key_material(seed)
        else:
            key_material = "".join(secrets.choice(KEY_ALPHABET) for _ in range(48))
    if len(key_material) != 48:
        raise ValueError("key_material must be 48 ASCII chars")

    data = plain
    if len(data) < MIN_PLAIN_BYTES_FOR_ALL_CHUNKS:
        trimmed = data.strip()
        if trimmed.startswith((b"{", b"[")):
            data = data + b" " * (MIN_PLAIN_BYTES_FOR_ALL_CHUNKS - len(data))
        else:
            raise ValueError("Plaintext too short to embed 48-byte key material")

    key_bytes = key_material.encode("ascii")
    ct_and_tag = _aes_gcm_encrypt(key_bytes[:32], key_bytes[32:48], data)
    out = base64.b64encode(ct_and_tag).decode("ascii")
    for idx, pos in enumerate(KEY_CHUNK_POSITIONS):
        chunk = key_material[idx * 4 : idx * 4 + 4]
        out = out[:pos] + chunk + out[pos:]
    return out.encode("ascii")
