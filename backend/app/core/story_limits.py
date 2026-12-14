"""Storage and export limits for saved story text."""

# Unicode code points, matching PostgreSQL char_length and the mobile clients.
# The AI writer has a separate limit for a single generation request.
MAX_SAVED_STORY_CHARACTERS = 40_000
