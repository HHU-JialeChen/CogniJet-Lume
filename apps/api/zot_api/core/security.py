"""认证与安全：bcrypt 密码哈希 + JWT（HS256）。

参考 SAG：单用户本地优先可复用同一套；多用户时扩展角色即可。
"""
from __future__ import annotations

import datetime as dt

import bcrypt
import jwt

from .config import get_settings

ALGORITHM = "HS256"
TOKEN_TTL = dt.timedelta(days=7)


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode(), bcrypt.gensalt()).decode()


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode(), hashed.encode())
    except ValueError:
        return False


def create_access_token(user_id: int, username: str) -> str:
    payload = {
        "sub": str(user_id),
        "name": username,
        "exp": dt.datetime.now(dt.timezone.utc) + TOKEN_TTL,
        "iat": dt.datetime.now(dt.timezone.utc),
    }
    return jwt.encode(payload, get_settings().secret_key, algorithm=ALGORITHM)


def decode_token(token: str) -> dict:
    return jwt.decode(token, get_settings().secret_key, algorithms=[ALGORITHM])
