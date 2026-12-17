// One cache per appliance for public hotel content only. Share pending loads,
// start the TTL on completion, and allow immediate retries on failure.
export function sharedRead<T>(load: () => Promise<T>, ttlMs = 3000) {
  let current: Promise<T> | undefined;
  let expires = 0;
  return () => {
    if (!current || Date.now() >= expires) {
      expires = Infinity;
      current = Promise.resolve().then(load).then(value => {
        expires = Date.now() + ttlMs;
        return value;
      }, error => {
        current = undefined;
        throw error;
      });
    }
    return current;
  };
}
