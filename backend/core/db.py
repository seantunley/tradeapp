"""The database handle: PostgreSQL behind the document-store API the code was written against."""
from docstore import AsyncIOMotorClient

from core.config import DATABASE_URL, DB_NAME

client = AsyncIOMotorClient(DATABASE_URL)
db = client[DB_NAME]

import core.deals  # noqa: E402,F401  (registers the cars' derived list_until on every write, #556)
