"""
Backend Config Package
Handles database, environment, security, and system configurations.
"""

from backend.config.settings import Settings, get_settings

__all__ = [
    "Settings",
    "get_settings",
]
