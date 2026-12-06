import base64, hashlib, hmac, json, os, secrets, time

SECRET = os.environ.get("BATTIX_SECRET_KEY", "dev-only-change-me-in-production")

def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt, 240_000)
    return f"pbkdf2_sha256$240000${base64.b64encode(salt).decode()}${base64.b64encode(dk).decode()}"

def verify_password(pw: str, stored: str) -> bool:
    try:
        _, iters, salt_b64, dk_b64 = stored.split("$")
        dk = hashlib.pbkdf2_hmac("sha256", pw.encode(), base64.b64decode(salt_b64), int(iters))
        return hmac.compare_digest(dk, base64.b64decode(dk_b64))
    except Exception:
        return False

def _b64(b: bytes) -> str: return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def _unb64(s: str) -> bytes: return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

def make_token(user_id: str, ttl_seconds: int = 7*24*3600) -> str:
    payload = {"sub": user_id, "exp": int(time.time()) + ttl_seconds, "iat": int(time.time())}
    body = _b64(json.dumps(payload, separators=(",", ":")).encode())
    sig = _b64(hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"

def parse_token(token: str) -> str | None:
    try:
        body, sig = token.split(".")
        expected = _b64(hmac.new(SECRET.encode(), body.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected): return None
        payload = json.loads(_unb64(body))
        if payload["exp"] < time.time(): return None
        return payload["sub"]
    except Exception:
        return None

def hash_api_key(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()

def new_api_key() -> str:
    return "btx_" + secrets.token_urlsafe(32)
