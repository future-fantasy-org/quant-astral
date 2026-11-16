"""Route dependencies."""
from __future__ import annotations

from fastapi import Depends

from qalib.jwt_auth import current_user

UserDep = Depends(current_user)
