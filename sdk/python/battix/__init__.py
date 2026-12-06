"""BATTIX Python SDK (foundation).

Talks to a running BATTIX server over its REST API using only the stdlib.
It does not connect to any external AI provider by itself.
"""
from .client import Agent, BattixClient, BattixError
__all__ = ["Agent", "BattixClient", "BattixError"]
__version__ = "0.1.0"
