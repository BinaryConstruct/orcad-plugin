// Saved library state (favorites and recently used models). Keys are validated
// against the catalog because a saved model can disappear between versions.

export const MAX_RECENT = 12

// Your own models ("my:...") arrive from the plugin after the page starts, so
// they are kept here and dropped later only if the folder no longer has them.
export const USER_KEY_PREFIX = 'my:'

export function savedKeys(value, exists) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((key) => typeof key === 'string'
    && (exists(key) || key.startsWith(USER_KEY_PREFIX))))]
}

export function toggleKey(keys, key) {
  return keys.includes(key) ? keys.filter((item) => item !== key) : [key, ...keys]
}

export function rememberKey(keys, key, limit = MAX_RECENT) {
  return [key, ...keys.filter((item) => item !== key)].slice(0, limit)
}
