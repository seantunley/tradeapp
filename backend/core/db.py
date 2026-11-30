"""The database handle: PostgreSQL behind the document-store API the code was written against."""
from docstore import AsyncIOMotorClient

from core.config import DATABASE_URL, DB_NAME

client = AsyncIOMotorClient(DATABASE_URL)
db = client[DB_NAME]
